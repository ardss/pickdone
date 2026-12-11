/** win-bind persistence store (src/main/win-bind/store.js).
 *  Workspace semantics: userData/task-window-bindings.json,
 *  {version:2,bindings:[{id,taskId,ref}]} (v1 files still load), durable atomic write,
 *  corrupt-file .bad quarantine, 12 entries per task / 500 rows, test-only dir relocation.
 *  Run: node --test tests/integration/main/win-bind/store.test.mjs */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const createWinBindStore = require('../../../../src/main/win-bind/store.js')

function tmpDir () { return fs.mkdtempSync(path.join(os.tmpdir(), 'winbind-store-')) }
const REF = i => ({ processName: 'notepad', execPath: 'C:\\w\\notepad.exe', title: 't' + i, pidHint: 1000 + i, hwnd: 2000 + i, boundAt: 1234567890 + i })

test('empty dir: list [] and get null; lazily creates nothing until first put', () => {
  const dir = tmpDir()
  const s = createWinBindStore({ log: { warn: () => {} } })
  s.__setDirForTests(dir)
  assert.deepEqual(s.list(), [])
  assert.equal(s.get('nope'), null)
  assert.equal(fs.existsSync(path.join(dir, 'task-window-bindings.json')), false)
})

// 2026-12-06: window binding became a per-task workspace — the file is
// { version: 2, bindings: [{ id, taskId, ref }] } (one row per bound window/page, ids minted),
// put resolves { ok, entry|reason } instead of a boolean, and version-1 files still load.
test('put/get/list round-trip and on-disk shape {version:2,bindings:[{id,taskId,ref}]}', () => {
  const dir = tmpDir()
  const s = createWinBindStore({ log: { warn: () => {} } })
  s.__setDirForTests(dir)
  const put = s.put({ taskId: 'task-1', ref: REF(1) })
  assert.deepEqual(put, { ok: true, entry: { id: put.entry.id, taskId: 'task-1', ref: REF(1) } })
  assert.ok(typeof put.entry.id === 'string' && put.entry.id, 'an id is minted for the entry')
  assert.deepEqual(s.get('task-1'), { id: put.entry.id, taskId: 'task-1', ref: REF(1) })
  assert.deepEqual(s.list(), [{ id: put.entry.id, taskId: 'task-1', ref: REF(1) }])
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'task-window-bindings.json'), 'utf8'))
  assert.deepEqual(raw, { version: 2, bindings: [{ id: put.entry.id, taskId: 'task-1', ref: REF(1) }] })
  // a version-1 file ({version:1, rows without id}) still loads — each row gets an id on the way in
  const dir1 = tmpDir()
  fs.writeFileSync(path.join(dir1, 'task-window-bindings.json'), JSON.stringify({ version: 1, bindings: [{ taskId: 'legacy', ref: REF(7) }] }), 'utf8')
  const s1 = createWinBindStore({ log: { warn: () => {} } })
  s1.__setDirForTests(dir1)
  const legacy = s1.get('legacy')
  assert.ok(legacy && typeof legacy.id === 'string' && legacy.id, 'v1 row loaded with a minted id')
  assert.deepEqual(legacy.ref, REF(7))
  assert.deepEqual(s1.list(), [{ id: legacy.id, taskId: 'legacy', ref: REF(7) }])
})

test('re-open store on the same file sees persisted bindings (true durability)', () => {
  const dir = tmpDir()
  const a = createWinBindStore({ log: { warn: () => {} } })
  a.__setDirForTests(dir)
  const put = a.put({ taskId: 't1', ref: REF(1) })
  const b = createWinBindStore({ log: { warn: () => {} } })
  b.__setDirForTests(dir)
  assert.deepEqual(b.list(), [{ id: put.entry.id, taskId: 't1', ref: REF(1) }])
  assert.deepEqual(b.get('t1'), { id: put.entry.id, taskId: 't1', ref: REF(1) })
})

test('re-put: a second plain window of the same task is a second entry; the SAME window (hwnd+pid) replaces the first and keeps its id', () => {
  // 2026-12-06: window binding became a per-task workspace — a task may hold several windows;
  // dropping the same plain window on a task twice does not make two entries (window dedupe).
  const dir = tmpDir()
  const s = createWinBindStore({ log: { warn: () => {} } })
  s.__setDirForTests(dir)
  const first = s.put({ taskId: 't1', ref: REF(1) })
  assert.equal(first.ok, true)
  const second = s.put({ taskId: 't1', ref: REF(2) })
  assert.equal(second.ok, true)
  assert.notEqual(second.entry.id, first.entry.id, 'a different window is a NEW entry')
  assert.equal(s.forTask('t1').length, 2)
  // the SAME window again (same hwnd+pid): replaces the first entry, keeps its id and its place
  const again = s.put({ taskId: 't1', ref: { ...REF(3), hwnd: REF(1).hwnd, pidHint: REF(1).pidHint } })
  assert.equal(again.ok, true)
  assert.equal(again.entry.id, first.entry.id)
  assert.equal(again.entry.ref.title, 't3')
  assert.equal(s.forTask('t1').length, 2, 'no count growth on the same-window put')
  assert.deepEqual(s.get('t1'), again.entry, 'the replaced entry stays the task\'s first')
  // dedupeWindow:false (the browser-path flag): the same window would be a NEW entry instead
  const browser = s.put({ taskId: 't1', ref: { ...REF(4), hwnd: REF(1).hwnd, pidHint: REF(1).pidHint }, dedupeWindow: false })
  assert.equal(browser.ok, true)
  assert.notEqual(browser.entry.id, first.entry.id)
  assert.equal(s.forTask('t1').length, 3)
})

test('caps: 12 entries per task (TASK_FULL), 500 rows in all (STORE_FULL); updating an existing entry is never capped', () => {
  const dir = tmpDir()
  // This test pins the CAPS, not durability (the round-trip / re-open tests above own that).
  // 500 puts through the real fsync cost seconds of flush on their own and overrun the 30s
  // budget under a full parallel run; the flush is the only step dropped — tmp, rename and
  // every read stay real, and the cap logic never sees the difference.
  const s = createWinBindStore({ log: { warn: () => {} }, fsMod: { ...fs, fsyncSync () {} } })
  s.__setDirForTests(dir)
  const first = s.put({ taskId: 't0', ref: REF(0) })
  assert.equal(first.ok, true)
  for (let i = 1; i < 12; i++) assert.equal(s.put({ taskId: 't0', ref: REF(100 + i) }).ok, true, 'up to 12 entries per task ok')
  assert.deepEqual(s.put({ taskId: 't0', ref: REF(200) }), { ok: false, reason: 'TASK_FULL' })
  assert.equal(s.forTask('t0').length, 12)
  // updating an existing entry of the already-full task is never capped
  const upd = s.put({ id: first.entry.id, taskId: 't0', ref: REF(300) })
  assert.equal(upd.ok, true)
  assert.equal(upd.entry.id, first.entry.id)
  assert.equal(s.forTask('t0').length, 12)
  // store cap: fill to 500 rows (t0 already holds 12), the 501st row is STORE_FULL
  let n = 12
  for (let i = 1; n < 500; i++, n++) assert.equal(s.put({ taskId: 'x' + i, ref: REF(400 + i) }).ok, true)
  assert.deepEqual(s.put({ taskId: 'overflow', ref: REF(999) }), { ok: false, reason: 'STORE_FULL' })
  assert.equal(s.list().length, 500)
})

test('corrupt file: quarantined to .bad, list falls back to [] without overwriting the original', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'task-window-bindings.json')
  fs.writeFileSync(file, '{ this is not json', 'utf8')
  const s = createWinBindStore({ log: { warn: () => {} } })
  s.__setDirForTests(dir)
  assert.deepEqual(s.list(), [])
  assert.equal(fs.existsSync(file), false)
  assert.equal(fs.existsSync(file + '.bad'), true)
  assert.equal(fs.readFileSync(file + '.bad', 'utf8'), '{ this is not json')
})

test('remove: existing → true and persisted; missing → false (idempotent, no throw)', () => {
  const dir = tmpDir()
  const s = createWinBindStore({ log: { warn: () => {} } })
  s.__setDirForTests(dir)
  s.put({ taskId: 't1', ref: REF(1) })
  assert.equal(s.remove('t1'), true)
  assert.deepEqual(s.list(), [])
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'task-window-bindings.json'), 'utf8'))
  assert.deepEqual(raw.bindings, [])
  assert.equal(s.remove('t1'), false)
  assert.equal(s.remove('never-existed'), false)
})

test('write failure injected through fsMod: put resolves STORE_ERROR and the cache stays consistent', () => {
  const dir = tmpDir()
  let failNext = false
  const fsMod = {
    writeFileSync: (f, d) => { if (failNext) { const e = new Error('disk on fire'); e.code = 'EIO'; throw e } return fs.writeFileSync(f, d) },
    renameSync: (a, b) => fs.renameSync(a, b),
    rmSync: (f, o) => fs.rmSync(f, o)
  }
  const s = createWinBindStore({ fsMod, log: { warn: () => {} } })
  s.__setDirForTests(dir)
  s.put({ taskId: 't1', ref: REF(1) })
  failNext = true
  assert.deepEqual(s.put({ taskId: 't2', ref: REF(2) }), { ok: false, reason: 'STORE_ERROR' })
  failNext = false
  assert.deepEqual(s.list().map(b => b.taskId), ['t1']) // rolled back, not half-applied
})

test('deps.file wins as the full file path (no dir resolution)', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'custom-name.json')
  const s = createWinBindStore({ file, log: { warn: () => {} } })
  s.put({ taskId: 't1', ref: REF(1) })
  assert.equal(fs.existsSync(file), true)
})
