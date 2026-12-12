/* Two main-process rules:
 *   Rule 1  tomato-float.js rebuildAfterHandshakeFailure honors the user's close intent: when the
 *          float page never delivers the render handshake and the user hides()/dock()s the float
 *          inside the 10s watch window, a present close intent (dockedToTray ||
 *          isUserClosed()) takes a silent drop path — destroy only, no reopen, no marker clear
 *          (dockedToTray and the tomatoFloatClosedByUser persisted marker stay untouched); the
 *          next explicit open lazily rebuilds. The DB-not-open branch of isUserClosed()
 *          (returns false) keeps its semantics: rebuild proceeds.
 *   Rule 2  handlers/system.js 'notification' rate-cap warn never dereferences e.sender.id
 *          bare (same guard shape as allowWithinRatePerSender) — the warn degrades instead of
 *          throwing on a sender-less event.
 * Run: node --test tests/unit/main/float-rebuild-honors-close-intent.test.mjs
 */
import { fixtureDir } from '../../support/fixture-dir.mjs'
import { test, vi, afterEach } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'

const require = createRequire(import.meta.url)
const Module = require('module')

const TMP = fixtureDir('w22-float-')

/** create()-capable BrowserWindow stub: EventEmitter surface + the handful of window APIs
 *  tomato-float touches, so reopen()/show() really build a window and the load-guard wiring
 *  inside create() can be driven with fake timers. */
const createdWindows = []
class StubWebContents extends EventEmitter {
  isLoadingMainFrame () { return false }
  setWindowOpenHandler () {}
  setBackgroundThrottling () {}
  getURL () { return 'app://app/renderer-dist/index.html#/__tomato-float' }
}
class StubBrowserWindow extends EventEmitter {
  constructor (opts) {
    super()
    this.opts = opts
    this._destroyed = false
    this._visible = false
    this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }
    this.webContents = new StubWebContents()
    this.ignoreCalls = []
    this.loadURLCalls = []
    createdWindows.push(this)
  }
  isDestroyed () { return this._destroyed }
  isVisible () { return this._visible }
  showInactive () { this._visible = true }
  hide () { this._visible = false }
  destroy () { this._destroyed = true; this.emit('closed') }
  setBounds (b) { this.bounds = { ...this.bounds, ...b } }
  getBounds () { return { ...this.bounds } }
  setIgnoreMouseEvents (ignore) { this.ignoreCalls.push(ignore) }
  setAlwaysOnTop () {}
  setVisibleOnAllWorkspaces () {}
  setMenu () {}
  getTitle () { return '' }
  setTitle () {}
  loadURL (url) { this.loadURLCalls.push(url); return Promise.resolve() }
}

const electronStub = {
  app: { getPath: () => TMP, isPackaged: false, getVersion: () => '0.0.0' },
  BrowserWindow: StubBrowserWindow,
  ipcMain: { handle: () => {}, on: () => {} },
  Notification: class { on () {} show () {} },
  shell: { openExternal: async () => {}, openPath: () => {} },
  screen: {
    getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1048 } }),
    getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1048 } }],
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    on () {},
  },
}
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub
  return origLoad.call(this, request, parent, isMain)
}
process.on('exit', () => { Module._load = origLoad })

const tomatoFloat = require('../../../src/main/tomato-float.js')
const db = require('../../../src/main/db.js')

const sleep = ms => new Promise(ok => setTimeout(ok, ms))
// [load-budget 2026-10-31] the rebuild timer fires at 500ms; the old sleep(700) left a 200ms
// margin that CI load regularly ate. Polls below replace the bare sleeps:
//   absence cases poll until the BAD condition appears (fail fast) or a window that comfortably
//   outlives the 500ms timer elapses; the positive case polls until the reopen lands (5s cap).
const WAIT_REOPEN_WINDOW = 900

/** Minimal stub window good enough for dock()/stopDrag()/stopHitPoll()/applyIgnore/destroy paths. */
function makeStubWin () {
  const win = {
    destroyed: false,
    destroyedCount: 0,
    isDestroyed: () => win.destroyed,
    isVisible: () => false,
    hide () {},
    destroy () { win.destroyed = true; win.destroyedCount++ },
    setIgnoreMouseEvents () {},
    setBounds () {},
    getBounds: () => ({ x: 0, y: 0, width: 240, height: 320 }),
    webContents: { isLoadingMainFrame: () => true, once () {}, removeListener () {} },
  }
  return win
}

/** Pin the db surface tomato-float reads for the close marker, per test. */
function stubDb ({ open, getMeta, calls }) {
  const origIsOpen = db.isOpen
  const origCall = db.call
  db.isOpen = () => open
  db.call = (op, params) => {
    if (calls) calls.push([op, params])
    if (op === 'getMeta') return getMeta ? getMeta(params) : null
    return undefined
  }
  return () => { db.isOpen = origIsOpen; db.call = origCall }
}

/* ---------- Fix 1: user close intent survives a handshake-failure rebuild ---------- */

test('docked float + handshake timeout → silent drop (no reopen, dock state and marker untouched)', async () => {
  tomatoFloat.crashRebuild.reset()
  const dbCalls = []
  const restoreDb = stubDb({ open: true, getMeta: () => null, calls: dbCalls })
  const win = makeStubWin()
  tomatoFloat.__forceWin(win)
  tomatoFloat.dock() // user intent #1: docked to tray
  assert.equal(tomatoFloat.isDocked(), true)

  const origReopen = tomatoFloat.reopen
  let reopens = 0
  tomatoFloat.reopen = () => { reopens++; return true }
  try {
    tomatoFloat.__rebuildAfterHandshakeFailure('render-handshake-timeout')
    assert.equal(win.destroyed, true, 'dead window is still destroyed')
    for (let t0 = Date.now(); Date.now() - t0 < WAIT_REOPEN_WINDOW && reopens === 0;) await sleep(25)
    assert.equal(reopens, 0, 'RED before the fix: reopen() ran and un-docked + cleared the close marker')
    assert.equal(tomatoFloat.isDocked(), true, 'docked state survives the failure path')
    assert.ok(!dbCalls.some(([op, p]) => op === 'deleteMeta' && p && p[0] === 'tomatoFloatClosedByUser'),
      'the persisted close marker is never deleted by the failure path')
    assert.equal(tomatoFloat.crashRebuild.count, 0, 'the silent drop does not consume the rebuild budget')
  } finally {
    tomatoFloat.reopen = origReopen
    restoreDb()
    tomatoFloat.__clearWin()
    tomatoFloat.crashRebuild.reset()
  }
  // leave module state clean: undock clears dockedToTray (win already cleared → lazy show via reopen)
  const origReopen2 = tomatoFloat.reopen
  tomatoFloat.reopen = () => true
  try { tomatoFloat.undock() } finally { tomatoFloat.reopen = origReopen2 }
  assert.equal(tomatoFloat.isDocked(), false, 'cleanup: module back to undocked')
})

test('persisted user-closed marker + handshake timeout → silent drop (no reopen, no deleteMeta)', async () => {
  tomatoFloat.crashRebuild.reset()
  const dbCalls = []
  const restoreDb = stubDb({ open: true, getMeta: () => '1', calls: dbCalls }) // user intent #2: closed marker in DB
  const win = makeStubWin()
  tomatoFloat.__forceWin(win)
  assert.equal(tomatoFloat.isUserClosed(), true)

  const origReopen = tomatoFloat.reopen
  let reopens = 0
  tomatoFloat.reopen = () => { reopens++; return true }
  try {
    tomatoFloat.__rebuildAfterHandshakeFailure('render-handshake-timeout')
    assert.equal(win.destroyed, true, 'dead window destroyed, rebuild deferred to the next explicit open')
    for (let t0 = Date.now(); Date.now() - t0 < WAIT_REOPEN_WINDOW && reopens === 0;) await sleep(25)
    assert.equal(reopens, 0, 'no auto reopen while the user-closed marker stands')
    assert.ok(!dbCalls.some(([op]) => op === 'deleteMeta'), 'marker not cleared behind the user\'s back')
  } finally {
    tomatoFloat.reopen = origReopen
    restoreDb()
    tomatoFloat.__clearWin()
    tomatoFloat.crashRebuild.reset()
  }
})

test('no close intent → behavior unchanged (destroy + delayed reopen; DB-not-open keeps isUserClosed=false semantics)', async () => {
  tomatoFloat.crashRebuild.reset()
  // DB not initialized (early startup / bare env): isUserClosed() must read false → rebuild proceeds
  const restoreDb = stubDb({ open: false, getMeta: () => { throw new Error('should not be called') } })
  const win = makeStubWin()
  tomatoFloat.__forceWin(win)
  assert.equal(tomatoFloat.isUserClosed(), false, 'DB-not-open branch keeps returning false')

  const origReopen = tomatoFloat.reopen
  let reopens = 0
  tomatoFloat.reopen = () => { reopens++; return true }
  try {
    tomatoFloat.__rebuildAfterHandshakeFailure('render-handshake-timeout')
    assert.equal(win.destroyed, true)
    for (let t0 = Date.now(); reopens < 1 && Date.now() - t0 < 5000;) await sleep(25)
    assert.equal(reopens, 1, 'RED before the fix would pass here too: the rebuild path is unchanged without user intent')
  } finally {
    tomatoFloat.reopen = origReopen
    restoreDb()
    tomatoFloat.__clearWin()
    tomatoFloat.crashRebuild.reset()
  }
})

/* ---------- Fix 2: notification rate-cap warn guards a sender-less event ---------- */

test('notification handler rate-cap warn never dereferences e.sender.id bare', async () => {
  // source-level anchor: the warn uses the same guard shape as allowWithinRatePerSender (:31)
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/main/handlers/system.js'), 'utf8')
  assert.ok(src.includes("log.warn('[IPC] notification rate-capped, sender:', e && e.sender && e.sender.id)"),
    'RED before the fix: bare e.sender.id at the notification rate-cap warn')

  // behavioral: a sender-less event must degrade to the warn, never throw
  const handlers = require('../../../src/main/handlers/system.js')({
    isLocked: () => false,
    allowWithinRate: () => false, // force the rate-capped branch — the old bare dereference site
    i18n: { mt: k => k },
    app: electronStub.app,
    getMainWindow: () => null,
    isSafeExternal: () => true,
  })
  const ev = {} // no .sender at all
  assert.equal(handlers.notification(ev, { title: 't' }), false, 'rate-capped call returns false without throwing')
  // and a normal-shaped event still works end to end
  assert.equal(handlers.notification({ sender: { id: 7 } }, { title: 't' }), false, 'guarded event flows through the same branch')
})

/* ---------- W16 tail: exhaustion report, legacy-marker migration, flush, live window wiring ---------- */

afterEach(() => vi.useRealTimers())

const windowRef = require('../../../src/main/window-ref.js')

/** Main-window spy for the degrade channel: reportRecoveryExhausted sends 'syncEvent' here
 *  when the sync bootstrap cannot emit. Restores the registry afterwards. */
function spyMainWindow () {
  const sent = []
  windowRef.setMainWindow({ isDestroyed: () => false, webContents: { send: (ch, evt) => sent.push([ch, evt]) } })
  return { sent, restore: () => windowRef.setMainWindow(null) }
}

test('exhausted rebuild budget reports ONE float-recovery-exhausted (degrade channel) and re-arms on a user open', () => {
  tomatoFloat.crashRebuild.reset()
  const restoreDb = stubDb({ open: false, getMeta: () => { throw new Error('should not be called') } })
  const spy = spyMainWindow()
  const win = makeStubWin()
  tomatoFloat.__forceWin(win)
  const origReopen = tomatoFloat.reopen
  tomatoFloat.reopen = () => true
  try {
    tomatoFloat.crashRebuild.allow(); tomatoFloat.crashRebuild.allow(); tomatoFloat.crashRebuild.allow()
    tomatoFloat.__rebuildAfterHandshakeFailure('render-handshake-timeout')
    assert.equal(spy.sent.length, 1, 'exactly one structured report (one-shot per failure chain)')
    assert.equal(spy.sent[0][0], 'syncEvent', 'the degrade rides the existing Device-Center syncEvent channel')
    assert.equal(spy.sent[0][1].type, 'float-recovery-exhausted')
    assert.equal(spy.sent[0][1].code, 'render-handshake-timeout')
    assert.equal(win.destroyed, false, 'the exhausted path leaves the window alone — no destroy, no reopen')
    tomatoFloat.__rebuildAfterHandshakeFailure('render-handshake-timeout')
    assert.equal(spy.sent.length, 1, 'the report is latched: a second exhausted rebuild stays silent')
    // a deliberate user open re-arms the report for the NEXT failure chain (show() also refills slots)
    tomatoFloat.show()
    tomatoFloat.crashRebuild.allow(); tomatoFloat.crashRebuild.allow(); tomatoFloat.crashRebuild.allow()
    tomatoFloat.__rebuildAfterHandshakeFailure('render-handshake-timeout')
    assert.equal(spy.sent.length, 2, 'after show() the next exhausted chain reports again')
  } finally {
    tomatoFloat.reopen = origReopen
    restoreDb()
    spy.restore()
    tomatoFloat.__clearWin()
    tomatoFloat.crashRebuild.reset()
  }
})

test('when the sync bootstrap CAN emit, the structured report rides emitSyncEvent, not the window degrade', () => {
  tomatoFloat.crashRebuild.reset()
  const restoreDb = stubDb({ open: false, getMeta: () => null })
  const spy = spyMainWindow()
  const emitted = []
  const bootstrapStub = { emitSyncEvent: (type, payload) => emitted.push([type, payload]) }
  const origLoad2 = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub
    if (request === './lan-sync-bootstrap') return bootstrapStub
    return origLoad2.call(this, request, parent, isMain)
  }
  const win = makeStubWin()
  tomatoFloat.__forceWin(win)
  const origReopen = tomatoFloat.reopen
  tomatoFloat.reopen = () => true
  try {
    tomatoFloat.show() // re-arm the report latch
    tomatoFloat.crashRebuild.allow(); tomatoFloat.crashRebuild.allow(); tomatoFloat.crashRebuild.allow()
    tomatoFloat.__rebuildAfterHandshakeFailure('render-handshake-timeout')
    assert.deepEqual(emitted, [['float-recovery-exhausted', { code: 'render-handshake-timeout' }]],
      'the primary structured channel was used with the exact event contract')
    assert.equal(spy.sent.length, 0, 'the window degrade path stayed idle — emitSyncEvent answered first')
  } finally {
    Module._load = origLoad2
    tomatoFloat.reopen = origReopen
    restoreDb()
    spy.restore()
    tomatoFloat.__clearWin()
    tomatoFloat.crashRebuild.reset()
  }
})

test('legacy closed-marker migration: the first marker event rewrites sync.* and deletes the legacy key, then never again', () => {
  const dbCalls = []
  const restoreDb = stubDb({
    open: true,
    getMeta: key => (key === 'tomatoFloatClosedByUser' || key === 'sync.tomatoFloatClosedByUser') ? '1' : null,
    calls: dbCalls,
  })
  try {
    tomatoFloat.__resetClosedMarkerMigration()
    assert.equal(tomatoFloat.isUserClosed(), true, 'the marker is honored (legacy or migrated)')
    assert.ok(dbCalls.some(([op, p]) => op === 'setMeta' && p[0] === 'sync.tomatoFloatClosedByUser' && p[1] === '1'),
      'the legacy value was rewritten under the sync.* machine-local key through the bus')
    assert.ok(dbCalls.some(([op, p]) => op === 'deleteMeta' && (p === 'tomatoFloatClosedByUser' || (Array.isArray(p) && p[0] === 'tomatoFloatClosedByUser'))),
      'the legacy key was deleted after the rewrite')
    const writesAfterFirst = dbCalls.filter(([op]) => op === 'setMeta' || op === 'deleteMeta').length
    tomatoFloat.isUserClosed()
    assert.equal(dbCalls.filter(([op]) => op === 'setMeta' || op === 'deleteMeta').length, writesAfterFirst,
      'the migration is one-shot: the next marker read rewrites nothing')
    // nothing to migrate: the marker flips migrated WITHOUT any bus traffic
    dbCalls.length = 0
    const restoreDb2 = stubDb({ open: true, getMeta: () => null, calls: dbCalls })
    try {
      tomatoFloat.__resetClosedMarkerMigration()
      assert.equal(tomatoFloat.isUserClosed(), false, 'no legacy marker → not closed')
      assert.equal(dbCalls.some(([op]) => op === 'setMeta' || op === 'deleteMeta'), false,
        'a null legacy key migrates silently (flag flip only, no writes)')
    } finally { restoreDb2() }
  } finally { restoreDb() }
})

test('flushNow(): in-place setBounds repaint flush on a live window; a destroyed window is skipped cleanly', () => {
  const flushes = []
  const win = {
    destroyed: false,
    isDestroyed: () => win.destroyed,
    getBounds: () => ({ x: 5, y: 6, width: 240, height: 320 }),
    setBounds: b => flushes.push(b),
  }
  tomatoFloat.__forceWin(win)
  assert.equal(tomatoFloat.flushNow(), true)
  assert.deepEqual(flushes, [{ x: 5, y: 6, width: 240, height: 320 }], 'the flush repaints with the CURRENT bounds, not defaults')
  win.destroyed = true
  assert.equal(tomatoFloat.flushNow(), true, 'a destroyed window still answers true — the flush is best-effort')
  assert.equal(flushes.length, 1, 'no repaint was attempted on the dead window')
  tomatoFloat.__clearWin()
})

test('live window wiring: a missing render handshake past 2×timeout drives the bounded rebuild to the exhausted report', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  tomatoFloat.crashRebuild.reset()
  const restoreDb = stubDb({ open: false, getMeta: () => null })
  const spy = spyMainWindow()
  try {
    tomatoFloat.show() // real reopen → real create() → the load-guard wiring inside the stub window
    const win = createdWindows[createdWindows.length - 1]
    assert.equal(win.loadURLCalls.length, 1, 'create() loaded the float route once')
    assert.equal(tomatoFloat.isVisible(), true, 'the fresh float is shown inactive immediately (page already loaded in the stub)')
    // exhaust the rebuild budget, then let the armed handshake watch fire: no handshake ever
    // arrived (create() reset the tracking), so the arrow routes into the bounded rebuild → exhausted
    tomatoFloat.crashRebuild.allow(); tomatoFloat.crashRebuild.allow(); tomatoFloat.crashRebuild.allow()
    win.webContents.emit('did-finish-load') // "successful" load arms the 10s handshake watch
    vi.advanceTimersByTime(11_000)
    assert.equal(spy.sent.length, 1, 'the onHandshakeTimeout arrow reached reportRecoveryExhausted')
    assert.equal(spy.sent[0][1].code, 'render-handshake-timeout')
    assert.equal(win._destroyed, false, 'the exhausted rebuild does not destroy the window')
    assert.equal(tomatoFloat.crashRebuild.count, 3, 'the exhausted check consumed no extra slot')
    win.destroy() // 'closed' resets the module window state + kills the poll
  } finally {
    restoreDb()
    spy.restore()
    tomatoFloat.__clearWin()
    tomatoFloat.crashRebuild.reset()
  }
})

test('live window wiring: main-frame load failures retry (onRetry) then exhaust into destroy (onExhausted) with the guard report', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  tomatoFloat.crashRebuild.reset()
  const restoreDb = stubDb({ open: false, getMeta: () => null })
  const spy = spyMainWindow()
  try {
    tomatoFloat.show()
    const win = createdWindows[createdWindows.length - 1]
    const fail = () => win.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'app://app/renderer-dist/index.html#/__tomato-float', true)
    // 5 retries (guard default), each reloading after 400ms × attempt
    for (let i = 1; i <= 5; i++) {
      fail()
      vi.advanceTimersByTime(400 * i)
    }
    assert.equal(win.loadURLCalls.length, 6, 'initial load + 5 reloads (onRetry ran before each)')
    // 6th failure: retries exhausted → guard report (degrade channel) + onExhausted + destroy
    fail()
    assert.equal(spy.sent.length, 1, 'the guard reported its own exhaustion over the syncEvent degrade channel')
    assert.equal(spy.sent[0][1].code, 'load-guard-retries-exhausted')
    assert.equal(win._destroyed, true, 'onExhausted ended in the destroy — the next show() lazily rebuilds')
    assert.equal(tomatoFloat.isPanelOpen(), false, "'closed' reset the panel state for the next window instance")
    win.destroy() // idempotent for the stub, keeps module state clean
  } finally {
    restoreDb()
    spy.restore()
    tomatoFloat.__clearWin()
    tomatoFloat.crashRebuild.reset()
  }
})

test("live window wiring: 'restore' after the hit poll stopped restarts it (ensureHitPoll)", () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  tomatoFloat.crashRebuild.reset()
  const restoreDb = stubDb({ open: false, getMeta: () => null })
  try {
    tomatoFloat.show()
    const win = createdWindows[createdWindows.length - 1]
    vi.advanceTimersByTime(40) // one live poll tick against the default (far from cursor) bounds
    assert.equal(win.ignoreCalls[win.ignoreCalls.length - 1], true, 'the poll is live: a tick applied click-through for the far cursor')
    // user hides the float: hide() stops the poll and restores full click-through
    tomatoFloat.hide()
    assert.equal(win.ignoreCalls[win.ignoreCalls.length - 1], true)
    // park the float so the CARD STRIP (bottom 86 DIP of the closed panel) covers the cursor (0,0)
    win.setBounds({ x: 0, y: -(320 - 86), width: 240, height: 320 })
    win._visible = true // the OS restore we are simulating
    win.emit('restore') // the ensureHitPoll arrow
    vi.advanceTimersByTime(40) // one poll tick: cursor (0,0) is inside the card strip now
    assert.equal(win.ignoreCalls[win.ignoreCalls.length - 1], false,
      'the resumed poll re-enabled mouse events over the card — ensureHitPoll restarted the stopped poll')
    win.destroy()
  } finally {
    restoreDb()
    tomatoFloat.__clearWin()
    tomatoFloat.crashRebuild.reset()
  }
})
