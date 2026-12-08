/**
 * tomatoEstimate cold-fetch stale guard is per-id, not global.
 *
 * Only a write to the SAME id after its fetch started drops that fetch's DB value, and a dropped
 * fetch never memoizes the id. A write to a DIFFERENT id during a cold fetch leaves the returned
 * value intact (a global guard would drop it and leave getEstimate at a permanent 0 until the
 * next bulk cache invalidation).
 *
 * Run: node --test tests/unit/renderer/tomato-estimate-cold-fetch-per-id-race.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

/* ---- env mocks (before renderer imports) ---- */
globalThis.localStorage = {
  _m: {},
  getItem (k) { return this._m[k] ?? null },
  setItem (k, v) { this._m[k] = String(v) },
  removeItem (k) { delete this._m[k] },
  clear () { this._m = {} },
  key (i) { return Object.keys(this._m)[i] ?? null },
  get length () { return Object.keys(this._m).length }
}
globalThis.window = { localStorage: globalThis.localStorage }

/* Each test installs its own controlled getMetaMany; dbCall stays inert. */
globalThis.window.todoAPI = {
  dbCall: async () => null
}

const { ensureEstimate, getEstimate, setEstimate, invalidateEstimateCache } =
  await import('../../../renderer/js/utils/tomatoEstimate.js')

const flushMicrotasks = () => new Promise(r => setTimeout(r, 0))

test('a write to a DIFFERENT id during task A cold fetch does not drop A returned value', async () => {
  invalidateEstimateCache()
  let release
  globalThis.window.todoAPI.getMetaMany = keys => new Promise(resolve => {
    release = values => resolve(keys.map((k, i) => ({ key: k, value: values[i] ?? null })))
  })
  ensureEstimate('A') // cold fetch for A launched, IPC held in flight
  await flushMicrotasks() // let the microtask flush run and reach the held IPC
  setEstimate('B', 5) // user edits task B while A is in flight
  release(['3']) // A's DB value returns
  await flushMicrotasks()
  assert.equal(getEstimate('B'), 5)
  assert.equal(getEstimate('A'), 3, 'A fetched value must land even though B was written mid-flight')
})

test('a write to the SAME id during its cold fetch still drops the stale DB value', async () => {
  invalidateEstimateCache()
  let release
  globalThis.window.todoAPI.getMetaMany = keys => new Promise(resolve => {
    release = values => resolve(keys.map((k, i) => ({ key: k, value: values[i] ?? null })))
  })
  ensureEstimate('A')
  await flushMicrotasks()
  setEstimate('A', 7) // the local write is authoritative
  release(['3']) // stale DB read returns late
  await flushMicrotasks()
  assert.equal(getEstimate('A'), 7, 'user write wins over the late fetch value')
})
