/**
 * Behavior tests for Settings -> AI IPC handlers (src/main/handlers/settings.js) and
 * float-window strip guard (src/main/handlers/shared.js).
 * Run: node --test tests/integration/main/settings-ai-handlers.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

function loadHandlers (tmpDir) {
  const electron = {
    app: { getPath: () => tmpDir, setLoginItemSettings: () => {} },
    ipcMain: { handle: () => {} }
  }
  const Module = require('node:module')
  const origLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electron
    if (request === 'electron-log') return { warn: () => {}, info: () => {}, error: () => {} }
    return origLoad.call(this, request, parent, isMain)
  }
  try {
    const configStore = require('../../../src/main/config-store')
    configStore.__setConfigDir(tmpDir, tmpDir)
    const mainFake = { webContents: { id: 1 }, isDestroyed: () => false, setTitle: () => {} }
    const ctx = {
      readConfig: configStore.readConfig,
      writeConfig: configStore.writeConfig,
      app: electron.app,
      getMainWindow: () => mainFake,
      applyShortcuts: () => {},
      rebuildTrayMenu: () => {},
      getTray: () => null
    }
    const makeHandlers = require('../../../src/main/handlers/settings')
    return { handlers: makeHandlers(ctx), mainFake }
  } finally {
    Module._load = origLoad
  }
}

test('ai IPC channels reject non-main windows and toggle aiAllowWrite cleanly for main window', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-ai-ipc-'))
  try {
    fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ appLocale: 'en-US' }))
    const { handlers, mainFake } = loadHandlers(tmp)
    const mainEvt = { sender: mainFake.webContents }
    const auxEvt = { sender: { id: 999 } }

    for (const ch of ['ai:get-status', 'ai:set-write-policy', 'ai:skill-install', 'ai:skill-uninstall', 'ai:mcp-config', 'ai:audit-log']) {
      assert.throws(() => handlers[ch](auxEvt), /forbidden: main window only/, `${ch} must reject auxiliary windows`)
    }

    const s0 = handlers['ai:get-status'](mainEvt)
    assert.equal(s0.aiAllowWrite, false)
    assert.equal(s0.skill.targets.length, 6)

    const w1 = handlers['ai:set-write-policy'](mainEvt, true)
    assert.equal(w1.aiAllowWrite, true)
    const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'))
    assert.equal(cfg.aiAllowWrite, true)

    const mcp = handlers['ai:mcp-config'](mainEvt, 'codex', true)
    assert.equal(mcp.client, 'codex')
    assert.ok(mcp.toml.includes('MCP_ALLOW_WRITES = "1"'))

    const w0 = handlers['ai:set-write-policy'](mainEvt, false)
    assert.equal(w0.aiAllowWrite, false)
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  }
})

test('float-window settings writes cannot flip aiAllowWrite', () => {
  const { stripForbiddenSettingsKeys } = require('../../../src/main/handlers/shared')
  const fromFloat = stripForbiddenSettingsKeys({ whiteNoiseVolume: 0.5, aiAllowWrite: true }, { float: true })
  assert.equal(fromFloat.aiAllowWrite, undefined)
  assert.equal(fromFloat.whiteNoiseVolume, 0.5)

  const fromMain = stripForbiddenSettingsKeys({ aiAllowWrite: true }, { float: false })
  assert.equal(fromMain.aiAllowWrite, true)
})
