/**
 * Regression suite for the flag-truthiness / clear-semantics / dry-run-parity family:
 *   1. repeat rule boolean flags use truthiness (bare/true enable, explicit false disables) —
 *      the old `!= null` check enabled skipWeekends for `--skip-weekends=false`
 *   2. MCP update_task date:'' routes through lib.clearTodoDate (full clear: reminder, offsets,
 *      extras, chips) instead of the partial todoTime-only clear (parseDate('') = 0)
 *   3. deps rm --dry-run mirrors the real run's NOT_A_PREDECESSOR guard (dry used to preview
 *      success for a rm the real run throws on)
 *   4. viewAdd rejects bare --priority / --category (parsed true) instead of silently dropping
 *      the condition
 *   5. settingsSet rejects the '' clear value for non-string keys (Number('') = 0 slipped the
 *      range gate and silently stored 0)
 *   6. check-i18n --all walk skips entries that vanish between readdir and stat (TOCTOU),
 *      simulated with a dangling junction — the old bare statSync crashed the gate
 *
 * Run: node --test tests/unit/cli/cli-flag-truthiness-clear-and-dry-regressions.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(ROOT, 'cli', 'pickdone.js')
const require_ = createRequire(import.meta.url)

// In-process lib/db share ONE isolated tmp DB (pinned at module top, before the first require —
// db.js caches its directory at init, so per-test env swaps would silently hit the real DB).
process.env.TODO_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-flag-regressions-'))
const db = require_(path.join(ROOT, 'src/main/db.js'))
db.init(process.env.TODO_DB_DIR)
const lib = require_(path.join(ROOT, 'cli', 'lib.js'))

function cleanup (dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
}
const MODULE_DB_DIR = process.env.TODO_DB_DIR

// ---- Fix 1: repeat boolean-flag truthiness ----
test('buildRepeatRule: explicit false for --skip-weekends / --skip-holidays must NOT enable the flags', () => {
  const off = lib.buildRepeatRule({ type: 'daily', 'skip-weekends': false, 'skip-holidays': false })
  assert.ok(!off.skipWeekends, '--skip-weekends=false (eq form parses to false) must not enable skipWeekends')
  assert.ok(!off.skipStatutoryHolidays, '--skip-holidays=false must not enable skipStatutoryHolidays')
  const on = lib.buildRepeatRule({ type: 'daily', 'skip-weekends': true, 'skip-holidays': true })
  assert.equal(on.skipWeekends, true, 'bare/--skip-weekends=true enables the flag')
  assert.equal(on.skipStatutoryHolidays, true)
})

// ---- Fix 2: MCP update_task date:'' = full clear (CLI-twin semantics) ----
function rpcSession (args, env, requests) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'mcp', ...args], {
      env: { ...process.env, TODO_DB_DIR: env.TODO_DB_DIR, MCP_ALLOW_WRITES: '1' }, stdio: ['pipe', 'pipe', 'pipe']
    })
    let out = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error('MCP session timed out; got: ' + out)) }, 60000)
    child.stdout.on('data', d => {
      out += d.toString()
      const lines = out.trim().split('\n')
      if (lines.length >= requests.length) {
        clearTimeout(timer)
        child.kill()
        resolve(lines.slice(0, requests.length).map(l => JSON.parse(l)))
      }
    })
    child.stderr.on('data', () => {})
    child.on('exit', () => { clearTimeout(timer) })
    for (const r of requests) child.stdin.write(JSON.stringify(r) + '\n')
    child.stdin.end()
  })
}

test('update_task with date:"" clears reminder/offsets/extras and drops chips (clearTodoDate path)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-empty-date-clear-'))
  try {
    const childEnv = { TODO_DB_DIR: dir }
    const prep = (args) => execFileSync(process.execPath, [CLI, ...args],
      { env: { ...process.env, TODO_DB_DIR: dir }, encoding: 'utf8', timeout: 60000 })
    prep(['add', 'empty date clear', '--date', '2026-12-01', '--json'])

    // Seed reminder (with offsets/extras) + a schedule chip through the child CLI's own lib.
    const seed = spawn(process.execPath, ['-e', `
      process.env.TODO_DB_DIR = ${JSON.stringify(dir)}
      const db = require(${JSON.stringify(path.join(ROOT, 'src/main/db.js'))}); db.init(process.env.TODO_DB_DIR)
      const lib = require(${JSON.stringify(path.join(ROOT, 'cli/lib.js'))})
      const dayjs = require(${JSON.stringify(path.join(ROOT, 'node_modules/dayjs'))})
      const t = lib.resolveTask('empty date clear', lib.liveTasks())
      lib.patchTodo(t.taskId, { reminderTime: +dayjs('2026-12-01T09:00:00'), reminderOffsets: [30], reminderExtra: [60] })
      db.call('planAddMany', [{ taskId: t.taskId, day: '2026-12-01', mm: '10:30' }])
      console.log('seeded', t.taskId)
    `], { env: { ...process.env, TODO_DB_DIR: dir }, stdio: ['ignore', 'pipe', 'inherit'] })
    let seeded = ''
    seed.stdout.on('data', d => { seeded += d })
    await new Promise((resolve, reject) => { seed.on('exit', c => c === 0 ? resolve() : reject(new Error('seed failed: ' + seeded))); setTimeout(() => reject(new Error('seed timeout')), 30000) })

    const [, res] = await rpcSession(['--allow-writes'], childEnv, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'pickdone_update_task', arguments: { taskId: 'empty date clear', date: '' } } }
    ])
    assert.ok(!res.result.isError, 'update succeeds over MCP: ' + (res.result.content || [{}])[0].text)

    await new Promise(r => setTimeout(r, 500))
    // Read back with a fresh process on the same isolated dir.
    const check = execFileSync(process.execPath, ['-e', `
      process.env.TODO_DB_DIR = ${JSON.stringify(dir)}
      const db = require(${JSON.stringify(path.join(ROOT, 'src/main/db.js'))}); db.init(process.env.TODO_DB_DIR)
      const lib = require(${JSON.stringify(path.join(ROOT, 'cli/lib.js'))})
      const t = lib.resolveTask('empty date clear', lib.liveTasks())
      const chips = db.call('planAll').filter(c => c.taskId === t.taskId)
      const snap = db.call('getMeta', 'planChipsSnapshot:' + t.taskId)
      console.log(JSON.stringify({ todoTime: t.todoTime, reminderTime: t.reminderTime, offsets: t.reminderOffsets || [], extras: t.reminderExtra || [], chips: chips.length, hasSnapshot: !!snap }))
    `], { env: { ...process.env, TODO_DB_DIR: dir }, encoding: 'utf8', timeout: 60000 })
    const after = JSON.parse(check.trim().split('\n').pop())
    assert.equal(after.todoTime, 0, 'date cleared')
    assert.equal(after.reminderTime, 0, 'main reminder dropped with the date (old code: reminder stranded on 12-01)')
    assert.deepEqual(after.offsets, [], 'offsets die with the main reminder')
    assert.deepEqual(after.extras, [], 'extras die with the main reminder')
    assert.equal(after.chips, 0, 'schedule chips cleared with the date')
    assert.ok(after.hasSnapshot, 'chip snapshot preserved in meta so a later restore can backfill')
  } finally {
    cleanup(dir)
  }
})

// ---- Fix 3: deps rm --dry-run mirrors NOT_A_PREDECESSOR ----
test('deps rm --dry-run on a non-predecessor fails like the real run (dry/real parity)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deps-dry-notpred-'))
  try {
    const run = (args, opts = {}) => {
      try {
        return { code: 0, out: execFileSync(process.execPath, [CLI, ...args],
          { env: { ...process.env, TODO_DB_DIR: dir }, encoding: 'utf8', timeout: 60000 }) }
      } catch (e) {
        if (opts.expectFail) return { code: e.status, out: (e.stdout || '') + (e.stderr || '') }
        throw e
      }
    }
    run(['add', 'dep target a', '--json'])
    run(['add', 'dep stranger b', '--json'])
    const { code, out } = run(['deps', 'dep target a', 'rm', 'dep stranger b', '--dry-run', '--json'], { expectFail: true })
    assert.notEqual(code, 0, 'dry run must fail, not preview success (old code: exit 0)')
    assert.match(out, /NOT_A_PREDECESSOR/, 'same error code the real run throws')

    run(['deps', 'dep target a', 'add', 'dep stranger b', '--json'])
    const dry = run(['deps', 'dep target a', 'rm', 'dep stranger b', '--dry-run', '--json'])
    assert.ok(dry.out.includes('dryRun'), 'valid rm still previews as a dry run')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ---- Fix 4: viewAdd bare --priority / --category ----
test('viewAdd rejects bare --priority / --category (parsed true) with USAGE', () => {
  assert.throws(() => lib.viewAdd('bareprio', { priority: true }), e => e.code === 'USAGE' && /--priority/.test(e.message),
    'bare --priority must throw USAGE instead of silently creating a view without the condition')
  assert.throws(() => lib.viewAdd('barecat', { category: true }), e => e.code === 'USAGE' && /--category/.test(e.message),
    'bare --category must throw USAGE')
  // Valid values still work and land in the saved conds.
  const v = lib.viewAdd('validprio-regression', { priority: '2' })
  assert.equal(v.conds.priority, 2, 'a real priority value is stored')
  lib.viewRm('validprio-regression')
})

// ---- Fix 5: settingsSet rejects clear for non-string keys ----
test('settings set <number-key> clear is a USAGE error, string clear still works', () => {
  assert.throws(() => lib.settingsSet('tomatoTime', ''), e => e.code === 'USAGE',
    'number key + clear (\'\') must be USAGE — old code stored Number(\'\') = 0')
  assert.equal(lib.settingsSet('tomatoTime', '45').value, 45, 'numeric set still works after the guard')
  lib.settingsSet('tomatoTime', '25') // restore default
  assert.equal(lib.settingsSet('weatherCity', '').value, '', 'string-type keys keep the legal \'\' clear value')
})

// ---- Fix 6: check-i18n walk survives readdir/stat TOCTOU (dangling junction) ----
test('check-i18n --all skips an entry that vanishes between readdir and stat', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-toctou-'))
  try {
    fs.mkdirSync(path.join(d, 'renderer', 'js'), { recursive: true })
    fs.mkdirSync(path.join(d, 'shared'), { recursive: true })
    fs.writeFileSync(path.join(d, 'renderer', 'js', 'a.js'), 'const x = 1\n')
    fs.writeFileSync(path.join(d, 'shared', 'b.mjs'), 'const y = 2\n')
    // Dangling junction: readdir lists it, statSync throws ENOENT — the exact TOCTOU window.
    fs.symlinkSync(path.join(d, 'gone-target'), path.join(d, 'renderer', 'js', 'dead'), 'junction')
    const out = execFileSync(process.execPath, [path.join(ROOT, 'cli', 'check-i18n.js'), '--all'],
      { env: { ...process.env, GATE_ROOT: d, TODO_DB_DIR: MODULE_DB_DIR }, encoding: 'utf8', timeout: 60000 })
    assert.match(out, /通过|pass|2 个文件|2 files/i, 'gate exits green over the fixture (old code: statSync ENOENT crash)')
  } finally {
    try { fs.rmSync(d, { recursive: true, force: true }) } catch {}
  }
})
