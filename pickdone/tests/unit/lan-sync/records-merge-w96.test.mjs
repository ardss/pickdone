/* W96 F2 regression suite.
 * Covered findings:
 *   #1 records-merge uncheck-vs-check-in same-millisecond tie: the filter used `>=`, so an exact
 *      tie DELETED the check-in even though the adjacent comment says the later check-in (later
 *      intent) must survive. Now `>` — tie keeps the check-in; strictly-newer tombstones still win.
 *   #2 external-db-watch settings hot-sync: the resync trigger is now the watermark advance alone
 *      (settingsResyncDecision). Rows-advance while the db.settingsState blob is absent is a
 *      recognized 'await_blob' trigger (baseline kept, blob re-read next tick, hot-apply once the
 *      blob appears) instead of falling through the `doc &&` conjunction unobserved. Blob-present
 *      push/absorb semantics unchanged.
 *   #3 bump-snow dedup-key prune: skipped on the no-op outcomes (deduped replay, ok:false miss);
 *      meta-gc's age-based prune DELETE uses the SNOW_RANGE ordered-bounds predicate instead of a
 *      full-table LIKE scan. Verified through a SQL-semantics fake store that THROWS on any
 *      out-of-contract SQL (e.g. a LIKE pattern), so a regression to the LIKE scan fails loudly.
 * Run: cd pickdone && node --test tests/unit/lan-sync/records-merge-w96.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { fileURLToPath, pathToFileURL } from 'url'
import path from 'path'

const require_ = createRequire(import.meta.url)
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

const {
  filterUncheckedDays,
  mergeHabitRecords
} = await import(pathToFileURL(path.join(root, 'shared', 'habits', 'records-merge.mjs')).href)

const { settingsResyncDecision } = require_(path.join(root, 'src', 'main', 'external-db-watch.js'))
const makeBumpSnow = require_(path.join(root, 'src', 'main', 'db', 'bump-snow.cjs'))
const makeMetaGc = require_(path.join(root, 'src', 'main', 'db', 'meta-gc.cjs'))

/* ---------------- Finding: same-ms un-check vs check-in tie ---------------- */

test('filterUncheckedDays keeps the check-in on an exact same-millisecond tie', () => {
  const habit = {
    records: { '2026-01-02': true },
    recordsAt: { '2026-01-02': 1700000000000 },
    uncheckedAt: { '2026-01-02': 1700000000000 }
  }
  const out = filterUncheckedDays(habit)
  assert.equal(out.records['2026-01-02'], true, 'tie must keep the later-intent check-in')
})

test('filterUncheckedDays still drops a check-in whose tombstone is strictly newer', () => {
  const habit = {
    records: { '2026-01-02': true },
    recordsAt: { '2026-01-02': 1700000000000 },
    uncheckedAt: { '2026-01-02': 1700000000001 }
  }
  const out = filterUncheckedDays(habit)
  assert.equal(out.records['2026-01-02'], undefined)
})

test('filterUncheckedDays keeps a check-in written after the un-check', () => {
  const habit = {
    records: { '2026-01-02': true },
    recordsAt: { '2026-01-02': 1700000000002 },
    uncheckedAt: { '2026-01-02': 1700000000001 }
  }
  const out = filterUncheckedDays(habit)
  assert.equal(out.records['2026-01-02'], true)
})

test('mergeHabitRecords end-to-end: same-ms tie across devices keeps the check-in', () => {
  const t = 1700000000000
  const incoming = [{ id: 'h1', records: {}, recordsAt: {}, uncheckedAt: { '2026-01-02': t } }]
  const local = [{ id: 'h1', records: { '2026-01-02': true }, recordsAt: { '2026-01-02': t }, uncheckedAt: {} }]
  const merged = mergeHabitRecords(incoming, local)
  assert.equal(merged[0].records['2026-01-02'], true)
})

/* ---------------- Finding: settingsResyncDecision ---------------- */

test('settingsResyncDecision: rows advance while blob absent -> await_blob, baseline kept', () => {
  assert.equal(
    settingsResyncDecision({ hasDoc: false, poisonedSeed: false, at: 200, lastSettingsSavedAt: 100 }),
    'await_blob'
  )
})

test('settingsResyncDecision: no advance is idle regardless of blob presence', () => {
  assert.equal(settingsResyncDecision({ hasDoc: true, poisonedSeed: false, at: 100, lastSettingsSavedAt: 100 }), 'idle')
  assert.equal(settingsResyncDecision({ hasDoc: false, poisonedSeed: false, at: 50, lastSettingsSavedAt: 100 }), 'idle')
})

test('settingsResyncDecision: blob-present paths keep the existing semantics', () => {
  assert.equal(settingsResyncDecision({ hasDoc: true, poisonedSeed: false, at: 200, lastSettingsSavedAt: 100 }), 'push')
  assert.equal(settingsResyncDecision({ hasDoc: true, poisonedSeed: true, at: 200, lastSettingsSavedAt: 100 }), 'absorb_baseline')
})

test('settingsResyncDecision: non-numeric / zero watermarks are treated as 0', () => {
  assert.equal(settingsResyncDecision({ hasDoc: true, poisonedSeed: false, at: undefined, lastSettingsSavedAt: 0 }), 'idle')
  assert.equal(settingsResyncDecision({ hasDoc: true, poisonedSeed: false, at: 1, lastSettingsSavedAt: undefined }), 'push')
})

/* ---------------- Finding: bump-snow prune skip + range-bounded prune ---------------- */

// Minimal in-memory meta/ledger store that INTERPRETS the exact SQL contract used by
// meta-gc.cjs. Any SQL outside the contract (notably a LIKE pattern) throws, so a regression
// from the SNOW_RANGE bounds back to a full-scan LIKE fails the test loudly.
function makeFakeDb () {
  const meta = new Map() // key -> value string
  const ledger = new Map() // taskId -> minutes
  const seenSql = []
  const inRange = (key, lo, hi) => key >= lo && key < hi
  const BOUNDS = /key >= '([^']*)' AND key < '([^']*)'/
  const evalBounds = sql => {
    const m = sql.match(BOUNDS)
    if (!m) throw new Error(`out-of-contract prune SQL (expected SNOW_RANGE bounds): ${sql}`)
    return { lo: m[1], hi: m[2] }
  }
  const prepare = sql => {
    seenSql.push(sql)
    if (sql.startsWith('SELECT COUNT(*)')) {
      const { lo, hi } = evalBounds(sql)
      return { get: () => ({ n: [...meta.keys()].filter(k => inRange(k, lo, hi)).length }) }
    }
    if (sql.startsWith('DELETE FROM meta WHERE key IN')) {
      const { lo, hi } = evalBounds(sql)
      return { run: limit => {
        const keys = [...meta.keys()].filter(k => inRange(k, lo, hi))
          .sort((a, b) => (Number(meta.get(a)) || 0) - (Number(meta.get(b)) || 0))
          .slice(0, Number(limit))
        for (const k of keys) meta.delete(k)
        return { changes: keys.length }
      } }
    }
    if (sql.startsWith('DELETE FROM meta')) {
      if (/LIKE/i.test(sql)) throw new Error(`out-of-contract prune SQL (LIKE full scan): ${sql}`)
      const { lo, hi } = evalBounds(sql)
      const m = sql.match(/CAST\(value AS INTEGER\) < \?/)
      if (!m) throw new Error(`out-of-contract prune SQL (missing age bound): ${sql}`)
      return { run: cutoff => {
        let changes = 0
        for (const k of [...meta.keys()]) {
          if (inRange(k, lo, hi) && (Number(meta.get(k)) || 0) < Number(cutoff)) { meta.delete(k); changes++ }
        }
        return { changes }
      } }
    }
    throw new Error(`unexpected SQL: ${sql}`)
  }
  return {
    db: { prepare, transaction: fn => () => fn() },
    meta,
    ledger,
    seenSql,
    anyLikeSql: () => seenSql.some(s => /LIKE/i.test(s))
  }
}

function makeBump ({ meta, ledger, db }, { pruneSpy } = {}) {
  let pruneCalls = 0
  const bump = makeBumpSnow({
    getDb: () => db,
    stmts: {
      getMeta: { get: k => meta.has(k) ? meta.get(k) : undefined },
      setMeta: { run: (k, v) => { meta.set(k, v) } },
      bumpSnow: { run: ({ taskId, minutes }) => {
        if (!ledger.has(taskId)) return { changes: 0 }
        ledger.set(taskId, (ledger.get(taskId) || 0) + minutes)
        return { changes: 1 }
      } },
      getById: { get: taskId => ledger.has(taskId) ? { taskId } : undefined }
    },
    selfSyncAuthor: () => 'test',
    pruneSnowDedupPastCap: () => { pruneCalls++; if (pruneSpy) pruneSpy() }
  })
  return { bump, pruneCalls: () => pruneCalls }
}

test('bumpSnow with dedupKey credits, installs the fence, and prunes exactly once', () => {
  const f = makeFakeDb()
  f.ledger.set('t1', 0)
  const { bump, pruneCalls } = makeBump(f)
  const out = bump({ taskId: 't1', minutes: 25, dedupKey: 's1' })
  assert.deepEqual(out, { ok: true, minutes: 25 })
  assert.equal(f.meta.get('snowDedup:t1:s1') != null, true)
  assert.equal(f.ledger.get('t1'), 25)
  assert.equal(pruneCalls(), 1)
})

test('bumpSnow deduped replay is a no-op: no prune, no ledger change', () => {
  const f = makeFakeDb()
  f.ledger.set('t1', 0)
  const { bump, pruneCalls } = makeBump(f)
  bump({ taskId: 't1', minutes: 25, dedupKey: 's1' })
  const out = bump({ taskId: 't1', minutes: 25, dedupKey: 's1' })
  assert.deepEqual(out, { ok: true, minutes: 0, deduped: true })
  assert.equal(f.ledger.get('t1'), 25)
  assert.equal(pruneCalls(), 1, 'replay must not prune again')
})

test('bumpSnow ok:false miss is a no-op: no prune, fence NOT installed (retryable)', () => {
  const f = makeFakeDb() // ledger empty -> task missing
  const { bump, pruneCalls } = makeBump(f)
  const out = bump({ taskId: 'ghost', minutes: 25, dedupKey: 's1' })
  assert.deepEqual(out, { ok: false, reason: 'missing' })
  assert.equal(f.meta.has('snowDedup:ghost:s1'), false, 'fence must stay uninstalled so a retry can succeed')
  assert.equal(pruneCalls(), 0)
})

test('pruneSnowDedupPastCap: age-based DELETE respects SNOW_RANGE and never touches out-of-range keys', () => {
  const f = makeFakeDb()
  const now = Date.now()
  f.meta.set('snowDedup:t1:old', String(now - 40 * 24 * 3600 * 1000)) // in range, aged out
  f.meta.set('snowDedup:t1:young', String(now)) // in range, young
  f.meta.set('unrelatedKey', String(now - 40 * 24 * 3600 * 1000)) // out of range, ancient
  const gc = makeMetaGc(() => f.db)
  gc.pruneSnowDedupPastCap()
  assert.equal(f.meta.has('snowDedup:t1:old'), false, 'aged in-range key pruned')
  assert.equal(f.meta.has('snowDedup:t1:young'), true)
  assert.equal(f.meta.has('unrelatedKey'), true, 'out-of-range meta key must never be touched')
  assert.equal(f.anyLikeSql(), false, 'prune must not fall back to a LIKE full scan')
})

test('pruneSnowDedupPastCap: cap overflow prunes the oldest excess by stamp ASC within range', () => {
  const f = makeFakeDb()
  const now = Date.now()
  // Cap is 2000; plant 2002 in-range keys, oldest two carry the smallest stamps.
  for (let i = 0; i < 2002; i++) f.meta.set(`snowDedup:t:${i}`, String(now - i))
  const gc = makeMetaGc(() => f.db)
  gc.pruneSnowDedupPastCap()
  const left = [...f.meta.keys()].filter(k => k.startsWith('snowDedup:'))
  assert.equal(left.length, 2000)
  assert.equal(f.meta.has('snowDedup:t:2001'), false, 'oldest excess pruned first')
  assert.equal(f.meta.has('snowDedup:t:2000'), false)
  assert.equal(f.meta.has('snowDedup:t:0'), true, 'newest kept')
})
