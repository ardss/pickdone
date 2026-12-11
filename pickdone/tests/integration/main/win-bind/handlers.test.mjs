/** The five win-bind:* IPC handlers (src/main/win-bind/index.js).
 *  Fake adapter + fake store injected through ctx.__winBindDeps; main-window gate and lock
 *  gate behavior follow handlers/tomato.js (assertMainWindow + isLocked throw).
 *  Run: node --test tests/integration/main/win-bind/handlers.test.mjs */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const require = createRequire(import.meta.url)
const winBindHandlers = require('../../../../src/main/win-bind/index.js')

const MAIN_SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../../src/main/index.js')

const MAIN_WC = { id: 1, tag: 'main-wc' }
const OTHER_WC = { id: 2, tag: 'other-wc' }
const mainWin = { webContents: MAIN_WC, isDestroyed: () => false }
const eMain = { sender: MAIN_WC }
const eOther = { sender: OTHER_WC }
const quietLog = { warn: () => {}, error: () => {}, info: () => {} }

const REF = { processName: 'notepad', execPath: 'C:\\w\\notepad.exe', title: 'memo', pidHint: 45504, hwnd: 723854, boundAt: 0 }

function makeCtx ({ adapter, store, broadcasts } = {}) {
  const locked = { v: false }
  return {
    ctx: {
      log: quietLog,
      getMainWindow: () => mainWin,
      isLocked: () => locked.v,
      broadcastWinBindChanged: p => broadcasts.push(p),
      __winBindDeps: { adapter, store }
    },
    locked
  }
}

function fakeAdapter (over = {}) {
  const calls = { probe: 0, enum: 0, activate: [], readPage: [] }
  const a = {
    calls,
    async probeUnderCursor () { calls.probe++; return 'probe' in over ? over.probe() : { raw: { hwnd: 723854, pid: 45504, processName: 'Notepad.exe', execPath: 'C:\\w\\notepad.exe', title: 'memo' }, buttonDown: false } },
    async enumerate () { calls.enum++; return 'enum' in over ? over.enum() : [{ hwnd: 723854, pid: 45504, processName: 'Notepad.exe', execPath: 'C:\\w\\notepad.exe', title: 'memo' }] },
    async activateHwnd (h) { calls.activate.push(h); return 'activate' in over ? over.activate(h) : { wasIconic: false, setForeground: true, foregroundNow: true, flashed: false } },
    // 2026-12-06: window binding became a per-task workspace — the adapter interface gained the
    // page level (readPage/selectTab); the default fake answers an empty page.
    async readPage (hwnd) { calls.readPage.push(hwnd); return 'readPage' in over ? over.readPage(hwnd) : { urlText: '', tabs: [] } },
    async selectTab (hwnd, index, name) { return 'selectTab' in over ? over.selectTab(hwnd, index, name) : true },
    dispose () {}
  }
  return a
}

// 2026-12-06: window binding became a per-task workspace — the store is a row list
// ({ id, taskId, ref }), put resolves { ok, entry }|{ ok:false, reason } and get/forTask/remove
// are keyed by taskId with an optional entryId.
function fakeStore (over = {}) {
  const puts = []
  const removed = []
  let seq = 0
  let rows = over.rows ? over.rows.map(([, v]) => v) : []
  const copy = e => ({ id: e.id, taskId: e.taskId, ref: e.ref })
  return {
    puts, removed,
    list () { return rows.map(copy) },
    forTask (taskId) { return rows.filter(e => e.taskId === taskId).map(copy) },
    get (taskId, entryId) {
      const mine = rows.filter(e => e.taskId === taskId)
      const hit = (typeof entryId === 'string' && entryId) ? mine.find(e => e.id === entryId) : mine[0]
      return hit ? copy(hit) : null
    },
    put (b) {
      puts.push(b)
      if (over.putFail) return { ok: false, reason: 'STORE_ERROR' }
      const id = (b && typeof b.id === 'string' && b.id) ? b.id : 'wb_' + (++seq)
      const entry = { id, taskId: b.taskId, ref: b.ref }
      const idx = rows.findIndex(e => e.id === id)
      if (idx === -1) rows.push(entry)
      else rows[idx] = entry
      return { ok: true, entry: copy(entry) }
    },
    remove (taskId, entryId) {
      removed.push([taskId, entryId === undefined ? undefined : entryId])
      const before = rows.length
      rows = rows.filter(e => !(e.taskId === taskId && (!entryId || e.id === entryId)))
      return rows.length !== before
    }
  }
}

import { test } from 'vitest'
test('all five channels reject a non-main-window sender', async () => {
  const broadcasts = []
  const { ctx } = makeCtx({ adapter: fakeAdapter(), store: fakeStore(), broadcasts })
  const h = winBindHandlers(ctx)
  for (const ch of ['win-bind:identify', 'win-bind:bind', 'win-bind:activate', 'win-bind:unbind', 'win-bind:list']) {
    await assert.rejects(() => h[ch](eOther, 't1', REF), /forbidden: main window only/, ch)
  }
  assert.equal(broadcasts.length, 0)
})

test('locked state throws on every channel (no probe, no activate)', async () => {
  const adapter = fakeAdapter()
  const broadcasts = []
  const { ctx, locked } = makeCtx({ adapter, store: fakeStore(), broadcasts })
  const h = winBindHandlers(ctx)
  locked.v = true
  for (const [ch, args] of [['win-bind:identify', []], ['win-bind:bind', ['t1', REF]], ['win-bind:activate', ['t1']], ['win-bind:unbind', ['t1']], ['win-bind:list', []]]) {
    await assert.rejects(() => h[ch](eMain, ...args), /lock/i, ch)
  }
  assert.equal(adapter.calls.probe, 0)
  assert.equal(adapter.calls.enum, 0)
})

test('identify: adapter probe → decideIdentify pipeline (bindable window, normalized, boundAt 0)', async () => {
  const { ctx } = makeCtx({ adapter: fakeAdapter(), store: fakeStore(), broadcasts: [] })
  const h = winBindHandlers(ctx)
  const r = await h['win-bind:identify'](eMain)
  assert.equal(r.reason, null)
  assert.equal(r.window.processName, 'notepad')
  assert.equal(r.window.pidHint, 45504)
  assert.equal(r.window.boundAt, 0)
})

test('identify: own-window / buttonDown / adapter-failure paths', async () => {
  const own = fakeAdapter({ probe: () => ({ raw: { hwnd: 1, pid: process.pid, processName: 'x', execPath: '', title: 't' }, buttonDown: false }) })
  const btn = fakeAdapter({ probe: () => ({ raw: { hwnd: 1, pid: 999, processName: 'x', execPath: '', title: 't' }, buttonDown: true }) })
  const boom = { async probeUnderCursor () { throw new Error('ps died') }, async enumerate () { return [] }, async activateHwnd () { return {} }, dispose () {} }
  const h1 = winBindHandlers(makeCtx({ adapter: own, store: fakeStore(), broadcasts: [] }).ctx)
  assert.deepEqual(await h1['win-bind:identify'](eMain), { window: null, reason: 'OWN_WINDOW' })
  const h2 = winBindHandlers(makeCtx({ adapter: btn, store: fakeStore(), broadcasts: [] }).ctx)
  assert.deepEqual(await h2['win-bind:identify'](eMain), { window: null, reason: 'BUTTON_DOWN' })
  const h3 = winBindHandlers(makeCtx({ adapter: boom, store: fakeStore(), broadcasts: [] }).ctx)
  assert.deepEqual(await h3['win-bind:identify'](eMain), { window: null, reason: 'ADAPTER_ERROR' })
})

test('bind: BAD_ARGS on bad taskId / missing or malformed ref', async () => {
  const { ctx } = makeCtx({ adapter: fakeAdapter(), store: fakeStore(), broadcasts: [] })
  const h = winBindHandlers(ctx)
  assert.deepEqual(await h['win-bind:bind'](eMain, '', REF), { ok: false, reason: 'BAD_ARGS' })
  assert.deepEqual(await h['win-bind:bind'](eMain, 'x'.repeat(129), REF), { ok: false, reason: 'BAD_ARGS' })
  assert.deepEqual(await h['win-bind:bind'](eMain, 't1', null), { ok: false, reason: 'BAD_ARGS' })
  assert.deepEqual(await h['win-bind:bind'](eMain, 't1', { processName: 'n', title: 't' }), { ok: false, reason: 'BAD_ARGS' }) // missing pidHint/hwnd/execPath
})

test('bind: STALE_REF when the enumerated snapshot has no hwnd+pid match (incl. own window)', async () => {
  const gone = fakeAdapter({ enum: () => [{ hwnd: 1, pid: 2, processName: 'notepad', execPath: '', title: 'x' }] })
  const ownWin = fakeAdapter({ enum: () => [{ hwnd: REF.hwnd, pid: process.pid, processName: 'notepad', execPath: '', title: 'x' }] })
  const h1 = winBindHandlers(makeCtx({ adapter: gone, store: fakeStore(), broadcasts: [] }).ctx)
  assert.deepEqual(await h1['win-bind:bind'](eMain, 't1', REF), { ok: false, reason: 'STALE_REF' })
  const h2 = winBindHandlers(makeCtx({ adapter: ownWin, store: fakeStore(), broadcasts: [] }).ctx)
  assert.deepEqual(await h2['win-bind:bind'](eMain, 't1', REF), { ok: false, reason: 'STALE_REF' })
})

// 2026-12-06: window binding became a per-task workspace — bind ADDS one entry
// ({ id, taskId, ref }), broadcasts carry the entryId, and a browser window binds with
// dedupeWindow:false (its page read is patched on afterwards).
test('bind ok: fresh normalized ref stamped with boundAt, persisted as an entry, broadcast {reason:bind, entryId}', async () => {
  const broadcasts = []
  const store = fakeStore()
  const { ctx } = makeCtx({ adapter: fakeAdapter(), store, broadcasts })
  const h = winBindHandlers(ctx)
  const before = Date.now()
  const r = await h['win-bind:bind'](eMain, 't1', { ...REF, processName: 'NotePad.EXE' })
  const after = Date.now()
  assert.equal(r.ok, true)
  assert.equal(r.binding.taskId, 't1')
  assert.ok(typeof r.binding.id === 'string' && r.binding.id, 'the entry carries the minted id')
  assert.equal(r.binding.ref.processName, 'notepad')
  assert.ok(r.binding.ref.boundAt >= before && r.binding.ref.boundAt <= after)
  assert.equal(store.puts.length, 1)
  assert.equal(store.puts[0].taskId, 't1')
  assert.equal(store.puts[0].dedupeWindow, true, 'a plain window dedupes by window (hwnd+pid)')
  assert.equal(store.puts[0].ref.processName, 'notepad')
  assert.ok(store.puts[0].ref.boundAt >= before && store.puts[0].ref.boundAt <= after)
  assert.deepEqual(broadcasts, [{ reason: 'bind', taskId: 't1', entryId: r.binding.id }])
  // a browser window binds with dedupeWindow:false (one entry per page, folded later by address)
  const chromeRow = { hwnd: 555, pid: 666, processName: 'chrome', execPath: 'C:\\w\\chrome.exe', title: 'Docs' }
  const chromeAdapter = fakeAdapter({ enum: () => [chromeRow] })
  const h2 = winBindHandlers(makeCtx({ adapter: chromeAdapter, store, broadcasts }).ctx)
  const r2 = await h2['win-bind:bind'](eMain, 't1', { ...REF, hwnd: 555, pidHint: 666, processName: 'Chrome.exe', title: 'Docs' })
  assert.equal(r2.ok, true)
  assert.equal(store.puts[1].dedupeWindow, false, 'a browser window keeps one entry per page')
  assert.notEqual(r2.binding.id, r.binding.id)
})

test('bind: store failure → STORE_ERROR, no broadcast', async () => {
  const broadcasts = []
  const store = fakeStore({ putFail: true })
  const { ctx } = makeCtx({ adapter: fakeAdapter(), store, broadcasts })
  const h = winBindHandlers(ctx)
  assert.deepEqual(await h['win-bind:bind'](eMain, 't1', REF), { ok: false, reason: 'STORE_ERROR' })
  assert.equal(broadcasts.length, 0)
})

// 2026-12-06: window binding became a per-task workspace — activate resolves ONE entry when an
// entryId is given, else the whole workspace ({ok, entries, failed, results[, reason]}).
test('activate: NO_BINDING when the task has no workspace entries (whole workspace or one entry)', async () => {
  const adapter = fakeAdapter()
  const { ctx } = makeCtx({ adapter, store: fakeStore(), broadcasts: [] })
  const h = winBindHandlers(ctx)
  assert.deepEqual(await h['win-bind:activate'](eMain, 'ghost'), { ok: false, reason: 'NO_BINDING' })
  assert.deepEqual(await h['win-bind:activate'](eMain, 'ghost', 'wb_1'), { ok: false, reason: 'NO_BINDING' })
  assert.equal(adapter.calls.enum, 0)
})

test('activate: matcher ladder wired — NOT_FOUND / AMBIGUOUS(candidates) / FOUND→activateHwnd(hwnd)', async () => {
  const binding = { id: 'wb_1', taskId: 't1', ref: { ...REF, boundAt: 1 } }
  const rows = [['t1', binding]]
  const none = fakeAdapter({ enum: () => [{ hwnd: 1, pid: 2, processName: 'chrome', execPath: '', title: 'c' }] })
  const amb = fakeAdapter({ enum: () => ([
    { hwnd: 11, pid: 900, processName: 'notepad', execPath: '', title: 'memo' },
    { hwnd: 12, pid: 901, processName: 'notepad', execPath: '', title: 'memo' }
  ]) })
  const h1 = winBindHandlers(makeCtx({ adapter: none, store: fakeStore({ rows }), broadcasts: [] }).ctx)
  assert.deepEqual(await h1['win-bind:activate'](eMain, 't1', 'wb_1'), { ok: false, reason: 'NOT_FOUND' })
  const h2 = winBindHandlers(makeCtx({ adapter: amb, store: fakeStore({ rows }), broadcasts: [] }).ctx)
  const r2 = await h2['win-bind:activate'](eMain, 't1', 'wb_1')
  assert.equal(r2.ok, false); assert.equal(r2.reason, 'AMBIGUOUS'); assert.equal(r2.candidates.length, 2)
  const adapter = fakeAdapter() // default enum matches REF → FOUND
  const h3 = winBindHandlers(makeCtx({ adapter, store: fakeStore({ rows }), broadcasts: [] }).ctx)
  const r3 = await h3['win-bind:activate'](eMain, 't1', 'wb_1')
  assert.deepEqual(r3, { ok: true, via: 'HWND_FASTPATH' })
  assert.deepEqual(adapter.calls.activate, [REF.hwnd])
  // without an entryId the WHOLE workspace opens: one aggregate row per entry
  const r4 = await h3['win-bind:activate'](eMain, 't1')
  assert.deepEqual(r4, {
    ok: true, entries: 1, failed: 0,
    results: [{ id: 'wb_1', ok: true, reason: undefined, via: 'HWND_FASTPATH' }],
    reason: undefined
  })
  assert.deepEqual(adapter.calls.activate, [REF.hwnd, REF.hwnd])
})

test('activate: foreground failure → ACTIVATE_FAILED with flashed flag; adapter crash → ADAPTER_ERROR', async () => {
  const binding = { id: 'wb_1', taskId: 't1', ref: { ...REF, boundAt: 1 } }
  const rows = [['t1', binding]]
  const flash = fakeAdapter({ activate: () => ({ wasIconic: true, setForeground: false, foregroundNow: false, flashed: true }) })
  const boom = { async probeUnderCursor () { return { raw: null, buttonDown: null } }, async enumerate () { throw new Error('ps died') }, async activateHwnd () { return {} }, dispose () {} }
  const h1 = winBindHandlers(makeCtx({ adapter: flash, store: fakeStore({ rows }), broadcasts: [] }).ctx)
  assert.deepEqual(await h1['win-bind:activate'](eMain, 't1', 'wb_1'), { ok: false, reason: 'ACTIVATE_FAILED', flashed: true })
  const h2 = winBindHandlers(makeCtx({ adapter: boom, store: fakeStore({ rows }), broadcasts: [] }).ctx)
  assert.deepEqual(await h2['win-bind:activate'](eMain, 't1', 'wb_1'), { ok: false, reason: 'ADAPTER_ERROR' })
})

// 2026-12-06: window binding became a per-task workspace — unbind drops one entry (entryId) or
// the task's whole workspace, and the broadcast carries the entryId it was asked about.
test('unbind: removed flag mirrors the store; broadcast {reason:unbind, entryId}; never throws', async () => {
  const broadcasts = []
  const twoEntries = [['t1', { id: 'e1', taskId: 't1', ref: REF }], ['t1b', { id: 'e2', taskId: 't1', ref: REF }]]
  const store = fakeStore({ rows: twoEntries })
  const { ctx } = makeCtx({ adapter: fakeAdapter(), store, broadcasts })
  const h = winBindHandlers(ctx)
  assert.deepEqual(await h['win-bind:unbind'](eMain, 't1'), { ok: true, removed: true }, 'the whole workspace goes in one call')
  assert.deepEqual(await h['win-bind:unbind'](eMain, 't1'), { ok: true, removed: false })
  assert.deepEqual(await h['win-bind:unbind'](eMain, 'ghost'), { ok: true, removed: false })
  const store2 = fakeStore({ rows: twoEntries })
  const h2 = winBindHandlers(makeCtx({ adapter: fakeAdapter(), store: store2, broadcasts: [] }).ctx)
  assert.deepEqual(await h2['win-bind:unbind'](eMain, 't1', 'e2'), { ok: true, removed: true }, 'one entry out')
  assert.deepEqual(store2.forTask('t1').map(x => x.id), ['e1'], 'the rest of the workspace stays')
  assert.deepEqual(await h2['win-bind:unbind'](eMain, 't1', 'zz'), { ok: true, removed: false })
  assert.deepEqual(broadcasts, [
    { reason: 'unbind', taskId: 't1', entryId: undefined },
    { reason: 'unbind', taskId: 't1', entryId: undefined },
    { reason: 'unbind', taskId: 'ghost', entryId: undefined }
  ])
})

test('list: passes the store rows through', async () => {
  const rows = [['a', { id: 'ea', taskId: 'a', ref: REF }], ['b', { id: 'eb', taskId: 'b', ref: REF }]]
  const { ctx } = makeCtx({ adapter: fakeAdapter(), store: fakeStore({ rows }), broadcasts: [] })
  const h = winBindHandlers(ctx)
  const r = await h['win-bind:list'](eMain)
  assert.deepEqual(r, { bindings: [{ id: 'ea', taskId: 'a', ref: REF }, { id: 'eb', taskId: 'b', ref: REF }] })
})

test('disposeForQuit exists and is a safe no-throw even with nothing live', () => {
  const fn = winBindHandlers.disposeForQuit
  assert.equal(typeof fn, 'function')
  assert.doesNotThrow(() => fn())
})

test('module prewarm (boot entry): ensures the adapter via the factory exactly once and never rejects on failure', async () => {
  const events = { factory: 0, prewarms: 0 }
  let rejectNext = false
  const fake = {
    prewarm () { events.prewarms++; return rejectNext ? Promise.reject(new Error('ps boot died')) : Promise.resolve() },
    async probeUnderCursor () { return { raw: null, buttonDown: null } },
    async enumerate () { return [] },
    async activateHwnd () { return {} },
    dispose () {}
  }
  winBindHandlers.__setAdapterFactoryForTests(() => { events.factory++; return fake })
  try {
    await assert.doesNotReject(winBindHandlers.prewarm())
    await winBindHandlers.prewarm() // second call reuses the live adapter
    assert.equal(events.factory, 1, 'adapter ensured exactly once (the spawn path runs once)')
    assert.equal(events.prewarms, 2)
    rejectNext = true
    await assert.doesNotReject(winBindHandlers.prewarm(), 'prewarm failure stays silent — never reaches the boot chain')
  } finally {
    winBindHandlers.__setAdapterFactoryForTests(null) // restore the production factory + drop the fake live adapter
  }
})

test('wiring anchor: src/main/index.js calls win-bind prewarm exactly once in the whenReady chain, after registerIpc and before the quit dispose', () => {
  const src = readFileSync(MAIN_SRC, 'utf8')
  const call = "require('./win-bind').prewarm()"
  assert.equal(src.split(call).length - 1, 1, 'exactly one production prewarm call (not per-IPC)')
  const iPrewarm = src.indexOf(call)
  assert.ok(iPrewarm > src.indexOf('registerIpc()'), 'prewarm wired after registerIpc() (boot chain)')
  assert.ok(iPrewarm < src.indexOf("require('./win-bind').disposeForQuit()"), 'prewarm call sits before the quit-side dispose')
})
