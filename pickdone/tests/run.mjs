/**
 * Test runner. One entry for every node:test file of the app.
 *
 * What it guarantees:
 *   - it finds every *.test.{mjs,js,cjs} under tests/unit, tests/live, tests/integration and test/
 *   - every test runs exactly once; a failure is reported, never retried away
 *   - one file, one process, started by the runner itself
 *   - a file has a time budget. A file over it is stopped and fails the run, so the suite
 *     cannot grow slow one unnoticed file at a time; the unit suite has a budget of its own
 *   - the unit tier starts no process: a unit file that refers to child_process is refused
 *   - a run that is killed leaves nothing behind: `--cleanup` stops its child processes
 *   - it writes tests/.artifacts/test-summary.json (counts, failing tests and files, the
 *     slowest files, coverage when asked) and keeps every file's TAP report in run.tap
 *
 * Layout:
 *   tests/unit          in-process specs; the fast tier
 *   tests/live          specs that bind real sockets or boot real processes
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
import { mergeLcov, summarize } from './lib/coverage.mjs'
import { registerChild, unregisterChild, cleanupRegisteredChildren, reapAllRegisteredSync } from './lib/child-registry.mjs'
import { parseTap } from './lib/tap.mjs'
import { sweepStaleTmpDirs } from './lib/tmp-dir.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SUITES = { 'tests/unit': 'unit', test: 'unit', 'tests/live': 'live', 'tests/integration': 'integration' }
const NOT_RUN = ['tests/quarantine', 'tests/e2e-journeys'] // journeys are run by tests/run-interactions-shared.mjs
const EXTS = ['.test.mjs', '.test.js', '.test.cjs']
// What one file of a suite may take, and what the unit suite may take as a whole. A file over
// its budget is stopped and fails the run. The budgets sit far above what any file needs today:
// a file that reaches one is in the wrong tier, or waits on something real. The suite budget is
// not applied on CI runners, which are slower than the machines the suite is written on.
// TEST_FILE_BUDGET_S and TEST_SUITE_BUDGET_S (seconds) override both.
const FILE_BUDGET_S = { unit: 45, live: 240, integration: 600 }
const SUITE_BUDGET_S = { unit: 300, live: 900, integration: 1200 }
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
const stray = inTests.filter(f => !suiteOf(f) && rel(f).split('/').length > 2)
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

// The unit tier starts no process. A spec that runs the CLI, a script, Electron or git in a child
// process (directly or through the live-test helpers) waits on a real start-up and belongs in
// tests/live; the file is named before anything runs.
const PROCESS_LIB = /\bchild_process\b|\/lib\/(?:runtime|lan-sync-pair)\.mjs/
const unitSpawners = files.filter(f => suiteOf(f) === 'unit' && PROCESS_LIB.test(fs.readFileSync(f, 'utf8')))
if (unitSpawners.length) {
  console.error(`the unit tier starts no process; move these to tests/live (they start child processes):
  ${unitSpawners.map(rel).join('\n  ')}`)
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
const suiteBudgetFor = s => process.env.CI === 'true' ? Infinity : seconds(SUITE_BUDGET_S[s] || 1200, 'TEST_SUITE_BUDGET_S') * 1000
// Each file is one process started by this runner. node:test reports in TAP over stderr; the
// logs a test writes go to stdout, as before, so they never land inside the report. The report
// of a file is complete when its process has exited. A test over the file budget reports its
// own timeout; the runner stops the process a moment later, for a test that blocks.
const nodeArgs = suite => [
  '--test-force-exit', `--test-timeout=${fileBudget[suite]}`,
  '--test-reporter=tap', '--test-reporter-destination=stderr'
]
// Files run longest first. The time each file took is kept in file-times.json, so the heavy
// files start at the front and the run ends on short files, not on one long tail.
const timesFile = path.join(artifacts, 'file-times.json')
let lastTimes = {}
try { lastTimes = JSON.parse(fs.readFileSync(timesFile, 'utf8')) } catch { /* first run: alphabetical */ }
const names = files.map(rel).sort((a, b) => (lastTimes[b] || 0) - (lastTimes[a] || 0) || a.localeCompare(b))
const concurrency = Math.max(1, Number(process.env.TEST_CONCURRENCY) || 8)

const childPids = new Set()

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
    // A test that blocks cannot time itself out, so the runner stops the process tree.
    const stopper = setTimeout(() => {
      stopped = true
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      else { try { process.kill(child.pid, 'SIGKILL') } catch { /* already gone */ } }
    }, fileBudget[suite] + 2000)
    const finish = (code, error) => {
      clearTimeout(stopper)
      unregisterChild(child.pid)
      resolve({ name, suite, ms: Date.now() - started, code, stopped, error, tap, stdout: chunks.join('') })
    }
    child.on('error', e => finish(1, `could not start node: ${e.message}`))
    child.on('close', code => finish(code ?? 1))
  })
}

const started = Date.now()
const queue = names.slice()
const reports = []
console.log(`[run] suite=${suites.join(',') || 'all'} files=${files.length} lanes=${concurrency}`)
await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
  while (queue.length) {
    const r = await runFile(queue.shift())
    reports.push(r)
    const red = r.stopped || r.code !== 0 || parseTap(r.tap).total.failed > 0
    console.log(`[run] ${red ? '✗' : '✓'} ${(r.ms / 1000).toFixed(1)}s ${r.name}`)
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
const tapText = names.map(n => `# file: ${n}\n${(reports.find(r => r.name === n) || {}).tap || ''}`).join('\n')
const tapFile = path.join(artifacts, 'run.tap')
fs.writeFileSync(tapFile, tapText)
const tap = parseTap(tapText)
const rootPosix = toPosix(root) + '/'
const relFrom = f => toPosix(path.resolve(root, f)).replace(rootPosix, '')
const updatedTimes = { ...lastTimes, ...Object.fromEntries(reports.map(r => [r.name, r.ms])) }
fs.writeFileSync(timesFile, JSON.stringify(updatedTimes, null, 1) + '\n')
const slowest = reports.slice().sort((a, b) => b.ms - a.ms).slice(0, 20).map(r => ({ file: r.name, ms: r.ms }))
const overBudget = reports.filter(r => r.ms > fileBudget[r.suite]).map(r => ({ file: r.name, ms: r.ms, budget: fileBudget[r.suite] }))
// A process that was stopped or exited with an error is red even when its report holds no
// failing test: a report cut short by a timeout reads as all green up to the cut.
const endedRed = reports.filter(r => r.stopped || r.code !== 0)
  .map(r => ({ file: r.name, reason: r.stopped ? 'stopped over its budget' : (r.error || `exited with code ${r.code}`) }))
const summary = {
  suites: suites.length ? suites : ['unit', 'live', 'integration'],
  files: files.length,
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
if (coverage) summary.coverage = summarize(mergeLcov(reports.map(r => r.stdout).join(''), root), root)
fs.writeFileSync(path.join(artifacts, 'test-summary.json'), JSON.stringify(summary, null, 2) + '\n')

console.log(`\n[run] suite=${suites.join(',') || 'all'} files=${files.length}  tests=${summary.tests} pass=${summary.pass} fail=${summary.fail} skipped=${summary.skipped} cancelled=${summary.cancelled}  ${(summary.ms / 1000).toFixed(0)}s`)
console.log(`[run] slowest files: ${slowest.slice(0, 10).map(s => `${(s.ms / 1000).toFixed(1)}s ${s.file}`).join(' · ')}`)
if (summary.coverage) {
  const c = summary.coverage
  console.log(`[run] product coverage (lines/branches/functions): ${c.lines.toFixed(1)}% / ${c.branches.toFixed(1)}% / ${c.functions.toFixed(1)}% over ${c.files.length} files`)
}
// Red when a test failed, when a file's process ended red, or when a budget was passed. A
// stopped file has no complete report, so its tests are not in the counts: it is named on its own.
const budget = suites.length === 1 ? suiteBudgetFor(suites[0]) : Infinity
const suiteOver = suites.length === 1 && summary.ms > budget
  ? `the ${suites[0]} suite took ${(summary.ms / 1000).toFixed(0)}s, over its budget of ${budget / 1000}s` : ''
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
