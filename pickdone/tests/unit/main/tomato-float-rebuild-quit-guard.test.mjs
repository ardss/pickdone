/* W79 F2: the float's destroy+delayed-reopen rebuild paths (handshake failure AND
 * render-process-gone) had NO quit guard — a crash/handshake failure right before quit
 * commitment scheduled reopen() into teardown: a fresh BrowserWindow mid-quit against a
 * closing DB, plus reopen() clearing dockedToTray / the user-closed marker (trampling
 * persisted UI state). Both paths now share scheduleFloatReopen, which checks the quit probe
 * (threaded from index.js via setQuitProbe) at ARM time and again when the timer FIRES.
 * Run: node --test tests/unit/main/tomato-float-rebuild-quit-guard.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Module = require('module')

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'w79-float-'))
const electronStub = {
  app: { getPath: () => TMP, isPackaged: false, getVersion: () => '0.0.0' },
  BrowserWindow: class {},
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
const dbStub = { isOpen: () => false, call: () => null }
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub
  if (request === '../db') return dbStub
  return origLoad.call(this, request, parent, isMain)
}
process.on('exit', () => { Module._load = origLoad })

const tomatoFloat = require('../../../src/main/tomato-float.js')

const sleep = ms => new Promise(ok => setTimeout(ok, ms))
const DELAY = 20 // injectable rebuild delay — far below the w22 WAIT_REOPEN_WINDOW polling budget

function makeStubWin () {
  const win = {
    destroyed: false,
    destroyedCount: 0,
    isDestroyed: () => win.destroyed,
    isVisible: () => true,
    destroy () { win.destroyed = true; win.destroyedCount++ },
    setIgnoreMouseEvents () {},
    setBounds () {},
    getBounds: () => ({ x: 0, y: 0, width: 240, height: 320 }),
    webContents: { isLoadingMainFrame: () => true, once () {}, removeListener () {} },
  }
  return win
}

test('W79 F2: no quit in flight → rebuild tail unchanged (destroy + delayed reopen)', async () => {
  tomatoFloat.setQuitProbe(() => false)
  const win = makeStubWin()
  tomatoFloat.__forceWin(win)
  const origReopen = tomatoFloat.reopen
  let reopens = 0
  tomatoFloat.reopen = () => { reopens++; return true }
  try {
    tomatoFloat.__floatReopen.destroyAndScheduleReopen('test', DELAY)
    assert.equal(win.destroyed, true, 'the half-dead window is still destroyed')
    for (let t0 = Date.now(); reopens < 1 && Date.now() - t0 < 5000;) await sleep(10)
    assert.equal(reopens, 1, 'behavior unchanged without quit state')
  } finally {
    tomatoFloat.reopen = origReopen
    tomatoFloat.__clearWin()
    tomatoFloat.setQuitProbe(null)
  }
})

test('W79 F2 RED: quit in flight at ARM time → destroy only, no reopen scheduled', async () => {
  tomatoFloat.setQuitProbe(() => true)
  const win = makeStubWin()
  tomatoFloat.__forceWin(win)
  const origReopen = tomatoFloat.reopen
  let reopens = 0
  tomatoFloat.reopen = () => { reopens++; return true }
  try {
    tomatoFloat.__floatReopen.destroyAndScheduleReopen('test', DELAY)
    assert.equal(win.destroyed, true, 'dead window destroyed even during quit')
    await sleep(DELAY * 4 + 50)
    assert.equal(reopens, 0, 'RED before the fix: reopen() ran mid-quit (fresh BrowserWindow against a closing DB)')
  } finally {
    tomatoFloat.reopen = origReopen
    tomatoFloat.__clearWin()
    tomatoFloat.setQuitProbe(null)
  }
})

test('W79 F2 RED: quit CONFIRMED during the rebuild delay → fire-time re-check drops the reopen', async () => {
  let quitting = false
  tomatoFloat.setQuitProbe(() => quitting)
  const win = makeStubWin()
  tomatoFloat.__forceWin(win)
  const origReopen = tomatoFloat.reopen
  let reopens = 0
  tomatoFloat.reopen = () => { reopens++; return true }
  try {
    tomatoFloat.__floatReopen.destroyAndScheduleReopen('test', DELAY)
    quitting = true // quit commitment lands inside the 500ms delay window (real code) / DELAY here
    await sleep(DELAY * 4 + 50)
    assert.equal(reopens, 0, 'RED before the fix: the armed reopen fired into teardown')
  } finally {
    tomatoFloat.reopen = origReopen
    tomatoFloat.__clearWin()
    tomatoFloat.setQuitProbe(null)
  }
})

test('W79 F2: the handshake-failure rebuild path honors the quit probe (destroy only, budget untouched)', async () => {
  tomatoFloat.crashRebuild.reset()
  tomatoFloat.setQuitProbe(() => true)
  const win = makeStubWin()
  tomatoFloat.__forceWin(win)
  const origReopen = tomatoFloat.reopen
  let reopens = 0
  tomatoFloat.reopen = () => { reopens++; return true }
  try {
    tomatoFloat.__rebuildAfterHandshakeFailure('render-handshake-timeout')
    assert.equal(win.destroyed, true, 'half-dead window destroyed')
    await sleep(300)
    assert.equal(reopens, 0, 'no rebuild reopen during quit')
  } finally {
    tomatoFloat.reopen = origReopen
    tomatoFloat.__clearWin()
    tomatoFloat.setQuitProbe(null)
    tomatoFloat.crashRebuild.reset()
  }
})
