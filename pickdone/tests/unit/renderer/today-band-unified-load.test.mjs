/**
 * [unified-load 2026-12-05] TodayView band merges onto ONE planned-load model.
 *
 * Owner decision: the today page used to show three different workload/harvest numbers.
 * Owner correction (later on 2026-12-05): the numerator is the sum of ENTERED estimates only;
 * The top band's numerator must now be the shared engine utils/loadWarn.js dayPlannedLoad
 * unestimated tasks are counted separately (unestimatedCount) and shown as a task count) fed with
 * today's groups only (overdue/expired groups excluded). The DENOMINATOR is always
 * dailyTomatoTarget; dailyLoadWarnThreshold (0 = off) only drives the warning colour /
 * the Over-by-n chip when planned exceeds it. The old "remaining" figure (余 n) and the
 * threshold-derived effectiveCap are gone, as is the unreachable bandNoEst chip (the engine
 * counts every unfinished task as >= 1, so planned === 0 with unestimated tasks can't happen).
 *
 * The .vue <script> block is evaluated with the loadSFC harness family (see maint-d26 / w9).
 * Run: node --test tests/unit/renderer/today-band-unified-load.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }

const dayjs = (await import('dayjs')).default
globalThis.window = { dayjs }
const { dayPlannedLoad, loadLevel, unestimatedCount } = await import('../../../renderer/js/utils/loadWarn.js')
const zhR = (await import('../../../renderer/js/i18n/locales/zh-CN-R.js')).default.loadR
const enR = (await import('../../../renderer/js/i18n/locales/en-US-R.js')).default.loadR

/** Evaluate a .vue <script> block with its imports injected (same harness as maint-d26/w9) */
function loadSFC (rel, inject = {}) {
  const src = read(rel)
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, rel + ': <script> block not found')
  const code = m[1]
    .replace(/^\s*import\s+.*$\n?/gm, '')
    .replace(/\s+as\s+\w+/g, '') // strip the file's TS annotations (`as HTMLElement`)
    .replace(/export\s+default\s*\{/, 'return {')
  const names = Object.keys(inject)
  return new Function(...names, code)(...names.map(k => inject[k]))
}

const Comp = loadSFC('renderer/js/views/TodayView.vue', {
  FMT: { date: 'YYYY-MM-DD', cnDate: 'MMM D' },
  dayStart: ts => +dayjs(ts).startOf('day'),
  maybeRunTour: () => {},
  getEstimate: id => ({ t2: 2, t6: 6, t9: 9 }[id] || 0),
  ensureEstimate: () => {},
  dayPlannedLoad,
  loadLevel,
  unestimatedCount,
  roleButtonActivate: () => () => {},
  ddMenuKey: () => {},
  TodoGroups: {}, DayDateStrip: {}, MatrixGrid: {}, DayDeck: {}, DepView: {}, DayRail: {}, EmptyState: {}, QuickAdd: {}
})

function ctxWith (groups, settings) {
  return {
    groups,
    settings,
    $store: { state: { ui: { daySelectedTs: 0 } } } // 0 = viewing today
  }
}

const G = (key, todos) => ({ key, todos })

test('band numerator = shared engine: unfinished only, real estimates only, overdue groups excluded', () => {
  const groups = [
    G('today-today', [{ taskId: 't2', complete: false }, { taskId: 'tx', complete: false }]), // 2 + 1 (missing est)
    G('today-done', [{ taskId: 'td', complete: true }]), // completed: engine skips
    G('expired-123', [{ taskId: 't9', complete: false }]) // overdue group: NOT today's plan
  ]
  const s = Comp.computed.workloadSummary.call(ctxWith(groups, { dailyTomatoTarget: 8, dailyLoadWarnThreshold: 10 }))
  assert.equal(s.planned, 2, 'only the entered estimate counts; the unestimated task is a task, not a tomato')
  assert.equal(s.estimated, true)
  assert.equal(s.openCount, 2)
  assert.equal(s.unestimated, 1)
  assert.equal(s.overBy, 0)
  assert.equal(s.level, 'ok')
  assert.equal(s.visible, true)
})

test('denominator is ALWAYS dailyTomatoTarget; threshold only drives the warning colour', () => {
  const groups = [G('today-today', [{ taskId: 't6', complete: false }])] // planned 6
  // between target (8) and... actually under target but over a low threshold 5: red band, no over chip
  const s1 = Comp.computed.workloadSummary.call(ctxWith(groups, { dailyTomatoTarget: 8, dailyLoadWarnThreshold: 5 }))
  assert.equal(s1.target, 8, 'denominator must be dailyTomatoTarget, not the threshold')
  assert.equal(s1.level, 'danger', 'planned 6 > threshold 5 -> warning colour')
  assert.equal(s1.overBy, 0, 'over target? 6 <= 8 -> no Over-by chip')
  assert.equal(s1.pct, 75, 'meter % rides on the target (6/8)')

  const heavy = [G('today-today', [{ taskId: 't9', complete: false }, { taskId: 'x1' }, { taskId: 'x2' }])] // 9 entered + 2 unestimated
  const s2 = Comp.computed.workloadSummary.call(ctxWith(heavy, { dailyTomatoTarget: 8, dailyLoadWarnThreshold: 10 }))
  assert.equal(s2.overBy, 1, 'planned 9 > target 8 -> Over-by 1')
  assert.equal(s2.level, 'ok', 'planned 9 <= threshold 10 -> no warning colour')
  assert.equal(s2.pct, 100, 'meter clamps at the target')

  // threshold 0 (off): over target still shows Over-by, but no warning colour
  const s3 = Comp.computed.workloadSummary.call(ctxWith(heavy, { dailyTomatoTarget: 8, dailyLoadWarnThreshold: 0 }))
  assert.equal(s3.overBy, 1)
  assert.equal(s3.level, 'ok', 'warnings off -> no warning colour even when over target')
})

test('the threshold-derived cap and the remaining figure are gone (computed + template + locales)', () => {
  const groups = [G('today-today', [{ taskId: 't2', complete: false }])]
  const s = Comp.computed.workloadSummary.call(ctxWith(groups, { dailyTomatoTarget: 8, dailyLoadWarnThreshold: 10 }))
  assert.ok(!('remaining' in s), 'no remaining figure under the unified model')
  assert.ok(!('effectiveCap' in s), 'no threshold-derived cap: denominator is always the target')
  assert.ok(!('doneUnits' in s), 'completed estimates no longer feed the band')

  const src = read('renderer/js/views/TodayView.vue')
  assert.ok(!src.includes('bandRemaining'), 'template must not render the remaining figure')
  assert.ok(!src.includes('bandNoEst'), 'bandNoEst chip is unreachable under the engine (every unfinished task counts >= 1)')
  assert.ok(src.includes('dayPlannedLoad'), 'band numerator must come from the shared loadWarn engine')
  // owner report 2026-12-05: a day where nothing is estimated shows a task count, not a made-up tomato figure
  const none = [G('today-today', [{ taskId: 'x1' }, { taskId: 'x2' }])]
  const sn = Comp.computed.workloadSummary.call(ctxWith(none, { dailyTomatoTarget: 8, dailyLoadWarnThreshold: 10 }))
  assert.equal(sn.planned, 0)
  assert.equal(sn.estimated, false)
  assert.equal(sn.unestimated, 2)
  assert.equal(sn.overBy, 0)

  assert.ok(!('bandRemaining' in zhR) && !('bandNoEst' in zhR), 'zh loadR drops the dead keys')
  assert.ok(!('bandRemaining' in enR) && !('bandNoEst' in enR), 'en loadR drops the dead keys')
})

test('zh/en loadR shards stay key-for-key with identical placeholders', () => {
  assert.deepEqual(Object.keys(zhR), Object.keys(enR))
  const ph = s => (String(s).match(/\{(\w+)\}/g) || []).sort()
  for (const k of Object.keys(zhR)) assert.deepEqual(ph(zhR[k]), ph(enR[k]), 'placeholder parity for ' + k)
  assert.ok(/\{planned\}.*\{target\}/.test(zhR.bandPlanned), 'bandPlanned exposes planned/target')
})

test('all-done day: 0 planned against the target, All-done chip instead of numbers', () => {
  const groups = [G('today-done', [{ taskId: 'td', complete: true }, { taskId: 'td2', complete: true }])]
  const s = Comp.computed.workloadSummary.call(ctxWith(groups, { dailyTomatoTarget: 8, dailyLoadWarnThreshold: 10 }))
  assert.equal(s.allDone, true, 'every task completed -> All-done chip')
  assert.equal(s.planned, 0)
  assert.equal(s.overBy, 0)
  assert.equal(s.level, 'ok')
  // a day with nothing at all hides the band entirely
  const empty = Comp.computed.workloadSummary.call(ctxWith([], { dailyTomatoTarget: 8, dailyLoadWarnThreshold: 10 }))
  assert.equal(empty.visible, false)
  assert.equal(empty.allDone, false)
})

test('engine contract unchanged: loadLevel stays the threshold gate (DayRail badge / project chip)', () => {
  assert.equal(loadLevel(10, 10), 'ok')
  assert.equal(loadLevel(11, 10), 'warn')
  assert.equal(loadLevel(11, 0), 'off')
})
