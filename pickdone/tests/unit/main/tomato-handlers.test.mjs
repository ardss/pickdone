/**
 * [handlers/tomato] The sender-gated tomato IPC handler map — the channels whose owner checks
 * and main-process single-writer contracts no test ever executed:
 *   - the float-owned drag/panel trio ('start/stop-tomato-float-drag', 'set-tomato-float-panel'):
 *     only the FLOAT window's own webContents may move the card or flip its panel state;
 *   - 'show-main-from-float': float-only summon of the main window;
 *   - 'tomato-running-session' + the phase CAS trio ('tomato-claim/release/mark-phase-done'):
 *     main-or-float gate, then the real main-process single writer (injected session recorder,
 *     the REAL phase-claims singleton);
 *   - the cross-device announce read/write pair ('tomato-run-announce(s)') over an in-memory
 *     meta store wired into the REAL tomato-announce module (lock gate + oplog-backed list).
 *
 * Harness: electron stub + a forced stub float window whose webContents IS the float sender,
 * mirroring tests/unit/main/float-rebuild-honors-close-intent.test.mjs.
 * Run: node node_modules/vitest/vitest.mjs run tests/unit/main/tomato-handlers.test.mjs
 */
import { fixtureDir } from '../../support/fixture-dir.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Module = require('module')

const TMP = fixtureDir('tomato-handlers-')
const electronStub = {
  app: { getPath: () => TMP, isPackaged: false, getVersion: () => '0.0.0' },
  BrowserWindow: class {},
  ipcMain: { handle: () => {}, on: () => {} },
  nativeImage: { createFromBuffer: () => ({}) },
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
const handlersFactory = require('../../../src/main/handlers/tomato.js')
const announce = require('../../../src/main/tomato-announce.js')

const MAIN_WC = { id: 1 }
const FLOAT_WC = { id: 2 }
const FOREIGN_WC = { id: 99 }
const mainWindow = { isDestroyed: () => false, webContents: MAIN_WC }
const evMain = { sender: MAIN_WC }
const evFloat = { sender: FLOAT_WC }
const evForeign = { sender: FOREIGN_WC }

/** Stub float window good enough for isSelfSender/dragStart/dragStop/setPanelOpen. */
function forceFloatWindow () {
  const win = {
    destroyed: false,
    isDestroyed: () => win.destroyed,
    isVisible: () => false,
    hide () {},
    destroy () { win.destroyed = true },
    setIgnoreMouseEvents () {},
    setBounds () {},
    getBounds: () => ({ x: 1200, y: 500, width: 240, height: 320 }),
    webContents: FLOAT_WC,
  }
  tomatoFloat.__forceWin(win)
  return win
}

function makeHandlers ({ locked = false } = {}) {
  const calls = { transitions: [], showMainOrLock: 0, trayRebuilds: 0, trayUpdates: [] }
  const handlers = handlersFactory({
    getMainWindow: () => mainWindow,
    showMainOrLock: () => { calls.showMainOrLock++ },
    rebuildTrayMenu: () => { calls.trayRebuilds++ },
    updateTomatoTray: text => { calls.trayUpdates.push(text) },
    isLocked: () => locked,
    tomatoSession: { applyTransition: p => { calls.transitions.push(p); return { applied: true } } },
  })
  return { handlers, calls }
}

/** In-memory meta store wired into the real tomato-announce module. */
function wireAnnounceStore () {
  announce.__reset()
  const meta = new Map()
  const oplog = []
  let seq = 0
  const kicks = []
  announce.init({
    dbCall: (op, p) => {
      if (op === 'setMeta') {
        const [key, value] = p
        if (!meta.has(key)) oplog.push({ entity: 'meta', entityId: key, ts: ++seq, seq })
        meta.set(key, value)
        return true
      }
      if (op === 'getMeta') return meta.has(p) ? meta.get(p) : null
      if (op === 'syncOplogSince') return oplog.filter(r => r.seq > p.sinceSeq)
      return null
    },
    getIdentity: () => ({ deviceId: 'devA', deviceName: 'Test Box' }),
    kickRound: kind => { kicks.push(kind) },
  })
  return { meta, kicks, oplog }
}

test('float-owned drag channels: only the float window starts/stops a drag; a foreign window is refused', () => {
  const { handlers } = makeHandlers()
  forceFloatWindow()
  try {
    assert.equal(handlers['start-tomato-float-drag'](evFloat), true, 'the float itself starts dragging its card')
    assert.equal(handlers['stop-tomato-float-drag'](evFloat), true, 'the float itself stops the drag (timer cleared)')
    assert.equal(handlers['start-tomato-float-drag'](evForeign), false, 'a foreign/trapped window cannot start a drag')
    assert.equal(handlers['stop-tomato-float-drag'](evForeign), false, 'a foreign window cannot cancel a live drag')
    assert.equal(handlers['start-tomato-float-drag'](evMain), false, 'even the main window is not the float owner')
  } finally {
    tomatoFloat.__clearWin()
  }
})

test('set-tomato-float-panel: the float flips its own panel state; a foreign window cannot', () => {
  const { handlers } = makeHandlers()
  forceFloatWindow()
  try {
    assert.equal(tomatoFloat.isPanelOpen(), false)
    assert.equal(handlers['set-tomato-float-panel'](evFloat, true), true)
    assert.equal(tomatoFloat.isPanelOpen(), true, 'panel open = whole window interactive')
    assert.equal(handlers['set-tomato-float-panel'](evFloat, false), true)
    assert.equal(tomatoFloat.isPanelOpen(), false, 'collapse returns to the card-strip hit area')
    assert.equal(handlers['set-tomato-float-panel'](evForeign, true), false, 'a foreign window cannot expand the panel')
    assert.equal(tomatoFloat.isPanelOpen(), false, 'the refused call changed nothing')
  } finally {
    tomatoFloat.__clearWin()
  }
})

test('show-main-from-float: the float summons the main window; main/foreign senders do nothing', () => {
  const { handlers, calls } = makeHandlers()
  forceFloatWindow()
  try {
    handlers['show-main-from-float'](evFloat)
    assert.equal(calls.showMainOrLock, 1, 'the float double-click summons showMainOrLock (lock-screen redirect included)')
    handlers['show-main-from-float'](evMain)
    handlers['show-main-from-float'](evForeign)
    assert.equal(calls.showMainOrLock, 1, 'only the float itself may summon')
  } finally {
    tomatoFloat.__clearWin()
  }
})

test('tomato-running-session: main and float may report transitions; a foreign window is forbidden', () => {
  const { handlers, calls } = makeHandlers()
  forceFloatWindow()
  try {
    assert.deepEqual(handlers['tomato-running-session'](evMain, { status: 'start', startedAt: 123 }), { applied: true })
    assert.deepEqual(handlers['tomato-running-session'](evFloat, { status: 'clear' }), { applied: true })
    assert.deepEqual(calls.transitions, [{ status: 'start', startedAt: 123 }, { status: 'clear' }],
      'every transition lands in the main-process single writer, float-originated included')
    assert.throws(() => handlers['tomato-running-session'](evForeign, { status: 'start' }), /forbidden/,
      'a trapped window cannot forge the running-session meta row')
  } finally {
    tomatoFloat.__clearWin()
  }
})

test('phase CAS trio: one winner per phase, owner-only release, markDone closes the phase forever', () => {
  const { handlers } = makeHandlers()
  forceFloatWindow()
  try {
  const phase = 'startTomatoTime:4242'
  const won = handlers['tomato-claim-phase'](evMain, phase)
  assert.equal(won.won, true, 'the first window wins the compare-and-set')
  assert.ok(typeof won.token === 'string' && won.token.length > 0, 'the winner receives an owner token')
  assert.deepEqual(handlers['tomato-claim-phase'](evFloat, phase), { won: false, token: null },
    'the contender loses while the lease is live')
  assert.equal(handlers['tomato-release-phase'](evMain, { phase, token: 'forged' }), false,
    'a non-owner token can never delete a live claim')
  assert.equal(handlers['tomato-release-phase'](evMain, { phase, token: won.token }), true,
    'the owner token releases its own claim')
  assert.equal(handlers['tomato-release-phase'](evMain, { phase, token: won.token }), false,
    'a released claim is not releasable twice')
  // markDone: even after the lease would have expired, the phase never re-opens
  const restPhase = 'startRestTime:77'
  assert.equal(handlers['tomato-mark-phase-done'](evFloat, restPhase), true)
  assert.deepEqual(handlers['tomato-claim-phase'](evMain, restPhase), { won: false, token: null },
    'a marked-done phase loses forever, lease or not')
  assert.deepEqual(handlers['tomato-claim-phase'](evMain, 'bogus-phase'), { won: false, token: null },
    'phase strings outside the whitelisted shapes are rejected before entering the Map')
  // the whole trio is main-or-float gated
  for (const ch of ['tomato-claim-phase', 'tomato-release-phase', 'tomato-mark-phase-done']) {
    assert.throws(() => handlers[ch](evForeign, ch === 'tomato-release-phase' ? { phase, token: 'x' } : phase), /forbidden/,
      ch + ' refuses a foreign sender')
  }
  } finally {
    tomatoFloat.__clearWin()
  }
})

test('tomato-run-announces: locked reads are refused; unlocked reads list the stored announces', () => {
  wireAnnounceStore()
  const locked = makeHandlers({ locked: true })
  assert.throws(() => locked.handlers['tomato-run-announces'](), /locked/, 'the lock screen must not expose cross-device focus activity')
  const { handlers } = makeHandlers()
  assert.deepEqual(handlers['tomato-run-announces'](), [], 'no announces stored yet → empty snapshot')
})

test('tomato-run-announce: the main window composes the device announce into a synced meta row', () => {
  const { meta, kicks } = wireAnnounceStore()
  const { handlers } = makeHandlers()
  const ok = handlers['tomato-run-announce'](evMain, { status: 'running', startedAt: 1_000, plannedSec: 1500, attachTodoId: 't9', attachTodoTitle: 'Deep\nwork' })
  assert.equal(ok, true)
  const key = announce.KEY_PREFIX + 'devA'
  assert.ok(meta.has(key), 'the announce landed under this device sync.tomatoRunAnnounce-style key')
  const stored = JSON.parse(meta.get(key))
  assert.equal(stored.deviceId, 'devA')
  assert.equal(stored.deviceName, 'Test Box')
  assert.equal(stored.status, 'running')
  assert.equal(stored.plannedSec, 1500)
  assert.equal(stored.attachTodoId, 't9')
  assert.equal(stored.attachTodoTitle, 'Deepwork', 'the newline control character is stripped by the sanitize choke point')
  assert.deepEqual(kicks, ['tomato-announce'], 'announces sync immediately (kickRound fired)')
  // the read side returns the freshly stored announce through the oplog-backed list
  assert.deepEqual(handlers['tomato-run-announces']().map(a => a.deviceId), ['devA'])
})

test('tomato-run-announce: float may announce, foreign senders and the locked state are refused', () => {
  const { meta } = wireAnnounceStore()
  const { handlers } = makeHandlers()
  forceFloatWindow()
  try {
    assert.equal(handlers['tomato-run-announce'](evFloat, { status: 'idle' }), true, 'a float-originated focus writes the row too')
    assert.throws(() => handlers['tomato-run-announce'](evForeign, { status: 'running' }), /forbidden/,
      'an arbitrary window cannot forge a SYNCED meta announce row')
    const locked = makeHandlers({ locked: true })
    assert.throws(() => locked.handlers['tomato-run-announce'](evMain, { status: 'running' }), /locked/,
      'the synced write must not land while the lock is active')
    // a missing payload degrades to an IDLE announce, never a throw
    assert.equal(handlers['tomato-run-announce'](evMain, null), true, 'a null payload composes the default (idle) announce')
    assert.equal(JSON.parse(meta.get(announce.KEY_PREFIX + 'devA')).status, 'idle', 'no runtime fields → idle status')
  } finally {
    tomatoFloat.__clearWin()
    announce.__reset()
  }
})
