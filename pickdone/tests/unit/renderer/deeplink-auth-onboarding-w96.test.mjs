/**
 * W96 F1 regression coverage:
 *   - auth.js gamification fold: a subtotal-covered key whose delta read was null THIS init
 *     (U2 retry-next-init) must keep its folded guard, so a later-arriving readable delta
 *     never double counts. Confirmed-deletion pruning (aged through the null-grace window)
 *     is preserved.
 *   - achievements.js: buildAchievements accepts an injected `today` anchor so the streak
 *     window recomputes when a caller threads a reactive timestamp; the default fallback
 *     keeps the current behavior.
 * Run: node --test tests/unit/renderer/deeplink-auth-onboarding-w96.test.mjs
 */
import '../../setup.mjs'
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

const auth = (await import('../../../renderer/js/store/auth.js')).default
const { buildAchievements } = await import('../../../renderer/js/views/statistics/achievements.js')

// In-memory meta table standing in for the DB bridge (never touches a real user data dir).
let metaMap = null
function installBridge () {
  metaMap = new Map()
  globalThis.window.todoAPI = {
    dbCall: async (op, params) => {
      if (op === 'getMeta') return metaMap.has(params) ? metaMap.get(params) : null
      if (op === 'setMeta') { metaMap.set(params[0], params[1]); return 'ok' }
      if (op === 'deleteMeta') { metaMap.delete(params); return 'ok' }
      return 'ok'
    }
  }
}
const uninstallBridge = () => { delete globalThis.window.todoAPI }

function makeCtx (user) {
  const state = { user: { ...user } }
  return {
    state,
    commit (type, payload) { auth.mutations[type](state, payload) }
  }
}
const wipeLs = () => {
  for (const k of [...Array(globalThis.localStorage.length).keys()].map(i => globalThis.localStorage.key(i))) {
    if (k.startsWith('gamification.')) globalThis.localStorage.removeItem(k)
  }
}

const DELTA = 'gamification.delta.'
const INDEX = 'gamification.delta.index'
const FOLDED_LS = 'gamification.folded'
const NULL_SEEN_LS = 'gamification.indexNullSeen'
const GRACE_MS = 30 * 86400000

beforeEach(() => {
  wipeLs()
  installBridge()
})

/* ===== subtotal guard must survive a U2 null read (no double count) ===== */

test('subtotal-covered key with a null delta this init keeps its guard: a readable delta later never double counts', async () => {
  globalThis.localStorage.setItem('gamification.deviceId', 'devme')
  const ck = DELTA + 'peerA:1' // ordinary delta covered by peerA's subtotal
  const sub = DELTA + 'peerA:sub'
  metaMap.set(INDEX, JSON.stringify([sub, ck]))
  metaMap.set(sub, JSON.stringify({ snow: 10, tomatoGain: 2, gen: 1, compacted: [ck], ts: 2 }))
  metaMap.set(ck, JSON.stringify({ snow: 3, tomatoGain: 1, ts: 1 }))

  const ctx = makeCtx({ snow: 0, tomatoGain: 0 })
  await auth.actions.initGamification(ctx)
  assert.equal(ctx.state.user.snow, 10, 'subtotal minus absorbed covered key folds exactly once')

  // The covered key's meta row becomes unreadable (compaction race / lost write) while the
  // peer emits a NEW subtotal generation (gen 2, same cumulative snow) — this makes pass 2
  // run while `ck` is null, which is exactly where the old code pruned the ordinary-fold
  // guard for a merely-unsynced (U2 retry) key.
  metaMap.set(ck, null)
  metaMap.set(sub, JSON.stringify({ snow: 10, tomatoGain: 2, gen: 2, compacted: [ck], ts: 3 }))
  await auth.actions.initGamification(ctx)
  assert.equal(ctx.state.user.snow, 10, 'null-read init must not change the total')

  // The delta row becomes readable again (owner-side re-sync) — the guard must still skip it.
  metaMap.set(ck, JSON.stringify({ snow: 3, tomatoGain: 1, ts: 1 }))
  await auth.actions.initGamification(ctx)
  assert.equal(ctx.state.user.snow, 10, 'refolding the covered delta after a null-read init is a double count')
  assert.equal(ctx.state.user.tomatoGain, 2)
})

test('confirmed-deletion pruning is preserved: a key aged through its null-grace window loses its guard', async () => {
  globalThis.localStorage.setItem('gamification.deviceId', 'devme')
  const ck = DELTA + 'peerA:1'
  const sub = DELTA + 'peerA:sub'
  metaMap.set(INDEX, JSON.stringify([sub, ck]))
  metaMap.set(sub, JSON.stringify({ snow: 10, tomatoGain: 2, gen: 1, compacted: [ck], ts: 2 }))
  metaMap.set(ck, JSON.stringify({ snow: 3, tomatoGain: 1, ts: 1 }))
  const ctx = makeCtx({ snow: 0, tomatoGain: 0 })
  await auth.actions.initGamification(ctx)
  assert.equal(ctx.state.user.snow, 10)

  // Seed the first-null tracking so `ck` reads as aged BEYOND the grace window this init:
  // its meta row is now confirmed terminal, so the guard may be pruned.
  metaMap.set(ck, null)
  metaMap.set(sub, JSON.stringify({ snow: 10, tomatoGain: 2, gen: 2, compacted: [ck], ts: 3 }))
  globalThis.localStorage.setItem(NULL_SEEN_LS, JSON.stringify({ [ck]: Date.now() - GRACE_MS - 1000 }))
  await auth.actions.initGamification(ctx)
  const folded = JSON.parse(globalThis.localStorage.getItem(FOLDED_LS)) || {}
  assert.equal(folded[ck], undefined, 'confirmed-dead covered key: guard pruned (FOLDED_LS does not grow forever)')
  assert.ok(folded[sub], 'subtotal guard survives')

  // The confirmed-dead key is gone from the shared index; the total stays absorbed exactly once.
  assert.ok(!JSON.parse(metaMap.get(INDEX)).includes(ck), 'confirmed-dead key left the shared index')
  assert.equal(ctx.state.user.snow, 10)
})

/* ===== achievements `today` anchor ===== */

const DAY = 86400000

test('buildAchievements streak honors an injected today anchor', () => {
  const anchor = new Date('2026-06-10T12:00:00').getTime()
  const todos = [
    { complete: 1, completedAt: anchor - 1 * DAY }, // yesterday relative to the anchor
    { complete: 1, completedAt: anchor - 2 * DAY }  // the day before
  ]
  const ach = buildAchievements({ todos, records: [], today: anchor })
  assert.equal(ach.totals.streak, 2, 'streak counted back from the injected anchor')

  // Same data, anchor moved two days forward across the gap: the streak is broken.
  const achLater = buildAchievements({ todos, records: [], today: anchor + 2 * DAY })
  assert.equal(achLater.totals.streak, 0, 'a gap between the anchor and the data breaks the streak')
})

test('buildAchievements without a today anchor keeps the current (Date.now) behavior', () => {
  const now = Date.now()
  const todos = [{ complete: 1, completedAt: now - 1000 }]
  const ach = buildAchievements({ todos, records: [] })
  assert.ok(ach.totals.streak >= 1, 'unthreaded callers fall back to the wall clock')
  assert.equal(ach.totals.done, 1)
})
