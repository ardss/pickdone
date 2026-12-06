/**
 * [maint/d26] DayRail plan-chip failure visibility + future-plan prune contract, and
 * observed startFocus dispatch.
 *
 * - DayRail plan-chip writes rolled optimistic state back on failure with ZERO user feedback
 *   (violating the D22/D23 "failure must be visible" contract): every .catch now surfaces a
 *   toast (reportPlanFail) before resyncing from the library.
 * - DayRail.prune physically deleted plan buckets more than 31 days in the future via
 *   db-plan-ops DELETE, contradicting its own "never delete future" contract; the keep window
 *   now spans [today-7d, today+366d] (~1 year pragmatic cap on the reachable horizon).
 * - The tomato startFocus shortcut dispatch used to be fire-and-forget; it goes through
 *   observeDispatch like TomatoBar.onPlayClick so a failed startFocus surfaces a toast.
 *   2026-12-06: the Today (Lab) view was retired; the guard now pins the surviving call
 *   site, main.js's startPomodoro shortcut case.
 *
 * SFC scripts are evaluated with the same loadSFC harness family as maint-0927-domainA.
 * Run: node --test tests/unit/renderer/maint-d26-dayrail-plan-failures.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

/* ---- env mocks (before renderer imports) ---- */
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
globalThis.window = { location: { hash: '' } }

const dayjs = (await import('dayjs')).default
const core = await import('../../../renderer/js/utils/core.js')
const bounds = await import('../../../renderer/js/utils/todayBounds.js')
const { localDayKey } = await import('../../../shared/date-key.mjs')
const rbk = await import('../../../renderer/js/utils/roleButtonKey.js')
const dayrail = await import('../../../renderer/js/components/day-rail/plans.js')
const segs = await import('../../../renderer/js/components/day-rail/segs.js')
const railFold = await import('../../../renderer/js/components/day-rail/railFold.js')
const card = await import('../../../renderer/js/components/day-rail/entryCard.js')

/** Evaluate a .vue <script> block with its imports injected (same harness as maint-0927-domainA) */
function loadSFC (rel, inject = {}) {
  const src = read(rel)
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, rel + ': <script> block not found')
  const code = m[1]
    .replace(/^\s*import\s+.*$\n?/gm, '')
    .replace(/export\s+default\s*\{/, 'return {')
  const names = Object.keys(inject)
  return new Function(...names, code)(...names.map(k => inject[k]))
}

const DayRail = loadSFC('renderer/js/components/DayRail.vue', {
  FMT: core.FMT, dayjs, FOCUS_INPUT_MAX_MINUTES: 600,
  localDayKey,
  toggleCompleteWithUndo: () => {}, removeWithUndo: () => {}, taskContextMenu: () => {},
  dayPlans: await import('../../../renderer/js/utils/dayPlans.js'),
  dayPlannedLoad: () => 0, loadLevel: () => '',
  getEstimate: () => 1, mmToHHmm: () => '00:00',
  today0: bounds.today0, dayShift: bounds.dayShift,
  crossDayMovePatch: (t, d) => ({ dayStart: d, todoTime: d }),
  roleButtonActivate: rbk.roleButtonActivate,
  // structure-size ratchet: DayRail.vue delegates to these day-rail/* modules
  migratePlansShape: dayrail.migratePlansShape, collectUsedPlanIds: dayrail.collectUsedPlanIds,
  bucketPlansByHour: dayrail.bucketPlansByHour, applyDropToPlans: dayrail.applyDropToPlans,
  collectPruneKeepKeys: dayrail.collectPruneKeepKeys, prunePlansInPlace: dayrail.prunePlansInPlace,
  V1_CSS: '', buildRailSegs: segs.buildRailSegs, watchRailWidth: railFold.watchRailWidth,
  minToDate: card.minToDate, dateToMin: card.dateToMin, hhmmToMin: card.hhmmToMin,
  railMinuteFromRect: card.railMinuteFromRect, entryCardTimestamps: card.entryCardTimestamps,
  buildEditDraft: card.buildEditDraft, buildCreateDraft: card.buildCreateDraft,
  buildCreatedRecord: card.buildCreatedRecord, entryCandidates: card.entryCandidates
})

/* ===== Prune: future plans survive ===== */

test('prune keeps plans 45 days out (old +31d bound physically deleted them)', () => {
  const future = dayjs().add(45, 'day').startOf('day').valueOf()
  const key = localDayKey(future)
  const ctx = { plans: { [key]: { t1: [{ mm: '09:00', id: 'p1' }] } } }
  DayRail.methods.prune.call(ctx)
  assert.ok(ctx.plans[key], 'a plan 45 days out must survive (the old +31d window deleted it)')
})

test('prune keeps plans just inside the ~1y cap and drops far-future + expired buckets', () => {
  const nearCap = dayjs().add(360, 'day').startOf('day').valueOf()
  const beyondCap = dayjs().add(400, 'day').startOf('day').valueOf()
  const expired = dayjs().subtract(10, 'day').startOf('day').valueOf()
  const kCap = localDayKey(nearCap)
  const kBeyond = localDayKey(beyondCap)
  const kExpired = localDayKey(expired)
  const ctx = { plans: { [kCap]: {}, [kBeyond]: {}, [kExpired]: {} } }
  DayRail.methods.prune.call(ctx)
  assert.ok(ctx.plans[kCap], '360 days out is inside the keep window')
  assert.ok(!ctx.plans[kBeyond], 'beyond the ~1y cap the GC still runs')
  assert.ok(!ctx.plans[kExpired], 'expired buckets are still pruned')
})

/* ===== Plan-chip failures must be visible ===== */

test('reportPlanFail surfaces the short actionFailedMsg prefix; the raw error goes to the console', () => {
  const toasts = []
  const logged = []
  const ctx = {
    $message: { error: s => toasts.push(s) },
    $t: k => (k === 'statsH.main.actionFailedMsg' ? 'Action failed. Please retry.' : k)
  }
  // [UX-E 2026-12-04] the raw exception no longer rides the toast — it is console.error'd here
  const realError = console.error
  console.error = (...a) => logged.push(a)
  try {
    DayRail.methods.reportPlanFail.call(ctx, new Error('library busy'))
  } finally {
    console.error = realError
  }
  assert.equal(toasts.length, 1)
  assert.match(toasts[0], /Action failed/)
  assert.ok(!String(toasts[0]).includes('library busy'), 'toast must not carry the raw exception text')
  assert.ok(logged.some(a => a.some(x => x instanceof Error && x.message === 'library busy')), 'the original error is logged instead')
})

test('reportPlanFail tolerates a missing $message (aux-window safety)', () => {
  assert.doesNotThrow(() => DayRail.methods.reportPlanFail.call({ $message: null, $t: k => k }, null))
})

test('every plan-chip write .catch reports the failure AND resyncs (rollback stays, silence gone)', () => {
  const src = read('renderer/js/components/DayRail.vue')
  assert.match(src, /const resync = \(\) => \{ this\.reportPlanFail\(\); this\._onPlansChanged\(\) \}/,
    'onDrop write-failure path toasts before resyncing')
  const catches = src.match(/\.catch\(e => \{ this\.reportPlanFail\(e\); this\._onPlansChanged\(\) \}\)/g) || []
  assert.ok(catches.length >= 2, 'removeChips + undo-addChips failures both toast (found ' + catches.length + ')')
  assert.doesNotMatch(src, /\.catch\(\(\) => this\._onPlansChanged\(\)\)/, 'no silent plan-chip catch remains')
})

/* ===== observed startFocus (main.js startPomodoro shortcut case) ===== */

// 2026-12-06: the Today (Lab) view was retired; the observed-dispatch guard moved to the
// surviving call site — main.js's startPomodoro shortcut case (same helper, same contract).
test('main.js startPomodoro routes through observeDispatch and surfaces a failure toast', async () => {
  const { observeDispatch } = await import('../../../renderer/js/utils/dispatchObserved.js')
  const dispatched = []
  const failingStore = {
    dispatch (action) {
      dispatched.push(action)
      return Promise.reject(new Error('ipc down'))
    }
  }
  const errs = []
  const realCE = console.error
  console.error = (...a) => errs.push(a.map(String).join(' '))
  let rejection = null
  try {
    await observeDispatch(failingStore, 'tomato/startFocus')
  } catch (e) {
    rejection = e
  } finally {
    console.error = realCE
  }
  assert.deepEqual(dispatched, ['tomato/startFocus'], 'the dispatch still happens (via observeDispatch)')
  assert.ok(rejection && rejection.message === 'ipc down', 'the failure is re-thrown so the call site .catch can toast')
  assert.ok(errs.some(s => s.includes('ipc down')), 'the original error reaches console.error')
  // main.js's .catch turns the rethrown failure into the shared actionFailedMsg toast
  const src = read('renderer/js/main.js')
  const startIdx = src.indexOf("case 'startPomodoro'")
  assert.ok(startIdx > -1, 'the startPomodoro shortcut case exists')
  const block = src.slice(startIdx, src.indexOf('case \'toggleAllSubtasks\''))
  assert.match(block, /if \(modalOpen\(\)\) break/, 'the overlay-ownership modal guard stays')
  assert.match(block, /observeDispatch\(store, 'tomato\/startFocus'\)\.catch\(/, 'the dispatch is observed, not fire-and-forget')
  assert.ok(block.includes('statsH.main.actionFailedMsg'), 'a failed startFocus surfaces the shared failure toast')
})

test('main.js imports observeDispatch (static anchor)', () => {
  const src = read('renderer/js/main.js')
  assert.match(src, /import \{ observeDispatch \} from '\.\/utils\/dispatchObserved\.js'/)
})
