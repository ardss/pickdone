/**
 * Test runner. One entry for every node:test file of the app.
 *
 * What it guarantees:
 *   - it finds every *.test.{mjs,js,cjs} under tests/unit, tests/live, tests/integration and test/
 *   - stray test files anywhere else under tests/ (including tests/ root) fail the run loudly
 *   - every test runs exactly once; a failure is reported, never retried away
 *   - stateless unit files share worker processes via node:test isolation:'none' (in separate
 *     pure and setup-shim pools so globals never leak across pools); stateful unit files and
 *     every live/integration file run one file per process
 *   - every file and every suite (both locally and on CI) has a hard time budget
 *   - the unit tier starts no process, worker thread, or real network socket: violations are
 *     refused before anything runs
 *   - a run that is killed leaves nothing behind: `--cleanup` stops its child processes
 *   - it writes tests/.artifacts/test-summary.json (counts, failing tests and files, the
 *     slowest files, coverage when asked) and keeps every report in run.tap
 *
 * Layout:
 *   tests/unit          in-process specs; the fast tier
 *   tests/live          specs that bind real sockets, worker threads, or boot real processes
 *   tests/integration   multi-instance journeys
 *   test/               the same class as tests/unit, kept beside the app for historical reasons
 *   tests/quarantine    known-unstable specs; not run until they are fixed or deleted
 *
 * Usage:
 *   node tests/run.mjs                        everything
 *   node tests/run.mjs --suite=unit           one or more suites
 *   node tests/run.mjs --coverage             also measure product coverage
 *   node tests/run.mjs --dirs=tests/unit/cli  restrict to folder prefixes
 *   node tests/run.mjs --cleanup              stop processes left behind by a killed run
 *   --root=<dir> points the runner at another app tree (used by the runner's own tests)
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { batchPoolOf, spawnsElectron, unitTierViolation } from './lib/classify.mjs'
import { mergeLcov, summarize } from './lib/coverage.mjs'
import { registerChild, unregisterChild, cleanupRegisteredChildren, reapAllRegisteredSync } from './lib/child-registry.mjs'
import { parseTap } from './lib/tap.mjs'
import { sweepStaleTmpDirs } from './lib/tmp-dir.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BATCH_WORKER = path.join(HERE, 'lib', 'batch.mjs')
const SUITES = { 'tests/unit': 'unit', test: 'unit', 'tests/live': 'live', 'tests/integration': 'integration' }
const NOT_RUN = ['tests/quarantine', 'tests/e2e-journeys'] // journeys are run by tests/run-interactions-shared.mjs
const EXTS = ['.test.mjs', '.test.js', '.test.cjs']

// Hard ceilings for individual files and whole suites, enforced both locally and on CI so the
// test system can never silently drift back to 40-60 minute runs.
// TEST_FILE_BUDGET_S and TEST_SUITE_BUDGET_S (seconds) override both.
const FILE_BUDGET_S = { unit: 45, live: 180, integration: 240 }
const LOCAL_SUITE_BUDGET_S = { unit: 180, live: 300, integration: 180 }
const CI_SUITE_BUDGET_S = { unit: 420, live: 720, integration: 300 }

const args = process.argv.slice(2)
const arg = name => (args.find(a => a.startsWith(`--${name}=`)) || '').slice(name.length + 3)
const has = name => args.includes(`--${name}`)
const toPosix = p => p.split(path.sep).join('/')
const seconds = (fallback, name) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

process.on('exit', () => { try { reapAllRegisteredSync() } catch { /* nothing left to stop */ } })

if (has('cleanup')) {
  const r = await cleanupRegisteredChildren()
  console.log(`stopped ${r.killed.length}, already gone ${r.gone.length}, left untouched ${r.foreign.length}, survived ${r.survivors.length}`)
  process.exit(r.survivors.length ? 1 : 0)
}

const root = path.resolve(arg('root') || path.join(HERE, '..'))
const artifacts = path.join(root, 'tests', '.artifacts')
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-run-'))

function discover (dir, acc = []) {
  if (!fs.existsSync(dir)) return acc
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (NOT_RUN.some(d => path.join(root, d) === p)) continue
      if (e.name === 'fixtures') {
        const stray = discover(p).length
        if (stray) throw new Error(`${toPosix(p)} holds ${stray} test file(s): fixtures/ is data, move them out`)
        continue
      }
      if (!e.name.startsWith('.')) discover(p, acc)
    } else if (EXTS.some(x => e.name.endsWith(x))) acc.push(p)
  }
  return acc
}

const rel = f => toPosix(path.relative(root, f))
// `f` is an absolute path or a path relative to the root.
const suiteOf = f => {
  const parts = (path.isAbsolute(f) ? rel(f) : toPosix(f)).split('/')
  return SUITES[parts[0] === 'tests' ? parts.slice(0, 2).join('/') : parts[0]]
}
const inTests = discover(path.join(root, 'tests'))
const stray = inTests.filter(f => !suiteOf(f))
if (stray.length) {
  console.error(`these test files are outside the suite folders (tests/unit, tests/live, tests/integration, test):
  ${stray.map(rel).join('\n  ')}`)
  process.exit(1)
}
let files = inTests.filter(suiteOf).concat(discover(path.join(root, 'test')))

const suites = (arg('suite') || '').split(',').filter(Boolean)
const bad = suites.filter(s => !Object.values(SUITES).includes(s))
if (bad.length) {
  console.error(`unknown suite(s): ${bad.join(', ')} — use unit, live or integration`)
  process.exit(1)
}
if (suites.length) files = files.filter(f => suites.includes(suiteOf(f)))

const dirs = (arg('dirs') || '').split(',').filter(Boolean)
const inDirs = f => dirs.some(d => f === d || f.startsWith(d.replace(/\/$/, '') + '/'))
if (dirs.length) {
  const missing = dirs.filter(d => !files.some(f => rel(f) === d || rel(f).startsWith(d.replace(/\/$/, '') + '/')))
  if (missing.length) {
    console.error(`--dirs entries matching no test file: ${missing.join(', ')}`)
    process.exit(1)
  }
  files = files.filter(f => inDirs(rel(f)))
}
if (!files.length) {
  console.error('no test files selected')
  process.exit(1)
}

// Read each test file once: enforce the strict unit-tier boundary, classify unit files for
// batching, and tag live/integration files that boot real Electron instances.
const unitSources = new Map()
const electronFiles = new Set()
const violations = []
for (const f of files) {
  const s = suiteOf(f)
  const src = fs.readFileSync(f, 'utf8')
  if (s === 'unit') {
    unitSources.set(rel(f), src)
    const reason = unitTierViolation(src)
    if (reason) violations.push(`${rel(f)} (${reason})`)
  } else if (spawnsElectron(src)) {
    electronFiles.add(rel(f))
  }
}
if (violations.length) {
  console.error(`the unit tier starts no process, worker thread, or network socket; move these to tests/live:
  ${violations.join('\n  ')}`)
  process.exit(1)
}

// TODO_DB_DIR and TODO_USER_DATA_DIR are passed through untouched: the app reads them as mode
// switches (log and audit locations, single-instance lock), not only as data directories.
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
// A test of the runner starts it from inside a test; that inner run must be a fresh top-level run.
delete env.NODE_TEST_CONTEXT
// A run started by a test registers its children in its own dir, so that the test's cleanup
// cannot stop the children of the run that started it.
env.PICKDONE_CHILD_REGISTRY_DIR = path.join(scratch, 'children')
// Scratch belongs on the app drive when the system drive is tight: children read TEMP/TMP.
if (process.env.PICKDONE_TEST_TMP && process.env.PICKDONE_TEST_TMP !== '0') {
  env.TEMP = env.TMP = path.resolve(process.env.PICKDONE_TEST_TMP)
}
try { sweepStaleTmpDirs() } catch { /* a failed sweep must not stop the run */ }
fs.mkdirSync(artifacts, { recursive: true })

const coverage = has('coverage')
const fileBudget = Object.fromEntries(Object.entries(FILE_BUDGET_S).map(([s, v]) => [s, seconds(v, 'TEST_FILE_BUDGET_S') * 1000]))
const selectedSuites = suites.length ? suites : ['unit', 'live', 'integration']
const suiteTable = process.env.CI === 'true' ? CI_SUITE_BUDGET_S : LOCAL_SUITE_BUDGET_S
const defaultSuiteBudgetS = selectedSuites.reduce((sum, s) => sum + (suiteTable[s] || 600), 0) * (coverage ? 1.5 : 1)
const suiteBudgetMs = Math.round(seconds(defaultSuiteBudgetS, 'TEST_SUITE_BUDGET_S') * 1000)

const nodeArgs = suite => [
  '--test-force-exit', `--test-timeout=${fileBudget[suite]}`,
  '--test-reporter=tap', '--test-reporter-destination=stderr'
]

// Files run longest first using saved timings so heavy files start at the front.
const timesFile = path.join(artifacts, 'file-times.json')
let lastTimes = {}
try { lastTimes = JSON.parse(fs.readFileSync(timesFile, 'utf8')) } catch { /* first run: alphabetical */ }
const concurrency = Math.max(1, Number(process.env.TEST_CONCURRENCY) || 8)
const rootPosix = toPosix(root) + '/'
const relFrom = f => toPosix(path.resolve(root, f)).replace(rootPosix, '')

const childPids = new Set()
const killTree = pid => {
  if (!pid) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
  else { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } }
}

/**
 * Partition a pool of stateless unit files into deterministic batches.
 * Membership depends ONLY on alphabetical path order (never on mutable timing caches), so every
 * run executes the exact same batches; saved timings only influence dispatch order (longest first).
 */
function makeBatches (poolName, poolFiles) {
  const sorted = poolFiles.slice().sort((a, b) => a.localeCompare(b))
  const count = Math.min(Math.max(concurrency, Math.ceil(sorted.length / 20)), Math.max(1, Math.floor(sorted.length / 2)))
  const buckets = Array.from({ length: count }, () => [])
  sorted.forEach((f, i) => {
    buckets[i % count].push(f)
  })
  return buckets.filter(b => b.length).map((bucket, idx) => ({
    kind: 'batch',
    label: `batch:${poolName}#${idx + 1}`,
    suite: 'unit',
    files: bucket,
    estMs: bucket.reduce((sum, f) => sum + (lastTimes[f] || 40), 0) + 250
  }))
}

// Build the unified work queue: stateless unit batches + isolated per-file jobs.
const batchEnabled = process.env.TEST_ISOLATION !== 'process'
const pureFiles = []
const setupFiles = []
const isolatedFiles = []
for (const abs of files) {
  const name = rel(abs)
  if (batchEnabled && suiteOf(name) === 'unit') {
    const pool = batchPoolOf(name, unitSources.get(name) || '')
    if (pool === 'pure') { pureFiles.push(name); continue }
    if (pool === 'setup') { setupFiles.push(name); continue }
  }
  isolatedFiles.push(name)
}

const work = []
if (pureFiles.length >= 2) work.push(...makeBatches('pure', pureFiles))
else isolatedFiles.push(...pureFiles)
if (setupFiles.length >= 2) work.push(...makeBatches('setup', setupFiles))
else isolatedFiles.push(...setupFiles)
for (const name of isolatedFiles) {
  work.push({ kind: 'file', name, suite: suiteOf(name), electron: electronFiles.has(name), estMs: lastTimes[name] || 500 })
}
work.sort((a, b) => b.estMs - a.estMs || (a.name || a.label).localeCompare(b.name || b.label))

/** One file in its own process: its report, or the fact that it was stopped over its budget. */
function runFile (name) {
  const suite = suiteOf(name)
  const extra = coverage
    ? ['--experimental-test-coverage', '--test-coverage-exclude=**/node_modules/**', '--test-reporter=lcov', '--test-reporter-destination=stdout']
    : []
  return new Promise(resolve => {
    const started = Date.now()
    const child = spawn(process.execPath, [...nodeArgs(suite), ...extra, name], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
    if (child.pid) childPids.add(child.pid)
    registerChild(child.pid, { match: [path.basename(name), '--test-force-exit'], purpose: 'test file' })
    let tap = ''
    const chunks = []
    child.stderr.on('data', c => { tap += c })
    if (coverage) child.stdout.on('data', c => chunks.push(c))
    else child.stdout.pipe(process.stdout)
    let stopped = false
    const stopper = setTimeout(() => { stopped = true; killTree(child.pid) }, fileBudget[suite] + 2000)
    const finish = (code, error) => {
      clearTimeout(stopper)
      unregisterChild(child.pid)
      const ms = Date.now() - started
      resolve({ kind: 'file', name, suite, ms, code, stopped, error, tap, lcov: chunks.join(''), fileTimes: { [name]: ms } })
    }
    child.on('error', e => finish(1, `could not start node: ${e.message}`))
    child.on('close', code => finish(code ?? 1))
  })
}

/** One shared-process batch of stateless unit files, with per-file budget tracking. */
function runBatch (job, id) {
  const specPath = path.join(scratch, `batch-${id}.json`)
  const tapPath = path.join(scratch, `batch-${id}.tap`)
  const lcovPath = path.join(scratch, `batch-${id}.lcov`)
  const timesPath = path.join(scratch, `batch-${id}.times.json`)
  fs.writeFileSync(specPath, JSON.stringify({
    files: job.files,
    coverage,
    tapFile: tapPath,
    lcovFile: lcovPath,
    timesFile: timesPath
  }))
  const argv = [...(coverage ? ['--experimental-test-coverage'] : []), BATCH_WORKER, specPath]
  return new Promise(resolve => {
    const started = Date.now()
    const child = spawn(process.execPath, argv, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
    if (child.pid) childPids.add(child.pid)
    registerChild(child.pid, { match: ['batch.mjs', path.basename(specPath)], purpose: 'test batch' })
    child.stdout.pipe(process.stdout)

    let activeFile = job.files[0]
    let activeStarted = started
    let errBuf = ''
    let stopped = false
    let stoppedFile = ''
    let stoppedMs = 0
    let stopper = null

    const armStopper = () => {
      if (stopper) clearTimeout(stopper)
      stopper = setTimeout(() => {
        stopped = true
        stoppedFile = activeFile || job.files[0]
        stoppedMs = Date.now() - activeStarted
        killTree(child.pid)
      }, fileBudget.unit + 2000)
    }
    armStopper()

    child.stderr.on('data', chunk => {
      errBuf += chunk
      let nl
      while ((nl = errBuf.indexOf('\n')) >= 0) {
        const line = errBuf.slice(0, nl).replace(/\r$/, '')
        errBuf = errBuf.slice(nl + 1)
        if (line.startsWith('@@file ')) {
          activeFile = relFrom(line.slice(7).trim())
          activeStarted = Date.now()
          armStopper()
        } else if (line) {
          process.stderr.write(line + '\n')
        }
      }
    })

    const finish = (code, error) => {
      if (stopper) clearTimeout(stopper)
      unregisterChild(child.pid)
      const tap = fs.existsSync(tapPath) ? fs.readFileSync(tapPath, 'utf8') : ''
      const lcov = coverage && fs.existsSync(lcovPath) ? fs.readFileSync(lcovPath, 'utf8') : ''
      const rawTimes = fs.existsSync(timesPath) ? JSON.parse(fs.readFileSync(timesPath, 'utf8')) : {}
      const fileTimes = {}
      for (const [f, ms] of Object.entries(rawTimes)) fileTimes[relFrom(f)] = Math.round(ms)
      resolve({
        kind: 'batch',
        label: job.label,
        suite: 'unit',
        files: job.files,
        ms: Date.now() - started,
        code,
        stopped,
        stoppedFile,
        stoppedMs,
        activeFile,
        error,
        tap,
        lcov,
        fileTimes
      })
    }
    child.on('error', e => finish(1, `could not start node: ${e.message}`))
    child.on('close', code => finish(code ?? 1))
  })
}

const started = Date.now()
const queue = work.slice()
const reports = []
let batchSeq = 0
const electronCap = Math.max(1, Number(process.env.TEST_ELECTRON_CONCURRENCY) || 1)
let electronActive = 0
const electronWaiters = []
const wakeElectronWaiter = () => { while (electronWaiters.length) electronWaiters.shift()() }
const takeJob = () => {
  for (let i = 0; i < queue.length; i++) {
    if (!queue[i].electron || electronActive < electronCap) return queue.splice(i, 1)[0]
  }
  return null
}
const batchedCount = work.filter(w => w.kind === 'batch').reduce((s, w) => s + w.files.length, 0)
const batchCount = work.filter(w => w.kind === 'batch').length
const electronCount = work.filter(w => w.electron).length
console.log(`[run] suite=${suites.join(',') || 'all'} files=${files.length} lanes=${concurrency}${batchCount ? ` (batched=${batchedCount} in ${batchCount} procs, isolated=${files.length - batchedCount})` : ''}${electronCount ? ` (electron=${electronCount}, cap=${electronCap})` : ''}`)

await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
  while (queue.length) {
    const job = takeJob()
    if (!job) {
      await new Promise(resolve => electronWaiters.push(resolve))
      continue
    }
    if (job.electron) electronActive++
    let r
    try {
      r = job.kind === 'batch' ? await runBatch(job, ++batchSeq) : await runFile(job.name)
    } finally {
      if (job.electron) {
        electronActive--
        wakeElectronWaiter()
      }
    }
    reports.push(r)
    const red = r.stopped || r.code !== 0 || parseTap(r.tap).total.failed > 0
    const tag = r.kind === 'batch' ? `${r.label} (${r.files.length} files)` : r.name
    console.log(`[run] ${red ? '✗' : '✓'} ${(r.ms / 1000).toFixed(1)}s ${tag}`)
  }
}))

fs.rmSync(scratch, { recursive: true, force: true })
// Now that every child has exited and the OS has released its file handles (notably SQLite on
// win32), remove any isolatedTmpDir folders our children created.
try {
  const tmpBase = path.join(env.TEMP || os.tmpdir(), 'pickdone-tests')
  for (const e of fs.readdirSync(tmpBase, { withFileTypes: true })) {
    if (!e.isDirectory()) continue
    const m = /pid(\d+)-/.exec(e.name)
    if (m && childPids.has(Number(m[1]))) {
      try { fs.rmSync(path.join(tmpBase, e.name), { recursive: true, force: true }) } catch { /* leave for stale sweep */ }
    }
  }
} catch { /* base dir absent when no child used isolatedTmpDir */ }

const tapParts = reports.map(r => (r.kind === 'batch' ? `# batch: ${r.label}\n` : `# file: ${r.name}\n`) + (r.tap || ''))
const tapText = tapParts.join('\n')
fs.writeFileSync(path.join(artifacts, 'run.tap'), tapText)
const tap = parseTap(tapText)

const perFileMs = {}
for (const r of reports) Object.assign(perFileMs, r.fileTimes)
const updatedTimes = { ...lastTimes, ...perFileMs }
fs.writeFileSync(timesFile, JSON.stringify(updatedTimes, null, 1) + '\n')

const slowest = Object.entries(perFileMs)
  .map(([file, ms]) => ({ file, ms }))
  .sort((a, b) => b.ms - a.ms)
  .slice(0, 20)

const overBudget = []
const endedRed = []
for (const r of reports) {
  if (r.kind === 'file') {
    if (r.ms > fileBudget[r.suite]) overBudget.push({ file: r.name, ms: r.ms, budget: fileBudget[r.suite] })
    if (r.stopped) endedRed.push({ file: r.name, reason: 'stopped over its budget' })
    else if (r.code !== 0 && parseTap(r.tap).total.failed === 0) endedRed.push({ file: r.name, reason: r.error || `exited with code ${r.code}` })
  } else {
    if (r.stopped) {
      overBudget.push({ file: r.stoppedFile, ms: r.stoppedMs, budget: fileBudget.unit })
      endedRed.push({ file: r.stoppedFile, reason: 'stopped over its budget' })
    } else {
      for (const [f, ms] of Object.entries(r.fileTimes)) {
        if (ms > fileBudget.unit) overBudget.push({ file: f, ms, budget: fileBudget.unit })
      }
      if (r.code !== 0 && parseTap(r.tap).total.failed === 0) {
        endedRed.push({ file: r.activeFile || r.label, reason: r.error || `exited with code ${r.code}` })
      }
    }
  }
}

const summary = {
  suites: selectedSuites,
  files: files.length,
  batches: { pure: pureFiles.length >= 2 ? pureFiles.length : 0, setup: setupFiles.length >= 2 ? setupFiles.length : 0, isolated: files.length - batchedCount },
  tests: tap.total.tests,
  pass: tap.total.passed,
  fail: tap.total.failed,
  skipped: tap.total.skipped,
  cancelled: tap.total.cancelled,
  failedFiles: [...new Set(tap.failed.map(f => relFrom(f.file)))],
  failures: tap.failed.map(f => ({ ...f, file: relFrom(f.file) })),
  overBudget,
  endedRed,
  slowest,
  concurrency,
  ms: Date.now() - started
}
if (coverage) summary.coverage = summarize(mergeLcov(reports.map(r => r.lcov).join(''), root), root)
fs.writeFileSync(path.join(artifacts, 'test-summary.json'), JSON.stringify(summary, null, 2) + '\n')

console.log(`\n[run] suite=${suites.join(',') || 'all'} files=${files.length}  tests=${summary.tests} pass=${summary.pass} fail=${summary.fail} skipped=${summary.skipped} cancelled=${summary.cancelled}  ${(summary.ms / 1000).toFixed(0)}s`)
console.log(`[run] slowest files: ${slowest.slice(0, 10).map(s => `${(s.ms / 1000).toFixed(1)}s ${s.file}`).join(' · ')}`)
if (summary.coverage) {
  const c = summary.coverage
  console.log(`[run] product coverage (lines/branches/functions): ${c.lines.toFixed(1)}% / ${c.branches.toFixed(1)}% / ${c.functions.toFixed(1)}% over ${c.files.length} files`)
}

const suiteOver = summary.ms > suiteBudgetMs
  ? `the ${selectedSuites.join(',')} suite took ${(summary.ms / 1000).toFixed(0)}s, over its budget of ${(suiteBudgetMs / 1000).toFixed(0)}s` : ''
const problems = [
  summary.fail > 0 ? `${summary.fail} failing test(s) in ${summary.failedFiles.length} file(s)` : '',
  summary.cancelled > 0 ? `${summary.cancelled} cancelled test(s)` : '',
  overBudget.length ? `over the file budget: ${overBudget.map(o => `${o.file} (${(o.ms / 1000).toFixed(0)}s of ${o.budget / 1000}s)`).join(', ')}` : '',
  endedRed.length ? `${endedRed.length} file(s) ended without a clean exit: ${endedRed.map(n => `${n.file} (${n.reason})`).join(', ')}` : '',
  suiteOver
].filter(Boolean)
if (problems.length) {
  for (const p of problems) console.error(`[run] ✗ ${p}`)
  for (const f of summary.failures) console.error(`[run]   ${f.file}:${f.line} ${f.name}${f.error ? `\n${f.error}` : ''}`)
} else {
  console.log('[run] ✓ all files passed')
}
process.exit(problems.length ? 1 : 0)
