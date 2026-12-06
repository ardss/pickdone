/**
 * W77-F1 renderer store regression guards (tomato.js / habits.js / main.js boot ordering).
 * Fixes pinned here:
 *   [fix1] tomato giveUp on the REST phase claims 'startRestTime' first (the old path claimed {}
 *          unconditionally) — a float tick's finishRest and this giveUp could both settle the same
 *          row and both transition over a cancelled rest (last-writer-wins restDuration). Claim
 *          loss follows the shared state exactly like the focus branch.
 *   [fix2] main.js bootstrap awaits settings/initFromDb BEFORE category/init — mergeableLsTombstones
 *          used to read the PRE-sync default recycleBinAutoDeleteDays (30d) and drop
 *          older-than-30d rows on a freshly synced machine before a "never purge" setting arrived.
 *   [fix3] tomato loadState(voidExpired) compares elapsed against the phase's OWN planned duration
 *          (stamped at phase start), not the live tomatoTime/restTime setting — lowering 25→5
 *          mid-focus then restarting no longer voids a real 10-minute focus with no ledger row.
 *          The overnight-stale (>=24h) voiding stays intact.
 *   [fix4] habits persist refuses while a future-schema blob has been seen in localStorage —
 *          readLs already refused such blobs (empty defaults) but one local edit used to erase the
 *          future-version data from LS AND the durable DB meta row (downgrade-drown).
 *   [fix5] tomato giveUp on the idle/default path (nothing running here or in the shared mirror)
 *          early-returns instead of emitting reportRunningTransition('clear') +
 *          announceCrossDevice('idle') for a phase this window never saw running.
 * Run: node --test tests/unit/renderer/tomato-store-and-category-bootstrap.test.mjs (formerly w77-f1-store.test.mjs)
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
let importSeq = 0
const importSrc = p => import(pathToFileURL(path.join(ROOT, p)).href + '?fresh=' + (++importSeq))

if (!globalThis.window.location) globalThis.window.location = { hash: '' }

const LS_KEY = 'tomatoState'
const CLAIM_KEY = 'tomatoLastPhaseDone'
const HABITS_KEY = 'habitsState'
const MIN = 60000

const seedTomatoBlob = blob => globalThis.localStorage.setItem(LS_KEY, JSON.stringify(blob))
const clearTomato = () => {
  globalThis.localStorage.removeItem(LS_KEY)
  globalThis.localStorage.removeItem(CLAIM_KEY)
}

/* ---------- [fix3] loadState voids against the phase's OWN planned duration ---------- */

test('[fix3] a focus whose setting was lowered mid-focus is NOT voided at restart when its planned stamp says otherwise', async () => {
  clearTomato()
  seedTomatoBlob({ schemaV: 1, status: 'startTomatoTime', startedAt: Date.now() - 10 * MIN, tomatoTime: 5, restTime: 5, _plannedFocusMin: 25 })
  const tomato = (await importSrc('renderer/js/store/tomato.js')).default
  assert.equal(tomato.state.status, 'startTomatoTime',
    'a real 10-minute focus planned at 25 must survive the restart (live setting 5 must not void it)')
})

test('[fix3] a rest phase planned at 20 is not voided by a lowered restTime=1 after 2 elapsed minutes', async () => {
  clearTomato()
  seedTomatoBlob({ schemaV: 1, status: 'startRestTime', startedAt: Date.now() - 2 * MIN, tomatoTime: 25, restTime: 1, _plannedRestMin: 20 })
  const tomato = (await importSrc('renderer/js/store/tomato.js')).default
  assert.equal(tomato.state.status, 'startRestTime', 'the rest is judged against its own planned 20 minutes')
})

test('[fix3] legacy blobs without the stamp keep the old live-setting void behavior', async () => {
  clearTomato()
  seedTomatoBlob({ schemaV: 1, status: 'startTomatoTime', startedAt: Date.now() - 10 * MIN, tomatoTime: 5, restTime: 5 })
  const tomato = (await importSrc('renderer/js/store/tomato.js')).default
  assert.equal(tomato.state.status, 'default', 'no stamp -> falls back to the live setting (5 < 10min elapsed -> voided)')
})

test('[fix3] startFocus and completeFocus stamp the planned durations at phase start', () => {
  const src = read('renderer/js/store/tomato.js')
  assert.ok(src.includes("_plannedFocusMin: state.tomatoTime"), 'startFocus stamps the planned focus minutes')
  assert.ok(src.includes("_plannedRestMin: s.restTime"), 'completeFocus stamps the planned rest minutes')
})

test('[fix3] the overnight-stale (>=24h) voiding stays intact regardless of the planned stamp', async () => {
  clearTomato()
  seedTomatoBlob({ schemaV: 1, status: 'startTomatoTime', startedAt: Date.now() - 25 * 60 * MIN, tomatoTime: 25, restTime: 5, _plannedFocusMin: 600 })
  const tomato = (await importSrc('renderer/js/store/tomato.js')).default
  assert.equal(tomato.state.status, 'default', 'a 25h-old phase is stale-voided even though its stamp says 600min')
})

/* ---------- [fix1] rest-phase giveUp claims the rest phase ---------- */

const restState = (elapsedMs) => {
  const startedAt = Date.now() - elapsedMs
  return {
    st: {
      status: 'startRestTime', startedAt, attachTodo: null,
      todoTime: 25, restTime: 5, todayTomatoCount: 0, remainSec: 300,
      tomatoRecordList: [{ tomatoId: 'tmt_f_' + startedAt, endTime: startedAt, dateKey: 'x', succeed: true, focusDuration: 25, rest: 5, restDuration: 5 }],
      _pendingRestRowId: 'tmt_f_' + startedAt
    },
    startedAt
  }
}

test('[fix1] giveUp on the rest phase LOSES the claim (peer finishRest went first): follows the shared state, never settles', async () => {
  clearTomato()
  const tomato = (await importSrc('renderer/js/store/tomato.js')).default
  const { st, startedAt } = restState(1.2 * MIN)
  // peer (float tick) already claimed AND finished the rest: claim slot held, shared blob back to default
  globalThis.localStorage.setItem(CLAIM_KEY, 'startRestTime:' + startedAt)
  seedTomatoBlob({ schemaV: 1, status: 'default', startedAt: 0, tomatoTime: 25, restTime: 5 })
  const committed = []
  const dispatched = []
  const commit = (n, p) => { committed.push([n, p]); if (tomato.mutations[n]) tomato.mutations[n](st, p) }
  await tomato.actions.giveUp.call({ state: { todo: { todoList: [], recycleList: [] } } }, { state: st, commit, dispatch: n => dispatched.push(n) })
  const follow = committed.find(([n, p]) => n === 'patch' && p.status === 'default')
  assert.ok(follow, 'claim loss follows the shared state (patch to the peer-blob status), like the focus branch')
  assert.equal(st.tomatoRecordList[0].restDuration, 5, 'the row is NOT settled again — the peer already finished the rest (no double-settle)')
  assert.ok(!committed.some(([n]) => n === 'addRecord'), 'no abandon record is booked over a cancelled rest')
  assert.deepEqual(dispatched, [], 'no cross-device idle announce fires over the peer-owned transition')
  assert.equal(st.status, 'default', 'this window converges on the shared default instead of blind-writing its own view')
})

test('[fix1] giveUp on the rest phase WINS the claim: settles the measured rest exactly once and lands on default', async () => {
  clearTomato()
  const tomato = (await importSrc('renderer/js/store/tomato.js')).default
  const { st } = restState(1.2 * MIN) // 1.2 min rest -> measured 1
  const committed = []
  const commit = (n, p) => { committed.push([n, p]); if (tomato.mutations[n]) tomato.mutations[n](st, p) }
  await tomato.actions.giveUp.call({ state: { todo: { todoList: [], recycleList: [] } } }, { state: st, commit, dispatch: () => {} })
  assert.equal(st.tomatoRecordList[0].restDuration, 1, 'the winner settles the MEASURED rest duration')
  assert.equal(st.status, 'default', 'the rest abandon lands on default')
  const patches = committed.filter(([n]) => n === 'patch').length
  assert.equal(patches, 1, 'exactly one final patch (claim loss path would also have patched, but this is the won path)')
})

test('[fix1] the rest claim site exists in giveUp and releases on settle failure (structural)', () => {
  const src = read('renderer/js/store/tomato.js')
  const giveUpBody = src.slice(src.indexOf('giveUp ({'), src.indexOf('completeFocus ({'))
  assert.ok(giveUpBody.includes("claimPhase('startRestTime', s.startedAt)"),
    'the rest abandon path claims the rest phase (was {} unconditionally)')
  assert.ok(giveUpBody.includes('releasePhaseClaim(restClaim)'),
    'a settle throw releases the rest claim so finishRest can retry (no permanent wedge)')
})

/* ---------- [fix5] idle giveUp early-returns ---------- */

test('[fix5] giveUp with nothing running here or in the shared mirror early-returns: no writes, no announce, no durable-row clear', async () => {
  clearTomato()
  const tomato = (await importSrc('renderer/js/store/tomato.js')).default
  // shared mirror shows nothing running
  seedTomatoBlob({ schemaV: 1, status: 'default', startedAt: 0, tomatoTime: 25, restTime: 5 })
  const runningReports = []
  const prevApi = globalThis.window.todoAPI
  globalThis.window.todoAPI = { ...(prevApi || {}), tomatoRunningSession: r => runningReports.push(r) }
  try {
    const st = {
      status: 'default', startedAt: 0, attachTodo: null, todoTime: 25, restTime: 5,
      todayTomatoCount: 0, tomatoRecordList: [], remainSec: 1500
    }
    const committed = []
    const dispatched = []
    const commit = (n, p) => { committed.push([n, p]); if (tomato.mutations[n]) tomato.mutations[n](st, p) }
    await tomato.actions.giveUp.call({ state: { todo: { todoList: [], recycleList: [] } } }, { state: st, commit, dispatch: n => dispatched.push(n) })
    assert.deepEqual(committed, [], 'an idle giveUp writes NOTHING (no default re-patch)')
    assert.deepEqual(dispatched, [], 'no tomatoAnnounce idle dispatch for a phase never seen running')
    assert.deepEqual(runningReports, [], "the durable running-session row is NOT cleared by a window that never owned a phase")
  } finally {
    if (prevApi === undefined) delete globalThis.window.todoAPI
    else globalThis.window.todoAPI = prevApi
  }
})

test('[fix5] giveUp from default with a peer focus running in the shared mirror still books the measured abandon (caliber preserved)', async () => {
  clearTomato()
  const tomato = (await importSrc('renderer/js/store/tomato.js')).default
  seedTomatoBlob({ schemaV: 1, status: 'startTomatoTime', startedAt: Date.now() - 10 * MIN, tomatoTime: 25, restTime: 5 })
  const st = {
    status: 'default', startedAt: 0, attachTodo: null, todoTime: 25, restTime: 5,
    todayTomatoCount: 0, tomatoRecordList: [], remainSec: 1500
  }
  const commit = (n, p) => { if (tomato.mutations[n]) tomato.mutations[n](st, p) }
  await tomato.actions.giveUp.call({ state: { todo: { todoList: [], recycleList: [] } } }, { state: st, commit, dispatch: () => {} })
  const rec = st.tomatoRecordList[0]
  assert.ok(rec && rec.succeed === false && rec.focusDuration === 10, 'the peer-running focus is still measured and booked on abandon')
})

/* ---------- [fix2] boot ordering: settings/initFromDb before category/init ---------- */

test('[fix2] bootstrap awaits settings/initFromDb BEFORE category/init', () => {
  const src = read('renderer/js/main.js')
  const settingsIdx = src.indexOf("await store.dispatch('settings/initFromDb')")
  const categoryIdx = src.indexOf("await store.dispatch('category/init')")
  assert.ok(settingsIdx > -1, 'settings/initFromDb is awaited (no longer fire-and-forget)')
  assert.ok(categoryIdx > -1)
  assert.ok(settingsIdx < categoryIdx, 'the synced purge setting lands before the tombstone merge reads it')
  assert.ok(!/\n\s*store\.dispatch\('settings\/initFromDb'\)\.catch/.test(src), 'the old fire-and-forget dispatch is gone')
})

test('[fix2] category.js reads the purge setting from rootState.settings at merge time (observation pin, file untouched)', () => {
  const src = read('renderer/js/store/category.js')
  assert.ok(src.includes('mergeableLsTombstones(rows, rootState && rootState.settings && rootState.settings.recycleBinAutoDeleteDays)'),
    'the mergeableLsTombstones consumer keeps reading the (now-synced) setting')
})

/* ---------- [fix4] habits persist refuses while a future-schema blob is latched ---------- */

test('[fix4] a future-schema blob is refused at load AND latches: an edit afterwards does not erase it from LS or DB', async () => {
  globalThis.localStorage.removeItem(HABITS_KEY)
  const futureBlob = { schemaV: 99, habits: [{ id: 'h-future', name: 'FutureShape', records: { '2027-01-01': true } }], moments: [], savedAt: Date.now(), deleted: [], deletedMoments: [] }
  globalThis.localStorage.setItem(HABITS_KEY, JSON.stringify(futureBlob))
  const setMetaCalls = []
  const prevApi = globalThis.window.todoAPI
  globalThis.window.todoAPI = {
    ...(prevApi || {}),
    dbCall: async (op, params) => { if (op === 'setMeta') setMetaCalls.push(params); return 'ok' }
  }
  try {
    const habitsNs = await importSrc('renderer/js/store/habits.js')
    const habits = habitsNs.default
    habits.state() // instantiate the state factory -> readLs runs -> the latch engages
    assert.equal(habitsNs.habitsFutureBlobLatched(), true, 'the future blob latches the downgrade guard')
    assert.deepEqual(habits.state().habits, [], 'readLs still refuses the future blob -> empty defaults')
    // one local edit -> persist must refuse (previously this drowned the future blob in LS and DB)
    const s = habits.state()
    habits.mutations.addHabit(s, { name: 'LocalEdit' })
    const lsNow = JSON.parse(globalThis.localStorage.getItem(HABITS_KEY))
    assert.equal(lsNow.schemaV, 99, 'LS still carries the future blob (not drowned by the v1 rewrite)')
    assert.ok(lsNow.habits.some(h => h.id === 'h-future'), 'the future-version data survives the local edit')
    assert.equal(setMetaCalls.length, 0, 'no DB meta write happened while latched')
  } finally {
    if (prevApi === undefined) delete globalThis.window.todoAPI
    else globalThis.window.todoAPI = prevApi
  }
})

test('[fix4] without a future blob the latch stays off and persist works normally', async () => {
  globalThis.localStorage.removeItem(HABITS_KEY)
  const habitsNs = await importSrc('renderer/js/store/habits.js')
    const habits = habitsNs.default
    habits.state() // instantiate the state factory -> readLs runs -> the latch engages
  assert.equal(habitsNs.habitsFutureBlobLatched(), false, 'no future blob seen -> no latch')
  const s = habits.state()
  habits.mutations.addHabit(s, { name: 'Normal' })
  const blob = JSON.parse(globalThis.localStorage.getItem(HABITS_KEY))
  assert.equal(blob.schemaV, 1, 'the normal persist still writes the v1 blob')
  assert.ok(blob.habits.some(h => h.name === 'Normal'))
})
