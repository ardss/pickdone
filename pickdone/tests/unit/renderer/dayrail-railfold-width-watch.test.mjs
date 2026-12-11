/**
 * DayRail progressive rail fold (components/day-rail/railFold.js watchRailWidth): window
 * narrower than 1140px auto-collapses the drawer and widening back restores it — but only when
 * the collapse was AUTO (_railAutoFolded); a manual collapse is never undone on widen.
 *
 * Behavior asserted through a fake matchMedia whose `matches` the test flips, so the whole
 * lifecycle (mount-time collapse, change events, dispose) runs without a real window.
 *
 * Run: node --test tests/unit/renderer/dayrail-railfold-width-watch.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'

function fakeMql ({ initial = false, legacy = false } = {}) {
  const listeners = new Set()
  const mql = {
    matches: initial,
    addEventListener: null,
    removeEventListener: null,
    addListener: null,
    removeListener: null
  }
  if (!legacy) {
    mql.addEventListener = (type, fn) => listeners.add(fn)
    mql.removeEventListener = (type, fn) => listeners.delete(fn)
  } else {
    // legacy API shape (old WebKit): addListener/removeListener only
    mql.addListener = fn => listeners.add(fn)
    mql.removeListener = fn => listeners.delete(fn)
  }
  mql.fire = matches => { mql.matches = matches; for (const fn of [...listeners]) fn({ matches }) }
  return mql
}

function watchWith (mql, ctx = { railCollapsed: false }) {
  const calls = []
  // the real setter updates ctx.railCollapsed — the spy must mirror that or the watch's
  // own state guard (it only restores when railCollapsed is still true) never opens
  const setRailCollapsed = v => { calls.push(v); ctx.railCollapsed = v }
  globalThis.window = { matchMedia: () => mql }
  return import('../../../renderer/js/components/day-rail/railFold.js').then(({ watchRailWidth }) => {
    const dispose = watchRailWidth(ctx, setRailCollapsed)
    return { ctx, calls, dispose }
  })
}

test('opening on a narrow window auto-collapses immediately and flags the fold as automatic', async () => {
  const { ctx, calls } = await watchWith(fakeMql({ initial: true }))
  assert.deepEqual(calls, [true], 'mount-time narrow viewport collapses the rail once')
  assert.equal(ctx._railAutoFolded, true)
})

test('opening on a wide window (or already collapsed) leaves the rail alone', async () => {
  const wide = await watchWith(fakeMql({ initial: false }))
  assert.deepEqual(wide.calls, [])
  const collapsed = await watchWith(fakeMql({ initial: true }), { railCollapsed: true })
  assert.deepEqual(collapsed.calls, [], 'a manual pre-collapse is not re-issued at mount')
  assert.ok(!('collapse' in collapsed.ctx) && collapsed.ctx._railAutoFolded === undefined,
    'an already-collapsed mount does not claim the fold as automatic')
})

test('shrinking mid-session auto-collapses; widening back restores the pre-fold state', async () => {
  const mql = fakeMql()
  const { ctx, calls } = await watchWith(mql)
  mql.fire(true)
  assert.deepEqual(calls, [true])
  assert.equal(ctx._railAutoFolded, true)
  mql.fire(false)
  assert.deepEqual(calls, [true, false], 'widen undoes the AUTO fold')
  assert.equal(ctx._railAutoFolded, false)
})

test('a manual collapse is never undone by widening back', async () => {
  const mql = fakeMql()
  // the user collapsed by hand: the component clears the auto flag (manual fold contract)
  const { ctx, calls } = await watchWith(mql, { railCollapsed: true, _railAutoFolded: false })
  mql.fire(true) // narrow while already manually collapsed -> nothing to do
  assert.deepEqual(calls, [], 'narrowing never re-issues an existing collapse')
  assert.equal(ctx._railAutoFolded, false, 'an existing manual collapse is not re-flagged as automatic')
  mql.fire(false)
  assert.deepEqual(calls, [], 'widening must not expand a manually collapsed rail')
})

test('widening while NOT auto-folded does nothing', async () => {
  const mql = fakeMql()
  const { calls, ctx } = await watchWith(mql)
  mql.fire(false)
  assert.deepEqual(calls, [])
  assert.ok(!ctx._railAutoFolded)
})

test('dispose stops listening: later width changes have no effect', async () => {
  const mql = fakeMql()
  const { calls, dispose, ctx } = await watchWith(mql)
  dispose()
  mql.fire(true)
  mql.fire(false)
  assert.deepEqual(calls, [], 'after dispose the rail no longer follows the viewport')
  assert.equal(ctx._railAutoFolded, undefined)
})

test('legacy matchMedia (addListener/removeListener only) still folds and disposes', async () => {
  const mql = fakeMql({ initial: true, legacy: true })
  const { calls, dispose } = await watchWith(mql)
  assert.deepEqual(calls, [true], 'initial fold works through addListener')
  dispose()
  mql.fire(false)
  assert.deepEqual(calls, [true], 'removeListener drops the legacy subscription')
})
