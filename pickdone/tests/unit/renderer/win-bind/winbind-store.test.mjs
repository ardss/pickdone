/**
 * Vuex module `winbind` state machine (one binding per task).
 *
 * Rules:
 *  1. releaseOutside: identify -> window -> bind; ok = ADD_BINDING entry + bound feedback + success
 *     toast; bind !ok or identify rejection = bind-failed feedback with a reason (never silent);
 *     a null-window cancel reason = silent, bind never sent (short-circuits before the re-check
 *     window); wasCancelled drops the identify snapshot silently; a false value proceeds to bind.
 *  2. Feature off (no todoAPI win-bind keys): every action is a silent no-op (zero IPC, zero
 *     feedback); initFromList survives a missing API without touching state.
 *  3. initFromList hydrates bindings, filters orphan taskIds (deleted tasks) and arms
 *     onWinBindChanged so a main-side broadcast refreshes the list.
 *  4. activate maps ok / NOT_FOUND / NO_BINDING / AMBIGUOUS / ACTIVATE_FAILED / ADAPTER_ERROR to
 *     their feedback copies; unbind removes the binding (idempotent when absent).
 *  5. PATCH_STATUS drives identifying/activating; SET_FEEDBACK replaces; store/index.js registers
 *     the module; the renderer's key usage matches the preload exposed surface.
 *  6. TodoItem dispatches winbind/releaseOutside only through the geometry gate, mounts
 *     WinBindBadge (click activates, close-x unbinds) and passes the caps to taskMenu, which
 *     builds window rows only for bound tasks; the i18n keys are paired in zh and en shards.
 *
 * The REAL module is driven with a hand-rolled action context (namespaced-local commit/dispatch
 * applied against the module's own mutations) and a stubbed window.todoAPI.
 * Run: node --test --test-force-exit tests/unit/renderer/win-bind/winbind-store.test.mjs
 */
import '../../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const mod = (await import('../../../../renderer/js/store/winbind.js')).default

/* The node-test VueI18n shim (tests/support/shims.mjs) merges shard files as FLAT keys but looks them
 * up by dot-splitting a NESTED tree — flat shard keys (every statsJ.* string) fall back to the
 * raw key. Pre-existing shim limitation. Repoint i18n.global.t at the real flat lexicon so the
 * toast-copy assertions below exercise the ACTUAL zh copy. Same module instance the store uses. */
{
  const i18nMod = await import('../../../../renderer/js/i18n/index.js')
  const interp = (tpl, params) => {
    let s = String(tpl)
    if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll('{' + k + '}', String(v))
    return s
  }
  i18nMod.default.global.t = (k, p) => interp(i18nMod.lookupMessage(k, 'zh-CN') || k, p)
}

/* ---------- harness: namespaced context + todoAPI/appUI stubs ---------- */

function makeCtx ({ todoList = [], state: stOver = {} } = {}) {
  const state = Object.assign(mod.state(), stOver)
  const commits = []
  const ctx = {
    state,
    rootState: { todo: { todoList } },
    commit (type, payload) {
      const fn = mod.mutations[type]
      if (fn) fn(state, payload)
      commits.push({ type, payload })
    },
    async dispatch () {},
    _commits: commits
  }
  // route module-local dispatches to the REAL actions (initFromList dispatches 'refresh')
  ctx.dispatch = async (type, payload) => {
    const fn = mod.actions[type]
    return fn ? fn(ctx, payload) : undefined
  }
  return ctx
}

const ipc = []
const toasts = []
function stubApi (impl = {}) {
  ipc.length = 0; toasts.length = 0
  const rec = (name, dflt) => async (...a) => {
    ipc.push([name, ...a])
    return (impl[name] || dflt)(...a)
  }
  // [QA r1 #1/#6] stub keys mirror the REAL preload surface (src/preload/index.js) — the
  // contract-lock test below fails if this stub ever drifts from the exposed names again.
  globalThis.window.todoAPI = {
    winBindIdentify: rec('identify', async () => null),
    winBindBind: rec('bind', async () => null),
    winBindActivate: rec('activate', async () => null),
    winBindUnbind: rec('unbind', async () => null),
    winBindList: rec('list', async () => null)
  }
  globalThis.window.appUI = {
    $message: {
      success: m => toasts.push(['success', m]),
      error: m => toasts.push(['error', m]),
      info: m => toasts.push(['info', m]),
      warning: m => toasts.push(['warning', m])
    }
  }
}
function dropApi () {
  delete globalThis.window.todoAPI
  delete globalThis.window.appUI
}

const REF = { processName: 'notepad', execPath: 'C:\\Windows\\system32\\notepad.exe', title: '*无标题 - 记事本', pidHint: 45504, hwnd: 723854, boundAt: 0 }

// 2026-12-06: window binding became a per-task workspace — state.bindings is
// { [taskId]: Array<{ id, ref }> }, hydrated from the entries win-bind:list returns.
test('initFromList hydrates bindings and filters orphan taskIds (deleted tasks)', async () => {
  stubApi({ list: async () => ({ bindings: [{ id: 'e1', taskId: 'a', ref: REF }, { id: 'e2', taskId: 'gone', ref: { processName: 'x' } }] }) })
  const ctx = makeCtx({ todoList: [{ taskId: 'a' }, { taskId: 'b' }] })
  await mod.actions.initFromList(ctx)
  assert.deepEqual(Object.keys(ctx.state.bindings), ['a'])
  assert.deepEqual(ctx.state.bindings.a, [{ id: 'e1', ref: REF }])
  assert.equal(ctx.state.bindings.a[0].ref.processName, 'notepad')
})

test('initFromList survives a missing API (feature not wired yet) without touching state', async () => {
  dropApi()
  const ctx = makeCtx({ todoList: [{ taskId: 'a' }] })
  await mod.actions.initFromList(ctx)
  assert.deepEqual(ctx.state.bindings, {})
})

// 2026-12-06: window binding became a per-task workspace — a bind ADDS one entry
// ({ id, ref }) to the task's list instead of replacing a single ref.
test('releaseOutside: identify -> window -> bind ok = ADD_BINDING entry + bound feedback + success toast', async () => {
  stubApi({
    identify: async () => ({ window: REF, reason: null }),
    bind: async (taskId, ref) => ({ ok: true, binding: { id: 'wb1', taskId, ref } })
  })
  const ctx = makeCtx({ todoList: [{ taskId: 'a' }] })
  await mod.actions.releaseOutside(ctx, { taskId: 'a' })
  assert.deepEqual(ipc.map(c => c[0]), ['identify', 'bind'], 'identify then bind, zero extra IPC')
  assert.equal(ipc[1][1], 'a'); assert.equal(ipc[1][2], REF, 'ref passed through verbatim (identify returnee)')
  assert.deepEqual(ctx.state.bindings.a, [{ id: 'wb1', ref: REF }])
  assert.deepEqual(ctx.state.lastFeedback, { taskId: 'a', kind: 'bound' })
  assert.equal(ctx.state.identifying, null, 'identifying flag cleared')
  assert.equal(toasts.length, 1); assert.equal(toasts[0][0], 'success')
})

test('releaseOutside: bind !ok = bind-failed feedback with reason (never silent)', async () => {
  stubApi({
    identify: async () => ({ window: REF, reason: null }),
    bind: async () => ({ ok: false, reason: 'STALE_REF' })
  })
  const ctx = makeCtx({ todoList: [{ taskId: 'a' }] })
  await mod.actions.releaseOutside(ctx, { taskId: 'a' })
  assert.equal(ctx.state.bindings.a, undefined, 'no binding written on failure')
  assert.deepEqual(ctx.state.lastFeedback, { taskId: 'a', kind: 'bind-failed', reason: 'STALE_REF' })
  assert.equal(toasts[0][0], 'error')
})

test('releaseOutside: window=null across ALL cancel reasons = silent, bind never sent', async () => {
  for (const reason of ['BUTTON_DOWN', 'NO_WINDOW', 'DESKTOP', 'OWN_WINDOW', 'ADAPTER_ERROR', 'TIMEOUT']) {
    stubApi({ identify: async () => ({ window: null, reason }) })
    const ctx = makeCtx({ todoList: [{ taskId: 'a' }] })
    await mod.actions.releaseOutside(ctx, { taskId: 'a' })
    assert.deepEqual(ipc.map(c => c[0]), ['identify'], reason + ': identify only, no bind')
    assert.equal(ctx.state.lastFeedback, null, reason + ': no feedback (silent cancel)')
    assert.equal(toasts.length, 0, reason + ': no toast')
    assert.equal(ctx.state.identifying, null)
  }
})

test('releaseOutside: identify rejection surfaces as bind-failed (no silent swallow)', async () => {
  stubApi({ identify: async () => { throw new Error('ipc broken') } })
  const ctx = makeCtx({ todoList: [{ taskId: 'a' }] })
  await mod.actions.releaseOutside(ctx, { taskId: 'a' })
  assert.equal(ctx.state.lastFeedback.kind, 'bind-failed')
  assert.equal(toasts[0][0], 'error')
  assert.equal(ctx.state.identifying, null)
})

test('releaseOutside: missing API = feature off, zero IPC, zero feedback', async () => {
  dropApi()
  const ctx = makeCtx({ todoList: [{ taskId: 'a' }] })
  await mod.actions.releaseOutside(ctx, { taskId: 'a' })
  assert.equal(ctx.state.lastFeedback, null)
  assert.equal(ctx.state.identifying, null)
})

/* [QA r1-P1] dropEffect==='none' outside release: a real release onto an OLE target that refuses
 * text/move (mspaint) reports 'none' just like an Esc cancel — the event alone cannot split them.
 * TodoItem dispatches with opts.wasCancelled (Escape-key evidence); the store snapshots identify
 * immediately, then holds the snapshot for a re-check window (cancelRecheckDelayMs injectable
 * for tests; production default 200ms, live probe: Escape keydown lands ~12ms after dragend). */
test('releaseOutside: wasCancelled=true drops the identify snapshot silently (Esc-cancel after all)', async () => {
  stubApi({
    identify: async () => ({ window: REF, reason: null }),
    bind: async () => ({ ok: true, binding: { taskId: 'a', ref: REF } })
  })
  const ctx = makeCtx({ todoList: [{ taskId: 'a' }] })
  await mod.actions.releaseOutside(ctx, { taskId: 'a', wasCancelled: () => true, cancelRecheckDelayMs: 0 })
  assert.deepEqual(ipc.map(c => c[0]), ['identify'], 'identify only — the snapshot is never bound')
  assert.equal(ctx.state.bindings.a, undefined, 'no binding written')
  assert.equal(ctx.state.lastFeedback, null, 'silent cancel — same contract as a null-window reason')
  assert.equal(toasts.length, 0)
  assert.equal(ctx.state.identifying, null, 'identifying flag cleared even on the cancel path')
})

test('releaseOutside: wasCancelled=false (async probe ok) proceeds to bind the snapshot', async () => {
  stubApi({
    identify: async () => ({ window: REF, reason: null }),
    bind: async (taskId, ref) => ({ ok: true, binding: { id: 'wb1', taskId, ref } })
  })
  const ctx = makeCtx({ todoList: [{ taskId: 'a' }] })
  await mod.actions.releaseOutside(ctx, { taskId: 'a', wasCancelled: async () => false, cancelRecheckDelayMs: 0 })
  assert.deepEqual(ipc.map(c => c[0]), ['identify', 'bind'], 'no Esc evidence → the rejected release still binds')
  assert.deepEqual(ctx.state.bindings.a, [{ id: 'wb1', ref: REF }])
  assert.deepEqual(ctx.state.lastFeedback, { taskId: 'a', kind: 'bound' })
  assert.equal(toasts[0][0], 'success')
})

test('releaseOutside: null-window cancel reasons still short-circuit BEFORE the re-check window', async () => {
  stubApi({ identify: async () => ({ window: null, reason: 'BUTTON_DOWN' }) })
  let asked = false
  const ctx = makeCtx({ todoList: [{ taskId: 'a' }] })
  await mod.actions.releaseOutside(ctx, { taskId: 'a', wasCancelled: () => { asked = true; return false }, cancelRecheckDelayMs: 0 })
  assert.equal(asked, false, 'BUTTON_DOWN (main process saw the button still held) already cancelled — probe never consulted')
  assert.deepEqual(ipc.map(c => c[0]), ['identify'])
})

test('releaseOutside: without opts the accepted-release path is byte-identical (no timer, no probe)', async () => {
  stubApi({
    identify: async () => ({ window: REF, reason: null }),
    bind: async () => ({ ok: true, binding: { taskId: 'a', ref: REF } }) })
  const ctx = makeCtx({ todoList: [{ taskId: 'a' }] })
  const t0 = Date.now()
  await mod.actions.releaseOutside(ctx, { taskId: 'a' })
  assert.ok(Date.now() - t0 < 150, 'no 200ms hold on the accepted (dropEffect=move) path')
  assert.deepEqual(ipc.map(c => c[0]), ['identify', 'bind'])
})

test('activate: ok = activated feedback + success toast', async () => {
  stubApi({ activate: async () => ({ ok: true }) })
  const ctx = makeCtx()
  await mod.actions.activate(ctx, 'a')
  assert.deepEqual(ctx.state.lastFeedback, { taskId: 'a', kind: 'activated' })
  assert.equal(toasts[0][0], 'success')
  assert.equal(ctx.state.activating, null)
})

test('activate: NOT_FOUND and NO_BINDING map to the window-gone copy', async () => {
  for (const reason of ['NOT_FOUND', 'NO_BINDING']) {
    stubApi({ activate: async () => ({ ok: false, reason }) })
    const ctx = makeCtx()
    await mod.actions.activate(ctx, 'a')
    assert.equal(ctx.state.lastFeedback.kind, 'activate-failed')
    assert.equal(ctx.state.lastFeedback.reason, reason)
    assert.equal(toasts[0][0], 'error')
    assert.match(toasts[0][1], /窗口|window/i, reason + ': window-gone copy')
  }
})

test('activate: AMBIGUOUS interpolates the candidate count N', async () => {
  stubApi({ activate: async () => ({ ok: false, reason: 'AMBIGUOUS', candidates: [REF, REF, REF] }) })
  const ctx = makeCtx()
  await mod.actions.activate(ctx, 'a')
  assert.match(toasts[0][1], /3/, 'copy mentions 3 candidates')
})

test('activate: ACTIVATE_FAILED flashes the taskbar copy only when flashed=true', async () => {
  stubApi({ activate: async () => ({ ok: false, reason: 'ACTIVATE_FAILED', flashed: true }) })
  let ctx = makeCtx()
  await mod.actions.activate(ctx, 'a')
  assert.match(toasts[0][1], /闪烁|flash/i)
  stubApi({ activate: async () => ({ ok: false, reason: 'ACTIVATE_FAILED' }) })
  ctx = makeCtx()
  await mod.actions.activate(ctx, 'a')
  assert.match(toasts[0][1], /激活失败|activate/i)
  assert.doesNotMatch(toasts[0][1], /闪烁|flash/i, 'plain failure copy must not mention flashing')
})

test('activate: ADAPTER_ERROR maps to the detection-unavailable copy', async () => {
  stubApi({ activate: async () => ({ ok: false, reason: 'ADAPTER_ERROR' }) })
  const ctx = makeCtx()
  await mod.actions.activate(ctx, 'a')
  assert.match(toasts[0][1], /探测|detection/i)
})

// 2026-12-06: window binding became a per-task workspace — unbind drops one entry (entryId) or
// the task's whole workspace; a bare taskId payload still works (compatibility).
test('unbind: removes the binding, unbound feedback, idempotent when absent', async () => {
  stubApi({ unbind: async () => ({ ok: true, removed: true }) })
  const ctx = makeCtx({ state: { bindings: { a: [{ id: 'wb1', ref: REF }] } } })
  await mod.actions.unbind(ctx, 'a')
  assert.equal(ctx.state.bindings.a, undefined)
  assert.deepEqual(ctx.state.lastFeedback, { taskId: 'a', kind: 'unbound' })
  assert.equal(toasts[0][0], 'success')
  // idempotent path: store says removed=false, still ok, still clears local state
  stubApi({ unbind: async () => ({ ok: true, removed: false }) })
  const ctx2 = makeCtx({ state: { bindings: { b: [{ id: 'wb2', ref: REF }] } } })
  await mod.actions.unbind(ctx2, 'b')
  assert.equal(ctx2.state.bindings.b, undefined)
  assert.equal(ctx2.state.lastFeedback.kind, 'unbound')
  // one-entry unbind ({taskId, entryId}): only that entry goes, the rest of the workspace stays
  const ctx3 = makeCtx({ state: { bindings: { c: [{ id: 'wb1', ref: REF }, { id: 'wb2', ref: REF }] } } })
  await mod.actions.unbind(ctx3, { taskId: 'c', entryId: 'wb2' })
  assert.deepEqual(ctx3.state.bindings.c, [{ id: 'wb1', ref: REF }])
  assert.equal(ctx3.state.lastFeedback.kind, 'unbound')
})

test('mutations: PATCH_STATUS drives identifying/activating; SET_FEEDBACK replaces', () => {
  const s = mod.state()
  mod.mutations.PATCH_STATUS(s, { key: 'identifying', value: 'a' })
  assert.equal(s.identifying, 'a')
  mod.mutations.SET_FEEDBACK(s, { taskId: 'a', kind: 'bound' })
  assert.deepEqual(s.lastFeedback, { taskId: 'a', kind: 'bound' })
  mod.mutations.SET_FEEDBACK(s, null)
  assert.equal(s.lastFeedback, null)
})

// 2026-12-06: window binding became a per-task workspace — state fields are unchanged, but a
// bindings map value is now an ARRAY of { id, ref } entries behind the winbind/of getter.
test('module shape: namespaced, contract state fields present', () => {
  assert.equal(mod.namespaced, true)
  const s = mod.state()
  assert.deepEqual(Object.keys(s).sort(), ['activating', 'bindings', 'identifying', 'lastFeedback'])
  for (const m of ['SET_BINDINGS', 'ADD_BINDING', 'UPDATE_BINDING', 'REMOVE_BINDING', 'PATCH_STATUS', 'SET_FEEDBACK']) assert.ok(mod.mutations[m], 'mutation ' + m)
  for (const a of ['initFromList', 'refresh', 'releaseOutside', 'activate', 'unbind']) assert.ok(mod.actions[a], 'action ' + a)
  const s2 = mod.state()
  mod.mutations.SET_BINDINGS(s2, { a: [{ id: 'wb1', ref: REF }] })
  assert.ok(Array.isArray(s2.bindings.a), 'a bindings map value is an array of entries')
  assert.equal(typeof mod.getters.of, 'function', 'winbind/of getter present')
  assert.deepEqual(mod.getters.of(s2)('a'), [{ id: 'wb1', ref: REF }])
  assert.deepEqual(mod.getters.of(s2)('ghost'), [])
})

/* [QA r1 #4] the win-bind-changed broadcast finally has a renderer consumer: initFromList arms
 * a session-once onWinBindChanged subscription (arming does NOT depend on hydration state — the
 * hydration test above may already have settled hydratedOnce); a main-side bind/unbind broadcast
 * (any window, including echoes) re-pulls the list through 'refresh' with the same orphan filter. */
test('initFromList arms onWinBindChanged: main-side broadcast refreshes bindings (orphan-filtered)', async () => {
  let cb = null
  stubApi({ list: async () => ({ bindings: [{ id: 'e1', taskId: 'a', ref: REF }] }) })
  globalThis.window.todoAPI.onWinBindChanged = fn => { cb = fn; return () => {} }
  const ctx = makeCtx({ todoList: [{ taskId: 'a' }, { taskId: 'b' }] })
  await mod.actions.initFromList(ctx)
  assert.equal(typeof cb, 'function', 'subscription armed even when hydration already settled')
  await mod.actions.refresh(ctx) // seed the initial binding state through the shared action
  assert.deepEqual(Object.keys(ctx.state.bindings), ['a'])
  // simulate the broadcast after a main-side change: one new binding + one orphan of a deleted task
  globalThis.window.todoAPI.winBindList = async () => ({ bindings: [{ id: 'e1', taskId: 'a', ref: REF }, { id: 'e2', taskId: 'b', ref: REF }, { id: 'e3', taskId: 'gone', ref: { x: 1 } }] })
  await cb()
  assert.deepEqual(Object.keys(ctx.state.bindings).sort(), ['a', 'b'], 'broadcast re-pulled with orphan filter')
  // a second initFromList (next row mount) must not re-arm (session-once)
  let cb2 = null
  globalThis.window.todoAPI.onWinBindChanged = fn => { cb2 = fn; return () => {} }
  await mod.actions.initFromList(makeCtx({ todoList: [{ taskId: 'a' }] }))
  assert.equal(cb2, null, 'subscription armed exactly once per session')
})

test('store/index.js registers the winbind module', async () => {
  const fs = await import('node:fs')
  const src = fs.readFileSync(new URL('../../../../renderer/js/store/index.js', import.meta.url), 'utf8')
  assert.match(src, /import winbind from '\.\/winbind\.js'/)
  assert.match(src, /modules:\s*\{[^}]*\bwinbind\b/)
})

/* [QA r1 #1/#6] Contract lock: the stub above once spelled winBindIdentifyUnderCursor — same
 * wrong name as the store, so 26 cases stayed green while the real preload exposed winBindIdentify
 * and the whole feature was dead in the live app. Lock BOTH sides to the frozen preload surface:
 *   1) preload source actually exposes the six frozen keys;
 *   2) every winBind-family key (incl. onWinBindChanged) the store module calls exists on that surface
 *      (a renamed key in either file fails here instead of shipping a silent outage). */
test('contract lock: store win-bind key usage matches the preload exposed surface', async () => {
  const fs = await import('node:fs')
  const preloadSrc = fs.readFileSync(new URL('../../../../src/preload/index.js', import.meta.url), 'utf8')
  const FROZEN = ['winBindIdentify', 'winBindBind', 'winBindActivate', 'winBindUnbind', 'winBindList', 'winBindPreview', 'onWinBindChanged']
  for (const k of FROZEN) {
    assert.match(preloadSrc, new RegExp('\\b' + k + '\\s*:'), 'preload must expose ' + k + ' (frozen contract)')
  }
  const storeSrc = fs.readFileSync(new URL('../../../../renderer/js/store/winbind.js', import.meta.url), 'utf8')
  const used = new Set()
  for (const m of storeSrc.matchAll(/\ba\.(winBind[A-Za-z]+|onWinBindChanged)\b/g)) used.add(m[1])
  assert.ok(used.size >= 5, 'store references the five IPC keys, saw: ' + [...used].join(','))
  for (const k of used) {
    assert.ok(FROZEN.includes(k), 'store calls ' + k + ' which is NOT in the frozen preload surface (stale or invented key)')
  }
})

test('TodoItem.onDragEnd dispatches winbind/releaseOutside only through the geometry gate', async () => {
  const fs = await import('node:fs')
  const src = fs.readFileSync(new URL('../../../../renderer/js/components/TodoItem.vue', import.meta.url), 'utf8')
  assert.match(src, /import \{ isReleaseOutsideViewport, isCompletedDragRelease, isRejectedDropRelease \} from '\.\.\/utils\/winbindGeometry\.js'/, 'gates imported')
  // [QA r1 #3] accepted gate (dropEffect=move) on the dispatch line — unchanged fast path
  assert.match(src, /isReleaseOutsideViewport\(e,\s*window\)\s*&&\s*isCompletedDragRelease\(e\)[^\n]*winbind\/releaseOutside[^\n]*taskId:/, 'accepted-release dispatch, OBJECT payload (Vuex drops third args)')
  // [QA r1-P1] rejected gate (dropEffect=none, mspaint-class targets): same dispatch target but
  // with the Escape-key cancel probe — this is the branch that used to be a silent dead end
  assert.match(src, /isRejectedDropRelease\(e\)[^\n]*winbind\/releaseOutside[^\n]*taskId:[^\n]*wasCancelled/, 'rejected-release dispatch carries the Esc-cancel probe inside the object payload')
  assert.match(src, /wasCancelled:\s*\(\)\s*=>\s*lastEscKeyAt\s*>=\s*dragStartedAt/, 'probe = Escape seen since this drag started (baseline at dragstart)')
  // the Escape evidence tracker itself: capture-phase key listeners + dragstart baseline
  assert.match(src, /document\.addEventListener\('keydown',\s*escKeyTracker,\s*true\)/, 'keydown tracker armed (capture)')
  assert.match(src, /document\.addEventListener\('keyup',\s*escKeyTracker,\s*true\)/, 'keyup tracker armed (capture)')
  assert.match(src, /dragStartedAt = performance\.now\(\)/, 'dragstart baseline recorded')
  // scope freeze: the reorder path must stay untouched
  assert.match(src, /async onDrop \(e\)/, 'onDrop still present')
  assert.match(src, /_writeSort \(list\)/, '_writeSort still present')
})

test('TodoItem mounts WinBindBadge in the meta strip and passes winbind caps to the context menu', async () => {
  const fs = await import('node:fs')
  const src = fs.readFileSync(new URL('../../../../renderer/js/components/TodoItem.vue', import.meta.url), 'utf8')
  assert.match(src, /import WinBindBadge from '\.\/WinBindBadge\.vue'/)
  assert.match(src, /<WinBindBadge[^>]*:task-id="todo\.taskId"/)
  assert.match(src, /taskContextMenu\([^\n]*winbind:\s*true/, 'ctxMenu opts into winbind menu rows')
})

// 2026-12-06: window binding became a per-task workspace — the menu reads the task's entry
// ARRAY (bindings[taskId] = [{ id, ref }, …]) and the rows carry the entry count { n }.
test('taskMenu buildTaskMenu: window rows only for bound tasks under the winbind cap', async () => {
  globalThis.window.dayjs = globalThis.window.dayjs || (await import('dayjs')).default
  const { buildTaskMenu } = await import('../../../../renderer/js/utils/taskMenu.js')
  const REFb = { processName: 'notepad', execPath: 'x', title: 't', pidHint: 1, hwnd: 2, boundAt: 0 }
  const vm = {
    $t: (k, p) => k + (p ? ':' + JSON.stringify(p) : ''),
    $store: { state: { todo: { todoList: [{ taskId: 'a' }] }, winbind: { bindings: { a: [{ id: 'wb1', ref: REFb }, { id: 'wb2', ref: REFb }] } } }, getters: {} },
    $message: { success () {}, error () {}, info () {}, warning () {} },
    $announce () {}, $prompt: async () => ({ value: '5' })
  }
  const items = buildTaskMenu(vm, { taskId: 'a' }, { winbind: true })
  const labels = items.map(i => i.label || 'sep')
  assert.ok(labels.some(l => /^statsJ\.winbind\.activateMenu/.test(l)), 'activate row present')
  assert.ok(labels.some(l => l === 'statsJ.winbind.activateMenu:{"n":2}'), 'activate label carries the workspace entry count')
  assert.ok(labels.some(l => l === 'statsJ.winbind.unbindMenu'), 'unbind row present')
  // unbound task under the same cap: no winbind rows
  const items2 = buildTaskMenu(vm, { taskId: 'zzz' }, { winbind: true })
  assert.equal(items2.filter(i => i.label && i.label.startsWith('statsJ.winbind')).length, 0)
  // cap off (default, other views): never any winbind rows even when bound
  const items3 = buildTaskMenu(vm, { taskId: 'a' }, {})
  assert.equal(items3.filter(i => i.label && i.label.startsWith('statsJ.winbind')).length, 0)
  // module absent entirely (older stub stores in tests): must not throw
  const vm2 = { ...vm, $store: { state: { todo: { todoList: [{ taskId: 'a' }] } }, getters: {} } }
  assert.doesNotThrow(() => buildTaskMenu(vm2, { taskId: 'a' }, { winbind: true }))
})

test('i18n: statsJ.winbind keys exist paired in zh and en shards', async () => {
  const { lookupMessage } = await import('../../../../renderer/js/i18n/index.js')
  const KEYS = [
    'statsJ.winbind.bound', 'statsJ.winbind.boundFailed', 'statsJ.winbind.activated',
    'statsJ.winbind.notFound', 'statsJ.winbind.ambiguous', 'statsJ.winbind.activateFailed',
    'statsJ.winbind.flashed', 'statsJ.winbind.unbound', 'statsJ.winbind.identifyFailed',
    'statsJ.winbind.adapterUnavailable', 'statsJ.winbind.activateMenu', 'statsJ.winbind.unbindMenu',
    'statsJ.winbind.badgeTip', 'statsJ.winbind.unbindTip'
  ]
  for (const k of KEYS) {
    const zh = lookupMessage(k, 'zh-CN')
    const en = lookupMessage(k, 'en-US')
    assert.ok(typeof zh === 'string' && zh && zh !== k, k + ' missing in zh shard')
    assert.ok(typeof en === 'string' && en && en !== k, k + ' missing in en shard')
  }
})

test('WinBindBadge.vue: click activates, close-x unbinds, renders processName', async () => {
  const fs = await import('node:fs')
  const src = fs.readFileSync(new URL('../../../../renderer/js/components/WinBindBadge.vue', import.meta.url), 'utf8')
  assert.match(src, /ref\.processName/, 'shows processName')
  assert.match(src, /winbind\/activate/, 'click = activate')
  assert.match(src, /winbind\/unbind/, 'x = unbind')
  assert.match(src, /close-x/, 'x reuses the close-x system')
})
