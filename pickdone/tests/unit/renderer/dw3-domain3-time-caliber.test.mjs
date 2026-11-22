/**
 * Domain-3 renderer view time caliber (2026-09-23 wave) — regression guards.
 * Fixes covered:
 *   [D3-1] week boundaries single-sourced in utils/weekGrid.js; CalendarView time-block now
 *          follows settings.weekStartDay instead of the dayjs default (Sunday) grid
 *   [D3-2] utils/todayBounds.js today0/dayStart helpers; domain-3 files converged (partial —
 *          store/todo.js, EditPanel, taskMenu.js etc. belong to other domains, untouched)
 *   [D3-3] mmToHHmm/secToHHmmss single source in utils/tomatoShared.js; DayRail/EpReminders/
 *          TomatoFocusRecordModal/nlDate(×2) delegate to it
 * Run: node --test tests/unit/renderer/dw3-domain3-time-caliber.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { anchorPath } from '../../lib/source-anchors.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

const weekGrid = await import('../../../renderer/js/utils/weekGrid.js')
const todayBounds = await import('../../../renderer/js/utils/todayBounds.js')
const tomatoShared = await import('../../../renderer/js/utils/tomatoShared.js')
const { dayjs } = await import('../../../renderer/js/utils/core.js')

/* ---------- [D3-1] weekGrid single source ---------- */

test('[D3-1] weekGridStart: Wednesday 2026-09-23 lands on Mon 09-21 (default) / Sun 09-20 (sun start)', () => {
  const wed = dayjs('2026-09-23').startOf('day')
  assert.equal(wed.day(), 3, 'precondition: the probe day is a Wednesday')
  assert.equal(weekGrid.weekGridStart(+wed, false), +dayjs('2026-09-21'), 'mon-start grid begins Monday')
  assert.equal(weekGrid.weekGridStart(+wed, true), +dayjs('2026-09-20'), 'sun-start grid begins Sunday')
  // grid start is always a day-start ts (time-block pool compares t.dayStart against it)
  assert.equal(weekGrid.weekGridStart(+wed.hour(23).minute(59), false), +dayjs('2026-09-21'), 'time-of-day does not leak into the boundary')
})

test('[D3-1] isoWeek helpers keep the hard-Monday window FilterView/chartModels had before', () => {
  const wed = +dayjs('2026-09-23').hour(12)
  assert.equal(weekGrid.isoWeekStart(wed), +dayjs('2026-09-23').startOf('isoWeek'), 'same start as the former inline startOf(\'isoWeek\')')
  assert.equal(weekGrid.isoWeekEnd(wed), +dayjs('2026-09-23').endOf('isoWeek'), 'same end as the former inline endOf(\'isoWeek\')')
  assert.equal(dayjs(weekGrid.isoWeekEnd(wed)).day(), 0, 'isoWeek end is a Sunday')
})

test('[D3-1] CalendarView time-block consumes weekGridStart with the weekStartDay setting (no dayjs-default week left)', () => {
  const src = read('renderer/js/views/CalendarView.vue')
  assert.ok(src.includes("weekGridStart(Date.now(), this.settings.weekStartDay === 'sun')"),
    'tbDays/tbPool/nav resolve the week start through the shared helper honoring the setting')
  assert.ok(!src.includes("startOf('week')"), 'the dayjs-default (Sunday) week boundary is gone from CalendarView')
  const strip = read('renderer/js/components/DayDateStrip.vue')
  assert.ok(strip.includes("from '../utils/weekGrid.js'"), 'DayDateStrip imports the moved helpers (single source)')
})

test('[D3-1] FilterView/chartModels keep the hard-Monday window but through the shared module', () => {
  assert.ok(read('renderer/js/views/FilterView.vue').includes("from '../utils/weekGrid.js'"))
  const cm = read('renderer/js/views/statistics/chartModels.js')
  assert.ok(cm.includes("from '../../utils/weekGrid.js'"), 'chartModels imports the shared helper')
  assert.ok(!cm.includes("startOf('isoWeek')"), 'no inline isoWeek start left in chartModels')
  assert.ok(cm.includes('calGridOffset(today.day(), false)'), 'heatmap week-end math reuses calGridOffset')
})

/* ---------- [D3-2] todayBounds ---------- */

test('[D3-2] today0 equals the former inline dayjs().startOf("day"); dayStart normalizes any ts to midnight', () => {
  assert.equal(todayBounds.today0(), +dayjs().startOf('day'), 'today0 matches the expression it replaces')
  const noon = +dayjs('2026-09-23').hour(15).minute(42).second(13)
  assert.equal(todayBounds.dayStart(noon), +dayjs('2026-09-23').startOf('day'))
  assert.equal(todayBounds.today0(+dayjs('2026-01-01').hour(10).valueOf()), +dayjs('2026-01-01').startOf('day'), 'injected now is honored')
  // [day-caliber 2026-10-25] date-only STRINGS parse as LOCAL wall time, not UTC — the routed
  // todo.js call sites may hand a raw 'YYYY-MM-DD' through, and `new Date(str)` would read UTC
  // midnight (previous local day on UTC-negative zones; silent row-drop by the equality filters).
  assert.equal(todayBounds.dayStart('2026-09-23'), +dayjs('2026-09-23').startOf('day'), 'date-only string stays on the LOCAL day')
})

test('[D3-2] domain-3 files consume todayBounds (partial convergence; out-of-domain files untouched)', () => {
  for (const f of ['renderer/js/views/CalendarView.vue', 'renderer/js/views/FilterView.vue', 'renderer/js/components/DayRail.vue']) {
    assert.ok(read(f).includes('utils/todayBounds.js'), `${f} imports the helper`)
  }
  // 2026-09-23 (domain-5): the two assertions below were removed.
  // (1) `!read('store/todo.js').includes('todayBounds')` froze wave #133's TERRITORIAL claim into a
  //     permanent assertion — the planned domain-3 today0 convergence of store/todo.js would trip it
  //     through no fault of that change. Convergence is now protected by real behavior tests
  //     (today0/dayStart semantics above), not by source-string guards on other domains' files.
  // (2) `taskMenu.js.length > 0` was a always-true placeholder asserting nothing.
})

/* ---------- [D3-3] mmToHHmm / secToHHmmss single source ---------- */

test('[D3-3] mmToHHmm keeps DayRail clamping semantics: round + clamp to 0..1439', () => {
  const { mmToHHmm } = tomatoShared
  assert.equal(mmToHHmm(0), '00:00')
  assert.equal(mmToHHmm(735), '12:15')
  assert.equal(mmToHHmm(1439), '23:59', 'upper clamp')
  assert.equal(mmToHHmm(1500), '23:59', 'out-of-range clamps instead of spilling to 25:00')
  assert.equal(mmToHHmm(-5), '00:00', 'negative clamps to midnight')
  assert.equal(mmToHHmm(90.6), '01:31', 'rounds like the former Math.round inline')
})

test('[D3-3] secToHHmmss matches the former inline fmtSec', () => {
  const { secToHHmmss } = tomatoShared
  assert.equal(secToHHmmss(0), '00:00:00')
  assert.equal(secToHHmmss(3725), '01:02:05')
  assert.equal(secToHHmmss(-3), '00:00:00')
})

test('[D3-3] all four former inline sites delegate to the shared formatters', () => {
  const rail = read('renderer/js/components/DayRail.vue')
  assert.ok(rail.includes('minToHHmm (m) { return mmToHHmm(m) }'), 'DayRail delegates (clamping moved into the helper)')
  assert.ok(!rail.includes("padStart(2, '0') + ':' + String"), 'no inline HH:mm concatenation left in DayRail')
  const ep = read('renderer/js/components/edit-panel/EpReminders.vue')
  assert.ok(ep.includes('time: mmToHHmm(nm)'), 'EpReminders uses the shared formatter for the +30min stagger')
  const modal = read('renderer/js/components/TomatoFocusRecordModal.vue')
  assert.ok(modal.includes('const fmtSec = secToHHmmss'), 'TomatoFocusRecordModal fmtSec is the shared secToHHmmss')
  const nl = read('renderer/js/utils/nlDate.js')
  assert.ok(nl.includes('mmToHHmm(h * 60 + min)'), 'nlDate English branch labels via mmToHHmm')
  assert.ok(nl.includes('mmToHHmm(peeled.h * 60 + peeled.min)'), 'nlDate mixed CJK branch labels via mmToHHmm')
  assert.ok(!nl.includes("padStart(2, '0')}:${String("), 'no inline HH:mm template concatenation left in nlDate')
})

/* ---------- [day-caliber 2026-10-03] dayShift single source + day-step guard ---------- */

test('[day-caliber] dayShift steps calendar days, not 24h blocks (plain-TZ semantics)', () => {
  const { dayShift } = todayBounds
  const noon = +dayjs('2026-09-23').hour(12)
  assert.equal(dayShift(noon, 1), +dayjs('2026-09-24').hour(12), '+1 calendar day keeps time-of-day')
  assert.equal(dayShift(noon, -1), +dayjs('2026-09-22').hour(12), '-1 calendar day')
  assert.equal(dayShift(todayBounds.dayStart(noon), 2), +dayjs('2026-09-25'), 'from a midnight base, +2 lands the target midnight')
})

test('[day-caliber] migrated sibling-day sites consume dayShift; no ms day-step left in them', () => {
  // expiryGroups (TD-D1a): exact-equality tomorrow/day-after/upcoming filters
  const eg = read('renderer/js/utils/expiryGroups.js')
  assert.ok(eg.includes("from './todayBounds.js'"), 'expiryGroups imports the day-shift primitive')
  assert.ok(!/today\s*\+\s*(2\s*\*\s*)?(DAY_MS|86400000)/.test(eg), 'no `today + n*DAY_MS` sibling-day ms step left')
  // TomatoFocusRecordModal (TD-D1b): selDayStart / yesterday label / day bins
  const modal = read('renderer/js/components/TomatoFocusRecordModal.vue')
  assert.ok(modal.includes("dayShift } from '../utils/todayBounds.js'"), 'modal imports the day-shift primitive')
  assert.ok(!/todayTimestamp\s*\+/.test(modal), 'selDayStart must not ms-step off todayTimestamp')
  assert.ok(!/[-+]\s*(86400000|DAY_MS)/.test(modal), 'no +/- ms day-step left (day-fraction /86400000 divisors are NOT day stepping and stay)')
  // category (TD-D1c): tombstone cutoff + loadProjectMeta today0
  const cat = read('renderer/js/store/category.js')
  assert.ok(cat.includes('dayShift(dayStart(Date.now()), -retentionDays)'), 'tombstone cutoff uses the calendar-day primitive')
  assert.ok(!cat.includes('86400000'), 'no ms day arithmetic left in category store')
  assert.ok(cat.includes('today0()'), 'loadProjectMeta resolves the day boundary through todayBounds')
  assert.ok(!cat.includes("dayjs().startOf('day')"), 'no inline day-start left in category store')
})

test('[day-caliber] habit day keys derive from the reactive todayTimestamp (one definition)', () => {
  const habits = read('renderer/js/store/habits.js')
  assert.ok(!habits.includes('window.dayjs().format'), 'no second wall-clock day-key definition left in the store')
  assert.ok(habits.includes('rootState.todo.todayTimestamp'), 'streakOf/last30 take the reactive day owner from rootState')
  const hv = read('renderer/js/views/HabitView.vue')
  assert.ok(hv.includes('localDayKey(this.$store.state.todo.todayTimestamp)'),
    'HabitView.todayKey reads the reactive owner (was a zero-dep wall-clock computed)')
  assert.ok(!hv.includes('todayKey () { return dayjs().format'), 'old wall-clock computed gone')
  const rail = read('renderer/js/components/DayRail.vue')
  assert.ok(rail.includes("from '../../../shared/date-key.mjs'"), 'DayRail prune keys via the shared day-key module')
  assert.ok(!/keep\.add\(dayjs\(\)/.test(rail), 'prune keep-window no longer reads the UMD wall clock inline')
})

test('[day-caliber] counted ratchet: renderer startOf(\'day\') sites shrink, never grow', () => {
  // The class is "inline dayjs().startOf('day') reinvented per file" (todayBounds.js header:
  // 37 sites / 22 files). A 100-entry allowlist would ratify the disease; a COUNTED baseline
  // makes any new inline site fail CI while letting waves migrate call sites down over time.
  const root = anchorPath('rendererJsDir')
  let count = 0
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!/\.(js|vue)$/.test(e.name)) continue
      if (p.includes('utils' + path.sep + 'todayBounds.js')) continue // the single source itself
      count += (fs.readFileSync(p, 'utf8').match(/startOf\('day'\)/g) || []).length
    }
  }
  walk(root)
  // Baseline measured 2026-10-03 right after the day-caliber wave migrated its own files.
  const BASELINE = 128
  assert.ok(count <= BASELINE, `renderer has ${count} inline startOf('day') sites > baseline ${BASELINE} — route new ones through utils/todayBounds.js and shrink the baseline when migrating`)
})

test('[day-caliber] counted ratchet: no additive/multiplicative ms day-step left anywhere in renderer/js', () => {
  // Class-completeness: the earlier guard only banned ms steps inside the files the wave
  // happened to migrate — the stepping class could grow freely everywhere else (TodoGroups
  // cutoff, CalendarView week stepping, TagView windows, DayDateStrip grid, EditPanel
  // tomorrow chip, statistics day bins, ...). The class is "sibling-day arithmetic done as
  // `base ± n*86400000`/`base ± n*DAY_MS`": local midnights are 23h/25h apart across DST, so
  // exact-equality dayStart filters drop or duplicate rows. Every site must route through
  // dayShift(todayBounds). Day-fraction DIVISORS (`/ 86400000`, `864e5`) are not day stepping
  // and stay legal; so does ms arithmetic that never crosses a day boundary.
  const root = anchorPath('rendererJsDir')
  // additive/multiplicative day-step: `+/- ... * DAY_MS|86400000` or `+/- DAY_MS|86400000`
  const STEP = /[-+][^/\n]{0,40}[*]\s*(?:86400000|DAY_MS)|[-+]\s*(?:86400000|DAY_MS)/
  const hits = []
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!/\.(js|vue)$/.test(e.name)) continue
      const src = fs.readFileSync(p, 'utf8')
      // strip line comments so guard prose ("was `today - R1 * DAY_MS`") cannot self-trigger
      const code = src.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
      if (STEP.test(code)) hits.push(path.relative(root, p))
    }
  }
  walk(root)
  assert.deepStrictEqual(hits, [], `ms sibling-day stepping must route through dayShift(todayBounds) — found in: ${hits.join(', ')}`)
})

test('[day-caliber] DayRail steps through the single sanctioned primitive (no second stepper)', () => {
  // structure-size ratchet: the keep-window key builder moved to day-rail/plans.js
  const rail = read('renderer/js/components/DayRail.vue') + read('renderer/js/components/day-rail/plans.js')
  assert.ok(rail.includes('localDayKey(dayShift('), 'prune keep-window keys derive from dayShift')
  assert.ok(!/setDate\(/.test(rail), 'no Date#setDate day-stepping primitive alongside dayShift')
})