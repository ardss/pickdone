/**
 * [extension-connect] VS Code door-file reader (vscode-extension/door-file.js) — the pure
 * half of the zero-copy "PickDone: Connect to Desktop" command.
 *
 * Pins:
 *   - the conventional per-user location per OS (same dirs the desktop publishes to);
 *   - fail-closed readDoorInfo: missing / corrupt / wrong-version / non-loopback /
 *     malformed-key files NEVER resolve to a usable key;
 *   - a valid file yields the endpoint + 48-hex key the command stores in SecretStorage;
 *   - the connect DECISION logic that extension.js drives: door file present → import
 *     (endpoint + key); absent → error text that names the fix.
 *
 * Run (from vscode-extension/): npm test
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { defaultDoorFilePath, readDoorInfo, isLoopbackHttpBase, DOOR_FILE_NAME } = require('../door-file.js')

const KEY = 'c'.repeat(48)

describe('defaultDoorFilePath (conventional per-user location)', () => {
  it('resolves the OS app-data dir of the packaged app name', () => {
    assert.equal(
      defaultDoorFilePath({ platform: 'win32', env: { APPDATA: 'D:\\Roam' } }),
      path.join('D:\\Roam', 'pickdone', DOOR_FILE_NAME)
    )
    assert.equal(
      defaultDoorFilePath({ platform: 'darwin', env: {}, homedir: '/Users/u' }),
      path.join('/Users/u', 'Library', 'Application Support', 'pickdone', DOOR_FILE_NAME)
    )
    assert.equal(
      defaultDoorFilePath({ platform: 'linux', env: {}, homedir: '/home/u' }),
      path.join('/home/u', '.config', 'pickdone', DOOR_FILE_NAME)
    )
    assert.equal(
      defaultDoorFilePath({ platform: 'linux', env: { XDG_CONFIG_HOME: '/cfg' }, homedir: '/home/u' }),
      path.join('/cfg', 'pickdone', DOOR_FILE_NAME)
    )
  })

  it('refuses an APPDATA-less Windows env (never a CWD-relative accident)', () => {
    assert.equal(defaultDoorFilePath({ platform: 'win32', env: {} }), null)
  })
})

describe('isLoopbackHttpBase', () => {
  it('accepts loopback http and rejects everything else', () => {
    assert.equal(isLoopbackHttpBase('http://127.0.0.1:7789/capture'), true)
    assert.equal(isLoopbackHttpBase('http://localhost:7791'), true)
    assert.equal(isLoopbackHttpBase('https://127.0.0.1:7789/capture'), false)
    assert.equal(isLoopbackHttpBase('http://203.0.113.9:7789/capture'), false)
    assert.equal(isLoopbackHttpBase('not a url'), false)
    assert.equal(isLoopbackHttpBase(''), false)
  })
})

describe('readDoorInfo (fail-closed reader)', () => {
  it('reads a valid door file: endpoint + 48-hex key + port', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-vscdoor-'))
    const file = path.join(dir, DOOR_FILE_NAME)
    fs.writeFileSync(file, JSON.stringify({ version: 1, endpoint: 'http://127.0.0.1:7793/capture', port: 7793, key: KEY, updatedAt: '2026-12-04T00:00:00Z' }))
    const r = readDoorInfo(file)
    assert.equal(r.ok, true)
    assert.equal(r.endpoint, 'http://127.0.0.1:7793/capture')
    assert.equal(r.port, 7793)
    assert.equal(r.key, KEY)
  })

  it('fails closed on missing, corrupt, wrong-version, non-loopback and malformed-key files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-vscdoor-'))
    const missing = readDoorInfo(path.join(dir, 'absent.json'))
    assert.equal(missing.ok, false)
    assert.match(missing.error, /door file not found/)
    assert.match(missing.error, /capture door/, 'the error names the fix (enable the capture door)')

    const corrupt = path.join(dir, 'corrupt.json')
    fs.writeFileSync(corrupt, '{ nope', 'utf8')
    assert.equal(readDoorInfo(corrupt).ok, false)

    const wrongVersion = path.join(dir, 'wrongver.json')
    fs.writeFileSync(wrongVersion, JSON.stringify({ version: 42, endpoint: 'http://127.0.0.1:1/capture', port: 1, key: KEY }))
    assert.equal(readDoorInfo(wrongVersion).ok, false)

    const foreign = path.join(dir, 'foreign.json')
    fs.writeFileSync(foreign, JSON.stringify({ version: 1, endpoint: 'http://198.51.100.7:7789/capture', port: 7789, key: KEY }))
    const refused = readDoorInfo(foreign)
    assert.equal(refused.ok, false, 'non-loopback endpoints are refused — the key is never paired against a stranger')
    assert.match(refused.error, /non-loopback/)

    const badKey = path.join(dir, 'badkey.json')
    fs.writeFileSync(badKey, JSON.stringify({ version: 1, endpoint: 'http://127.0.0.1:7789/capture', port: 7789, key: 'short' }))
    assert.equal(readDoorInfo(badKey).ok, false)
  })
})
