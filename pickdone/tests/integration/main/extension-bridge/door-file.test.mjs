/**
 * [extension-connect] The companion door file (extension-bridge/door-file.js).
 *
 * Path resolution pins:
 *   - conventional per-user location per platform (win %APPDATA%\pickdone, darwin Library,
 *     linux XDG/.config) — the ONE stable location readers (VS Code extension, native host)
 *     can compute without knowing where the desktop keeps its data;
 *   - an APPDATA-less Windows env resolves null (never a CWD-relative accident);
 *   - dev/test isolation: TODO_DB_DIR / TODO_USER_DATA_DIR redirect the file INSIDE the
 *     isolated dir so a dev instance never touches the real user's slot;
 *   - PICKDONE_DOOR_FILE and the explicit `file` override win in that order.
 *
 * Content pins: atomic write (no .tmp residue), 0600 on POSIX, versioned payload,
 * fail-closed reader, idempotent removal.
 *
 * Run: node --test tests/integration/main/extension-bridge/door-file.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  doorFilePath,
  validateDoorPayload,
  writeDoorFile,
  readDoorFile,
  removeDoorFile,
  DOOR_FILE_NAME
} from '../../../../src/main/extension-bridge/door-file.js'

const KEY = 'c'.repeat(48)

test('conventional location: per-OS app-data dir of the packaged app name', () => {
  const win = doorFilePath({ platform: 'win32', env: { APPDATA: 'D:\\UserData\\Roaming' } })
  assert.equal(win, path.join('D:\\UserData\\Roaming', 'pickdone', DOOR_FILE_NAME))
  const mac = doorFilePath({ platform: 'darwin', env: {}, homedir: '/Users/u' })
  assert.equal(mac, path.join('/Users/u', 'Library', 'Application Support', 'pickdone', DOOR_FILE_NAME))
  const linux = doorFilePath({ platform: 'linux', env: {}, homedir: '/home/u' })
  assert.equal(linux, path.join('/home/u', '.config', 'pickdone', DOOR_FILE_NAME))
  const linuxXdg = doorFilePath({ platform: 'linux', env: { XDG_CONFIG_HOME: '/cfg' }, homedir: '/home/u' })
  assert.equal(linuxXdg, path.join('/cfg', 'pickdone', DOOR_FILE_NAME))
})

test('an APPDATA-less Windows env resolves null (never CWD-relative)', () => {
  assert.equal(doorFilePath({ platform: 'win32', env: {} }), null)
})

test('isolation: TODO_DB_DIR / TODO_USER_DATA_DIR redirect the file into the isolated dir', () => {
  const iso = path.join(os.tmpdir(), 'pd-iso-case')
  assert.equal(doorFilePath({ platform: 'win32', env: { TODO_USER_DATA_DIR: iso, APPDATA: 'D:\\Roaming' } }), path.join(iso, DOOR_FILE_NAME))
  assert.equal(doorFilePath({ platform: 'win32', env: { TODO_DB_DIR: iso, APPDATA: 'D:\\Roaming' } }), path.join(iso, DOOR_FILE_NAME))
})

test('override order: explicit file > PICKDONE_DOOR_FILE > isolation > conventional', () => {
  assert.equal(doorFilePath({ file: 'Z:\\x.json' }), 'Z:\\x.json')
  assert.equal(
    doorFilePath({ platform: 'win32', env: { PICKDONE_DOOR_FILE: 'Y:\\door.json', TODO_USER_DATA_DIR: 'X:\\iso', APPDATA: 'W:\\roam' } }),
    'Y:\\door.json'
  )
})

test('payload validation: loopback endpoint + 48-hex key + sane port or nothing', () => {
  assert.equal(validateDoorPayload({ endpoint: 'http://127.0.0.1:7789/capture', port: 7789, key: KEY }).key, KEY)
  assert.equal(validateDoorPayload({ endpoint: 'http://localhost:7791/capture', port: 7791, key: KEY }).port, 7791)
  for (const bad of [
    null,
    {},
    { endpoint: 'http://198.51.100.5:7789/capture', port: 7789, key: KEY }, // non-loopback refused
    { endpoint: 'https://127.0.0.1:7789/capture', port: 7789, key: KEY }, // https refused (door is loopback http)
    { endpoint: 'http://127.0.0.1:7789/capture', port: 0, key: KEY },
    { endpoint: 'http://127.0.0.1:7789/capture', port: 7789, key: 'zz' },
    { endpoint: 'http://127.0.0.1:7789/capture', port: 7789, key: KEY + '0' } // 49 chars
  ]) {
    assert.equal(validateDoorPayload(bad), null, JSON.stringify(bad))
  }
})

test('write + read round-trip: versioned payload, no tmp residue, POSIX 0600', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-doorfile-'))
  const target = path.join(dir, DOOR_FILE_NAME)
  writeDoorFile(target, { endpoint: 'http://127.0.0.1:7795/capture', port: 7795, key: KEY })
  const info = readDoorFile(target)
  assert.ok(info, 'a well-formed file reads back')
  assert.equal(info.endpoint, 'http://127.0.0.1:7795/capture')
  assert.equal(info.port, 7795)
  assert.equal(info.key, KEY)
  const raw = JSON.parse(fs.readFileSync(target, 'utf8'))
  assert.equal(raw.version, 1)
  assert.ok(typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0)
  const residue = fs.readdirSync(dir).filter(f => f.includes('.tmp'))
  assert.deepEqual(residue, [], 'atomic write leaves no tmp residue')
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(target).mode & 0o777, 0o600, 'restricted to the current user')
  }
})

test('write refuses an invalid payload (fail closed, nothing lands on disk)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-doorfile-'))
  const target = path.join(dir, DOOR_FILE_NAME)
  assert.throws(() => writeDoorFile(target, { endpoint: 'http://203.0.113.9:1234/capture', port: 1234, key: KEY }), /invalid payload/)
  assert.equal(fs.existsSync(target), false)
})

test('read fails closed on every corruption class', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-doorfile-'))
  assert.equal(readDoorFile(path.join(dir, 'absent.json')), null)
  const corrupt = path.join(dir, 'corrupt.json')
  fs.writeFileSync(corrupt, '{ not json', 'utf8')
  assert.equal(readDoorFile(corrupt), null)
  const wrongVersion = path.join(dir, 'wrongver.json')
  fs.writeFileSync(wrongVersion, JSON.stringify({ version: 99, endpoint: 'http://127.0.0.1:1/capture', port: 1, key: KEY }), 'utf8')
  assert.equal(readDoorFile(wrongVersion), null)
  const foreign = path.join(dir, 'foreign.json')
  fs.writeFileSync(foreign, JSON.stringify({ version: 1, endpoint: 'http://203.0.113.9:7789/capture', port: 7789, key: KEY }), 'utf8')
  assert.equal(readDoorFile(foreign), null, 'non-loopback endpoints never pass')
})

test('remove is idempotent and clears the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-doorfile-'))
  const target = path.join(dir, DOOR_FILE_NAME)
  writeDoorFile(target, { endpoint: 'http://127.0.0.1:1/capture', port: 1, key: KEY })
  assert.equal(removeDoorFile(target), true)
  assert.equal(fs.existsSync(target), false)
  assert.equal(removeDoorFile(target), true, 'removing an absent file is a no-op, not an error')
  assert.equal(removeDoorFile(null), false)
})
