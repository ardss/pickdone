/**
 * Test runner. One entry for every node:test file of the app.
 *
 * What it guarantees:
 *   - it finds every *.test.{mjs,js,cjs} under tests/unit, tests/live, tests/integration and test/
 *   - every test runs exactly once; a failure is reported, never retried away
 *   - a run that is killed leaves nothing behind: `--cleanup` stops its child processes
 *   - it writes tests/.artifacts/test-summary.json (counts, failing tests and files, coverage
 *     when asked) and keeps the raw TAP next to it in run.tap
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
import { spawn } from 'node:child_process'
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
const args = process.argv.slice(2)
const arg = name => (args.find(a => a.startsWith(`--${name}=`)) || '').slice(name.length + 3)
const has = name => args.includes(`--${name}`)
const toPosix = p => p.split(path.sep).join('/')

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
const suiteOf = f => {
  const parts = rel(f).split('/')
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

const tapFile = path.join(artifacts, 'run.tap')
// node runs the files in child processes. The human report goes to the console, the TAP
// report to disk and, when asked, the lcov records to a pipe: a file destination is not
// guaranteed to be complete when the process has exited.
// Eight files run at a time: the specs that boot a real relay server or spawn CLI children now
// live in the live suite, so what is left here is db work and pure node. DB-heavy files open an
// encrypted database whose key derivation saturates a core — four lanes underuse the machine,
// and the default the runner shipped with (full parallelism) starved IO until specs hit the
// timeout. Eight is the measured middle; override with TEST_CONCURRENCY.
const coverage = has('coverage')
const nodeArgs = [
  '--test', '--test-force-exit', '--test-timeout=480000', `--test-concurrency=${process.env.TEST_CONCURRENCY || 8}`,
  '--test-reporter=spec', '--test-reporter-destination=stderr',
  '--test-reporter=tap', `--test-reporter-destination=${tapFile}`
]
if (coverage) {
  nodeArgs.push('--experimental-test-coverage', '--test-coverage-exclude=**/node_modules/**',
    '--test-reporter=lcov', '--test-reporter-destination=stdout')
}
// The files go to node as glob patterns: the list is longer than a Windows command line allows.
// A folder is given as one pattern when everything in it is selected, otherwise it is split.
function patternsFor (prefix, selected, all) {
  const inside = all.filter(f => f.startsWith(prefix + '/'))
  const chosen = selected.filter(f => f.startsWith(prefix + '/'))
  if (!chosen.length) return []
  if (chosen.length === inside.length || chosen.length <= 2) {
    return chosen.length === inside.length ? [`${prefix}/**/*.test.{mjs,js,cjs}`] : chosen
  }
  const out = []
  const seen = new Set()
  for (const f of inside) {
    const rest = f.slice(prefix.length + 1)
    const cut = rest.indexOf('/')
    const part = cut < 0 ? f : prefix + '/' + rest.slice(0, cut)
    if (seen.has(part)) continue
    seen.add(part)
    out.push(...(cut < 0 || chosen.includes(f) ? (chosen.includes(f) ? [f] : []) : patternsFor(part, selected, all)))
  }
  return out
}
// A root is a suite folder; the folder selection above is replayed as patterns.
const folderOf = f => f.split('/').slice(0, f.startsWith('tests/') ? 2 : 1).join('/')
if (suites.length || dirs.length) {
  const selected = files.map(rel)
  const every = inTests.filter(suiteOf).concat(discover(path.join(root, 'test'))).map(rel)
  const patterns = []
  for (const root_ of new Set(selected.map(folderOf))) patterns.push(...patternsFor(root_, selected, every))
  nodeArgs.push(...patterns)
} else {
  nodeArgs.push(...Object.keys(SUITES).map(d => `${d}/**/*.test.{mjs,js,cjs}`))
}

const started = Date.now()
const label = `suite=${suites.join(',') || 'all'} files=${files.length}`
console.log(`[run] ${label}`)
const child = spawn(process.execPath, nodeArgs, { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] })
registerChild(child.pid, { match: ['--test-force-exit'], purpose: 'test pool' })
const out = []
if (coverage) child.stdout.on('data', c => out.push(c))
else child.stdout.pipe(process.stdout)
const exitCode = await new Promise(resolve => {
  child.on('error', e => { console.error(`[run] could not start node: ${e.message}`); resolve(1) })
  child.on('exit', code => resolve(code ?? 1))
})
unregisterChild(child.pid)

if (!fs.existsSync(tapFile)) {
  console.error('[run] the test process ended without writing its results')
  process.exit(1)
}
const tap = parseTap(fs.readFileSync(tapFile, 'utf8'))
const rootPosix = toPosix(root) + '/'
const relFrom = f => toPosix(path.resolve(root, f)).replace(rootPosix, '')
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
  ms: Date.now() - started
}
if (coverage) summary.coverage = summarize(mergeLcov(Buffer.concat(out).toString('utf8'), root), root)
fs.writeFileSync(path.join(artifacts, 'test-summary.json'), JSON.stringify(summary, null, 2) + '\n')
fs.rmSync(scratch, { recursive: true, force: true })

console.log(`\n[run] ${label}  tests=${summary.tests} pass=${summary.pass} fail=${summary.fail} skipped=${summary.skipped} cancelled=${summary.cancelled}  ${(summary.ms / 1000).toFixed(0)}s`)
if (summary.coverage) {
  const c = summary.coverage
  console.log(`[run] product coverage (lines/branches/functions): ${c.lines.toFixed(1)}% / ${c.branches.toFixed(1)}% / ${c.functions.toFixed(1)}% over ${c.files.length} files`)
}
const red = exitCode !== 0 || summary.fail > 0 || summary.cancelled > 0
console.log(red ? `[run] ✗ ${summary.fail} failing in ${summary.failedFiles.length} file(s)` : '[run] ✓ all files passed')
process.exit(red ? 1 : 0)
