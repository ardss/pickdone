/**
 * [capture-endpoint] index.js — the main-process wiring of the capture door, over a REAL
 * sqlite db (db.init on a temp dir) and a REAL loopback listener (port 0: never the
 * contract port, never anything near a real user door). The unit file
 * (tests/unit/main/capture-endpoint/secret-values.test.mjs) pins the pure secret helpers;
 * here the whole boot chain runs for real:
 *   - start() migrates a legacy plaintext secret to 'enc1:' at boot and writes the ACTUAL
 *     bound port back into machine-local meta once the listener holds it;
 *   - the bus onCommit hook mirrors door meta changes into the companion door file inside
 *     the isolated TODO_DB_DIR (written when enabled+live, withdrawn when disabled);
 *   - enableCaptureDoor() turns the door on end-to-end and returns the decrypted info;
 *   - the served read door dispatches into the real db (readDoorQuery) and the real bus;
 *   - every closed/disabled path fails closed, and a closed db is a skipped sync, not a
 *     disable.
 * Run: node node_modules/vitest/vitest.mjs run tests/integration/main/capture-endpoint/door-wiring.test.mjs
 */
import { test, onTestFinished } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const db = require_('../../../../src/main/db.js')
const bus = require_('../../../../src/main/command-bus')
const idx = require_('../../../../src/main/capture-endpoint/index.js')
const doorFile = require_('../../../../src/main/extension-bridge/door-file')

/** A fake OS keyring: a reversible wrapper so stored blobs stay recognizable in assertions. */
const fakeKeyring = {
  isEncryptionAvailable: () => true,
  encryptString: plain => Buffer.from('wrapped[' + plain + ']'),
  decryptString: blob => {
    const m = String(blob).match(/^wrapped\[(.*)\]$/)
    if (!m) throw new Error('corrupt blob')
    return m[1]
  },
}
// 48-hex — the door file validator (KEY_RE) refuses anything else, so the companion-file
// assertions below need the REAL minted key shape
const KEY = '9a'.repeat(24)

function request (port, method, reqPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers, agent: false }, res => {
      let buf = ''
      res.on('data', c => { buf += c })
      res.on('end', () => resolve({ status: res.statusCode, body: buf, headers: res.headers }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

/** Fresh on-disk db in a temp dir; TODO_DB_DIR points the companion door file at the same dir. */
function freshDevice () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-capdoor-'))
  process.env.TODO_DB_DIR = dir
  db.init(dir)
  onTestFinished(() => {
    delete process.env.TODO_DB_DIR
    try { if (db.isOpen()) db.close() } catch { /* already closed */ }
  })
  return dir
}

const putMeta = (key, value) => bus.commit('meta', 'put', [key, value], { preserveStamp: true })

test('start(): boot-migrates the legacy plaintext secret, writes the bound port back, and publishes no door file while disabled', async t => {
  const dir = freshDevice()
  putMeta(idx.META_SECRET_KEY, KEY) // a legacy plaintext secret left by an older session
  const handle = idx.start({ safeStorage: fakeKeyring, port: 0 })
  onTestFinished(() => idx.stop())
  const boundPort = await handle.ready
  const stored = String(db.call('getMeta', idx.META_SECRET_KEY))
  assert.ok(stored.startsWith(idx.SECRET_ENC_PREFIX), 'the legacy plaintext secret was encrypted at boot')
  assert.equal(idx.decryptSecretValue(stored, fakeKeyring), KEY, 'the encrypted row still decrypts to the same key')
  assert.equal(db.call('getMeta', idx.META_PORT_KEY), String(boundPort), 'the listener wrote its ACTUAL bound port into machine-local meta')
  // disabled door: the boot sync removed any stale companion file instead of publishing one
  const target = doorFile.doorFilePath({})
  assert.equal(target, path.join(dir, doorFile.DOOR_FILE_NAME), 'the isolated TODO_DB_DIR keeps the door file off the real user profile')
  assert.equal(fs.existsSync(target), false, 'a disabled door publishes no companion file')
})

test('enableCaptureDoor(): the one-click entry point turns the door on and the bus hook mirrors the companion door file', async t => {
  freshDevice()
  putMeta(idx.META_SECRET_KEY, KEY)
  const handle = idx.start({ safeStorage: fakeKeyring, port: 0 })
  onTestFinished(() => idx.stop())
  await handle.ready
  const en = await idx.enableCaptureDoor()
  assert.equal(en.ok, true)
  assert.equal(en.info.key, KEY, 'the door info carries the DECRYPTED key')
  assert.equal(en.info.port, handle.actualPort)
  assert.equal(en.info.endpoint, 'http://127.0.0.1:' + handle.actualPort + '/capture')
  // the enable meta.put rode the real bus → the onCommit hook published the companion file
  const target = doorFile.doorFilePath({})
  assert.equal(fs.existsSync(target), true, 'an enabled+live door publishes the companion file')
  const onDisk = JSON.parse(fs.readFileSync(target, 'utf8'))
  assert.equal(onDisk.endpoint, en.info.endpoint)
  assert.equal(onDisk.port, handle.actualPort)
  assert.equal(onDisk.key, KEY, 'the companion file carries the key companions must present')
  // the status surface for the settings tab: enabled door, live listener, and never the key
  const st = idx.connectStatus()
  assert.deepEqual(st.door, { enabled: true, endpoint: en.info.endpoint, port: handle.actualPort })
  assert.equal(st.listening, true)
  assert.equal(st.bindError, null)
  assert.equal(JSON.stringify(st).includes(KEY), false, 'connectStatus never leaks the key')
})

test('the served door reads the REAL db (readDoorQuery) and the module mints nonces on the live handle', async t => {
  freshDevice()
  putMeta(idx.META_ENABLED_KEY, '1')
  putMeta(idx.META_SECRET_KEY, KEY)
  const handle = idx.start({ safeStorage: fakeKeyring, port: 0 })
  onTestFinished(() => idx.stop())
  await handle.ready
  // a real task row through the same bus every writer uses
  bus.commit('todo', 'put', {
    taskId: 'tdoor1',
    taskContent: 'wired door row',
    userId: null,
    categoryId: 0,
    todoTime: 0,
    dayStart: 0,
    createTime: 1_700_000_000_000,
    status: 'add',
  })
  const rows = JSON.parse((await request(handle.actualPort, 'GET', '/tasks', { 'x-pickdone-key': KEY })).body)
  assert.equal(rows.length, 1, 'readDoorQuery dispatched into the real db and the row came back public-shaped')
  assert.equal(rows[0].taskId, 'tdoor1')
  assert.equal(rows[0].content, 'wired door row')
  assert.equal(rows[0].complete, false)
  // the module-level mint rides the SAME live handle start() created
  const nonce = idx.mintConnectNonce()
  assert.match(nonce, /^[0-9a-f]{32}$/)
  const tok = await request(handle.actualPort, 'GET', '/connect/token', { 'x-pickdone-connect-nonce': nonce })
  assert.equal(tok.status, 200)
  assert.equal(JSON.parse(tok.body).key, KEY, 'the nonce-gated handshake answers the real configured key')
})

test('disable withdraws the door file; a closed db is a skipped sync, not a disable; stop() really closes the listener', async t => {
  freshDevice()
  putMeta(idx.META_ENABLED_KEY, '1')
  putMeta(idx.META_SECRET_KEY, KEY)
  const handle = idx.start({ safeStorage: fakeKeyring, port: 0 })
  onTestFinished(() => idx.stop())
  await handle.ready
  const target = doorFile.doorFilePath({})
  assert.equal(fs.existsSync(target), true, 'the boot sync published the companion file for the enabled door')
  // disabling through the same meta.put channel the settings tab uses withdraws the file
  putMeta(idx.META_ENABLED_KEY, '0')
  assert.equal(fs.existsSync(target), false, 'a disabled door withdraws the companion file')
  assert.equal(idx.connectStatus().door.enabled, false)
  assert.equal(idx.currentDoorInfo(), null, 'door info fails closed when the toggle is off')

  // a closed db is a boot/recovery transient: the door-file sync is SKIPPED, never treated as a disable
  db.close()
  assert.equal(idx.currentDoorInfo(), null, 'a closed handle answers null door info')
  assert.deepEqual(idx.syncDoorFileNow(), { ok: true, skipped: true, reason: 'db closed' })
  assert.equal(fs.existsSync(target), false, 'the skipped sync did not resurrect the file')

  // stop() really shuts the listener down: the port refuses further connections
  await idx.stop()
  await assert.rejects(
    () => request(handle.actualPort, 'GET', '/tasks', { 'x-pickdone-key': KEY }),
    /ECONNREFUSED/,
    'the closed door refuses connections instead of answering',
  )
})
