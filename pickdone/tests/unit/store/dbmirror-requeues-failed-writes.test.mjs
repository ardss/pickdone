/*
 * dbMirror writeNow never drops a failed mirror write: a failed setMeta (disk full / locked DB),
 * sync or async, re-queues the blob and retries on the next tick/call, with a console.warn so the
 * loss is visible. The caller's belief that the write persisted is never false without a warning.
 * No electron required.
 * Run: node --test tests/unit/store/dbmirror-requeues-failed-writes.test.mjs
 */
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

const warns = []
const origWarn = console.warn
// Hijacked per-test (restored in a finally) so a failing test never leaks the
// hijack into other suites running in the same process.
const captureWarns = async (fn) => {
  console.warn = (...a) => { warns.push(a.join(' ')) }
  // NOTE: must await the body INSIDE the try — a bare `return fn()` would hit the finally
  // as soon as the async body suspends at its first await, restoring warn too early.
  try { await fn() } finally { console.warn = origWarn }
}

const calls = []
let failNext = 0
globalThis.window = {
  location: { hash: '' },
  todoAPI: { dbCall: async (op, params) => { calls.push([op, params]); if (failNext > 0) { failNext--; throw new Error('disk full') } return 'ok' } }
}
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }

beforeEach(() => { calls.length = 0; failNext = 0; warns.length = 0 })

const { mirrorToDb } = await import('../../../renderer/js/utils/dbMirror.js')

test('a failed setMeta is re-queued and retried on the next mirrorToDb call', async () => captureWarns(async () => {
  failNext = 1
  mirrorToDb('habitsState', { v: 1 }, true) // immediate write -> throws -> re-queued with a warn
  await new Promise(r => setTimeout(r, 20))
  assert.equal(calls.length, 1, 'first write attempted exactly once')
  assert.ok(warns.some(w => w.includes('habitsState')), 'failure is surfaced via console.warn, not swallowed')
  // Next change (new blob wins) retries and succeeds — the queued blob is not lost
  mirrorToDb('habitsState', { v: 2 }, true)
  await new Promise(r => setTimeout(r, 20))
  assert.equal(calls.length, 2, 'retry happens on the next call')
  assert.equal(JSON.parse(calls[1][1][1]).v, 2, 'latest blob wins on retry')
}))

test('a rejected promise (async failure) is also re-queued, not swallowed', async () => captureWarns(async () => {
  const impl = globalThis.window.todoAPI.dbCall
  let rejectFirst = true
  globalThis.window.todoAPI.dbCall = async (op, params) => {
    calls.push([op, params])
    if (rejectFirst) { rejectFirst = false; return Promise.reject(new Error('db locked')) }
    return 'ok'
  }
  mirrorToDb('settingsState', { s: 1 }, true)
  await new Promise(r => setTimeout(r, 20))
  assert.equal(calls.length, 1)
  assert.ok(warns.some(w => w.includes('settingsState')), 'rejection logged')
  mirrorToDb('settingsState', { s: 2 }, true) // next change flushes the retried blob
  await new Promise(r => setTimeout(r, 20))
  assert.equal(calls.length, 2, 'requeued write retried')
  assert.equal(JSON.parse(calls[1][1][1]).s, 2)
  globalThis.window.todoAPI.dbCall = impl
}))
