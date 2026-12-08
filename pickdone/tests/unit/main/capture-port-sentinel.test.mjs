/*
 * Unit tests for src/main/capture-port-sentinel.js — the user-visible side of the capture
 * port-conflict remediation. With an injected notification factory the real contracts are
 * pinned without Electron: the contract-port happy path is silent, a moved port announces
 * on the error log AND the notification, a failed notification degrades to a warning with
 * notified=false, and wireCaptureDoor pins the bound port (and never rejects on a failed
 * door). The contract constant itself (7789) is pinned so the extension's default target
 * cannot drift silently.
 * Run: node --test tests/unit/main/capture-port-sentinel.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { announceCapturePort, wireCaptureDoor } = require('../../../src/main/capture-port-sentinel.js')
const CONTRACT = require('../../../src/main/capture-endpoint/contract.cjs')

function makeLog () {
  const lines = { error: [], warn: [], info: [] }
  return {
    lines,
    error: m => lines.error.push(String(m)),
    warn: m => lines.warn.push(String(m)),
    info: m => lines.info.push(String(m))
  }
}

test('the capture contract port is 7789 (the extension posts to it by default)', () => {
  assert.equal(CONTRACT.CAPTURE_PORT, 7789)
})

test('a door on the contract port is not a conflict: nothing is announced', () => {
  const log = makeLog()
  let notifications = 0
  const r = announceCapturePort(CONTRACT.CAPTURE_PORT, { log, showNotification: () => { notifications++; return true } })
  assert.deepEqual(r, { conflict: false, notified: false })
  assert.equal(notifications, 0)
  assert.deepEqual(log.lines.error, [])
})

test('a moved port announces on the error log and through the OS notification', () => {
  const log = makeLog()
  const seen = []
  const r = announceCapturePort(7790, { log, showNotification: (title, body) => { seen.push({ title, body }); return true } })
  assert.deepEqual(r, { conflict: true, notified: true })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].title, 'PickDone capture port conflict')
  assert.ok(seen[0].body.includes('Port 7789 was busy'), 'the body names the busy contract port')
  assert.ok(seen[0].body.includes('moved to 7790'), 'the body names the live port')
  assert.ok(seen[0].body.includes('Settings'), 'the body points at the remediation path')
  assert.ok(log.lines.error[0].includes('PORT CONFLICT'), 'the error log line is present (journey/CI pin)')
  assert.ok(log.lines.error[0].includes('7789') && log.lines.error[0].includes('7790'))
})

test('a failed OS notification degrades to warned-false, the error log still fires', () => {
  const log = makeLog()
  const r = announceCapturePort(7791, { log, showNotification: () => false })
  assert.deepEqual(r, { conflict: true, notified: false })
  assert.equal(log.lines.error.length, 1, 'the log channel is independent of the notification')
})

test('wireCaptureDoor pins the bound port in the log and hands it to the sentinel', () => {
  const log = makeLog()
  const doors = []
  const door = { ready: Promise.resolve(7790) }
  wireCaptureDoor(door, log)
  doors.push(door)
  return door.ready.then(() => new Promise(r => setTimeout(r, 5))).then(() => {
    assert.ok(log.lines.info[0].includes('listening on 127.0.0.1:7790'), 'the bound port is pinned in the log')
    assert.ok(log.lines.error.length >= 0) // 7790 != 7789 -> the sentinel also announced
    assert.ok(log.lines.error[0] && log.lines.error[0].includes('PORT CONFLICT'))
  })
})

test('wireCaptureDoor without a door, or with a never-binding door, never rejects', async () => {
  const log = makeLog()
  wireCaptureDoor(null, log)
  wireCaptureDoor({}, log) // no .ready
  const door = { ready: Promise.reject(new Error('EACCES')) }
  wireCaptureDoor(door, log)
  await new Promise(r => setTimeout(r, 5))
  assert.ok(log.lines.error.some(l => l.includes('never bound')), 'a failed bind is an error log, not an unhandled rejection')
})
