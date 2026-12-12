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
  DOOR_FILE_NAME,
  DOOR_FILE_VERSION,
  KEY_RE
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

/* ---------- failure paths: no path, unwritable target, removal of a directory ---------- */

test('writeDoorFile with no resolved path throws before any payload validation', () => {
  assert.throws(() => writeDoorFile('', { endpoint: 'http://127.0.0.1:7795/capture', port: 7795, key: KEY }), /door-file: no path resolved/)
  assert.throws(() => writeDoorFile(null, { endpoint: 'http://127.0.0.1:7795/capture', port: 7795, key: KEY }), /no path resolved/)
})

test('a failed atomic swap cleans up the .tmp residue and rethrows (no half-written credential file)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-doorfile-'))
  // the conventional name is taken by a DIRECTORY, so the rename step fails on every platform
  const blocked = path.join(dir, DOOR_FILE_NAME)
  fs.mkdirSync(blocked)
  assert.throws(
    () => writeDoorFile(blocked, { endpoint: 'http://127.0.0.1:7795/capture', port: 7795, key: KEY }),
    e => e && ['EISDIR', 'EPERM', 'EEXIST', 'ENOTEMPTY'].includes(e.code),
    'the real rename error surfaces (not masked as invalid payload)'
  )
  const residue = fs.readdirSync(dir).filter(f => f.includes('.tmp'))
  assert.deepEqual(residue, [], 'the best-effort cleanup removed the tmp file')
  assert.equal(fs.statSync(blocked).isDirectory(), true, 'the directory occupying the slot is untouched')
})

test('removeDoorFile fails closed (false) when rm throws (target is a directory)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-doorfile-'))
  assert.equal(removeDoorFile(dir), false, 'a directory is not a removable door file — the error is swallowed into false')
})

/* ---------- reader edge shapes beyond corruption: null path, updatedAt variants ---------- */

test('readDoorFile with no path is null (never reads CWD-relative accidents)', () => {
  assert.equal(readDoorFile(null), null)
  assert.equal(readDoorFile(''), null)
  assert.equal(readDoorFile(undefined), null)
})

test('readDoorFile hands back updatedAt as-is when it is a string, and "" when it is not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-doorfile-'))
  const stamped = path.join(dir, 'stamped.json')
  fs.writeFileSync(stamped, JSON.stringify({
    version: 1, endpoint: 'http://127.0.0.1:7795/capture', port: 7795, key: KEY,
    updatedAt: '2026-01-02T03:04:05.000Z'
  }), 'utf8')
  const ok = readDoorFile(stamped)
  assert.ok(ok, 'a well-formed payload reads back')
  assert.equal(ok.updatedAt, '2026-01-02T03:04:05.000Z', 'the writer stamp survives the read')
  assert.deepEqual(
    { endpoint: ok.endpoint, port: ok.port, key: ok.key },
    { endpoint: 'http://127.0.0.1:7795/capture', port: 7795, key: KEY }
  )

  const numeric = path.join(dir, 'numeric.json')
  fs.writeFileSync(numeric, JSON.stringify({
    version: 1, endpoint: 'http://127.0.0.1:7795/capture', port: 7795, key: KEY, updatedAt: 42
  }), 'utf8')
  const weird = readDoorFile(numeric)
  assert.ok(weird, 'a numeric updatedAt does not fail the read (payload identity is what matters)')
  assert.equal(weird.updatedAt, '', 'a non-string updatedAt degrades to "" instead of leaking a number')
})

/* ---------- payload validation boundaries: key type, port range, version constant ---------- */

test('payload validation boundaries: non-string key, port range 1..65535, numeric-string port', () => {
  // a numeric key must be refused, not String()-coerced into a "valid" hex string
  assert.equal(validateDoorPayload({ endpoint: 'http://127.0.0.1:1/capture', port: 1, key: 1234 }), null)
  assert.equal(validateDoorPayload({ endpoint: 'http://127.0.0.1:1/capture', port: 1 }), null, 'a missing key is not a key')
  // port extremes (endpoint carries no port — the (:d{1,5})? clause is optional)
  assert.ok(validateDoorPayload({ endpoint: 'http://127.0.0.1/capture', port: 1, key: KEY }), 'port 1 is the low bound')
  assert.ok(validateDoorPayload({ endpoint: 'http://127.0.0.1/capture', port: 65535, key: KEY }), 'port 65535 is the high bound')
  assert.equal(validateDoorPayload({ endpoint: 'http://127.0.0.1/capture', port: 65536, key: KEY }), null)
  assert.equal(validateDoorPayload({ endpoint: 'http://127.0.0.1/capture', port: 1.5, key: KEY }), null, 'fractional ports are not integers')
  assert.equal(validateDoorPayload({ endpoint: 'http://127.0.0.1:7789/capture', port: '7789', key: KEY }).port, 7789, 'the JSON file may carry the port as a numeric string — Number() accepts it')
})

test('module-level shape pins: door file name, version, key regex', () => {
  assert.equal(DOOR_FILE_NAME, 'capture-door.json')
  assert.equal(DOOR_FILE_VERSION, 1)
  assert.equal(KEY_RE.test(KEY), true)
  assert.equal(KEY_RE.test(KEY.toUpperCase()), false, 'uppercase hex is refused (the writer mints lowercase)')
  assert.equal(KEY_RE.test('c'.repeat(47)), false, '47 chars is not a key')
})

/* ---------- path resolution leftovers: precedence and the default homedir ---------- */

test('isolation precedence: TODO_DB_DIR wins over TODO_USER_DATA_DIR when both are set', () => {
  const isoDb = path.join(os.tmpdir(), 'pd-iso-db')
  const isoUd = path.join(os.tmpdir(), 'pd-iso-ud')
  assert.equal(
    doorFilePath({ platform: 'win32', env: { TODO_DB_DIR: isoDb, TODO_USER_DATA_DIR: isoUd, APPDATA: 'D:\\Roaming' } }),
    path.join(isoDb, DOOR_FILE_NAME),
    'TODO_DB_DIR is checked first'
  )
})

test('without an explicit homedir the live os.homedir() is used (production callers pass nothing)', () => {
  const mac = doorFilePath({ platform: 'darwin', env: {} })
  assert.equal(mac, path.join(os.homedir(), 'Library', 'Application Support', 'pickdone', DOOR_FILE_NAME))
  // an empty-string file override is falsy and falls through to the env/isolation chain
  assert.equal(
    doorFilePath({ file: '', platform: 'linux', env: { XDG_CONFIG_HOME: '/cfg' }, homedir: '/home/u' }),
    path.join('/cfg', 'pickdone', DOOR_FILE_NAME)
  )
})
