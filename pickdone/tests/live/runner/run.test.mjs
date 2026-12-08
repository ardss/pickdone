/**
 * What the test runner promises, checked against a small fixture tree in a temp folder.
 * The runner under test is the real tests/run.mjs, started with --root pointing at the fixture.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RUNNER = fileURLToPath(new URL('../../run.mjs', import.meta.url))
const results = []
function fixture (files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-fixture-'))
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(root, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, body)
  }
  results.push(root)
  return root
}
test.after(() => { for (const r of results) fs.rmSync(r, { recursive: true, force: true }) })

const PASS = `import test from 'node:test'; import assert from 'node:assert/strict'
test('passes', () => { assert.equal(1 + 1, 2) })\n`
const FAIL = `import test from 'node:test'; import assert from 'node:assert/strict'
test('fails', () => { assert.equal(1, 2) })\n`

function run (root, ...args) {
  const r = spawnSync(process.execPath, [RUNNER, `--root=${root}`, ...args], { encoding: 'utf8' })
  const summaryFile = path.join(root, 'tests', '.artifacts', 'test-summary.json')
  const summary = fs.existsSync(summaryFile) ? JSON.parse(fs.readFileSync(summaryFile, 'utf8')) : null
  return { code: r.status, out: r.stdout + r.stderr, summary }
}

test('a green run exits 0 and reports the files it ran', () => {
  const root = fixture({ 'tests/unit/a.test.mjs': PASS, 'tests/unit/deep/b.test.mjs': PASS })
  const r = run(root, '--suite=unit')
  assert.equal(r.code, 0)
  assert.equal(r.summary.files, 2)
  assert.equal(r.summary.fail, 0)
  assert.match(r.out, /all files passed/)
})

test('a failing test is a red run: nothing retries it away and the file is named', () => {
  const root = fixture({ 'tests/unit/a.test.mjs': PASS, 'tests/unit/b.test.mjs': FAIL })
  const r = run(root, '--suite=unit')
  assert.equal(r.code, 1)
  assert.equal(r.summary.fail, 1)
  assert.equal(r.summary.pass, 1)
  assert.deepEqual(r.summary.failedFiles, ['tests/unit/b.test.mjs'])
})

test('the data-directory variables reach a test exactly as the caller set them', () => {
  const probe = `import test from 'node:test'; import assert from 'node:assert/strict'
test('env', () => {
  assert.equal(process.env.TODO_DB_DIR, undefined)
  assert.equal(process.env.TODO_USER_DATA_DIR, 'sentinel-dir')
})
`
  const root = fixture({ 'tests/unit/a.test.mjs': probe })
  const env = { ...process.env, TODO_USER_DATA_DIR: 'sentinel-dir' }
  delete env.TODO_DB_DIR
  const r = spawnSync(process.execPath, [RUNNER, `--root=${root}`, '--suite=unit'], { encoding: 'utf8', env })
  assert.equal(r.status, 0, r.stdout + r.stderr)
})

test('the quarantine folder, fixtures and dot folders are not run', () => {
  const root = fixture({
    'tests/unit/a.test.mjs': PASS,
    'tests/quarantine/b.test.mjs': FAIL,
    'tests/unit/.hidden/c.test.mjs': FAIL,
    'tests/unit/x/fixtures/data.json': '{}'
  })
  const r = run(root, '--suite=unit')
  assert.equal(r.code, 0)
  assert.equal(r.summary.files, 1)
})

test('a test file stored under a fixtures folder is an error, not a silent skip', () => {
  const root = fixture({ 'tests/unit/a.test.mjs': PASS, 'tests/unit/x/fixtures/lost.test.mjs': PASS })
  const r = run(root, '--suite=unit')
  assert.equal(r.code, 1)
  assert.match(r.out, /fixtures/)
})

test('a test file outside the suite folders is an error (including tests/ root)', () => {
  const nested = fixture({ 'tests/somewhere/a.test.mjs': PASS })
  const r1 = run(nested)
  assert.equal(r1.code, 1)
  assert.match(r1.out, /outside the suite folders/)

  const atRoot = fixture({ 'tests/stray.test.mjs': PASS })
  const r2 = run(atRoot)
  assert.equal(r2.code, 1)
  assert.match(r2.out, /outside the suite folders/)
  assert.match(r2.out, /tests\/stray\.test\.mjs/)
})

test('suites are selected by folder', () => {
  const root = fixture({ 'tests/unit/a.test.mjs': PASS, 'tests/live/b.test.mjs': FAIL, 'tests/integration/c.test.mjs': FAIL, 'test/d.test.mjs': PASS })
  const unit = run(root, '--suite=unit')
  assert.equal(unit.code, 0)
  assert.equal(unit.summary.files, 2)
  assert.deepEqual(unit.summary.suites, ['unit'])
  assert.equal(run(root, '--suite=live').summary.files, 1)
  assert.equal(run(root).summary.files, 4)
  assert.equal(run(root, '--suite=nope').code, 1)
})

test('a folder prefix narrows the run and an empty match is an error', () => {
  const root = fixture({ 'tests/unit/cli/a.test.mjs': PASS, 'tests/unit/main/b.test.mjs': FAIL })
  const r = run(root, '--suite=unit', '--dirs=tests/unit/cli')
  assert.equal(r.code, 0)
  assert.equal(r.summary.files, 1)
  assert.equal(run(root, '--suite=unit', '--dirs=tests/unit/nothing').code, 1)
})

test('coverage is measured for product code only and written to the summary', () => {
  const spec = `import test from 'node:test'; import { twice } from '../../src/math.js'
test('twice', () => { if (twice(2) !== 4) throw new Error('bad') })
test('fresh copy', async () => { const m = await import('../../src/math.js?again'); if (m.twice(3) !== 6) throw new Error('bad') })
test('untouched', () => {})
`
  const root = fixture({
    'tests/unit/a.test.mjs': spec,
    'src/math.js': 'export function twice (n) { return n * 2 }\nexport function never () { return 1 }\n'
  })
  const r = run(root, '--suite=unit', '--coverage')
  assert.equal(r.code, 0, r.out)
  const math = r.summary.coverage.files.find(f => f.path === 'src/math.js')
  assert.ok(math, 'the product file is in the coverage report: ' + JSON.stringify(r.summary.coverage))
  assert.equal(r.summary.coverage.files.filter(f => f.path === 'src/math.js').length, 1)
  assert.equal(math.functions, 50)
  assert.ok(math.lines >= 50)
})

test('a unit file that starts a process is refused before anything runs', () => {
  const spawner = `import test from 'node:test'; import { execFileSync } from 'node:child_process'
test('spawns', () => { execFileSync(process.execPath, ['-v']) })
`
  const viaHelper = `import test from 'node:test'; import { spawnApp } from '../lib/runtime.mjs'
test('spawns', () => { void spawnApp })
`
  const root = fixture({ 'tests/unit/a.test.mjs': PASS, 'tests/unit/b.test.mjs': spawner, 'tests/unit/c.test.mjs': viaHelper })
  const r = run(root, '--suite=unit')
  assert.equal(r.code, 1)
  assert.match(r.out, /starts no process/)
  assert.match(r.out, /tests\/unit\/b\.test\.mjs/)
  assert.match(r.out, /tests\/unit\/c\.test\.mjs/)
  assert.equal(r.summary, null)
})

test('a file over its time budget is stopped and fails the run', () => {
  const blocks = `import test from 'node:test'
test('blocks', () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000) })
`
  const root = fixture({ 'tests/unit/a.test.mjs': PASS, 'tests/unit/b.test.mjs': blocks })
  const env = { ...process.env, TEST_FILE_BUDGET_S: '2' }
  const r = spawnSync(process.execPath, [RUNNER, `--root=${root}`, '--suite=unit'], { encoding: 'utf8', env })
  assert.equal(r.status, 1)
  assert.match(r.stdout + r.stderr, /over the file budget/)
  const summary = JSON.parse(fs.readFileSync(path.join(root, 'tests', '.artifacts', 'test-summary.json'), 'utf8'))
  assert.deepEqual(summary.overBudget.map(o => o.file), ['tests/unit/b.test.mjs'])
})

test('the unit suite has a budget of its own', () => {
  const root = fixture({ 'tests/unit/a.test.mjs': PASS })
  const env = { ...process.env, TEST_SUITE_BUDGET_S: '0.001' }
  const r = spawnSync(process.execPath, [RUNNER, `--root=${root}`, '--suite=unit'], { encoding: 'utf8', env })
  assert.equal(r.status, 1)
  assert.match(r.stdout + r.stderr, /suite took .*s, over its budget/)
})

test('a unit file that binds sockets or starts worker threads is refused before anything runs', () => {
  const tcp = `import test from 'node:test'; import net from 'node:net'
test('tcp', () => { void net })
`
  const worker = `import test from 'node:test'; import { Worker } from 'node:worker_threads'
test('worker', () => { void Worker })
`
  const root = fixture({ 'tests/unit/a.test.mjs': PASS, 'tests/unit/net.test.mjs': tcp, 'tests/unit/worker.test.mjs': worker })
  const r = run(root, '--suite=unit')
  assert.equal(r.code, 1)
  assert.match(r.out, /tests\/unit\/net\.test\.mjs.*sockets/)
  assert.match(r.out, /tests\/unit\/worker\.test\.mjs.*worker threads/)
  assert.equal(r.summary, null)
})

test('pure unit files batch into shared processes with full coverage and exact failure attribution', () => {
  const specA = `import test from 'node:test'; import assert from 'node:assert/strict'; import { twice } from '../../src/math.js'
test('twice', () => { assert.equal(twice(2), 4) })
`
  const specB = `import test from 'node:test'; import assert from 'node:assert/strict'; import { thrice } from '../../src/math.js'
test('thrice', () => { assert.equal(thrice(2), 6) })
`
  const root = fixture({
    'tests/unit/a.test.mjs': specA,
    'tests/unit/b.test.mjs': specB,
    'tests/unit/c.test.mjs': PASS,
    'src/math.js': 'export function twice (n) { return n * 2 }\nexport function thrice (n) { return n * 3 }\n'
  })
  const r = run(root, '--suite=unit', '--coverage')
  assert.equal(r.code, 0, r.out)
  assert.equal(r.summary.files, 3)
  assert.equal(r.summary.pass, 3)
  assert.equal(r.summary.batches.pure, 3)
  const math = r.summary.coverage.files.find(f => f.path === 'src/math.js')
  assert.ok(math, 'batched coverage includes product file')
  assert.equal(math.functions, 100)
})

test('the suite budget is enforced under CI=true as well (no silent bypass)', () => {
  const root = fixture({ 'tests/unit/a.test.mjs': PASS })
  const env = { ...process.env, CI: 'true', TEST_SUITE_BUDGET_S: '0.001' }
  const r = spawnSync(process.execPath, [RUNNER, `--root=${root}`, '--suite=unit'], { encoding: 'utf8', env })
  assert.equal(r.status, 1)
  assert.match(r.stdout + r.stderr, /suite took .*s, over its budget/)
})

test('Electron-booting live files are serialized by default without blocking normal live files', () => {
  const makeElectronSpec = (name, logPath) => `import test from 'node:test'; import fs from 'node:fs'
void '../lib/runtime.mjs'
test('${name}', async () => {
  fs.appendFileSync(${JSON.stringify(logPath)}, '${name}:start\\n')
  await new Promise(r => setTimeout(r, 250))
  fs.appendFileSync(${JSON.stringify(logPath)}, '${name}:end\\n')
})
`
  const root = fixture({ 'tests/live/normal.test.mjs': PASS })
  const logPath = path.join(root, 'electron-order.log')
  fs.writeFileSync(path.join(root, 'tests/live/e1.test.mjs'), makeElectronSpec('e1', logPath))
  fs.writeFileSync(path.join(root, 'tests/live/e2.test.mjs'), makeElectronSpec('e2', logPath))
  const r = run(root, '--suite=live')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /\(electron=2, cap=1\)/)
  const events = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/)
  assert.equal(events.length, 4)
  // First Electron file must finish (:end) before the second starts (:start).
  assert.ok(events[0].endsWith(':start') && events[1].endsWith(':end') && events[0].split(':')[0] === events[1].split(':')[0],
    'Electron files overlapped: ' + JSON.stringify(events))
})

test('unit files using createRequire, singleton hooks, or fs patches are always isolated (never batched)', () => {
  const root = fixture({
    'tests/unit/cjs1.test.mjs': "import test from 'node:test'; import { createRequire } from 'node:module'; void createRequire; test('ok', () => {})",
    'tests/unit/cjs2.test.mjs': "import test from 'node:test'; const o = { __setDir () {} }; test('ok', () => { o.__setDir('x') })",
    'tests/unit/fsmut.test.mjs': "import test from 'node:test'; import fs from 'node:fs'; test('ok', () => { const prev = fs.readFileSync; fs.readFileSync = prev })",
    'tests/unit/pure1.test.mjs': PASS,
    'tests/unit/pure2.test.mjs': PASS
  })
  const r = run(root, '--suite=unit')
  assert.equal(r.code, 0, r.out)
  assert.equal(r.summary.batches.pure, 2)
  assert.equal(r.summary.batches.isolated, 3)
})

test('cleanup of leftover processes succeeds when there is nothing to stop', () => {
  const r = spawnSync(process.execPath, [RUNNER, '--cleanup'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
})
