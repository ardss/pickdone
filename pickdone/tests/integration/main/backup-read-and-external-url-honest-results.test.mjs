/** Handler result contracts (backup read, external url):
 *  - read-critical-state-backup: EACCES/EBUSY on an EXISTING critical backup surfaces as a
 *    thrown read error, not as "no backup exists" (null). Only ENOENT returns null.
 *  - open-external-url: honest result — an unsafe scheme throws, an opened URL returns true,
 *    a shell rejection resolves {ok:false}.
 * Harness: the electron stub is installed before the handler modules load and stays for the whole
 * file (electron-updater reads require('electron').app at require time); the shell spy is
 * swapped per test.
 * Run: node --test tests/integration/main/backup-read-and-external-url-honest-results.test.mjs */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Module = require('module')

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd10-handlers-'))
// electron is a path string under plain node, and electron-updater reads require('electron').app at
// REQUIRE time (system.js → ../updater → electron-updater) — the stub must be installed before the
// handler modules load, for the whole file. The shell spy is swapped per test via SHELL_SPY.
let SHELL_SPY = { opened: [], openExternalImpl: null }
const ELECTRON_STUB = {
  app: { getPath: () => TMP, getVersion: () => '0.0.0-test' },
  Notification: class { show () {} },
  shell: {
    openExternal: async u => {
      if (SHELL_SPY.openExternalImpl) return SHELL_SPY.openExternalImpl(u)
      SHELL_SPY.opened.push(u)
    },
    openPath: async () => ''
  }
}
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return ELECTRON_STUB
  if (request === 'electron-updater') return { autoUpdater: { on: () => {}, checkForUpdates: async () => {}, downloadUpdate: async () => {}, quitAndInstall: () => {}, isUpdaterActive: () => false } }
  return origLoad.call(this, request, parent, isMain)
}
process.on('exit', () => { Module._load = origLoad })

const backupHandlers = require('../../../src/main/handlers/backup.js')
const systemHandlers = require('../../../src/main/handlers/system.js')

const MAIN_WC = { id: 'main-wc' }
const eMain = { sender: MAIN_WC }
const noop = () => {}
const ctxBase = {
  isLocked: () => false,
  app: { getPath: () => TMP },
  getMainWindow: () => ({ webContents: MAIN_WC, isDestroyed: () => false }),
  isSafeExternal: url => typeof url === 'string' && /^https?:\/\//i.test(url),
  allowWithinRate: () => true,
  i18n: { mt: k => k },
  log: { warn: noop, error: noop, info: noop }
}

test('read-critical-state-backup — ENOENT returns null, EACCES throws a read error', () => {
  const handlers = backupHandlers(ctxBase)
  // W62 F2: the read is chunked via fd (readFileTextChunked in handlers/backup.js) instead of
  // readFileSync — inject the coded failures at openSync, the channel the handler now takes
  // (same error objects, same classification contract: ENOENT → null empty state, EACCES → throw).
  const origOpen = fs.openSync
  // missing file → null (normal empty state, unchanged)
  const missingErr = new Error('nope'); missingErr.code = 'ENOENT'
  fs.openSync = () => { throw missingErr }
  try { assert.equal(handlers['read-critical-state-backup'](eMain), null) } finally { fs.openSync = origOpen }
  // locked/AV-blocked EXISTING backup → must THROW, never masquerade as "no backup"
  const eacces = new Error('EACCES: permission denied'); eacces.code = 'EACCES'
  fs.openSync = () => { throw eacces }
  try {
    assert.throws(() => handlers['read-critical-state-backup'](eMain), /unreadable/,
      'red before the fix: blanket catch returned null for a real disaster-recovery asset')
  } finally { fs.openSync = origOpen }
})

test('open-external-url — unsafe scheme rejects, https resolves true, shell rejection resolves {ok:false}', async () => {
  SHELL_SPY = { opened: [], openExternalImpl: null }
  const handlers = systemHandlers({ ...ctxBase })
  // handler is async (m2 2026-10-09): guard rejections surface via the promise, ipcRenderer.invoke
  // callers see the same rejection they always did — but it can no longer escape synchronously.
  await assert.rejects(() => handlers['open-external-url'](eMain, 'javascript:alert(1)'), /unsafe external url/,
    'red before the fix: unsafe scheme silently returned undefined')
  await assert.rejects(() => handlers['open-external-url'](eMain, undefined), /unsafe external url/)
  assert.equal(SHELL_SPY.opened.length, 0, 'unsafe scheme never reaches the OS shell')
  const r = await handlers['open-external-url'](eMain, 'https://example.com/release-notes')
  assert.equal(r, true, 'opened URL returns an honest true (was undefined)')
  assert.deepEqual(SHELL_SPY.opened, ['https://example.com/release-notes'])
  // m2 2026-10-09: the handler awaits shell.openExternal — an OS-level rejection (no protocol
  // handler, group policy) must resolve {ok:false,error}, not fire unhandledRejection while
  // the renderer was told the open succeeded.
  SHELL_SPY.openExternalImpl = async () => { throw new Error('no protocol handler') }
  const bad = await handlers['open-external-url'](eMain, 'https://example.com/blocked')
  assert.deepEqual(bad, { ok: false, error: 'no protocol handler' }, 'shell rejection becomes an honest failure result')
})
