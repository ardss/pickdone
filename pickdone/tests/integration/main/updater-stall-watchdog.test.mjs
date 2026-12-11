/**
 * Issue #229 regression: the update-download stall watchdog must survive an EARLY timer
 * delivery. Node can fire a setTimeout callback ~1ms before its deadline (millisecond
 * quantization on loaded CI runners). The old one-shot anonymous callback returned without
 * re-arming in that case — the watchdog was permanently consumed and status stayed
 * 'downloading' forever. These tests pin that an early fire re-arms and the watchdog still
 * transitions to 'error'.
 *
 * Run: node --test tests/integration/main/updater-stall-watchdog.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import Module from 'node:module'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ROOT = path.join(import.meta.dirname, '..', '..', '..')
const sleep = ms => new Promise(r => setTimeout(r, ms))

// Stub electron/electron-updater so the main-process module loads under plain node:test.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-watchdog-'))
let autoUpdaterStub = null
const ELECTRON_STUB = { app: { getPath: () => TMP, getVersion: () => '0.0.0-test' } }
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return ELECTRON_STUB
  if (request === 'electron-updater') return { autoUpdater: autoUpdaterStub }
  return origLoad.call(this, request, parent, isMain)
}
process.on('exit', () => { Module._load = origLoad })

function freshUpdater (stub) {
  autoUpdaterStub = stub
  const resolved = require.resolve(path.join(ROOT, 'src', 'main', 'updater.js'))
  delete require.cache[resolved]
  return require(resolved)
}

test('#229: an early-fired watchdog timer re-arms and still transitions downloading -> error', async () => {
  process.env.PICKDONE_UPDATER_STALL_MS = '100'
  process.env.PICKDONE_UPDATER_RETRY_MS = '10'
  try {
    let availHandler = null
    const autoUpdater = {
      isUpdaterActive: () => true,
      autoDownload: true,
      on: (evt, fn) => { if (evt === 'update-available') availHandler = fn },
      checkForUpdates: async () => ({}),
      downloadUpdate: async () => ({}),
      quitAndInstall: () => {},
    }
    const updater = freshUpdater(autoUpdater)
    updater.init(null)
    const realNow = Date.now
    availHandler({ version: '9.9.9' })
    assert.equal(updater.getStatus().status, 'downloading')
    // Deterministic early-fire lever: run the wall clock 50ms BEHIND from now on. The timer
    // still fires at (or after) its nominal deadline, but the elapsed check inside the
    // callback reads ~half the window — the "delivered early relative to the deadline" state
    // quantized timers produce on loaded runners (the old one-shot code returned here without
    // re-arming and the watchdog died).
    Date.now = () => realNow.call(Date) - 50
    try {
      // No download-progress ever fires. Under the OLD one-shot code the timer fires at T+100
      // with elapsed computed as 99ms -> guard returns without re-arming -> status stays
      // 'downloading' forever (RED). With the fix it re-arms ~1ms and errors.
      const deadline = realNow.call(Date) + 5000
      while (updater.getStatus().status !== 'error' && realNow.call(Date) < deadline) await sleep(10)
      assert.equal(updater.getStatus().status, 'error',
        'RED before the #229 fix: an early-fired timer consumed the one-shot watchdog; status stayed downloading forever')
      assert.match(updater.getStatus().info.message, /stalled/, 'the stall reason must surface through the honest-status path')
    } finally {
      Date.now = realNow
    }
  } finally {
    delete process.env.PICKDONE_UPDATER_STALL_MS
    delete process.env.PICKDONE_UPDATER_RETRY_MS
  }
})

test('#229: watchdog still errors on a genuine full-window stall (no early fire)', async () => {
  process.env.PICKDONE_UPDATER_STALL_MS = '80'
  process.env.PICKDONE_UPDATER_RETRY_MS = '10'
  try {
    let availHandler = null
    const autoUpdater = {
      isUpdaterActive: () => true,
      autoDownload: true,
      on: (evt, fn) => { if (evt === 'update-available') availHandler = fn },
      checkForUpdates: async () => ({}),
      downloadUpdate: async () => ({}),
      quitAndInstall: () => {},
    }
    const updater = freshUpdater(autoUpdater)
    updater.init(null)
    availHandler({ version: '9.9.9' })
    assert.equal(updater.getStatus().status, 'downloading')
    const deadline = Date.now() + 5000
    while (updater.getStatus().status !== 'error' && Date.now() < deadline) await sleep(10)
    assert.equal(updater.getStatus().status, 'error', 'a real zero-progress stall must still fail through the watchdog')
  } finally {
    delete process.env.PICKDONE_UPDATER_STALL_MS
    delete process.env.PICKDONE_UPDATER_RETRY_MS
  }
})
