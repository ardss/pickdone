/** Missing-file guard (feature: LAN-synced attachments — metadata rows arrive before the
 * file is pulled): open-file / download-file-and-open / save-upload-file-to-download all
 * return a structured {missing:true, name} result for a local:// url whose file is absent,
 * instead of silently "succeeding" or throwing a raw ENOENT. Present files keep the old
 * behavior (open → true / copied path).
 * Run: node --test tests/integration/main/att-missing-guard.test.mjs */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Module } from 'node:module'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)

test('attachment handlers: absent local:// files answer a structured missing result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'att-guard-'))
  const origLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return { app: { getPath: () => dir }, dialog: {}, shell: { openPath: () => { opened = true; return '' }, openExternal: async () => {} } }
    return origLoad.call(this, request, parent, isMain)
  }
  let opened = false
  // [w65 F3 anchor update] W50 F2 added the main-window sender gate to open-file; the fixture must
  // present a legitimate main-window sender (webContents identity + isDestroyed) or the capability
  // guard rejects before the file logic runs.
  const mainWC = { id: 1 }
  const mainWindow = { isDestroyed: () => false, webContents: mainWC }
  const mainEvent = { sender: mainWC }
  try {
    const mod = require('../../../src/main/handlers/attachments.js')
    const h = mod({ isLocked: () => false, isSafeExternal: u => /^https?:/i.test(u), getMainWindow: () => mainWindow, broadcastWhiteNoiseUpdated: () => {} })
    const url = 'local://' + encodeURIComponent('present.png')
    mkdirSync(join(dir, 'files'), { recursive: true })
    writeFileSync(join(dir, 'files', 'present.png'), 'x') // attachDir() = <userData>/files
    // present file: old behavior preserved
    assert.equal(await h['open-file'](mainEvent, url), true)
    assert.equal(opened, true)
    // absent file: structured missing result (r3 2026-09-28: download-file-and-open /
    // save-upload-file-to-download are DELETED dead channels — only open-file remains)
    const r = await h['open-file'](mainEvent, url.replace('present', 'absent'))
    assert.ok(r && r.missing === true, 'open-file must report missing')
    assert.equal(r.name, 'absent.png')
    assert.equal('download-file-and-open' in h, false, 'dead channel must stay deleted')
    assert.equal('save-upload-file-to-download' in h, false, 'dead channel must stay deleted')
  } finally {
    Module._load = origLoad
    rmSync(dir, { recursive: true, force: true })
  }
})
