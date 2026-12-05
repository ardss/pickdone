/**
 * Domain: renderer/js/utils/tomatoEstimate.js — the estimate mirror, IPC batching and GC.
 *
 * Merged from the former `domainA-estimate-batch.test.mjs` (perf-ensure-estimate-unbatched-ipc-
 * first-paint regression) and `h1-tomato-estimate-gc.test.mjs` (H1 2026-09-16: the map grew
 * forever — purged tasks left stale keys; a recycled id could resurrect a stale estimate).
 *
 * Batching contract: ensureEstimate must not fire N per-key getMeta IPCs on first paint —
 * cold ids coalesce through a microtask-batched queue issuing ONE getMetaManyWithFallback
 * call per generation (epoch-guarded mirror; invalidateEstimateCache bumps the epoch so
 * inbound meta rounds re-fetch). Red before the fix: 300 seeded ids -> 300 getMeta, 0
 * getMetaMany. Green: 0 getMeta, exactly 1 batch per generation.
 * GC contract: pruneEstimates(aliveIds) drops purged keys; setEstimate bounds the map at
 * 5000 keys, oldest-first trimming. Main-process MetaGC owns the DB-meta twin; not covered here.
 * Run: node --test tests/unit/utils/tomato-estimate.test.mjs
 */
import '../../setup.mjs'
import { test, beforeEach } from '../../pilot/runner-shim.mjs'
import assert from 'node:assert/strict'

// --- shared harness: a Map-backed localStorage + counting todoAPI stub ---------------
const store = new Map()
let getMetaCount = 0
let getMetaManyCalls = 0

globalThis.localStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, v) },
  removeItem: k => { store.delete(k) }
}
globalThis.window = {
  location: { hash: '' },
  todoAPI: {
    dbCall: (op, key) => {
      if (op === 'getMeta') { getMetaCount++; return Promise.resolve(store.get(key) ?? null) }
      return Promise.resolve(null)
    },
    getMetaMany: keys => {
      getMetaManyCalls++
      return Promise.resolve(keys.map(k => ({ key: k, value: store.has(k) ? store.get(k) : null })))
    }
  }
}

const { ensureEstimate, getEstimate, setEstimate, invalidateEstimateCache, pruneEstimates } =
  await import('../../../renderer/js/utils/tomatoEstimate.js')

const drain = () => new Promise(r => setTimeout(r, 0))

// ------------------------- GC (former h1 regression) ---------------------------------

test('pruneEstimates drops estimates of purged task ids and keeps alive ones', () => {
  setEstimate('dead-1', 3)
  setEstimate('alive-1', 5)
  setEstimate('dead-2', 7)
  assert.equal(getEstimate('dead-1'), 3)
  const changed = pruneEstimates(['alive-1'])
  assert.equal(changed, true, 'something was removed')
  assert.equal(getEstimate('dead-1'), 0, 'purged id estimate dropped')
  assert.equal(getEstimate('dead-2'), 0, 'purged id estimate dropped')
  assert.equal(getEstimate('alive-1'), 5, 'alive id estimate kept')
  assert.equal(pruneEstimates(['alive-1']), false, 'second prune is a no-op')
})

test('setEstimate trims the map to the 5000-key capacity, oldest first', () => {
  const CAP = 5000
  // Fill beyond capacity
  for (let i = 0; i < CAP + 50; i++) setEstimate('cap-' + i, 1)
  const keys = Object.keys(JSON.parse(globalThis.localStorage.getItem('tomatoEstimateState')))
  assert.ok(keys.length <= CAP, 'map bounded at ' + CAP + ', got ' + keys.length)
  assert.ok(!keys.includes('cap-0'), 'oldest entries trimmed first')
  assert.ok(keys.includes('cap-' + (CAP + 49)), 'newest entry survives')
})

test('pruneEstimates persists the trimmed state to localStorage', () => {
  setEstimate('p1', 2)
  pruneEstimates([])
  const stored = JSON.parse(globalThis.localStorage.getItem('tomatoEstimateState'))
  assert.ok(!('p1' in stored), 'pruned key absent from the persisted blob')
})

// --------------------- IPC batching (former domainA regression) ----------------------

beforeEach(() => {
  store.clear()
  getMetaCount = 0
  getMetaManyCalls = 0
  invalidateEstimateCache()
})

test('300 cold ids coalesce into ONE getMetaManyWithFallback batch and ZERO per-key getMeta', async () => {
  const ids = []
  for (let i = 0; i < 300; i++) {
    const id = 'seed-' + i
    ids.push(id)
    store.set('tomatoEstimateState:' + id, String((i % 20) + 1)) // DB has a value for every id
  }
  const ps = ids.map(id => ensureEstimate(id))
  await Promise.all(ps)
  await drain()
  assert.equal(getMetaCount, 0, 'no per-key getMeta IPC may fire (was 300 before the fix)')
  assert.equal(getMetaManyCalls, 1, 'all cold ids must ride a single batched meta read')
  assert.equal(getEstimate('seed-0'), 1, 'values land in the mirror')
  assert.equal(getEstimate('seed-299'), 20)
})

test('after invalidateEstimateCache the re-fetch is again exactly ONE batched call', async () => {
  for (let i = 0; i < 50; i++) {
    const id = 'inv-' + i
    store.set('tomatoEstimateState:' + id, '3')
    ensureEstimate(id)
  }
  await drain()
  assert.equal(getMetaManyCalls, 1)

  // Inbound meta round: invalidation must NOT be sticky-skipped — next reads re-fetch, batched.
  invalidateEstimateCache()
  store.set('tomatoEstimateState:inv-0', '9')
  const ps = []
  for (let i = 0; i < 50; i++) ps.push(ensureEstimate('inv-' + i))
  await Promise.all(ps)
  await drain()
  assert.equal(getMetaManyCalls, 2, 're-fetch after invalidation is one NEW batch (not memoized stale)')
  assert.equal(getEstimate('inv-0'), 9, 'the refreshed value wins after invalidation')
})

test('epoch guard: a value written via setEstimate is a no-IPC mirror hit', async () => {
  setEstimate('local-1', 7)
  getMetaCount = 0
  getMetaManyCalls = 0
  ensureEstimate('local-1')
  await drain()
  assert.equal(getEstimate('local-1'), 7, 'local write stays authoritative')
  assert.equal(getMetaCount, 0, 'epoch-current mirror hit must not re-fetch')
  assert.equal(getMetaManyCalls, 0)
})

test('setEstimate values DO re-fetch after invalidation (epoch is no longer current) — exactly 1 batch', async () => {
  setEstimate('local-2', 4)
  invalidateEstimateCache() // inbound meta round: the old write's epoch is stale now
  getMetaCount = 0
  getMetaManyCalls = 0
  store.set('tomatoEstimateState:local-2', '4')
  const ps = []
  for (let i = 0; i < 30; i++) ps.push(ensureEstimate('local-2'))
  await Promise.all(ps)
  await drain()
  assert.equal(getMetaManyCalls, 1, 're-fetch after invalidation rides one batch')
  assert.equal(getMetaCount, 0)
})

test('failing batch host degrades to the per-key fallback without wedging (memoized, no retry loop)', async () => {
  const orig = globalThis.window.todoAPI.getMetaMany
  globalThis.window.todoAPI.getMetaMany = () => Promise.reject(new Error('bus down'))
  store.set('tomatoEstimateState:fb-1', '5')
  const p = ensureEstimate('fb-1')
  assert.ok(p && typeof p.then === 'function', 'ensureEstimate still returns a promise')
  await Promise.all([p]).catch(() => {})
  await drain()
  assert.ok(getMetaCount >= 1, 'fallback used the per-key dbCall loop')
  assert.equal(getEstimate('fb-1'), 5)
  // memoized even on a flaky batch: second read is a no-op
  getMetaCount = 0
  ensureEstimate('fb-1')
  await drain()
  assert.equal(getMetaCount, 0, 'no infinite retry on flaky reads (fetched memoization kept)')
  globalThis.window.todoAPI.getMetaMany = orig
})
