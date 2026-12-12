/*
 * Snow queue hydration and the single-source countdown:
 *   1. hydratePendingQueue(PENDING_SNOW_KEY) runs against an already-declared queue: a valid snow
 *      queue blob set BEFORE the module is imported is hydrated and replayed by a fresh module
 *      instance. The catch is split into parse failure (degrade + log) and revive/other failure
 *      (rethrown), so a real revive error is never swallowed as "corrupt blob".
 *   2. a corrupt blob (parse failure) degrades non-fatally, logs (observable), and does not poison
 *      later hydration.
 *   3. remainingSecOfState is the single source: running derives from startedAt and is floored and
 *      clamped to zero; idle falls back to the default 25 minutes; the rest phase uses restTime.
 *   4. anti-copy guard: the three components (TomatoBar/TomatoPanel/TomatoFloatPage) import
 *      remainingSecOfState and do not inline a hand-written countdown formula.
 * Run: node --test tests/unit/store/snow-queue-hydration-and-remaining-seconds.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { readAnchorSet } from '../../support/source-anchors.mjs'

const LEDGER_KEY = 'tomatoPendingLedger'
const SNOW_KEY = 'tomatoPendingSnow'
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

test('a snow entry persisted before a crash is hydrated and replayed in a fresh module instance', async () => {
  globalThis.localStorage.removeItem(LEDGER_KEY)
  globalThis.localStorage.removeItem(SNOW_KEY)
  // Pre-crash blob: a failed bumpSnow was mirrored to LS before the process died.
  globalThis.localStorage.setItem(SNOW_KEY, JSON.stringify({
    v: 1,
    entries: [{ seq: 41, ts: Date.now() - 60000, params: { taskId: 77, minutes: 25, dedupKey: '1700000000000' } }],
  }))

  const bumps = []
  globalThis.window.todoAPI = {
    // D14-C2: real db.bumpSnow contract is {ok:true|false,reason}, never {accepted,rejected}
    dbCall: async (op, params) => { if (op === 'bumpSnow') bumps.push(params); return { ok: true, minutes: 1 } },
    onAppQuittingFlush (cb) { this._quitCbs = (this._quitCbs || []).concat(cb) },
  }
  const { default: tomato } = await import('../../../renderer/js/store/tomato.js?d11r4-snow-hydrate')

  // Trigger the quit-flush path with a normal ledger write (same trigger as production quit)
  const s = { tomatoRecordList: [] }
  tomato.mutations.addRecord(s, { tomatoId: 'tmt_d11r4_h', endTime: Date.now(), dateKey: '2026-09-28', focusDuration: 25 })
  await new Promise(r => setTimeout(r, 20))
  const quitCbs = globalThis.window.todoAPI._quitCbs || []
  for (const cb of quitCbs) await cb()
  await new Promise(r => setTimeout(r, 20))

  assert.equal(bumps.filter(p => p && p.taskId === 77).length, 1,
    'the pre-crash snow entry hydrated at module load and replayed exactly once (pre-fix: hydrate hit the _pendingSnow TDZ, the ReferenceError was swallowed as "corrupt blob", and this bump never fired)')
  const after = readSnowEntries()
  assert.equal(after.length, 0, 'LS snow queue drains after successful replay')
})

// TQ-2: the mirror is per-entry keys (tomatoPendingSnow.<uid>); collect by prefix scan.
function readSnowEntries () {
  const out = []
  const ls = globalThis.localStorage
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i)
    if (k && k.indexOf('tomatoPendingSnow.') === 0 && k !== 'tomatoPendingSnow.corrupt') { try { out.push(JSON.parse(ls.getItem(k)).entry) } catch (e) { /* skip */ } }
  }
  return out
}

test('a corrupt (unparseable) snow blob still degrades non-fatally but logs, and does not poison hydration', async () => {
  globalThis.localStorage.setItem(LEDGER_KEY, '{not json either')
  globalThis.localStorage.setItem(SNOW_KEY, '{"v":1,"entries":[{"seq":7,')
  const errs = []
  const origErr = console.error
  console.error = (...a) => { errs.push(a.join(' ')) }
  try {
    const { default: tomato } = await import('../../../renderer/js/store/tomato.js?d11r4-corrupt')
    globalThis.window.todoAPI = { dbCall: async () => ({ accepted: 1, rejected: [] }) }
    const s = { tomatoRecordList: [] }
    tomato.mutations.addRecord(s, { tomatoId: 'tmt_d11r4_c', endTime: Date.now(), dateKey: '2026-09-28', focusDuration: 1 })
    // per-entry mirror exists synchronously at enqueue (the healthy dbCall below retires it later)
    let ledgerKeys = 0
    for (let i = 0; i < globalThis.localStorage.length; i++) {
      const k = globalThis.localStorage.key(i)
      if (k && k.indexOf('tomatoPendingLedger.') === 0) ledgerKeys += 1
    }
    assert.ok(ledgerKeys >= 1, 'the post-degrade ledger write is mirrored per-entry')
    await new Promise(r => setTimeout(r, 20))
  } finally {
    console.error = origErr
  }
  assert.equal(readSnowEntries().length, 0, 'no snow entries (this test writes none; corrupt leftovers did not resurrect)')
  assert.equal(globalThis.localStorage.getItem(SNOW_KEY), null, 'the corrupt legacy blob did not survive (no stale resurrection)')
  assert.ok(errs.some(t => t.includes('tomatoPendingSnow') && t.includes('corrupt')), 'parse failure is now logged with the offending key (was a silent comment-only catch)')
})

test('remainingSecOfState — running derives from startedAt with floor+clamp-to-zero, rest uses restTime, idle falls back to the default', async () => {
  const { remainingSecOfState } = await import('../../../renderer/js/store/tomato.js?d11r4-fn')
  const t0 = 1_700_000_000_000
  // Running focus: 25min total, 61s elapsed → floor to 61, remainder 1439
  assert.equal(remainingSecOfState({ status: 'startTomatoTime', startedAt: t0, tomatoTime: 25, restTime: 5 }, t0 + 61_000), 1500 - 61)
  // Elapsed beyond total clamps to 0 (no negative countdown)
  assert.equal(remainingSecOfState({ status: 'startTomatoTime', startedAt: t0, tomatoTime: 25 }, t0 + 26 * 60_000), 0)
  // Negative fraction (clock skew at click instant) clamps elapsed, not below zero
  assert.equal(remainingSecOfState({ status: 'startTomatoTime', startedAt: t0, tomatoTime: 25 }, t0 - 500), 25 * 60)
  // Rest phase uses restTime
  assert.equal(remainingSecOfState({ status: 'startRestTime', startedAt: t0, tomatoTime: 25, restTime: 5 }, t0 + 60_000), 4 * 60)
  // Running flag but missing startedAt → full amount, not NaN
  assert.equal(remainingSecOfState({ status: 'startTomatoTime', tomatoTime: 25, restTime: 5 }, t0), 25 * 60)
  // Idle → configured tomatoTime
  assert.equal(remainingSecOfState({ status: 'default', tomatoTime: 30, restTime: 5 }, t0), 30 * 60)
  // Idle with no configured duration → 25min default (not NaN, the old TomatoBar.remainSecNow could produce NaN*60)
  assert.equal(remainingSecOfState({ status: 'default' }, t0), 25 * 60)
  // Null state → idle default
  assert.equal(remainingSecOfState(null, t0), 25 * 60)
})

test('anti-re-copy guard — the three components consume the single source instead of hand-rolling the formula', async () => {
  const files = [
    'renderer/js/components/TomatoBar.vue',
    'renderer/js/components/TomatoPanel.vue',
    'renderer/js/views/TomatoFloatPage.vue',
  ]
  for (const f of files) {
    const src = readFileSync(join(ROOT, f), 'utf8')
    assert.ok(src.includes('remainingSecOfState'), f + ' imports the shared remaining-seconds source')
    assert.ok(!src.includes("s.status === 'startRestTime' ? s.restTime : s.tomatoTime) * 60"),
      f + ' no longer hand-writes the remaining-seconds formula')
  }
  // And the single source exists exactly once (tomato-pure split 2026-10-24: the formula
  // lives in store/tomato-pure.js; the set anchor scans store + pure — still exactly once).
  const store = readAnchorSet('tomatoStoreFamily')
  assert.equal((store.match(/restTime : s\.tomatoTime/g) || []).length, 1, 'the formula lives exactly once, in store/tomato.js(-pure.js)')
})
