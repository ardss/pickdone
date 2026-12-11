/**
 * Pins that the updater auto-download setting fails CLOSED when the user's opt-out state is
 * UNKNOWABLE: a config read failure must never auto-download updates while
 * autoDownloadUpdates=false may be on file.
 * - An opted-out readable config keeps auto-download OFF.
 * - A missing config keeps the defaults-on default (first install, not a fail-open).
 * - A corrupt config that FAILS to quarantine: auto-download is refused (fail CLOSED).
 * - A corrupt config that quarantines successfully: defaults apply (documented residual, default on).
 * Module isolation: config-store carries module-level mutable state (_readFailed, set when a
 * quarantine rename fails) with no public reset, so each test loads a fresh module instance.
 * Isolation: plain node; electron-updater / electron / electron-log stubbed; config-store pointed at a
 * fresh temp dir via __setConfigDir; never the real %APPDATA%. Run directly.
 * Run: node --test test/updater-fail-closed.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const Module = require_('module')

const autoUpdaterStub = { autoDownload: null, isUpdaterActive: () => false }
const stubs = {
  electron: { app: { getPath: () => os.tmpdir(), isPackaged: false } },
  'electron-updater': { autoUpdater: autoUpdaterStub },
  'electron-log': { info () {}, warn () {}, error () {} },
}
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (stubs[request]) return stubs[request]
  return origLoad.call(this, request, parent, isMain)
}
process.on('exit', () => { Module._load = origLoad })

// Module isolation (2026-09-28 fix): config-store carries module-level mutable state
// (_readFailed, set when a quarantine rename fails) with no public reset. The quarantine-
 // failed test legitimately leaves _readFailed=true; without a fresh module instance the
 // NEXT test's readConfig hits the D10 gate `if (_readFailed) return` in quarantineConfig,
 // never clears the flag, and the "quarantine succeeded" assertions see stale state
 // (isReadFailed()===true) — the red that stayed invisible while this dir was undiscovered.
// Both modules are re-required per test so updater's destructured isReadFailed binding is
// fresh too (it captures the flag getter at module load).
let updater = null
let configStore = null
function freshModules () {
  for (const m of Object.keys(require_.cache)) {
    if (m.endsWith('config-store.js') || m.endsWith('updater.js')) delete require_.cache[m]
  }
  configStore = require_('../../../src/main/config-store.js')
  updater = require_('../../../src/main/updater.js')
}

function freshDir () { return fs.mkdtempSync(path.join(os.tmpdir(), 'upd-failclosed-')) }

test('opted-out readable config keeps auto-download OFF (existing behavior preserved)', () => {
  freshModules()
  const dir = freshDir()
  configStore.__setConfigDir(dir)
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ autoDownloadUpdates: false }))
  updater.syncAutoDownload()
  assert.equal(autoUpdaterStub.autoDownload, false, 'an explicit opt-out must be honored')
})

test('missing config keeps the defaults-on default (first install, not a fail-open)', () => {
  configStore.__setConfigDir(freshDir())
  updater.syncAutoDownload()
  assert.equal(autoUpdaterStub.autoDownload, true, 'no config = no opt-out = default on')
})

test('corrupt config that FAILS to quarantine: auto-download is refused (fail CLOSED)', () => {
  freshModules()
  const dir = freshDir()
  configStore.__setConfigDir(dir)
  // config.json is a DIRECTORY (read EISDIR) and the quarantine target .bad exists as a
  // non-empty directory too (rename fails) — config-store sets _readFailed=true.
  fs.mkdirSync(path.join(dir, 'config.json'))
  fs.mkdirSync(path.join(dir, 'config.json.bad'))
  fs.writeFileSync(path.join(dir, 'config.json.bad', 'evidence.txt'), 'x')
  assert.equal(configStore.isReadFailed(), false, 'precondition: clean state')
  updater.syncAutoDownload()
  assert.equal(configStore.isReadFailed(), true, 'precondition: quarantine failed, reads known-broken')
  assert.equal(autoUpdaterStub.autoDownload, false,
    'THE FIX: with a known-failed config read the updater must NOT auto-download (pre-fix: true)')
})

test('corrupt config that quarantines successfully: defaults apply (documented residual, default on)', () => {
  freshModules()
  const dir = freshDir()
  configStore.__setConfigDir(dir)
  fs.writeFileSync(path.join(dir, 'config.json'), '{ truncated json')
  updater.syncAutoDownload()
  assert.equal(configStore.isReadFailed(), false)
  assert.equal(fs.existsSync(path.join(dir, 'config.json.bad')), true, 'evidence quarantined')
  assert.equal(autoUpdaterStub.autoDownload, true, 'residual: defaults-on matches the app-wide config semantics (documented)')
})
