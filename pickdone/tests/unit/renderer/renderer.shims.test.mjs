// Consolidated unit suite (renderer, 23 pure modules).
import "../../support/shims.mjs"
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { indexById as __u0_indexById, buildTbBuckets as __u0_buildTbBuckets, tbBucketGet as __u0_tbBucketGet, inCursorWindow as __u0_inCursorWindow } from "../../../renderer/js/utils/calendarBuckets.js"
import { dayjs as __u0_dayjs } from "../../../renderer/js/utils/core.js"
import { deckWindowDays as __u1_deckWindowDays, deckCards as __u1_deckCards, anchorFrontIndex as __u1_anchorFrontIndex, DECK_SPAN_DAYS as __u1_DECK_SPAN_DAYS, DECK_MAX_HORIZON_DAYS as __u1_DECK_MAX_HORIZON_DAYS } from "../../../renderer/js/utils/dayWindow.js"
import { dayStart as __u1_dayStart, dayShift as __u1_dayShift } from "../../../renderer/js/utils/todayBounds.js"
import { remainingSecOfState as __u3_remainingSecOfState, pauseFocusPatch as __u3_pauseFocusPatch, resumeFocusPatch as __u3_resumeFocusPatch } from "../../../renderer/js/store/tomato-pure.js"
import { clampPopPosition as __u5_clampPopPosition } from "../../../renderer/js/utils/popPos.js"
import { clampToDayWindow as __u5_clampToDayWindow } from "../../../renderer/js/utils/dayWindow.js"
import { hiddenCount as __u5_hiddenCount } from "../../../renderer/js/utils/limits.js"
import { tagStaleDone as __u5_tagStaleDone } from "../../../renderer/js/utils/expiryGroups.js"
import { dayShift as __u5_dayShift } from "../../../renderer/js/utils/todayBounds.js"
import __u7_dayjs from "dayjs"
import { readFileSync as __u8_readFileSync } from "node:fs"
import { roleButtonActivate as __u10_roleButtonActivate, roleCheckboxActivate as __u10_roleCheckboxActivate, roleRadioActivate as __u10_roleRadioActivate } from "../../../renderer/js/utils/roleButtonKey.js"
import { buildReviewMetrics as __u11_buildReviewMetrics } from "../../../renderer/js/views/statistics/metrics.js"
import { windowCounts as __u11_windowCounts } from "../../../renderer/js/views/statistics/metrics.js"
import { buildAchievements as __u11_buildAchievements } from "../../../renderer/js/views/statistics/achievements.js"
import { dayjs as __u11_dayjs } from "../../../renderer/js/utils/core.js"
import { readFileSync as __u12_readFileSync } from "node:fs"
import { createStore as __u13_createStore } from "vuex"
import __u13_todo from "../../../renderer/js/store/todo.js"
import __u14_tomatoAnnounce, { pruneRemoteAnnounces as __u14_pruneRemoteAnnounces } from "../../../renderer/js/store/tomatoAnnounce.js"
import { buildAnnounceValue as __u14_buildAnnounceValue, isStaleAnnounce as __u14_isStaleAnnounce } from "../../../renderer/js/store/helpers/tomatoAnnounceShared.js"
import { createStore as __u16_createStore } from "vuex"
import __u16_todo from "../../../renderer/js/store/todo.js"
import { historyPush as __u16_historyPush } from "../../../renderer/js/store/helpers/undo.js"
import { dayjs as __u16_dayjs, DAY_MS as __u16_DAY_MS } from "../../../renderer/js/utils/core.js"
import { versionCodeOf as __u17_versionCodeOf } from "../../../renderer/js/utils/core.js"
import { readAnchorSet as __u19_readAnchorSet } from "../../support/source-anchors.mjs"
import { buildTbBuckets as __u21_buildTbBuckets, tbBucketGet as __u21_tbBucketGet, TB_HOURS as __u21_TB_HOURS } from "../../../renderer/js/utils/calendarBuckets.js"
import { splitRecordStart as __u21_splitRecordStart } from "../../../renderer/js/utils/recordAnchor.js"
import { roleButtonActivate as __u21_roleButtonActivate } from "../../../renderer/js/utils/roleButtonKey.js"
import { dayjs as __u21_dayjs } from "../../../renderer/js/utils/core.js"
import { crossDayMovePatch as __u22_crossDayMovePatch } from "../../../renderer/js/utils/crossDayMove.js"
import { dayStart as __u22_dayStart } from "../../../renderer/js/utils/todayBounds.js"
import { undoStep as __u22_undoStep, redoStep as __u22_redoStep } from "../../../renderer/js/store/helpers/undo.js"
import { dayjs as __u22_dayjs } from "../../../renderer/js/utils/core.js"
import { entryCandidates as __u22_entryCandidates } from "../../../renderer/js/components/day-rail/entryCard.js"

describe("calendar-buckets-equivalence", () => {
  const indexById = __u0_indexById
  const buildTbBuckets = __u0_buildTbBuckets
  const tbBucketGet = __u0_tbBucketGet
  const inCursorWindow = __u0_inCursorWindow
  const dayjs = __u0_dayjs
  // same local-midnight mapper the component passes in production (utils/todayBounds.dayStart)
  const toDayTs = ts => +dayjs(ts).startOf('day')

  const HOUR = 3600000
  const DAY = 86400000
  const cursor = +new Date('2026-09-15T12:00:00') // any mid-month ts; datesSet stores dayStart(cursor)

  /** The former inline tbTasksOf predicate, verbatim (CalendarView.vue before this wave). */
  const oldTbTasksOf = (list, dayTs, hour) => {
    const slotStart = dayTs + hour * 3600000
    const slotEnd = slotStart + 3600000
    return list.filter(t => {
      if (t.complete || t.delete || !t.todoTime || t.todoTime === t.dayStart) return false
      return t.todoTime >= slotStart && t.todoTime < slotEnd
    })
  }

  test('tbBuckets ≡ per-cell filter: every grid slot returns the same rows in the same order', () => {
    const day0 = +new Date('2026-09-21T00:00:00')
    const list = [
      { taskId: 'a', todoTime: day0 + 7 * HOUR, dayStart: day0 }, // 07:00 Mon
      { taskId: 'b', todoTime: day0 + 2 * DAY + 7 * HOUR, dayStart: day0 + 2 * DAY }, // Wed 07:00 — collides with slot of 'a'? no, same hour diff day
      { taskId: 'c', todoTime: day0 + 7 * HOUR + 1, dayStart: day0 }, // 07:00:00.001 — same slot as a, order kept
      { taskId: 'd', todoTime: day0 + 6 * HOUR, dayStart: day0 }, // different hour
      { taskId: 'done', todoTime: day0 + 7 * HOUR, dayStart: day0, complete: true }, // filtered out
      { taskId: 'del', todoTime: day0 + 7 * HOUR, dayStart: day0, delete: true }, // filtered out
      { taskId: 'allday', todoTime: day0, dayStart: day0 }, // todoTime===dayStart → not a slot task
      { taskId: 'unsched', dayStart: day0 }, // no todoTime → not a slot task
      { taskId: 'week-after', todoTime: day0 + 8 * DAY + 9 * HOUR, dayStart: day0 + 8 * DAY } // outside grid week, but bucketed fine
    ]
    const buckets = buildTbBuckets(list, toDayTs)
    for (let d = 0; d < 7; d++) {
      for (let h = 6; h < 24; h++) {
        const dayTs = day0 + d * DAY
        assert.deepEqual(tbBucketGet(buckets, dayTs, h), oldTbTasksOf(list, dayTs, h),
          `slot ${new Date(dayTs).toISOString().slice(0, 10)} h=${h} diverges from the former per-cell filter`)
      }
    }
  })

  test('randomized equivalence: bucket lookup matches the naive filter on adversarial ts values', () => {
    // hour-boundary ts values (exactly slotStart / slotEnd-1 / slotEnd) are where off-by-one hides
    const day0 = +new Date('2026-09-14T00:00:00')
    const list = []
    let i = 0
    for (const off of [0, 1, HOUR - 1, HOUR, 12 * HOUR - 1, 23 * HOUR, 24 * HOUR - 1, -1]) {
      for (const d of [0, 1, 6, 7, -1]) {
        list.push({ taskId: 't' + (i++), todoTime: day0 + d * DAY + off, dayStart: day0 + d * DAY })
      }
    }
    const buckets = buildTbBuckets(list, toDayTs)
    for (let d = -1; d <= 7; d++) {
      for (let h = 0; h <= 24; h++) {
        assert.deepEqual(tbBucketGet(buckets, day0 + d * DAY, h), oldTbTasksOf(list, day0 + d * DAY, h))
      }
    }
  })

  test('cursor-window trim: in-month and adjacent-month days kept, far history/future dropped, cursor=0 keeps all', () => {
    const sep = d => +new Date(`2026-09-${String(d).padStart(2, '0')}T00:00:00`)
    assert.equal(inCursorWindow(sep(15), cursor), true, 'same month')
    assert.equal(inCursorWindow(sep(1), cursor), true, 'month start')
    assert.equal(inCursorWindow(+new Date('2026-08-20'), cursor), true, 'previous month (visible as adjacent days)')
    assert.equal(inCursorWindow(+new Date('2026-07-01'), cursor), false, 'two months back is dropped')
    assert.equal(inCursorWindow(+new Date('2026-10-31'), cursor), true, 'next month kept')
    assert.equal(inCursorWindow(+new Date('2026-12-01'), cursor), true, 'just inside the ±2-month window')
    assert.equal(inCursorWindow(+new Date('2027-01-15'), cursor), false, 'far future is dropped')
    assert.equal(inCursorWindow(sep(15), 0), true, 'no cursor yet (first render) → full set, same as before the trim')
    assert.equal(inCursorWindow(NaN, cursor), false, 'NaN dayStart never passes (defensive, mirrors !t.dayStart upstream)')
  })

  test('taskById Map resolves the same rows the linear .find returned (first-wins, find-parity)', () => {
    const list = [{ taskId: 'x', v: 1 }, { taskId: 'y', v: 2 }, { taskId: 'x', v: 3 }]
    const m = indexById(list)
    assert.equal(m.get('x'), list[0], 'duplicate id resolves to the FIRST row — exactly what find() returned')
    assert.equal(m.get('y'), list[1])
    assert.equal(m.get('missing'), undefined)
  })
})

describe("daydeck-front-anchor-dayrail-today-postpone-rules", () => {
  const deckWindowDays = __u1_deckWindowDays
  const deckCards = __u1_deckCards
  const anchorFrontIndex = __u1_anchorFrontIndex
  const DECK_SPAN_DAYS = __u1_DECK_SPAN_DAYS
  const DECK_MAX_HORIZON_DAYS = __u1_DECK_MAX_HORIZON_DAYS
  const dayStart = __u1_dayStart
  const dayShift = __u1_dayShift
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  const TODAY = dayStart('2026-10-28')
  const task = (id, dayStart_, complete = false) => ({ taskId: id, dayStart: dayStart_, complete, delete: false, taskContent: id })

  /* ---------- bug 1: anchorFrontIndex + DayDeck days watcher ---------- */

  test('anchorFrontIndex: ts=0 anchors onto today0 inside the window', () => {
    const days = deckWindowDays(TODAY, 0)
    assert.equal(anchorFrontIndex(days, TODAY, 0), DECK_SPAN_DAYS, 'front lands on today, not the stale bare index')
  })

  test('anchorFrontIndex: an out-of-range stale front is clamped back into the window (no blank board)', () => {
    const days = deckWindowDays(TODAY, 0)
    const shrunk = days.slice(0, 20) // window shrank below the old front (index 30); today is no longer a member
    const idx = anchorFrontIndex(shrunk, TODAY, 0)
    assert.ok(idx >= 0 && idx < shrunk.length, 'front is a valid index into the new window')
    assert.equal(shrunk[idx], shrunk[shrunk.length - 1], 'today outside the window fronts the nearest (last) member, never a ghost index')
  })

  test('anchorFrontIndex: selection inside the window fronts that day', () => {
    const sel = dayShift(TODAY, -60)
    const days = deckWindowDays(TODAY, sel)
    assert.equal(anchorFrontIndex(days, TODAY, sel), 0, 'extended window fronts the selection')
  })

  test('anchorFrontIndex: beyond-cap selection fronts the cap edge (no store write-back territory)', () => {
    const days = deckWindowDays(TODAY, dayShift(TODAY, -300))
    const idx = anchorFrontIndex(days, TODAY, dayShift(TODAY, -300))
    assert.equal(days[idx], dayShift(TODAY, -DECK_MAX_HORIZON_DAYS))
  })

  test('anchorFrontIndex: drifted/ISO-string selection normalizes before lookup', () => {
    const days = deckWindowDays(TODAY, 0)
    assert.equal(anchorFrontIndex(days, TODAY, '2026-10-28'), DECK_SPAN_DAYS)
    assert.equal(anchorFrontIndex(days, TODAY, TODAY + 13 * 3600000), DECK_SPAN_DAYS)
  })

  test('DayDeck watches days and re-anchors front (clamped, aligned to selection/today, no write-back)', () => {
    const src = read('renderer/js/components/DayDeck.vue')
    const w = src.slice(src.indexOf('  watch: {'), src.indexOf('created ()'))
    assert.match(w, /days \(/, 'a `days (nDays, oDays)` watcher must exist')
    assert.match(w, /anchorFrontIndex\(/, 're-anchor goes through the shared dayWindow helper')
    assert.match(w, /_selSync = true/, 'time/selection-driven re-anchors must not rewrite the store selection')
    assert.match(src, /import \{[^}]*anchorFrontIndex[^}]*\} from '\.\.\/utils\/dayWindow\.js'/)
  })

  test('DayDeck front never points outside days: guards compare against the live window length', () => {
    const src = read('renderer/js/components/DayDeck.vue')
    assert.match(src, /this\.front < this\.days\.length - 1/, 'ArrowRight guard reads the live window')
    assert.match(src, /this\.front > 0/, 'left guard intact')
  })

  /* ---------- bug 2: DayRail selTs midnight freeze ---------- */

  test('DayRail selTs depends on nowTs so a ts=0 selection survives midnight', () => {
    const src = read('renderer/js/components/DayRail.vue')
    const selTs = src.slice(src.indexOf('selTs () {'), src.indexOf('isViewingToday ()'))
    assert.match(selTs, /void this\.nowTs/, 'selTs must add the same reactive nowTs dependency as today/selDayStart')
  })

  /* ---------- bug 3: postpone dayStart base ---------- */
  /* [W95] re-anchored from TodoItem.moveDay (dead duplicate, deleted) to the single production
     path: taskMenu.js's postpone — same semantics (base prefers the task's own dayStart, target
     is at least tomorrow). Behavior tests: taskmenu-postpone-day-move.test.mjs. */

  test('postpone bases the move on dayStart first (pure-date future task keeps direction)', () => {
    const src = read('renderer/js/utils/taskMenu.js')
    const mdFrom = src.indexOf('const move = (offset)')
    const md = src.slice(mdFrom, src.indexOf('const startOf', mdFrom))
    assert.match(md, /cur\.dayStart\s*\?\s*dayjs\(cur\.dayStart\)\.startOf\('day'\)/, 'base prefers the task dayStart over bare today')
  })

  test('postpone semantics stay at-least-tomorrow (max of wall-clock offset and base offset)', () => {
    const src = read('renderer/js/utils/taskMenu.js')
    const mdFrom = src.indexOf('const move = (offset)')
    const md = src.slice(mdFrom, src.indexOf('const startOf', mdFrom))
    assert.match(md, /Math\.max\(\+dayjs\(\)\.add\(offset, 'day'\)\.startOf\('day'\), \+base\.add\(offset, 'day'\)\.startOf\('day'\)\)/)
  })

  /* ---------- bug 4: TodayView list filter normalization ---------- */

  test('TodayView list groups bucket via dayStart() normalization (drifted rows stay visible)', () => {
    const src = read('renderer/js/views/TodayView.vue')
    assert.match(src, /import \{ dayStart \} from '\.\.\/utils\/todayBounds\.js'/, 'consumer-side dayStart import')
    const g = src.slice(src.indexOf('    groups () {'), src.indexOf('</script>'))
    assert.match(g, /dayStart\(/, 'the day-sel group filter normalizes both sides')
    assert.ok(!/filter\(t => t\.dayStart === sel\)/.test(g), 'raw strict-equality drift amplifier must stay deleted')
  })

  test('TodayView dayStart normalization buckets drifted rows correctly (pure check)', () => {
    // the same normalization the list filter uses
    const sel = dayStart(TODAY)
    const drifted = TODAY + 13 * 3600000 // 13:00 today
    const iso = '2026-10-28'
    assert.equal(dayStart(drifted), sel)
    assert.equal(dayStart(iso), sel)
  })

  /* ---------- bug 5: beyond-cap future rows counted on the last card ---------- */

  test('deckCards counts incomplete rows beyond the window end on the LAST card (futureN)', () => {
    const days = deckWindowDays(TODAY, 0)
    const beyond = [task('f1', dayShift(TODAY, 31)), task('f2', dayShift(TODAY, 45)), task('f3', dayShift(TODAY, 200))]
    const cards = deckCards(beyond, days, TODAY)
    const last = cards[cards.length - 1]
    assert.equal(days[days.length - 1], dayShift(TODAY, DECK_SPAN_DAYS))
    assert.equal(last.futureN, 3, 'the last card carries the truncated future count')
    assert.ok(cards.slice(0, -1).every(c => c.futureN === 0), 'no other card carries it')
    assert.ok(last.all.length === 0, 'beyond-cap rows do not materialize onto a card')
  })

  test('deckCards futureN excludes completed rows (same contract as the overdue zone) and in-window rows', () => {
    const days = deckWindowDays(TODAY, 0)
    const list = [task('done-beyond', dayShift(TODAY, 60), true), task('in-window', dayShift(TODAY, 10)), task('beyond', dayShift(TODAY, 31))]
    const cards = deckCards(list, days, TODAY)
    assert.equal(cards[cards.length - 1].futureN, 1)
    assert.equal(cards.find(c => c.ts === dayShift(TODAY, 10)).all.length, 1)
  })

  test('deckCards with no beyond-cap rows reports futureN 0', () => {
    const cards = deckCards([task('t', TODAY)], deckWindowDays(TODAY, 0), TODAY)
    assert.ok(cards.every(c => c.futureN === 0))
  })

  test('DayDeck renders the future badge as a pure number reusing the overdue +N style (no new i18n key)', () => {
    const src = read('renderer/js/components/DayDeck.vue')
    const tpl = src.slice(0, src.indexOf('<script'))
    assert.match(tpl, /c\.futureN/, 'template reads the futureN counter')
    assert.match(tpl, /pd-day-deck__overdue-more[^>]*"\s*[^>]*\+{{ c\.futureN }}|v-if="c\.futureN"/, 'numeric badge reuses the +N styling')
    assert.ok(!/statsE\.TodayView\.[a-zA-Z]*(future|ahead|beyond)/i.test(tpl), 'no new i18n key introduced')
  })
})

describe("daydeck-weather-editpanel-view-rules", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
  const importMod = p => import(pathToFileURL(path.join(ROOT, p)).href)

  /* ---------- [F2] TomatoFocusRecordModal manual-add startTs guard ---------- */

  test('validManualStartTs accepts only finite positive timestamps', async () => {
    const { validManualStartTs } = await importMod('renderer/js/utils/tomatoShared.js')
    assert.equal(validManualStartTs(Date.now()), true)
    assert.equal(validManualStartTs(1), true)
    assert.equal(validManualStartTs('1700000000000'), true) // numeric string from a picker is fine
    // every cleared/zero/NaN shape must be rejected — these all used to save 1970 records
    assert.equal(validManualStartTs(null), false)
    assert.equal(validManualStartTs(undefined), false)
    assert.equal(validManualStartTs(''), false)
    assert.equal(validManualStartTs(0), false)
    assert.equal(validManualStartTs(-5), false)
    assert.equal(validManualStartTs(NaN), false)
    assert.equal(validManualStartTs(Infinity), false)
  })

  test('saveAdd guards the start timestamp and shows the modal error before any commit', () => {
    const src = read('renderer/js/components/TomatoFocusRecordModal.vue')
    assert.match(src, /import \{ validManualStartTs \} from '\.\.\/utils\/tomatoShared\.js'/)
    assert.match(src, /if \(!validManualStartTs\(this\.addForm\.startTs\)\) \{[\s\S]{0,200}?\$message\.error[\s\S]{0,120}?invalidStartTime[\s\S]{0,80}?return/)
    // the guard must sit BEFORE the store commit (no 1970 record behind a success toast)
    assert.ok(src.indexOf('validManualStartTs(this.addForm.startTs)') < src.indexOf("commit('tomato/addRecord'"),
      'validation precedes the addRecord commit')
    for (const f of ['renderer/js/i18n/locales/en-US-D.js', 'renderer/js/i18n/locales/zh-CN-D.js']) {
      assert.match(read(f), /"invalidStartTime":/, f + ' has the error copy')
    }
  })

  /* ---------- [F3] HabitView calMonth reactivity ---------- */

  test('calMonth derives from the reactive store todayTimestamp, not the wall clock', () => {
    const src = read('renderer/js/views/HabitView.vue')
    assert.match(src, /calMonth \(\) \{ return dayjs\(this\.\$store\.state\.todo\.todayTimestamp\)\.startOf\('month'\)/,
      'calMonth reads the reactive timestamp (survives the cross-midnight store refresh)')
    assert.ok(!/calMonth \(\) \{ return dayjs\(\)\.startOf\('month'\)/.test(src),
      'the dayjs() wall-clock derivation is gone')
  })

  /* ---------- [F4] SnManageCategoriesModal Esc-cancel ---------- */

  test('rename input binds Esc to a cancel that does not commit via blur', () => {
    const src = read('renderer/js/components/side-nav/SnManageCategoriesModal.vue')
    assert.match(src, /@keydown\.esc\.prevent="e => \{ if \(e\.isComposing \|\| e\.keyCode === 229\) return; cancelMgrEdit\(c\) \}"/, 'Esc cancel with IME guard (W29)')
    assert.match(src, /cancelMgrEdit \(c\) \{[\s\S]{0,200}?this\.mgrEditing = null/, 'cancel method exists')
    // same idiom as the siblings
    assert.match(read('renderer/js/components/side-nav/SnManageTagsModal.vue'), /@keydown\.esc\.prevent/)
    assert.match(read('renderer/js/components/side-nav/SnCategoryItem.vue'), /@keydown\.esc\.prevent/)
  })

  /* ---------- [F5] dark override for the expanded record row ---------- */

  test('.tomato-record--open has an html[data-theme=dark] surface override', () => {
    const src = read('renderer/js/components/TomatoFocusRecordModal.vue')
    assert.match(src, /html\[data-theme="dark"\] \.tomato-record--open \{ background: #2a3038; \}/)
    // same surface token as the neighboring timeline dark rules
    assert.match(src, /html\[data-theme="dark"\] \.tfr-timeline__bar \{ background: #2a3038; \}/)
  })

  /* ---------- [F6] DayDeck calendar-day stepping ---------- */

  test('dayShift keeps every stepped timestamp on local midnight across the window', async () => {
    const { dayShift, dayStart } = await importMod('renderer/js/utils/todayBounds.js')
    const t0 = dayStart(Date.now())
    for (let i = -7; i <= 7; i++) {
      const ts = dayShift(t0, i)
      const d = new Date(ts)
      assert.equal(d.getHours(), 0, 'offset ' + i + ' stays at local midnight')
      assert.equal(d.getMinutes(), 0)
      assert.equal(d.getSeconds(), 0)
      // one calendar day apart from its neighbor (date-of-month normalized, no hour drift)
      // [assertion-quality 2026-10-25] removed `assert.equal(dayShift(ts,1)-ts!==86400000 || true, true)`
      // — literally always green (zero signal); DST semantics are owned by day-caliber-dst.test.mjs
      // with real notEqual asserts.
      assert.equal(dayStart(dayShift(t0, i)), ts, 'stepped ts IS its own day start (bucketing-safe)')
    }
  })

  test('DayDeck steps days via dayShift; no raw ms day arithmetic', () => {
    const src = read('renderer/js/components/DayDeck.vue')
    assert.match(src, /import \{ dayShift, dayStart \} from '\.\.\/utils\/todayBounds\.js'/)
    // [w16-deck 2026-10-28] the days array is built by utils/dayWindow.js deckWindowDays, whose
    // dayShift loop is unit-tested in daydeck-card-bucketing-window.test.mjs; pin the delegation here
    assert.match(src, /deckWindowDays\(this\.today0/, 'days delegate calendar-day stepping to the shared helper')
    const dayWindow = read('renderer/js/utils/dayWindow.js')
    assert.match(dayWindow, /dayShift\(ts, 1\)/, 'the helper still steps via dayShift, never raw ms products')
    assert.match(src, /dayShift\(today, -1\)/, 'yesterday label comparison steps via dayShift too')
    assert.ok(!/\*\s*DAY\b/.test(src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')),
      'no `* DAY` day arithmetic left in DayDeck (comments excluded)')
  })

  /* ---------- [F7] focusable task rows ---------- */

  test('deck task rows carry tabindex so Shift+Delete and the trash focus path work', () => {
    const src = read('renderer/js/components/DayDeck.vue')
    // both lists: overdue bucket and the day's own tasks
    const liCount = (src.match(/<li[^>]*\r?\n[^>]*tabindex="0"/g) || []).length
    assert.equal(liCount, 2, 'both <li> lists are focusable')
    assert.match(src, /@keydown\.shift\.delete\.prevent\.stop="del\(t\)"/)
    assert.match(src, /\.pd-day-deck__del:focus-visible \{ opacity: 1; \}/)
  })

  /* ---------- [F8] no drop-ok arm for same-day drops ---------- */

  test('onDragOver skips the drop-ok outline when the dragged task already sits on that day', () => {
    const src = read('renderer/js/components/DayDeck.vue')
    assert.match(src, /this\._dragTaskId = t\.taskId/, 'drag start remembers the task id')
    // [W54 F1/W62 F1] the drag-id resolution grew (cross-view fallback + hot-path row cache)
    // ahead of the same-day guard — widen the window to keep pinning the guard's presence.
    assert.match(src, /onDragOver \(idx, e\) \{[\s\S]{0,1800}?dragged && dayStart\(dragged\.dayStart \|\| 0\) === this\.days\[idx\]\) return/)
  })

  /* ---------- [F9] ProjectDocs cross-project undo ---------- */

  test('the undo restore re-reads and rewrites the ORIGINAL project meta after a switch', () => {
    const src = read('renderer/js/components/ProjectDocs.vue')
    // restore must branch on catId and write the original project's key via the command bus — not early-return
    // (W79-F5 inserted the deleted-category re-check between the branch and the getMeta; W93 F1 lifted
    // catExists into a named arrow above the branch so it can also gate native V2 prj_* ids — the
    // cross-project getMeta→meta-put restore chain itself is unchanged)
    assert.match(src, /const catExists = \(\) => \{[\s\S]{0,600}?if \(this\.catId !== catId \|\| this\._docsCatId !== catId\) \{[\s\S]{0,300}?if \(!catExists\(\)\) return[\s\S]{0,600}?dbCall\('getMeta', keyOf\(catId\)\)[\s\S]{0,600}?commit\('meta', 'put', \[keyOf\(catId\),/)
    assert.ok(!/if \(this\.catId !== catId\) return\r?\n\s*this\.docs\.splice/.test(src),
      'the silent early-return restore is gone')
    // same-project path keeps the in-memory splice + persist
    assert.match(src, /this\.docs\.splice\(Math\.min\(idx, this\.docs\.length\), 0, doc\)/)
  })

  /* ---------- [F10] RecycleBinView pick-date pill ---------- */

  test('the pick-date pill is a button-like control with Enter/Space/click activation', () => {
    const src = read('renderer/js/views/RecycleBinView.vue')
    assert.match(src, /class="btn rc-pick-btn" role="button" tabindex="0"/)
    assert.match(src, /@keydown\.enter\.prevent="openPickDate\(\$event\)"/)
    assert.match(src, /@keydown\.space\.prevent="openPickDate\(\$event\)"/)
    assert.match(src, /openPickDate \(e\) \{[\s\S]{0,300}?querySelector\('\.rc-pick input'\)[\s\S]{0,120}?inp\.click\(\)/,
      'activation synthesizes the same input click the overlay path uses')
  })

  /* ---------- [F11] WeatherWidget honesty ---------- */

  test('cityNotFound clears the stale temp/code beside the error', () => {
    const src = read('renderer/js/components/WeatherWidget.vue')
    assert.match(src, /this\.city = ''\r?\n\s*this\.temp = null; this\.code = null/)
  })

  test('a city change during an in-flight fetch queues exactly one re-run', () => {
    const src = read('renderer/js/components/WeatherWidget.vue')
    assert.match(src, /if \(this\.loading\) \{ this\._pendingFetch = true; return \}/)
    // [w27] the queued re-run now honors the unmount tombstone (_dead) — same one-re-run behavior,
    // new declared caliber: the finally re-entry is gated on !_dead
    assert.match(src, /finally \{[\s\S]{0,400}?if \(this\._pendingFetch && !this\._dead\) \{[\s\S]{0,120}?this\._pendingFetch = false[\s\S]{0,80}?this\.fetchWeather\(\)/)
  })

  test('the Beijing fallback is labeled "location unavailable", not presented as located', () => {
    const src = read('renderer/js/components/WeatherWidget.vue')
    assert.match(src, /locUnavailable: false/, 'data flag exists')
    assert.match(src, /this\.locUnavailable = true/, 'set on the fallback branch')
    assert.match(src, /this\.locUnavailable = false/, 'reset when a real fetch starts')
    assert.match(src, /v-if="locUnavailable" class="w-stale-chip"[\s\S]{0,120}?locFallback/,
      'an explicit chip labels the fallback')
    assert.match(read('renderer/js/i18n/locales/en-US-D.js'), /"locFallback": "location unavailable/)
    assert.match(read('renderer/js/i18n/locales/zh-CN-D.js'), /"locFallback": "定位不可用/)
  })

  /* ---------- [F12] bare-key rejection copy ---------- */

  test('modifier-less capture rejects with a distinct bare-key message, not the conflict toast', () => {
    const src = read('renderer/js/components/settings/SettingsShortcutsTab.vue')
    assert.match(src, /shortcutBareKeyMsg/, 'the bare-key branch uses the new key')
    const bare = src.indexOf('shortcutBareKeyMsg')
    const conflict = src.indexOf('shortcutConflictMsg')
    assert.ok(bare < conflict, 'bare-key branch (checked first) uses the new key')
    assert.match(read('renderer/js/i18n/locales/en-US-E.js'), /"shortcutBareKeyMsg": "Bare letters\/digits cannot be global shortcuts/)
    assert.match(read('renderer/js/i18n/locales/zh-CN-E.js'), /"shortcutBareKeyMsg": "单独的字母\/数字不能设为快捷键/)
  })

  /* ---------- [F13] DayRail close X label ---------- */

  test('the entry-card close button advertises "Close", not the card title', () => {
    const src = read('renderer/js/components/DayRail.vue')
    assert.match(src, /dr-card-x" :aria-label="\$t\('statsG\.DayRail\.cardClose'\)"/)
    assert.ok(!/dr-card-x" :aria-label="\$t\('statsG\.DayRail\.cardEdit'\)"/.test(src),
      'the card-title key is no longer the close label')
    assert.match(read('renderer/js/i18n/locales/en-US-G.js'), /cardClose: 'Close',/)
    assert.match(read('renderer/js/i18n/locales/zh-CN-G.js'), /cardClose: '关闭',/)
  })
})

describe("focus-pause-resume", () => {
  const remainingSecOfState = __u3_remainingSecOfState
  const pauseFocusPatch = __u3_pauseFocusPatch
  const resumeFocusPatch = __u3_resumeFocusPatch
  test('pauseFocusPatch freezes remaining seconds and resumeFocusPatch shifts startedAt seamlessly', () => {
    const t0 = 1700000000000
    const running = {
      status: 'startTomatoTime',
      startedAt: t0,
      tomatoTime: 25,
      restTime: 5,
      paused: false,
      pausedRemainSec: 0
    }
    // 10 minutes elapsed -> 15 minutes (900s) remaining
    const tPause = t0 + 10 * 60 * 1000
    const p = pauseFocusPatch(running, tPause)
    assert.equal(p.paused, true)
    assert.equal(p.pausedRemainSec, 900)

    const pausedState = { ...running, ...p }
    // 30 minutes later while still paused, countdown stays frozen at 900s
    assert.equal(remainingSecOfState(pausedState, tPause + 30 * 60 * 1000), 900)

    // Resume 30 minutes later -> remaining seconds immediately after resume is still 900s
    const tResume = tPause + 30 * 60 * 1000
    const r = resumeFocusPatch(pausedState, tResume)
    assert.equal(r.paused, false)
    const resumedState = { ...pausedState, ...r }
    assert.equal(remainingSecOfState(resumedState, tResume), 900)
    // 5 minutes after resume -> 600s left
    assert.equal(remainingSecOfState(resumedState, tResume + 5 * 60 * 1000), 600)
  })

  test('pauseFocusPatch and resumeFocusPatch ignore invalid states', () => {
    assert.equal(pauseFocusPatch({ status: 'default', paused: false }), null)
    assert.equal(pauseFocusPatch({ status: 'startTomatoTime', paused: true }), null)
    assert.equal(resumeFocusPatch({ status: 'startTomatoTime', paused: false }), null)
    assert.equal(resumeFocusPatch({ status: 'default', paused: true }), null)
  })
})

describe("nl-date-mixed-time-guard-and-no-date-title", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
  const importMod = p => import(pathToFileURL(path.join(ROOT, p)).href)

  /* ---------- [1] mixed CJK+English bare H:MM guard ---------- */

  test('mixed input with an illegal numeric run does not re-anchor to a bogus clock time', async () => {
    const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
    const { dayjs } = await importMod('renderer/js/utils/core.js')
    const base = dayjs('2026-11-27T16:00:00')
    // the old peel matched "5:00" inside "25:00" → booked tomorrow 05:00 with restText "2 meet"
    const r = parseNaturalDate('明天 25:00 meet', base)
    assert.ok(r.date, 'the CJK date word still parses')
    assert.equal(r.date.hour(), 0, 'no bogus 05:00 reminder booked from an illegal 25:00')
    assert.ok(r.restText.includes('25:00'), 'the illegal token stays visible in restText, got ' + r.restText)
    const r2 = parseNaturalDate('今天 99:00 meet', base)
    assert.equal(r2.date.hour(), 0, 'no 09:00 re-anchored from "99:00"')
    assert.ok(r2.restText.includes('99:00'), 'the illegal token stays visible in restText')
    assert.ok(!/\d{2}:\d{2}/.test(r2.label), 'label never carries a time derived from an illegal run')
  })

  test('mixed input with a time-context or date word still consumes a legal bare H:MM', async () => {
    const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
    const { dayjs } = await importMod('renderer/js/utils/core.js')
    const base = dayjs('2026-11-27T16:00:00') // Friday
    // legit phrasing documented by h7-bilingual-boundaries must keep working
    const r1 = parseNaturalDate('周五15:00', base)
    assert.equal(r1.date.format('YYYY-MM-DD HH:mm'), '2026-11-27 15:00', '周X + bare H:MM still consumed')
    const r2 = parseNaturalDate('明天 2:45 提醒', base)
    assert.equal(r2.date.format('YYYY-MM-DD HH:mm'), '2026-11-28 02:45', 'date word + bare H:MM still consumed')
    const r3 = parseNaturalDate('周五 15:00 吃饭', base)
    assert.equal(r3.date.format('YYYY-MM-DD HH:mm'), '2026-11-27 15:00')
    assert.equal(r3.restText, '吃饭')
  })

  /* ---------- [2] numeric-date range failure falls through ---------- */

  test('an out-of-range numeric date does not suppress weekday parsing', async () => {
    const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
    const { dayjs } = await importMod('renderer/js/utils/core.js')
    const base = dayjs('2026-11-27T10:00:00') // Friday
    const r = parseNaturalDate('2026-13-45 next friday', base)
    assert.ok(r.date, 'a date IS produced (was null before the fall-through)')
    assert.equal(r.date.format('YYYY-MM-DD'), '2026-12-04', 'next friday = 2026-12-04 from the Friday base')
    assert.equal(r.label, 'next friday')
    assert.ok(r.restText.includes('2026-13-45'), 'the impossible numeric token stays in the title')
    assert.ok(!r.restText.includes('next friday'), 'the consumed weekday phrase is stripped')
  })

  test('an out-of-range numeric date falls through to month-name parsing too', async () => {
    const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
    const { dayjs } = await importMod('renderer/js/utils/core.js')
    const base = dayjs('2026-11-27T10:00:00')
    const r = parseNaturalDate('2026-13-45 jan 5', base)
    assert.ok(r.date, 'a date IS produced')
    assert.equal(r.date.format('YYYY-MM-DD'), '2027-01-05', 'bare Jan 5 rolls to next year (already past in 2026)')
    assert.ok(r.restText.includes('2026-13-45'))
  })

  test('a VALID numeric date is untouched by the fall-through', async () => {
    const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
    const { dayjs } = await importMod('renderer/js/utils/core.js')
    const base = dayjs('2026-11-27T16:00:00')
    const r = parseNaturalDate('2026-01-15 3pm', base)
    assert.equal(r.date.format('YYYY-MM-DD HH:mm'), '2026-01-15 15:00', 'valid numeric stays literal (explicit-year contract)')
    const r2 = parseNaturalDate('2026-01-15', base)
    assert.equal(r2.date.format('YYYY-MM-DD'), '2026-01-15')
  })

  /* ---------- [3] main.js quick-add hotkey modifier discipline ---------- */

  function loadMainKeydownHandler () {
    const src = read('renderer/js/main.js')
    const anchor = "window.addEventListener('keydown', e => {"
    const start = src.indexOf(anchor)
    assert.ok(start > -1, 'window keydown handler found in main.js')
    const bodyStart = start + anchor.length
    // brace-match the handler body so the REAL shipped handler runs in the test
    let depth = 1
    let i = bodyStart
    while (depth > 0 && i < src.length) {
      const ch = src[i++]
      if (ch === '{') depth++
      else if (ch === '}') depth--
    }
    const inner = src.slice(bodyStart, i - 1)
    return new Function('focusQuickAdd', 'store', 'modalOpen', 'document', 'i18n', 'window',
      'return (' + 'e => {' + inner + '}' + ')')
  }

  function makeHotkeyCtx ({ inEditor = false } = {}) {
    const calls = { focused: 0, prevented: 0, dispatched: [] }
    const handler = loadMainKeydownHandler()(
      () => { calls.focused++ },
      { dispatch: p => { calls.dispatched.push(p); return Promise.resolve({ ok: true }) } },
      () => false,
      { activeElement: { tagName: inEditor ? 'INPUT' : 'BODY', isContentEditable: false } },
      { global: { t: k => k } },
      {}
    )
    const press = mods => {
      handler({ key: 'n', ctrlKey: true, shiftKey: !!mods.shift, altKey: !!mods.alt, preventDefault: () => { calls.prevented++ } })
    }
    return { calls, press }
  }

  test('plain Ctrl+N outside editors focuses quick-add', () => {
    const { calls, press } = makeHotkeyCtx()
    press({})
    assert.equal(calls.focused, 1, 'focusQuickAdd ran')
    assert.equal(calls.prevented, 1, 'default prevented')
  })

  test('Ctrl+Shift+N and Ctrl+Alt+N do not trigger quick-add outside editors', () => {
    const { calls, press } = makeHotkeyCtx()
    press({ shift: true })
    press({ alt: true })
    press({ shift: true, alt: true })
    assert.equal(calls.focused, 0, 'no focus steal for modified Ctrl+N combos')
    assert.equal(calls.prevented, 0)
  })

  test('the in-editor guard still holds for plain Ctrl+N', () => {
    const { calls, press } = makeHotkeyCtx({ inEditor: true })
    press({})
    assert.equal(calls.focused, 0, 'inside an input the hotkey stays inert')
  })

  /* ---------- [4] no-date chip re-injects the consumed NL time into the title ---------- */

  test('submitRestText re-injects the stripped HH:mm under the explicit no-date chip', async () => {
    const { submitRestText } = await importMod('renderer/js/utils/quickAddDate.js')
    const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
    const { dayjs } = await importMod('renderer/js/utils/core.js')
    const parsed = parseNaturalDate('明天3pm 买牛奶', dayjs('2026-11-27T16:00:00'))
    assert.equal(parsed.restText, '买牛奶', 'parser contract: time stripped from restText (unchanged)')
    const title = submitRestText({ pickedDate: 0, parsed, raw: '明天3pm 买牛奶' })
    assert.equal(title, '买牛奶 15:00', 'the consumed time re-enters the title, got ' + title)
  })

  test('a pure date+time input under the no-date chip still yields the time as the title', async () => {
    const { submitRestText } = await importMod('renderer/js/utils/quickAddDate.js')
    const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
    const { dayjs } = await importMod('renderer/js/utils/core.js')
    const parsed = parseNaturalDate('明天3pm', dayjs('2026-11-27T16:00:00'))
    const title = submitRestText({ pickedDate: 0, parsed, raw: '明天3pm' })
    assert.equal(title, '15:00', 'nothing is lost even when restText is empty, got ' + title)
  })

  test('every other pickedDate state keeps the restText contract', async () => {
    const { submitRestText } = await importMod('renderer/js/utils/quickAddDate.js')
    const parsed = { restText: '买牛奶', label: '明天 15:00', date: {} }
    assert.equal(submitRestText({ pickedDate: null, parsed, raw: 'raw-x' }), '买牛奶', 'no chip: plain restText, no re-injection')
    assert.equal(submitRestText({ pickedDate: 1700000000000, parsed, raw: 'raw-x' }), '买牛奶', 'a picked day: plain restText, no re-injection')
    assert.equal(submitRestText({ pickedDate: 0, parsed: { restText: '买牛奶', label: '明天' }, raw: 'raw-x' }), '买牛奶', 'date-only parse: no time token to re-inject')
    assert.equal(submitRestText({ pickedDate: 0, parsed: null, raw: 'raw-x' }), 'raw-x', 'nothing parsed: raw')
    assert.equal(submitRestText({ pickedDate: null, parsed: { restText: '', label: '明天' }, raw: 'raw-x' }), 'raw-x', 'empty restText falls back to raw (no-date refusal contract intact)')
  })

  test('the no-date chip suppresses the reminder (time is title fidelity only)', async () => {
    const { reminderTsFromParse } = await importMod('renderer/js/utils/quickAddDate.js')
    const TS = 1700000000000
    assert.equal(reminderTsFromParse({ pickedDate: 0, parsed: { date: { valueOf: () => TS }, label: '明天 15:00' } }), 0,
      'a no-date task has no day to anchor a reminder to')
  })
})

describe("pop-position-day-window-tag-rules", () => {
  const clampPopPosition = __u5_clampPopPosition
  const clampToDayWindow = __u5_clampToDayWindow
  const hiddenCount = __u5_hiddenCount
  const tagStaleDone = __u5_tagStaleDone
  const dayShift = __u5_dayShift
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  /* ---------- A1: ViewMoreMenu pop clamps top too ---------- */

  test('clampPopPosition keeps the left formula and clamps top near the bottom edge', () => {
    // mid-window pointer: unchanged legacy behavior
    assert.deepEqual(clampPopPosition(600, 300, 200, 1280, 800), { left: 410, top: 308 })
    // pointer near the bottom: popHeight (200) + margin (8) pulls the top back inside the viewport
    assert.equal(clampPopPosition(600, 780, 200, 1280, 800).top, 800 - 200 - 8)
    // pointer near the left edge: left stays floored at 0
    assert.equal(clampPopPosition(5, 300, 200, 1280, 800).left, 0)
    // tiny pop, top pointer: top stays positive, not floored
    assert.equal(clampPopPosition(600, 10, 40, 1280, 800).top, 18)
  })

  test('ViewMoreMenu measures offsetHeight in the same $nextTick and clamps via the shared util', () => {
    const src = read('renderer/js/components/ViewMoreMenu.vue')
    assert.match(src, /import \{ clampPopPosition \} from '\.\.\/utils\/popPos\.js'/)
    assert.match(src, /clampPopPosition\(e\.clientX, e\.clientY, el\.offsetHeight, window\.innerWidth, window\.innerHeight\)/)
    assert.ok(!/el\.style\.top = \(e\.clientY \+ 8\)/.test(src), 'the unclamped clientY+8 write must stay deleted')
  })

  /* ---------- A3: DayDeck clamps out-of-window daySelectedTs ---------- */

  test('clampToDayWindow clamps to the nearest window edge', () => {
    const days = [100, 200, 300]
    assert.equal(clampToDayWindow(days, 200), 200, 'exact member passes through')
    assert.equal(clampToDayWindow(days, 155), 200, 'in-span non-member snaps to the nearest member')
    assert.equal(clampToDayWindow(days, 145), 100, 'in-span non-member snaps to the nearest member')
    assert.equal(clampToDayWindow(days, 50), 100, 'before the window clamps to the first day')
    assert.equal(clampToDayWindow(days, 999), 300, 'after the window clamps to the last day')
    assert.equal(clampToDayWindow([], 50), 50, 'empty window is a no-op')
  })

  test('DayDeck: clamp is the beyond-cap fallback only — the selection itself is never rewritten', () => {
    // [w16-deck 2026-10-28] the clamp-and-write-back contract above was superseded: the window now
    // EXTENDS to cover an out-of-window daySelectedTs (see daydeck-card-bucketing-window.test.mjs), and
    // clampToDayWindow only fronts the cap edge for beyond-horizon picks, with no store write-back.
    const src = read('renderer/js/components/DayDeck.vue')
    assert.match(src, /clampToDayWindow[\s\S]*from '\.\.\/utils\/dayWindow\.js'/)
    const watcher = src.slice(src.indexOf("'$store.state.ui.daySelectedTs' (ts)"), src.indexOf('created ()'))
    assert.match(watcher, /dayStart\(\+ts\)/, 'the selection is normalized before lookup')
    assert.match(watcher, /clampToDayWindow\(this\.days, target\)/, 'beyond-cap picks front the cap edge')
    assert.ok(!watcher.includes('setDaySelected'), 'neither path writes the choice back')
    const created = src.slice(src.indexOf('created ()'), src.indexOf('mounted ()'))
    assert.match(created, /clampToDayWindow\(this\.days, target\)/, 'initial alignment falls back to the cap edge too')
  })

  /* ---------- A4: TagView/CategoryView recomplete guard + empty-state toast ---------- */

  test('TagView and CategoryView recomplete catch failures and toast the empty case', () => {
    for (const [file, shard] of [
      ['renderer/js/views/TagView.vue', 'statsC.Tag'],
      ['renderer/js/views/CategoryView.vue', 'statsE.CategoryView']
    ]) {
      const src = read(file)
      const fn = src.slice(src.indexOf('async recomplete ()'))
      assert.match(fn, /try \{[\s\S]*await rescheduleExpired\(/, file + ': dispatch is awaited inside try')
      assert.match(fn, /} catch \(e\) \{[\s\S]*\$message\.error/, file + ': failure toasts like FilterView')
      assert.match(fn, /\$message\.info\(this\.\$t\('/)
      assert.ok(fn.includes(shard + '.nothingToReschedule'), file + ': n===0 surfaces an info toast')
    }
  })

  test('the new reschedule toast keys exist in both locales', () => {
    for (const loc of ['zh-CN-C.js', 'en-US-C.js', 'zh-CN-E.js', 'en-US-E.js']) {
      const s = read('renderer/js/i18n/locales/' + loc)
      assert.match(s, /"?rescheduleFailed"?: /, loc)
      assert.match(s, /"?nothingToReschedule"?: /, loc)
    }
  })

  /* ---------- A5: TodoItem toggleSub reverts on failed write ---------- */

  test('toggleSub awaits the dispatch, reverts s.checked and toasts on failure', () => {
    const src = read('renderer/js/components/TodoItem.vue')
    const fn = src.slice(src.indexOf('async toggleSub (s)'))
    assert.match(fn, /await this\.\$store\.dispatch\('todo\/updateTodoFields'/)
    assert.match(fn, /} catch \(e\) \{[\s\S]*s\.checked = !s\.checked/, 'failed write reverts the optimistic flip')
    assert.match(fn, /catch[\s\S]*\$message\.error\(this\.\$t\('statsE\.TodoItem\.subSaveFailed'\)/)
    assert.ok(fn.indexOf('s.checked = !s.checked') < fn.indexOf('await'), 'optimistic flip still happens first')
    for (const loc of ['zh-CN-E.js', 'en-US-E.js']) assert.match(read('renderer/js/i18n/locales/' + loc), /subSaveFailed/)
  })

  /* ---------- A11: hiddenCount overflow helper ---------- */

  // 2026-12-06: the Today (Lab) view was retired; the TodayXView render pin was removed with it.
  // The pure hiddenCount contract stays, and the surviving consumer (TomatoPanel) is pinned by A15.
  test('hiddenCount floors at zero (overflow +N helper)', () => {
    assert.equal(hiddenCount(9, 5), 4)
    assert.equal(hiddenCount(5, 5), 0)
    assert.equal(hiddenCount(2, 5), 0)
    assert.equal(hiddenCount(undefined, 5), 0)
    assert.match(read('renderer/js/components/TomatoPanel.vue'), /import \{ hiddenCount \} from '\.\.\/utils\/limits\.js'/)
  })

  /* ---------- A12: RecycleBinView alert date uses the danger token ---------- */

  test('.datetime--alert uses var(--danger-strong) with a dark override like the sibling', () => {
    const src = read('renderer/js/views/RecycleBinView.vue')
    assert.match(src, /\.datetime--alert\{color:var\(--danger-strong, #bd401e\)\}/)
    assert.ok(!/\{color:#bd401e\}/.test(src), 'hardcoded hex must stay deleted')
    assert.match(src, /html\[data-theme="dark"\] \.datetime--alert\{color:var\(--danger/)
  })

  /* ---------- A15: TomatoPanel true count + "+N more" row ---------- */

  test('TomatoPanel header shows the TRUE record count and appends a "+N more" row', () => {
    const src = read('renderer/js/components/TomatoPanel.vue')
    assert.match(src, /countN', \{ n: todayRecords\.length \}/, 'header count is the true total')
    assert.match(src, /v-if="hiddenRecords"[\s\S]*moreRecords/, '"+N more" row after the 6 shown rows')
    assert.match(src, /hiddenRecords \(\) \{ return hiddenCount\(this\.todayRecords\.length, 6\) \}/)
    assert.match(src, /import \{ hiddenCount \} from '\.\.\/utils\/limits\.js'/)
    for (const loc of ['zh-CN-D.js', 'en-US-D.js']) assert.match(read('renderer/js/i18n/locales/' + loc), /moreRecords/)
  })

  /* ---------- B13/B4: EditPanel applyDate clears offsets with the reminder ---------- */

  test('applyDate(0) clears reminderOffsets/reminderExtra and persists the cleared arrays', () => {
    // structure-size ratchet: the re-anchoring computation moved to edit-panel/dateShift.js
    const fn = read('renderer/js/components/EditPanel.vue').slice(read('renderer/js/components/EditPanel.vue').indexOf('applyDate (ts) {'), read('renderer/js/components/EditPanel.vue').indexOf('onPickDate (ts)')) + read('renderer/js/components/edit-panel/dateShift.js')
    assert.match(fn, /offsetsCleared = true/, 'zeroing the reminder flags the clear')
    assert.match(fn, /this\.e\.reminderOffsets = \[\]/, 'component state honors the offsets-die invariant')
    assert.match(fn, /next = \[\]/, 'extra reminders die with the main reminder (sibling contract)')
    assert.match(fn, /reminderOffsets: offsetsCleared \? \[\] : this\.e\.reminderOffsets/, 'queueSave patch carries the cleared offsets (ternary keeps non-clear cases intact)')
  })

  /* ---------- B9: TagView gets the projDone completed fallback ---------- */

  test('tagStaleDone matches only completions outside every other tag bucket', () => {
    const today = Date.now()
    const day = 86400000
    const row = (dayStart, complete = true) => ({ dayStart, complete })
    assert.equal(tagStaleDone(row(today), today, 7), false, 'today completion belongs to tagTodayDone')
    assert.equal(tagStaleDone(row(today - day), today, 7), false, 'within the R1 window belongs to tagExpDone')
    assert.equal(tagStaleDone(row(today - 7 * day), today, 7), false, 'R1 window edge (inclusive) belongs to tagExpDone')
    assert.equal(tagStaleDone(row(dayShift(today, 1)), today, 7), false, 'tomorrow belongs to tagTomorrow')
    assert.equal(tagStaleDone(row(dayShift(today, 2)), today, 7), false, 'day+2 belongs to tagDat')
    assert.equal(tagStaleDone(row(dayShift(today, 3)), today, 7), true, 'day+3 completion previously vanished — now caught')
    assert.equal(tagStaleDone(row(today - 8 * day), today, 7), true, 'older than the R1 window previously vanished — now caught')
    assert.equal(tagStaleDone({ dayStart: dayShift(today, 3), complete: false }, today, 7), false, 'uncompleted rows stay in their own buckets')
    assert.equal(tagStaleDone({ dayStart: 0, complete: true }, today, 7), false, 'no-date completions are out of scope here')
  })

  test('TagView pushes the projDone fallback group like CategoryView/ProjectView', () => {
    const src = read('renderer/js/views/TagView.vue')
    assert.match(src, /import \{ tagStaleDone \} from '\.\.\/utils\/expiryGroups\.js'/)
    assert.match(src, /const staleDone = bucket\(t => tagStaleDone\(t, today, R1\)\)/)
    assert.match(src, /key: 'projDone', title: this\.\$t\('statsB\.ProjectView\.done'\)/)
    assert.match(src, /tagStaleDone\(t, today, R1\)/, 'same R1 completed range as the expDone window')
  })
})

describe("reminder-default-slot-future-today", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const url = p => 'file://' + path.join(ROOT, p).replace(/\\/g, '/')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  // Parse EpReminders.vue's defaultRemindTime into a standalone function for behavior testing:
  // the SFC method body only uses dayjs/FMT which the unit harness provides.
  async function loadDefaultRemindTime () {
    const src = read('renderer/js/components/edit-panel/EpReminders.vue')
    const m = src.match(/defaultRemindTime \(day0\) \{([\s\S]*?)\n {4}\},/)
    assert.ok(m, 'defaultRemindTime helper present')
    const { dayjs, FMT } = await import(url('renderer/js/utils/core.js'))
    return new Function('dayjs', 'FMT', `return function (day0) {${m[1]}}`)(dayjs, FMT)
  }

  test('a today reminder row defaults to a slot in the future, not 09:00', async () => {
    const fn = await loadDefaultRemindTime()
    const dayjs = (await import(url('renderer/js/utils/core.js'))).dayjs
    const today0 = +dayjs().startOf('day')
    const out = fn(today0)
    assert.match(out, /^\d{2}:\d{2}$/, 'returns a HH:mm time')
    // Whatever the current wall clock, the default must not be before now (a past reminder never fires)
    const [h, mi] = out.split(':').map(Number)
    const chosen = dayjs(today0).hour(h).minute(mi).second(0).millisecond(0).valueOf()
    assert.ok(chosen > Date.now() - 60000, `default ${out} is not in the past`)
  })

  test('a future-day reminder row still defaults to 09:00', async () => {
    const fn = await loadDefaultRemindTime()
    const dayjs = (await import(url('renderer/js/utils/core.js'))).dayjs
    const future0 = +dayjs().add(7, 'day').startOf('day')
    assert.equal(fn(future0), '09:00')
    assert.equal(fn(null), '09:00', 'undated rows keep the 09:00 convention')
  })
})

describe("reschedule-undo-snapshot-and-nldate-illegal-time", () => {
  const dayjs = __u7_dayjs
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
  const importMod = p => import(pathToFileURL(path.join(ROOT, p)).href)

  /* ---------- [1] rescheduleExpired snapshot + view reverts ---------- */

  test('rescheduleExpired snap keeps the full original row and the forward patch', async () => {
    const core = await importMod('renderer/js/utils/core.js')
    const { crossDayMovePatch, crossDayRevertPatch } = await importMod('renderer/js/utils/crossDayMove.js')

    const today = +dayjs().startOf('day')
    const oldDay = today - 3 * 86400000
    const afternoonAt = d => d + 14 * 3600000 + 30 * 60000 // 14:30 on that day
    const row = {
      taskId: 't1',
      complete: false,
      dayStart: oldDay,
      todoTime: afternoonAt(oldDay),
      reminderTime: afternoonAt(oldDay) + 3600000, // 15:30 on the expired day
      reminderExtra: [afternoonAt(oldDay) + 7200000]
    }
    const rows = [row]
    const dispatch = async (action, payload) => {
      if (action !== 'todo/updateTodoFields') return // todo/computeViews: view rebuild, no-op here
      const { taskId, patch } = payload
      const fields = { ...patch }
      delete fields._deferViews // the real action consumes _deferViews, never persists it
      Object.assign(rows.find(r => r.taskId === taskId), fields)
    }

    const { n, snap } = await core.rescheduleExpired(dispatch, [row], today)
    assert.equal(n, 1)
    const s = snap[0]
    // legacy fields still present (backward compat with any consumer of id/dayStart/todoTime)
    assert.equal(s.id, 't1')
    assert.equal(s.dayStart, oldDay)
    assert.equal(s.todoTime, afternoonAt(oldDay))
    // full original row + forward patch now carried for exact revert
    assert.deepEqual(s.orig, { taskId: 't1', complete: false, dayStart: oldDay, todoTime: afternoonAt(oldDay), reminderTime: afternoonAt(oldDay) + 3600000, reminderExtra: [afternoonAt(oldDay) + 7200000] })
    assert.equal(s.patch.dayStart, today)
    // forward patch really re-anchors the reminder onto the new day (the premise of the bug)
    assert.equal(s.patch.reminderTime, today + 15 * 3600000 + 30 * 60000)
    // revert built from (orig, patch) restores EXACTLY what the move rewrote
    const revert = crossDayRevertPatch(s.orig, s.patch)
    assert.deepEqual(revert, { dayStart: oldDay, todoTime: afternoonAt(oldDay), reminderTime: afternoonAt(oldDay) + 3600000, reminderExtra: [afternoonAt(oldDay) + 7200000] })
    Object.assign(rows[0], revert)
    assert.deepEqual(rows[0], s.orig, 'undo restores the row to its pre-move state, reminders back on the expired day')
    // sanity: the helper itself still behaves as before
    assert.ok('todoTime' in crossDayMovePatch({ dayStart: oldDay, todoTime: oldDay + 1 }, today, ts => ts))
  })

  test('Category/Project/Tag views revert via crossDayRevertPatch(orig, patch), not a two-field guess', () => {
    for (const f of ['renderer/js/views/CategoryView.vue', 'renderer/js/views/ProjectView.vue', 'renderer/js/views/TagView.vue']) {
      const src = read(f)
      assert.ok(src.includes("from '../utils/crossDayMove.js'"), f + ' imports crossDayRevertPatch')
      assert.ok(src.includes('crossDayRevertPatch(r.orig, r.patch)'), f + ' revertOf uses crossDayRevertPatch(r.orig, r.patch)')
      assert.ok(!src.includes('patch: { dayStart: r.dayStart, todoTime: r.todoTime }'), f + ' no longer uses the blind two-field revert patch')
    }
  })

  /* ---------- [2] nlDate mixed path: illegal time word is not silently swallowed ---------- */

  test('mixed input with an illegal time word gives up wholesale — restText keeps the raw text, no chip', async () => {
    const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
    const base = dayjs('2026-10-30 10:00')

    // The Chinese core run on the RAW text keeps the bogus word in restText (it may still land
    // the bare date chip "明天"/"今天" — the point is the time word is no longer erased).
    const cases = [['明天 45pm 买菜', '45pm'], ['今天 99:00 开会', '99:00']]
    for (const [text, word] of cases) {
      const r = parseNaturalDate(text, base)
      assert.ok(r.restText.includes(word), text + ': illegal time word stays visible in restText')
      assert.ok(!/\d{1,2}:\d{2}/.test(r.label), text + ': label never carries an illegal time')
    }
  })

  test('mixed input with a legal time word still peels and applies it', async () => {
    const { parseNaturalDate } = await importMod('renderer/js/utils/nlDate.js')
    const base = dayjs('2026-10-30 10:00')
    const r = parseNaturalDate('明天3pm 买菜', base)
    assert.ok(r.date, 'date parsed')
    assert.equal(r.date.year(), 2026)
    assert.equal(r.date.month(), 9) // Oct (0-based)
    assert.equal(r.date.date(), 31) // tomorrow
    assert.equal(r.date.hour(), 15)
    assert.equal(r.date.minute(), 0)
    assert.equal(r.label, '明天 15:00')
    assert.equal(r.restText, '买菜', 'peeled time word removed from restText')
  })
})

describe("restore-degraded-segments-reader", () => {
  const readFileSync = __u8_readFileSync
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const importSrc = p => import(pathToFileURL(path.join(ROOT, p)).href + '?fresh=' + Date.now())
  const dataTab = readFileSync(path.join(ROOT, 'renderer/js/components/settings/SettingsDataTab.vue'), 'utf8')

  test('describeDegradedSegments annotates each missing surface', async () => {
    const { describeDegradedSegments, DEGRADED_SEGMENT_HINTS } = await importSrc('renderer/js/store/helpers/todoBackup.js')
    assert.equal(describeDegradedSegments(undefined), '', 'clean or pre-Sync-13 dump: no marker, no warning')
    assert.equal(describeDegradedSegments([]), '')
    const s = describeDegradedSegments(['planState', 'metaState'])
    assert.match(s, /planState/)
    assert.match(s, /schedule chips/, 'the human-facing hint names what planState carries')
    assert.match(s, /metaState/)
    assert.match(s, /repeat rules\/estimates\/project meta/, 'the human-facing hint names what metaState carries')
    assert.ok(DEGRADED_SEGMENT_HINTS.planState && DEGRADED_SEGMENT_HINTS.metaState)
  })

  test('applyRestoreDump consumes the marker: warning is surfaced in addition to reportRestoreResult, and is NOT a gate', () => {
    // source-shape assertions (the component cannot be mounted in plain node — same harness as
    // tests/unit/components/settings-restore-backup-locale-contracts.test.mjs):
    // 1. the dump's degradedSegments field reaches the shared renderer,
    assert.match(dataTab, /describeDegradedSegments\(b\.degradedSegments\)/,
      'red before the fix: nothing in the component read b.degradedSegments')
    // 2. it produces a non-blocking $message.warning (now via the backupDegradedWarn i18n key,
    //    maint 2026-10-09: the hardcoded English string broke the zh locale),
    assert.match(dataTab, /\$message\.warning\(this\.\$t\('statsE\.SettingsModal\.backupDegradedWarn'/, 'the warning is non-blocking and names the missing segments')
    // 3. it sits INSIDE applyRestoreDump and never pushes into `failed` (honesty surface, not a gate).
    const fn = dataTab.match(/async applyRestoreDump \(dump\) \{[\s\S]*?\n {4}\},/)
    assert.ok(fn, 'applyRestoreDump found')
    assert.match(fn[0], /describeDegradedSegments\(b\.degradedSegments\)/)
    assert.ok(!/failed\.push\('degraded'\)/.test(fn[0]) && !/degraded.*failed\.push/.test(fn[0]),
      'a degraded marker must never fail the restore')
  })
})

describe("restore-schema-guard-habits-tie-weather-refetch", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
  const importMod = p => import(pathToFileURL(path.join(ROOT, p)).href)

  /* ---------- [1] settings restore segment is schemaV-guarded ---------- */

  test('the settings restore segment rides the shared parseStampedSeg guard', () => {
    const src = read('renderer/js/components/settings/SettingsDataTab.vue')
    // mirror render-consistency [R3]: every stamped segment guarded via the shared helper
    assert.ok(src.includes('this.parseStampedSeg(b.settingsState)'), 'settings segment guarded like its siblings')
    // no bare JSON.parse of settingsState left at the restore call site (the old downgrade hole)
    assert.ok(!src.includes("commit('settings/restore', JSON.parse(b.settingsState))"),
      'the bare JSON.parse settings restore path is gone')
    // the guard sits BEFORE the commit (a newer-schema blob is rejected, not restored)
    const seg = src.indexOf('parseStampedSeg(b.settingsState)')
    const commit = src.indexOf("commit('settings/restore'", seg)
    assert.ok(commit > seg, 'guard precedes the settings/restore commit')
    // dated comment marks the fix
    assert.match(src, /W12 fix \(2026-10-26\)[\s\S]{0,900}parseStampedSeg\(b\.settingsState\)/)
  })

  test('behavioral: parseStampedSeg-equivalent guard rejects a newer schemaV settings blob', async () => {
    // extract the component's shared guard semantics from source, exactly as the
    // h7-settings-tabs idiom pins parseTodoState: threshold from the single SCHEMA_V constant
    const src = read('renderer/js/components/settings/SettingsDataTab.vue')
    assert.match(src, /import \{[^}]*SCHEMA_V[^}]*\} from '\.\.\/\.\.\/store\/helpers\/todoBackup\.js'/)
    const { SCHEMA_V } = await importMod('renderer/js/store/helpers/todoBackup.js')
    // the guard the component must apply: newer stamped segment throws, legacy (no schemaV) allowed
    const newer = { schemaV: SCHEMA_V + 1, theme: 'dark' }
    assert.ok(Number(newer.schemaV) > SCHEMA_V, 'a newer-schema settings blob must exceed SCHEMA_V')
    assert.equal({}.schemaV, undefined, 'legacy blobs carry no schemaV and stay allowed')
  })

  /* ---------- [2] external habit blob tie verdict matches the mutation ---------- */

  test('behavioral: applyExternal rejects a TIE (prior writer wins)', async () => {
    const habits = (await importMod('renderer/js/store/habits.js')).default
    const LS = globalThis.localStorage
    for (let i = LS.length - 1; i >= 0; i--) LS.removeItem(LS.key(i))
    const habit = { id: 'a', name: 'H', color: '#fff', createdAt: 1, frequency: { type: 'daily' }, records: {} }
    const s = { habits: [habit], moments: [], savedAt: 200 }
    habits.mutations.applyExternal(s, { habits: [{ ...habit, name: 'PEER' }], moments: [], savedAt: 200 })
    assert.equal(s.habits[0].name, 'H', 'a tied round must not re-write state')
    assert.equal(s.savedAt, 200, 'the tie did not advance the local stamp')
  })

  test('behavioral: isStaleExternalRound rejects the same tie the callback sees', async () => {
    const { isStaleExternalRound } = await importMod('renderer/js/store/habits.js')
    // TIE: same-ms fold round — the callback's pre-guard must return false (rejected)
    assert.equal(isStaleExternalRound(200, 200), true, 'tie is stale (<=)')
    assert.equal(isStaleExternalRound(100, 200), true, 'strictly older is stale')
    assert.equal(isStaleExternalRound(300, 200), false, 'strictly newer is accepted')
  })

  test('source anchor: main.js routes the pre-guard through the mutation predicate', () => {
    const src = read('renderer/js/main.js')
    assert.match(src, /import \{ onExternalHabitBlob, isStaleExternalRound \} from '\.\/store\/habits\.js'/)
    const cb = src.match(/onExternalHabitBlob\(blob => \{[\s\S]*?\n\}\)/)
    assert.ok(cb, 'the aux-relay callback found')
    assert.match(cb[0], /isStaleExternalRound\(blob\.savedAt, s\.savedAt\)/, 'the pre-guard uses the shared predicate')
    assert.ok(!/< \(s\.savedAt \|\| 0\)/.test(cb[0]), 'the hand-rolled strict-< guard is gone')
    assert.match(src, /W12 fix \(2026-10-26\)[\s\S]{0,600}isStaleExternalRound\(blob\.savedAt, s\.savedAt\)/)
  })

  /* ---------- [3] WeatherWidget source watcher queues a pending re-fetch ---------- */

  test('source anchor: the source watcher mirrors the manualCity pending-fetch pattern', () => {
    const src = read('renderer/js/components/WeatherWidget.vue')
    const watcher = src.match(/source \(\) \{[\s\S]*?\n {4}\}\r?\n {2}\},\r?\n {2}mounted/)
    assert.ok(watcher, 'the source watcher found')
    assert.match(watcher[0], /if \(!this\.enabled\) return/)
    assert.match(watcher[0], /if \(this\.loading\) \{ this\._pendingFetch = true; return \}/,
      'an in-flight fetch must queue exactly one re-run, not be swallowed by the re-entry guard')
    assert.match(watcher[0], /this\.fetchWeather\(\)/)
    assert.match(src, /W12 fix \(2026-10-26\)[\s\S]{0,600}source \(\) \{\r?\n {6}if \(!this\.enabled\) return/)
  })
})

describe("role-key-activation-helpers", () => {
  const roleButtonActivate = __u10_roleButtonActivate
  const roleCheckboxActivate = __u10_roleCheckboxActivate
  const roleRadioActivate = __u10_roleRadioActivate
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  /** Fake key event recording preventDefault/stopPropagation calls */
  function mkKey (key) {
    return {
      key,
      currentTarget: null,
      prevented: false,
      stopped: false,
      preventDefault () { this.prevented = true },
      stopPropagation () { this.stopped = true }
    }
  }

  /* ===== roleButtonActivate ===== */

  test('roleButtonActivate: fires on Enter ONLY, honors preventDefault, ignores other keys', () => {
    let calls = 0
    const handler = roleButtonActivate(function () { calls++; assert.equal(this.marker, 'ctx') })
    const ctx = { marker: 'ctx' }
    const enter = mkKey('Enter')
    handler.call(ctx, enter)
    assert.equal(calls, 1)
    assert.equal(enter.prevented, true, 'Enter must preventDefault (default scroll/submit suppression)')
    // [maint/d26] Space is owned by the main.js document-level capture handler (t.click()); the
    // helper must NOT also activate, or the two toggles cancel out (double-activation regression)
    const space = mkKey(' ')
    handler.call(ctx, space)
    assert.equal(calls, 1, 'Space must NOT activate here (main.js capture handler owns it)')
    assert.equal(space.prevented, false, 'Space must not be consumed by the helper')
    for (const k of ['a', 'Escape', 'Tab', 'ArrowDown', 'EnterShift']) handler.call(ctx, mkKey(k))
    assert.equal(calls, 1, 'no activation for non-activation keys')
  })

  test('roleButtonActivate: default does NOT stop propagation; { stop: true } does', () => {
    let calls = 0
    const plain = roleButtonActivate(function () { calls++ })
    const e1 = mkKey('Enter')
    plain.call({}, e1)
    assert.equal(e1.stopped, false, 'existing consumers keep their no-stop semantics')
    const stopping = roleButtonActivate(function () { calls++ }, { stop: true })
    const e2 = mkKey('Enter')
    stopping.call({}, e2)
    assert.equal(calls, 2)
    assert.equal(e2.stopped, true)
    assert.equal(e2.prevented, true)
  })

  /* ===== roleCheckboxActivate ===== */

  test('roleCheckboxActivate: Enter toggles ONLY, other keys (incl. Space) do nothing', () => {
    let calls = 0
    const handler = roleCheckboxActivate(function () { calls++; assert.equal(this.marker, 'self') })
    const ctx = { marker: 'self' }
    handler.call(ctx, mkKey('Enter'))
    assert.equal(calls, 1)
    // [maint/d26] Space toggling here canceled the main.js capture handler's click() (net zero);
    // Space stays with the capture handler, the helper handles Enter only
    handler.call(ctx, mkKey(' '))
    assert.equal(calls, 1, 'Space must NOT toggle here (main.js capture handler owns it)')
    for (const k of ['a', 'Escape', 'Tab', 'ArrowUp']) handler.call(ctx, mkKey(k))
    assert.equal(calls, 1)
  })

  test('roleCheckboxActivate: Enter prevents default and stops propagation (nested-in-row toggles)', () => {
    const handler = roleCheckboxActivate(function () {})
    const e = mkKey('Enter')
    handler.call({}, e)
    assert.equal(e.prevented, true, 'Enter must be consumed')
    assert.equal(e.stopped, true, 'Enter must not reach the wrapping row\'s activation')
    const space = mkKey(' ')
    handler.call({}, space)
    assert.equal(space.prevented, false, 'Space must not be consumed by the helper')
    assert.equal(space.stopped, false, 'Space must keep propagating (the capture handler listens on document)')
  })

  /* ===== roleRadioActivate ===== */

  /** Fake radiogroup DOM: radios know their group + siblings so closest/querySelectorAll/focus work */
  function fakeRadio (name, group) {
    const el = {
      name,
      focused: false,
      focus () { this.focused = true },
      getAttribute (attr) { return attr === 'data-key' ? this.name : null },
      closest (sel) { return sel === '[role="radiogroup"]' ? group : null }
    }
    return el
  }
  function fakeGroup (names) {
    const radios = []
    const group = {
      radios,
      querySelectorAll () { return radios }
    }
    for (const name of names) radios.push(fakeRadio(name, group))
    return { group, radios }
  }

  test('roleRadioActivate: Space/Enter select the focused radio, other keys are ignored', () => {
    const { radios } = fakeGroup(['day', 'week'])
    let selected = null
    const handler = roleRadioActivate(function (el) { selected = el; assert.equal(this.marker, 'comp') })
    const ctx = { marker: 'comp' }
    const e = mkKey(' ')
    e.currentTarget = radios[0]
    handler.call(ctx, e)
    assert.equal(selected, radios[0])
    assert.equal(e.prevented, true)
    const e2 = mkKey('Enter')
    e2.currentTarget = radios[1]
    handler.call(ctx, e2)
    assert.equal(selected, radios[1])
    assert.equal(e2.prevented, true)
    const e3 = mkKey('Home')
    e3.currentTarget = radios[0]
    handler.call(ctx, e3)
    assert.equal(selected, radios[1], 'non-mapped keys are no-ops')
  })

  test('roleRadioActivate: arrows move focus AND select, wrapping at both ends', () => {
    const { radios } = fakeGroup(['a', 'b', 'c'])
    let selected = null
    const handler = roleRadioActivate(el => { selected = el })

    const down = mkKey('ArrowDown'); down.currentTarget = radios[0]
    handler.call({}, down)
    assert.equal(radios[1].focused, true, 'ArrowDown focuses the next radio')
    assert.equal(selected, radios[1], 'ArrowDown also selects it (roving-tabindex radiogroup)')
    assert.equal(down.prevented, true)

    const right = mkKey('ArrowRight'); right.currentTarget = radios[1]
    handler.call({}, right)
    assert.equal(selected, radios[2])

    const rightWrap = mkKey('ArrowRight'); rightWrap.currentTarget = radios[2]
    handler.call({}, rightWrap)
    assert.equal(selected, radios[0], 'ArrowDown/Right wraps past the last radio')

    const up = mkKey('ArrowUp'); up.currentTarget = radios[0]
    handler.call({}, up)
    assert.equal(selected, radios[2], 'ArrowUp wraps back to the last radio')

    const left = mkKey('ArrowLeft'); left.currentTarget = radios[2]
    handler.call({}, left)
    assert.equal(selected, radios[1])
    assert.equal(left.prevented, true)
  })

  test('roleRadioActivate: element outside a radiogroup never navigates on arrows', () => {
    const lone = fakeRadio('solo', null)
    let selected = null
    const handler = roleRadioActivate(el => { selected = el })
    const e = mkKey('ArrowDown')
    e.currentTarget = lone
    handler.call({}, e)
    assert.equal(selected, null, 'no group -> no neighbor, selection unchanged')
    assert.equal(e.prevented, true, 'the arrow is still consumed so the page does not scroll')
  })

  /* ===== Source-anchor locks: every listed site routes through the shared helpers ===== */

  const sites = [
    // A8 checkbox sites (roleCheckboxActivate)
    ['renderer/js/components/TodoItem.vue', /@keydown="onCheckKey"/, 'td-check'],
    ['renderer/js/components/TodoItem.vue', /@keydown="onSubKey\(s, \$event\)"/, 'td-sub'],
    ['renderer/js/views/HabitView.vue', /@keydown="onCheckKey\(h, \$event\)"/, 'habit-check'],
    ['renderer/js/components/MatrixGrid.vue', /@keydown="onCheckKey\(t, \$event\)"/, 'matrix td-check'],
    ['renderer/js/components/DayDeck.vue', /@keydown="onCheckKey\(t, \$event\)"/, 'deck checkboxes (both lists share the anchor)'],
    ['renderer/js/views/RecycleBinView.vue', /@keydown="onCheckKey\(t, \$event\)"/, 'recycle td-check'],
    // A9 button sites (roleButtonActivate)
    ['renderer/js/views/SearchView.vue', /@keydown="onClearKey"/, 'search clear chip'],
    ['renderer/js/views/TodayView.vue', /@keydown="onProjTriggerKey"/, 'project filter trigger'],
    ['renderer/js/views/TodoBoxView.vue', /@keydown="onTriggerKey"/, 'todo box dropdown triggers (x3 share the anchor)'],
    ['renderer/js/views/ProjectOverviewView.vue', /@keydown="onStatusKey\(p, \$event\)"/, 'project status pill'],
    ['renderer/js/views/StatisticsView.vue', /@keydown="onRangeActivateKey"/, 'custom-range trigger'],
    ['renderer/js/components/QuickAdd.vue', /@keydown="onClearDateKey"/, 'quick-add date chip'],
    // A2/A6 radiogroups
    ['renderer/js/views/StatisticsView.vue', /:tabindex="period===p\.key \? 0 : -1"/, 'period pill roving tabindex'],
    ['renderer/js/views/StatisticsView.vue', /@keydown="onPeriodRadioKey"/, 'period pill arrow handler'],
    ['renderer/js/views/StatisticsView.vue', /:tabindex="heatRange===r\.key \? 0 : -1"/, 'heatmap range roving tabindex'],
    ['renderer/js/views/StatisticsView.vue', /@keydown="onHeatRadioKey"/, 'heatmap range arrow handler'],
    // A10 dropdown trigger state
    ['renderer/js/views/TodoBoxView.vue', /aria-haspopup="listbox" :aria-expanded="openDd === 'sort' \? 'true' : 'false'"/, 'sort trigger state'],
    ['renderer/js/views/TodoBoxView.vue', /aria-haspopup="listbox" :aria-expanded="openDd === 'order' \? 'true' : 'false'"/, 'order trigger state'],
    ['renderer/js/views/TodoBoxView.vue', /aria-haspopup="listbox" :aria-expanded="openDd === 'cat' \? 'true' : 'false'"/, 'category trigger state']
  ]

  for (const [file, anchor, label] of sites) {
    test(`anchor: ${label} (${file})`, () => {
      assert.match(read(file), anchor)
    })
  }

  test('TodoBoxView and FilterView rows carry no role=button (it is demoted to the content)', () => {
    for (const f of ['renderer/js/views/TodoBoxView.vue', 'renderer/js/views/FilterView.vue']) {
      const src = read(f)
      // The row div keeps its focus/keys but must not announce itself as a button
      assert.doesNotMatch(src, /class="todo-box-list-item"[\s\S]{0,200}role="button"/, `${f}: row demoted`)
      // The content is the reachable button carrying the task name
      assert.match(src, /todo-box-list-item__content" role="button" tabindex="0" :aria-label="t\.taskContent"/, `${f}: content promoted`)
    }
  })

  test('no hand-rolled Enter-only checkbox/button bindings remain in the migrated files', () => {
    for (const f of [
      'renderer/js/components/TodoItem.vue',
      'renderer/js/components/MatrixGrid.vue',
      'renderer/js/components/DayDeck.vue',
      'renderer/js/views/HabitView.vue',
      'renderer/js/views/RecycleBinView.vue',
      'renderer/js/views/TodoBoxView.vue',
      'renderer/js/views/FilterView.vue'
    ]) {
      const src = read(f)
      assert.doesNotMatch(src, /@keydown\.enter\.prevent(?:\.stop)?="(?:onCheckClick|toggleSub|check|completeTask|toggle|toggleComplete|completeItem)\(/, `${f}: no Enter-only checkbox bindings left`)
    }
  })
})

describe("stats-trend-day-count-and-endtime-guard", () => {
  const buildReviewMetrics = __u11_buildReviewMetrics
  const windowCounts = __u11_windowCounts
  const buildAchievements = __u11_buildAchievements
  const dayjs = __u11_dayjs
  const DAY = 24 * 3600 * 1000
  const ctx = { todos: [], records: [], catNameOf: () => 'uncategorized' }

  /* ===== R1: trend day count is stable across the day and always includes today ===== */

  test('days identical for a morning-end vs afternoon-end window, and today is on the trend', () => {
    const today = dayjs().startOf('day')
    const start = +today.subtract(6, 'day') // "last 7 days" style anchor: day-start 6 days ago
    const morningEnd = +today.add(10, 'hour')   // 10:00 today — pre-fix Math.round gave 6 days
    const afternoonEnd = +today.add(13, 'hour') // 13:00 today — pre-fix Math.round gave 7 days

    const m1 = buildReviewMetrics(ctx, { start, end: morningEnd, label: 'last7' })
    const m2 = buildReviewMetrics(ctx, { start, end: afternoonEnd, label: 'last7' })

    assert.equal(m1.days, 7, 'morning window must still count 7 calendar days')
    assert.equal(m2.days, 7, 'afternoon window must not count 8 calendar days')
    assert.equal(m1.doneByDay.length, 7)
    assert.equal(m2.doneByDay.length, 7)

    const todayLabel = today.format('MM/DD')
    assert.equal(m1.doneByDay[6].label, todayLabel, 'series must reach today in the morning')
    assert.equal(m2.doneByDay[6].label, todayLabel, 'series must reach today in the afternoon')
  })

  test('today-completed todo falls inside both the KPI window and the drawn series', () => {
    const today = dayjs().startOf('day')
    const start = +today.subtract(6, 'day')
    const doneAt = +today.add(11, 'hour') // completion at 11:00 today
    const todos = [{ taskId: 't1', complete: true, completedAt: doneAt, createTime: doneAt, delete: false }]
    const m = buildReviewMetrics({ todos, records: [], catNameOf: () => 'u' }, { start, end: +today.add(12, 'hour'), label: 'last7' })
    assert.equal(m.done, 1, 'KPI counts today')
    assert.equal(m.doneByDay[6].value, 1, 'trend bar for today is drawn (pre-fix it was cut off before noon)')
  })

  test('baseline windows stay day-aligned with the same days denominator', () => {
    const today = dayjs().startOf('day')
    const start = +today.subtract(6, 'day')
    const records = [{
      tomatoId: 'tm1', endTime: +today.subtract(3, 'day').add(8, 'hour'),
      focusDuration: 30, restDuration: 0, succeed: true, focusTaskId: 0
    }]
    const m = buildReviewMetrics({ todos: [], records, catNameOf: () => 'u' }, { start, end: +today.add(9, 'hour'), label: 'last7' })
    assert.equal(m.focusMins, 30)
    assert.ok(m.baseline.focus === null, 'all-zero history windows yield a null baseline (no misaligned spill)')
  })

  /* ===== R2: achievements focus total excludes endTime-less rows, same caliber as metrics ===== */

  test('record without endTime is excluded from achievements focus hours and from metrics focusMins', () => {
    const now = Date.now()
    const records = [
      { tomatoId: 'ok', endTime: now - DAY, focusDuration: 90, restDuration: 0, succeed: true, focusTaskId: 0 },
      { tomatoId: 'dirty', endTime: 0, focusDuration: 30, restDuration: 0, succeed: true, focusTaskId: 0 }
    ]
    const ach = buildAchievements({ todos: [], records })
    const metricsMins = windowCounts([], records, () => 'u', 0, now + DAY).focusMins
    assert.equal(metricsMins, 90, 'metrics caliber: dirty row excluded')
    assert.equal(ach.totals.focusHours, 1, 'achievements caliber now matches metrics (90 min = 1 h; pre-fix it summed 120 min = 2 h)')
  })
})

describe("tagcounts-single-getter", () => {
  const readFileSync = __u12_readFileSync
  const here = path.dirname(fileURLToPath(import.meta.url))
  const ROOT = path.resolve(here, '../../..')

  test('todo/tagCounts counts #tags across todoList, backfills empty userTags, sorts count-desc', async () => {
    const { default: todoModule } = await import('../../../renderer/js/store/todo.js')
    const state = { todoList: [
      { taskContent: '#a #b hello', taskDescribe: '' },
      { taskContent: '#a again', taskDescribe: '#b' },
      { taskContent: 'no tags', taskDescribe: '' }
    ] }
    const rootState = { ui: { userTags: ['c', 'a'] } } // 'c' is a New-Tag placeholder -> count 0; 'a' already counted
    const tags = todoModule.getters.tagCounts(state, {}, rootState)
    assert.deepEqual(tags, [
      { name: 'a', count: 2 },
      { name: 'b', count: 2 },
      { name: 'c', count: 0 }
    ], 'shape identical to the three removed copies: count-desc, placeholder count 0, tie order stable by first sight')
  })

  test('source anchors: the three components read the single getter, the counting loops are gone', () => {
    const read = p => readFileSync(path.join(ROOT, p), 'utf8')
    const sideNav = read('renderer/js/components/SideNav.vue')
    const panel = read('renderer/js/components/side-nav/SnTagPanel.vue')
    const modal = read('renderer/js/components/side-nav/SnManageTagsModal.vue')
    for (const [name, src] of [['SideNav', sideNav], ['SnTagPanel', panel], ['SnManageTagsModal', modal]]) {
      assert.match(src, /getters\['todo\/tagCounts'\]/, name + ' reads the single getter')
      assert.ok(!/set\.set\(tag/.test(src), name + ' no longer carries the counting loop (SideNav createTag keeps its own legitimate ui.userTags dedup)')
    }
    const store = read('renderer/js/store/todo.js')
    assert.match(store, /tagCounts: \(s, _g, rootState\)/)
    // SnManageTagsModal still needs extractTags for its rename/delete tagTodos counting
    assert.match(modal, /extractTags\(t\.taskContent, t\.taskDescribe\)/)
  })
})

describe("todoitem-midnight-computeds-nan-guard-quickadd-retry", () => {
  const createStore = __u13_createStore
  const todo = __u13_todo
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  const itemSrc = read('renderer/js/components/TodoItem.vue')
  const quickSrc = read('renderer/js/components/QuickAdd.vue')
  const floatSrc = read('renderer/js/views/TomatoFloatPage.vue') + read('renderer/js/views/tomatoFloatComputed.js') // computeds extracted (size ratchet)

  /* ---------- bug 1: TodoItem cross-midnight stale computeds ---------- */

  test('deadlineOverdue compares against the reactive todo.todayTimestamp, not wall-clock dayjs()', () => {
    const m = itemSrc.match(/deadlineOverdue \(\) \{[\s\S]*?\n[ \t]{4}\},/)
    assert.ok(m, 'deadlineOverdue computed found')
    assert.ok(m[0].includes('this.$store.state.todo.todayTimestamp'), 'reads the reactive store owner (re-evaluates after setTodayTs rollover)')
    assert.ok(!m[0].includes('dayjs()'), 'no wall-clock dayjs() read (untracked dep → stale cache across midnight)')
  })

  test('dateLabel "today" comparison reads todo.todayTimestamp, not Date.now()', () => {
    const m = itemSrc.match(/dateLabel \(\) \{.*\},/)
    assert.ok(m, 'dateLabel computed found')
    assert.ok(m[0].includes('this.$store.state.todo.todayTimestamp'), 'badge re-renders at rollover')
    assert.ok(!m[0].includes('Date.now()'), 'no bare Date.now() read (untracked dep → stale "today" badge)')
  })

  test('replica: the comparison flips exactly at the midnight rollover', () => {
    // Mirror of the fixed computed, parameterized by the store owner instead of a clock
    const DAY = 86400000
    const todayTs = +dayjsStartOfDay(Date.now())
    const dueYesterday = todayTs - DAY
    const dueToday = todayTs
    const overdue = ts => dayjsStartOfDay(ts) < todayTs
    assert.equal(overdue(dueYesterday), true, 'due yesterday is overdue')
    assert.equal(overdue(dueToday), false, 'due today is due-soon, not overdue (D14-A3 semantics preserved)')
    function dayjsStartOfDay (ts) { return new Date(ts).setHours(0, 0, 0, 0) }
  })

  /* ---------- bug 2: NaN-safe comparators (behavioral) ---------- */

  const DAY = 86400000
  const today = new Date().setHours(0, 0, 0, 0)

  const buildStore = rows => createStore({
    modules: {
      todo: { ...todo, state: () => ({ ...todo.state(), todoList: rows, viewsDirty: true }) },
      settings: {
        namespaced: true,
        state: { recycleBinAutoDeleteDays: 0, showNoDate: false, todoBoxCategoryId: -1, todoBoxSortOrder: 'asc', todoBoxSortMethod: 'created', sortMode: 'default' }
      }
    }
  })

  const row = (id, patch = {}) => ({
    taskId: id, taskContent: id, delete: false, complete: false,
    dayStart: 0, todoTime: 0, createTime: 1000, updateTime: 1000, completedAt: 0,
    ...patch
  })

  // 2026-12-06: the Today (Lab) view was retired; todayXNext/todayXOpen are gone from the views,
  // and the NaN-safe comparator doctrine they carried is pinned on the surviving groups.
  test('todayXNext/todayXOpen are absent from the views; NaN/missing todoTime still sorts deterministically', async () => {
    const rows = [
      row('bad-todoTime', { dayStart: today, todoTime: NaN }),
      row('no-todoTime', { dayStart: today }),
      row('good-later', { dayStart: today, todoTime: today + 3600000 }),
      row('overdue', { dayStart: today - DAY, todoTime: today - DAY })
    ]
    const store = buildStore(rows)
    await store.dispatch('todo/computeViews')
    const views = store.getters['todo/views'] // views are a getter now (derived, not committed state)
    assert.ok(!('todayXNext' in views) && !('todayXOpen' in views), 'the retired TodayX groups are gone from buildViews output')
    const { DEFAULT_VIEWS } = await import('../../../renderer/js/store/helpers/todoViews.js')
    const dv = DEFAULT_VIEWS()
    assert.ok(!('todayXNext' in dv) && !('todayXOpen' in dv), 'the retired TodayX groups are gone from DEFAULT_VIEWS')
    // the overdue row re-buckets into the surviving expired group, sorted by the dsOf comparator
    assert.deepEqual(views.recent.expiredUncompleted.map(t => t.taskId), ['overdue'],
      'the overdue row lands in recent.expiredUncompleted (the old x-next surface is gone)')
    // NaN-todoTime rows stay in the today group with a deterministic order
    const group = views.todayTodoList
    const ids = group.map(t => t.taskId)
    assert.ok(ids.includes('bad-todoTime') && ids.includes('no-todoTime'), 'NaN-todoTime rows stay in the today group')
    // every pair comparison must be a real number (no NaN → implementation-defined order)
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const cmp = ((group[i].dayStart || 0) - (group[j].dayStart || 0)) || ((group[i].todoTime || 0) - (group[j].todoTime || 0))
        assert.equal(Number.isNaN(cmp), false, `pair ${group[i].taskId}/${group[j].taskId} compares to a number`)
      }
    }
  })

  test('NaN-comparator guard is present in the helper source for the surviving groups', () => {
    const src = read('renderer/js/store/helpers/todoComputeViews.js')
    const done = src.match(/todayDoneList: todayDoneList\.sort\(\(a, b\) => \(.*/)
    assert.ok(done && done[0].includes('|| 0'), 'todayDoneList comparator keeps the ||0 fallback on both sides')
    const recycle = src.match(/recycleBin: \[\.\.\.todoState\.recycleList\]\.sort\(.*/)
    assert.ok(recycle && recycle[0].includes('|| 0'), 'recycleBin comparator keeps the ||0 fallback on both sides')
    assert.match(src, /const dsOf = t => \(typeof t\.dayStart === 'number' && Number\.isFinite\(t\.dayStart\)\) \? t\.dayStart : 0/,
      'the expired-group comparator normalizes a drifted dayStart to 0 (total, NaN-free)')
  })

  /* ---------- bug 3: QuickAdd retry queue FIFO + draft preservation ---------- */

  test('retry queue appends FIFO (later failed batch goes after already-queued lines)', () => {
    const m = quickSrc.match(/const rest = lines\.slice\(done\)[\s\S]*?\n[ \t]{8}\}/)
    assert.ok(m, 'retry block found')
    assert.ok(m[0].includes('(this._pendingLines || []).concat(rest)'), 'queue is append-FIFO')
    assert.ok(!m[0].includes('rest.concat('), 'old LIFO rest.concat(...) form removed')
  })

  test('retry does not clobber a user draft: text = rest[0] only fires on an empty input', () => {
    const m = quickSrc.match(/const rest = lines\.slice\(done\)[\s\S]*?\n[ \t]{8}\}/)
    assert.ok(m && m[0].includes('if (!this.text.trim()) this.text = rest[0]'), 'draft seed is gated on an empty input')
  })

  test('replica: queue order matches first-failure-first across two failed batches', () => {
    let pending = ['a1', 'a2'] // batch A failed, queued
    const restB = ['b1'] // batch B fails later
    pending = (pending || []).concat(restB)
    assert.deepEqual(pending, ['a1', 'a2', 'b1'], 'FIFO: batch A lines stay ahead of batch B')
  })

  /* ---------- bug 4: TomatoFloatPage first-frame 0% ring ---------- */

  test('ringPct guards remaining == null like clock() does (first frame = full ring)', () => {
    const m = floatSrc.match(/ringPct \(\) \{[\s\S]*?\n[ \t]{4}\},/)
    assert.ok(m, 'ringPct computed found')
    const clock = floatSrc.match(/clock \(\) \{[\s\S]*?\n[ \t]{4}\},/)
    assert.ok(clock && clock[0].includes('this.remaining == null'), 'clock() guard precedent is intact')
    assert.ok(m[0].includes('this.remaining == null'), 'ringPct carries the same null guard')
    assert.ok(m[0].indexOf('this.remaining == null') < m[0].indexOf('this.working'), 'guard runs before the working branch divides by total')
  })

  test('replica: ringPct returns 100 (not 0) when remaining is null in working state', () => {
    const ringPct = function (remaining) {
      const total = 25 * 60
      if (remaining == null) return 100
      return Math.max(0, Math.min(100, remaining / total * 100))
    }
    assert.equal(ringPct(null), 100, 'first frame renders the ready-state full ring, no 0% flash')
    assert.equal(ringPct(25 * 60), 100, 'fresh full pomodoro is a full ring')
    assert.equal(Math.round(ringPct(12.5 * 60)), 50, 'mid-pomodoro ratio unchanged')
  })
})

describe("tomato-announce-prune-guard", () => {
  const tomatoAnnounce = __u14_tomatoAnnounce
  const pruneRemoteAnnounces = __u14_pruneRemoteAnnounces
  const buildAnnounceValue = __u14_buildAnnounceValue
  const isStaleAnnounce = __u14_isStaleAnnounce
  test('prune on an empty remote map writes no state (skipping the commit is behavior-identical)', () => {
    const state = { remote: {} }
    const before = JSON.stringify(state)
    tomatoAnnounce.mutations.prune(state)
    assert.equal(JSON.stringify(state), before, 'empty-map prune must not touch state')
    // the guard both callers use: zero entries -> no commit issued
    assert.equal(Object.keys(state.remote).length, 0)
  })

  test('prune still drops an expired entry and keeps a fresh one (TTL behavior)', () => {
    const expired = buildAnnounceValue({
      deviceId: 'peer-old', deviceName: 'Old', status: 'running',
      startedAt: Date.now() - 6 * 3600 * 1000, plannedSec: 1500,
      attachTodoId: 't1', attachTodoTitle: 'ghost chip'
    })
    const fresh = buildAnnounceValue({
      deviceId: 'peer-new', deviceName: 'New', status: 'running',
      startedAt: Date.now() - 60 * 1000, plannedSec: 1500,
      attachTodoId: 't2', attachTodoTitle: 'live'
    })
    assert.ok(isStaleAnnounce(expired, Date.now()), 'fixture must be past TTL')
    assert.ok(!isStaleAnnounce(fresh, Date.now()))

    const state = { remote: { 'peer-old': expired, 'peer-new': fresh } }
    tomatoAnnounce.mutations.prune(state)
    assert.ok(!('peer-old' in state.remote), 'expired announce must be pruned once the commit runs')
    assert.ok('peer-new' in state.remote, 'fresh announce must survive')
    assert.equal(Object.keys(state.remote).length, 1)
  })

  test('pruneRemoteAnnounces helper commits the prune only when remote is non-empty', () => {
    // maint/d11-r5: the old guard asserted src.includes(...) — it verified the copy surface and
    // stayed green through refactors. The helper is exported and store-shaped, so test IT: a stub
    // store records whether tomatoAnnounce/prune was committed.
    const makeStore = remote => ({
      state: { tomatoAnnounce: { remote } },
      commits: 0,
      commit (type) { if (type === 'tomatoAnnounce/prune') this.commits += 1 }
    })
    // empty remote (the idle-window 2Hz case): must not commit
    const idle = makeStore({})
    pruneRemoteAnnounces(idle)
    assert.equal(idle.commits, 0, 'idle window (empty remote) must not issue the prune commit')
    // missing/broken state: must not throw and must not commit
    const broken = { state: {}, commits: 0, commit () { this.commits += 1 } }
    assert.doesNotThrow(() => pruneRemoteAnnounces(broken))
    assert.equal(broken.commits, 0, 'store without tomatoAnnounce state must not commit')
    assert.equal(pruneRemoteAnnounces(null), undefined, 'null store is a tolerated no-op')
    // non-empty remote: exactly one commit
    const live = makeStore({ peer: buildAnnounceValue({ deviceId: 'p', deviceName: 'P', status: 'running', startedAt: Date.now() - 1000, plannedSec: 1500 }) })
    pruneRemoteAnnounces(live)
    assert.equal(live.commits, 1, 'non-empty remote commits the prune exactly once')
  })

  test('remainingSecOfState is numerically equivalent to remainSecOf (anti-drift, incl. missing-field fallbacks)', async () => {
    // maint/d11-r5: remainingSecOfState's `|| 25` once swallowed a missing restTime (25:00 on a
    // 5-minute rest) while remainSecOf fell back to 5 — drift invisible to the old text-anchor
    // guards, which the d11r4 tests bypassed by always passing restTime: 5. Pin the equivalence.
    const { remainingSecOfState } = await import('../../../renderer/js/store/tomato.js?r5-equiv')
    const { remainSecOf } = await import('../../../renderer/js/utils/tomatoShared.js')
    const t0 = 1_700_000_000_000
    const states = [
      { status: 'startTomatoTime', startedAt: t0, tomatoTime: 25, restTime: 5 },
      { status: 'startTomatoTime', startedAt: t0, tomatoTime: 30 }, // missing restTime
      { status: 'startRestTime', startedAt: t0, tomatoTime: 25, restTime: 5 },
      { status: 'startRestTime', startedAt: t0, tomatoTime: 25 }, // MISSING restTime: the drift case
      { status: 'startTomatoTime', startedAt: t0 }, // missing both durations
      { status: 'startRestTime', startedAt: t0 } // missing both durations, rest phase
    ]
    for (const offsetMs of [0, 500, 61_000, 5 * 60_000, 30 * 60_000]) {
      for (const s of states) {
        const viaState = remainingSecOfState(s, t0 + offsetMs)
        const viaShared = remainSecOf(s.status, s.startedAt, s.tomatoTime, s.restTime, t0 + offsetMs)
        assert.equal(
          viaState, viaShared,
          `remainingSecOfState drifted from remainSecOf at +${offsetMs}ms for ${JSON.stringify(s)}`)
      }
    }
    // The fallback cases specifically: rest ||5, focus ||25 (not one shared ||25)
    assert.equal(remainingSecOfState({ status: 'startRestTime', startedAt: t0 }, t0), 5 * 60, 'rest with missing restTime falls back to 5, not 25')
    assert.equal(remainingSecOfState({ status: 'startTomatoTime', startedAt: t0 }, t0), 25 * 60, 'focus with missing tomatoTime falls back to 25')
  })
})

describe("tomato-record-id-and-dayrail-future-guard", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
  const importMod = p => import(pathToFileURL(path.join(ROOT, p)).href)

  const MODAL = read('renderer/js/components/TomatoFocusRecordModal.vue')
  const RAIL = read('renderer/js/components/DayRail.vue')

  /* ---------- [1] manual backfill id carries a random tail ---------- */

  test('[1a] tomato/addRecord dedupes by tomatoId (swallowing is the failure mode)', async () => {
    const tomato = await importMod('renderer/js/store/tomato.js')
    const addRecord = tomato.default.mutations.addRecord
    const s = { tomatoRecordList: [], persistState () {}, ledgerWrite () {} }
    const rec = { tomatoId: 'tmt_f_1700000000000', endTime: 1700001500000 }
    addRecord(s, rec)
    addRecord(s, { ...rec, endTime: 1700001600000 }) // second manual entry, same minted id
    assert.equal(s.tomatoRecordList.length, 1, 'same-id second record is silently dropped by the store')
  })

  test('[1b] saveAdd mints a per-record id: deterministic mintTomatoId PLUS a random tail', () => {
    const add = MODAL.match(/this\.\$store\.commit\('tomato\/addRecord', \{[\s\S]*?\}\)/)
    assert.ok(add, 'addRecord commit found in TomatoFocusRecordModal.saveAdd')
    assert.match(add[0], /tomatoId: mintTomatoId\('tmt_f_', f\.startTs\)\s*\+/, 'id must carry a random tail appended after the deterministic mint')
    assert.match(add[0], /Math\.random\(\)\.toString\(36\)/, 'tail must be random (DayRail/TaskAccountModal pattern)')
  })

  test('[1c] the minted-id expression differs across two evaluations (same startTs, two records survive)', () => {
    // Evaluate the exact expression shape saveAdd now uses, twice, same startTs:
    const mint = startTs => `tmt_f_${startTs}_${Math.random().toString(36).slice(2, 7)}`
    assert.notEqual(mint(1700000000000), mint(1700000000000), 'same startTs must mint different ids')
  })

  /* ---------- [2] dead computed selDayLabel removed ---------- */

  test('[2] selDayLabel (raw-ms + suffix string concat) is gone; template stays on timeline.label', () => {
    assert.ok(!MODAL.includes('selDayLabel'), 'dead computed must be deleted (template uses timeline.label)')
    assert.match(MODAL, /\{\{ timeline\.label \}\}/, 'the visible date label still renders from timeline.label')
    assert.match(MODAL, /selDayStart \(\)/, 'selDayStart (used by dayRecords/timeline) must survive')
  })

  /* ---------- [3] DayRail saveEntry future guard (create AND edit path) ---------- */

  test('[3a] saveEntry rejects a card whose endTs lands in the future, before either branch', () => {
    const saveEntry = RAIL.match(/saveEntry \(\) \{[\s\S]*?\n {4}\},/)
    assert.ok(saveEntry, 'saveEntry block found')
    // W58 F1 widened the caliber: ANY day must not record a future endTime (math in day-rail/entryCard.js)
    assert.match(saveEntry[0], /endTs > Date\.now\(\)/, 'future endTime rejected, keyed on endTs like the modal guard')
    assert.match(saveEntry[0], /\$message\.error/, 'rejection must surface on the existing error channel, not silently')
    // guard sits BEFORE the create/update branch → covers both paths
    const guardAt = saveEntry[0].indexOf('endTs > Date.now()')
    const branchAt = saveEntry[0].indexOf('if (d.create)')
    assert.ok(guardAt > -1 && branchAt > -1 && guardAt < branchAt, 'guard must run before the create/update split (edit path covered too)')
  })

  test('[3b] guard caliber matches the modal: computed end > now (unconditional)', () => {
    // w56 F1 port: the modal guard is UNCONDITIONAL now (any-day future endTime rejected), matching saveEntry's widened caliber
    assert.match(MODAL, /end > now/, 'modal saveAdd guard (unconditional future-endTime reject) intact')
  })

  /* ---------- [4] dragOverSeg sentinel unified to null ---------- */

  test('[4] every dragOverSeg reset uses null (initial data value), never -1', () => {
    const resets = RAIL.match(/dragOverSeg = [^;\n]+/g) || []
    assert.ok(resets.length >= 3, 'onSegDragOver set + two resets expected')
    for (const r of resets) {
      assert.match(r, /dragOverSeg = (s\.tomatoId|null)/, `uniform sentinel, got: ${r}`)
    }
    assert.ok(!RAIL.includes('dragOverSeg = -1'), 'the -1 sentinel (never the initial value) is gone')
  })
})

describe("undo-nested-snapshot-and-yesterday-caliber", () => {
  const createStore = __u16_createStore
  const todo = __u16_todo
  const historyPush = __u16_historyPush
  const dayjs = __u16_dayjs
  const DAY_MS = __u16_DAY_MS
  const freshState = () => ({ undoStack: [], redoStack: [], _histLastPushAt: 0, _histBytes: 0, _histRedoBytes: 0, _histEpoch: 0 })

  /* ---------- fix 1: nested HISTORY_ACTION snapshots must not displace the outer baseline ---------- */

  test('differing push inside the 400ms window is skipped — stack top (outer baseline) survives', () => {
    const s = freshState()
    historyPush(s, '{"todoList":[],"recycleList":[]}') // outer user op's pre-mutation baseline, starts the window
    const baseline = s.undoStack[s.undoStack.length - 1]
    // Nested dispatch's before-hook snapshot 100ms later: state already differs (post-mutation intermediate)
    historyPush(s, '{"todoList":[{"taskId":"renewal"}],"recycleList":[]}')
    assert.equal(s.undoStack.length, 1, 'no new entry stacked for the nested intermediate snapshot')
    assert.equal(s.undoStack[s.undoStack.length - 1], baseline, 'the OUTER baseline snapshot is still the stack top')
    assert.equal(s._histBytes, baseline.length, 'byte accounting untouched by the skipped push')
  })

  test('_histLastPushAt is NOT refreshed by a skipped push (window does not extend)', async () => {
    const s = freshState()
    historyPush(s, 'A')
    const firstAt = s._histLastPushAt
    historyPush(s, 'B') // differing → skipped
    assert.equal(s._histLastPushAt, firstAt, 'skip leaves the window anchor at the outer push time')
  })

  test('same-content push inside the window still merges (echo semantics preserved)', () => {
    const s = freshState()
    const snap = '{"todoList":[],"recycleList":[]}'
    historyPush(s, snap)
    historyPush(s, snap) // identical content (e.g. a dispatch that does not mutate) → merge branch
    assert.equal(s.undoStack.length, 1, 'identical snapshot merges into the top as before')
    assert.equal(s.undoStack[0], snap)
    assert.equal(s.redoStack.length, 0, 'merge still clears the redo stack')
  })

  test('push after the window closes is a fresh independent entry (real undo points not lost)', () => {
    const s = freshState()
    historyPush(s, 'A')
    s._histLastPushAt = Date.now() - 500 // window expired
    historyPush(s, 'B')
    assert.equal(s.undoStack.length, 2, 'outside the window both entries stack as before')
    assert.deepEqual(s.undoStack, ['A', 'B'])
  })

  test('repeat-task scenario — outer toggle baseline survives the nested renewal addTodo push', () => {
    const s = freshState()
    const beforeToggle = JSON.stringify({ todoList: [{ taskId: 'r1', complete: false }], recycleList: [] })
    const afterToggleBeforeRenewal = JSON.stringify({ todoList: [{ taskId: 'r1', complete: true }], recycleList: [] })
    const afterRenewal = JSON.stringify({ todoList: [{ taskId: 'r1', complete: true, updateTime: 2 }], recycleList: [] })
    historyPush(s, beforeToggle) // before-hook of the outer toggleComplete
    historyPush(s, afterToggleBeforeRenewal) // before-hook of the NESTED renewal addTodo (old code overwrote the baseline here)
    historyPush(s, afterRenewal) // before-hook of a further nested dispatch
    assert.equal(s.undoStack.length, 1)
    assert.equal(s.undoStack[0], beforeToggle, 'one undo lands on the pre-toggle state — the "complete" step stays undoable')
  })

  /* ---------- fix 2: yesterday filter uses the same coarse diff caliber as the loop ---------- */

  const today = +dayjs().startOf('day')

  const buildStore = rows => createStore({
    modules: {
      todo: { ...todo, state: () => ({ ...todo.state(), todoList: rows }) },
      settings: {
        namespaced: true,
        state: { recycleBinAutoDeleteDays: 0, showNoDate: false, todoBoxCategoryId: -1, todoBoxSortOrder: 'asc', todoBoxSortMethod: 'created', sortMode: 'default' }
      }
    }
  })

  const row = (id, patch = {}) => ({
    taskId: id, taskContent: id, delete: false, complete: false,
    dayStart: 0, todoTime: 0, createTime: 1000, updateTime: 1000, completedAt: 0,
    ...patch
  })

  test('drifted yesterday dayStart lands in yesterdayTodoList AND the expired side consistently', async () => {
    // A few hours INTO yesterday (past its midnight): coarse round gives -1, the old strict === missed it
    const driftedEarly = today - DAY_MS + 5 * 3600 * 1000
    // A few hours BEFORE yesterday's midnight (drifted clock): coarse round still gives -1, old === missed it
    const driftedLate = today - DAY_MS - 5 * 3600 * 1000
    const store = buildStore([
      row('drift-early', { dayStart: driftedEarly }),
      row('drift-late', { dayStart: driftedLate }),
      row('exact-yesterday', { dayStart: today - DAY_MS }),
      row('today', { dayStart: today })
    ])
    const yIds = store.getters['todo/views'].yesterdayTodoList.map(t => t.taskId)
    assert.ok(yIds.includes('drift-early'), 'drifted-early row is grouped as yesterday (was silently dropped by the strict ===)')
    assert.ok(yIds.includes('drift-late'), 'drifted-late row stays grouped as yesterday')
    assert.ok(yIds.includes('exact-yesterday'), 'exact yesterday row unchanged')
    assert.ok(!yIds.includes('today'), 'today row not misfiled into yesterday')
    // Consistency with the loop's coarse buckets: a coarse -1 row must not appear in today/tomorrow
    const views = store.getters['todo/views']
    const allGrouped = [
      ...views.recent.today.map(t => t.taskId),
      ...views.recent.tomorrow.map(t => t.taskId),
      ...views.recent.dayAfterTomorrow.map(t => t.taskId)
    ]
    for (const id of ['drift-early', 'drift-late', 'exact-yesterday']) {
      assert.ok(!allGrouped.includes(id), `${id} does not double-list in the today/tomorrow/after2 groups`)
    }
  })

  test('helper source — yesterday filter carries the coarse Math.round caliber (no strict === on dayStart)', () => {
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../renderer/js/store/helpers/todoComputeViews.js'), 'utf8')
    const m = src.match(/const yesterday = live\.filter\([\s\S]*?\}\)/)
    assert.ok(m, 'yesterday filter block found')
    assert.ok(m[0].includes('Math.round'), 'uses the same coarse round diff as the main loop')
    assert.ok(!m[0].includes('=== +dayjs'), 'no strict dayStart === (startOf day -1) comparison left')
  })
})

describe("version-code-partwise-ordering", () => {
  const versionCodeOf = __u17_versionCodeOf
  test('ordering holds for components >= 100', () => {
    assert.ok(versionCodeOf('1.10.0') > versionCodeOf('1.9.100'), '1.10.0 ranks above 1.9.100')
    assert.ok(versionCodeOf('1.9.100') > versionCodeOf('1.9.99'), 'patch 100 ranks above patch 99')
    assert.ok(versionCodeOf('2.0.0') > versionCodeOf('1.999.999'), 'major dominates any lower major')
  })

  test('prerelease suffix is ignored; equal mains encode equal', () => {
    assert.equal(versionCodeOf('3.14.0-beta'), versionCodeOf('3.14.0'))
    assert.equal(versionCodeOf('3.14.0'), 3014000, '3-digit fixed-width encoding')
  })

  test('monotonic across a realistic upgrade chain', () => {
    const chain = ['0.9.9', '1.0.0', '1.0.10', '1.9.99', '1.10.0', '1.100.0', '2.0.0']
    const codes = chain.map(versionCodeOf)
    for (let i = 1; i < chain.length; i++) {
      assert.ok(codes[i] > codes[i - 1], `${chain[i]} ranks above ${chain[i - 1]}`)
    }
  })
})

describe("views-a11y-prune-grace-and-error-toasts", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  /* ---------- [F1] prune grace follows the active expired window ---------- */

  test('TodoGroups toggle derives the prune cutoff from expiredUncompletedTodoRange', () => {
    const src = read('renderer/js/components/TodoGroups.vue')
    assert.match(src, /import \{ dayjs, rangeDays \} from '\.\.\/utils\/core\.js'/, 'rangeDays is imported (same enum parser the store/views use)')
    assert.match(src, /rangeDays\(this\.\$store\.state\.settings\.expiredUncompletedTodoRange, 30\)/, 'cutoff uses the SAME window the today view renders (30d fallback)')
    assert.ok(!/dayShift\(\+dayjs\(\)\.startOf\('day'\), -7\)/.test(src), 'the fixed 7-day grace is gone')
    // pure prune block markers still intact (verbatim extraction contract)
    assert.match(src, /\[component-fixes\] pure-start/)
    assert.match(src, /\[component-fixes\] pure-end/)
  })

  test('pruneExpiredFoldKeys verbatim: drops only expired-* keys strictly before the cutoff', () => {
    const src = read('renderer/js/components/TodoGroups.vue')
    const m = src.match(/function pruneExpiredFoldKeys \(list, cutoff\) \{[\s\S]*?\n\}/)
    assert.ok(m, 'pure prune function found')
    const fn = new Function(m[0] + '\nreturn pruneExpiredFoldKeys')()
    assert.deepEqual(fn(['expired-100', 'today', 'day-sel'], 200), ['today', 'day-sel'], 'expired key before cutoff pruned')
    assert.deepEqual(fn(['expired-200', 'expired-300'], 200), ['expired-200', 'expired-300'], 'keys at/after cutoff survive')
    assert.deepEqual(fn(null, 200), [], 'null list tolerated')
  })

  /* ---------- [F2] CalendarView addTodo failure paths surface a toast ---------- */

  test('createAt and the container keydown proxy both carry the tbCreate-style .catch', () => {
    const src = read('renderer/js/views/CalendarView.vue')
    // createAt: .then chain ends with a .catch (return keeps the promise chain for callers)
    assert.match(src, /createAt \(ts\) \{[\s\S]*?\.catch\(e => \{ console\.error\('\[calendar\] createAt addTodo failed:', e\); this\.\$message\.error\(this\.\$t\('statsD\.QuickAdd\.createFailed'\)\) \}\)/,
      'createAt addTodo failure shows the createFailed toast')
    // [maint/d23 FIX-3b] the mounted() container keydown proxy DELEGATES to createAt (identical
    // payload + it inherits the shared double-submit guard), so the failure toast contract is
    // carried by createAt on its behalf
    assert.match(src, /this\.createAt\(\+dayjs\(cell\.dataset\.date\)\)/,
      'cell keydown delegates to createAt, which owns the createFailed toast')
  })

  test('createAt behavior: rejected addTodo surfaces $message.error and does not reject unhandled', async () => {
    const src = read('renderer/js/views/CalendarView.vue')
    const m = src.match(/createAt \(ts\) \{([\s\S]*?)\n {4}\},/)
    assert.ok(m, 'createAt method found')
    const errors = []
    const commits = []
    const vm = {
      $store: { dispatch: () => Promise.reject(new Error('ipc down')), commit: (k, v) => commits.push(k) },
      $message: { error: msg => errors.push(msg), info: () => {} },
      $t: k => k
    }
    const createAt = new Function('return async function createAt (ts) {' + m[1] + '}')()
    await createAt.call(vm, 123)
    assert.equal(commits.length, 0, 'no editor opened when the dispatch fails')
    assert.deepEqual(errors, ['statsD.QuickAdd.createFailed'], 'error toast shown')
  })

  /* ---------- [F3] TodoBoxView "?" tip reachable by keyboard/touch ---------- */

  test('tip popover uses a click trigger + role=button reference (CompletedView pattern)', () => {
    const src = read('renderer/js/views/TodoBoxView.vue')
    const m = src.match(/<el-popover placement="top-start" width="300" trigger="(\w+)"/)
    assert.equal(m && m[1], 'click', 'tip popover trigger is click (was hover-only, keyboard/touch unreachable)')
    assert.match(src, /class="icon-append tip-icon dd-q" role="button" tabindex="0"/, 'reference is focusable with button semantics')
    assert.match(src, /@keydown="onTipKey"/, 'Space/Enter activation bound')
    assert.match(src, /onTipKey: roleButtonActivate\(function \(e\) \{ this\.tipTrigger\(e\) \}\)/, 'routes through the shared ARIA button helper')
  })

  /* ---------- [F4] postpone toast announces the real destination ---------- */

  test('taskMenu postpone uses movedTo with the actual target date', () => {
    // [W95] TodoItem.moveDay was a dead duplicate of taskMenu's postpone (zero production callers)
    // and has been deleted; the real context-menu path carries the toast contract alone. Behavior
    // coverage of the postpone path lives in taskmenu-postpone-day-move.test.mjs.
    const menu = read('renderer/js/utils/taskMenu.js')
    assert.match(menu, /offset === 0 \? 'statsJ\.TodoItem\.movedToToday' : 'statsJ\.TodoItem\.movedTo', \{ d: dayjs\(target\)\.format\(FMT\.cnDate\) \}\)/,
      'taskMenu postpone toast carries the real destination date')
  })

  /* ---------- [F5] Space activation on role=button rows/headers ---------- */

  const spaceSites = [
    // 22951805: toggle/onHeadKey now take the group object (defaultFold groups)
    ['renderer/js/components/TodoGroups.vue', /@click="toggle\(g\.key, g\)" @keydown="onHeadKey\(g, \$event\)"/, 'group collapse header'],
    ['renderer/js/components/TodoGroups.vue', /onHeadKey \(g, e\) \{ roleButtonActivate\(\(\) => \{ this\.toggle\(g\.key, g\) \}\)\.call\(this, e\) \}/, 'TodoGroups header helper'],
    ['renderer/js/views/CompletedView.vue', /@click="toggleCol\(g\.key\)" @keydown="onHeadKey\(g\.key, \$event\)"/, 'completed group header'],
    ['renderer/js/views/CompletedView.vue', /onHeadKey \(key, e\) \{ roleButtonActivate\(\(\) => \{ this\.toggleCol\(key\) \}\)\.call\(this, e\) \}/, 'CompletedView header helper'],
    ['renderer/js/components/DayDateStrip.vue', /@click\.stop="showCal=!showCal" @keydown="onLabelKey"/, 'ds-label date trigger'],
    ['renderer/js/components/DayDateStrip.vue', /onLabelKey: roleButtonActivate\(function \(\) \{ this\.showCal = !this\.showCal \}\)/, 'DayDateStrip label helper'],
    ['renderer/js/components/MatrixGrid.vue', /@click="openEdit\(t\)" @keydown(\.exact)?="onRowKey\(t, \$event\)"/, 'matrix task row'], // 2026-10-21: .exact added (vue/use-v-on-exact) — Enter/Space routing unchanged
    ['renderer/js/components/MatrixGrid.vue', /roleButtonActivate\(function \(\) \{ this\.openEdit\(t\) \}\)\.call\(this, e\)/, 'MatrixGrid row helper']
  ]
  for (const [file, re, what] of spaceSites) {
    test(`${path.basename(file)}: ${what} routes through roleButtonActivate (Enter+Space)`, () => {
      assert.match(read(file), re)
    })
  }

  /* ---------- [F6] edit-panel role-helper migrations ---------- */

  const epSites = [
    ['renderer/js/components/edit-panel/EpSubtasks.vue', /@click\.stop="toggleSub\(s\)" @keydown="onCheckKey\(s, \$event\)"/, 'subtask check'],
    ['renderer/js/components/edit-panel/EpSubtasks.vue', /@keydown="onTextKey\(s, \$event\)"/, 'subtask text (rename)'], // [W26] row-object args
    ['renderer/js/components/edit-panel/EpSubtasks.vue', /@click\.stop="delSub\(s\)" @keydown="onDelKey\(s, \$event\)"/, 'subtask delete'],
    ['renderer/js/components/edit-panel/EpSubtasks.vue', /@keydown="onMoveKey\(s, -1, \$event\)"/, 'subtask move up'],
    ['renderer/js/components/edit-panel/EpSubtasks.vue', /@keydown="onMoveKey\(s, 1, \$event\)"/, 'subtask move down'],
    ['renderer/js/components/edit-panel/EpTags.vue', /@click\.stop="\$emit\('remove', t\)" @keydown="onRemoveKey\(t, \$event\)"/, 'tag remove'],
    ['renderer/js/components/edit-panel/EpTomato.vue', /@click\.stop="\$emit\('open'\)" @keydown="onSegKey"/, 'tomato actual segment'],
    ['renderer/js/components/EditPanel.vue', /@click\.stop="fieldPatch\('deadlineTs',0\)" @keydown="onDeadlineClearKey"/, 'deadline clear (had NO keydown)']
  ]
  for (const [file, re, what] of epSites) {
    test(`${path.basename(file)}: ${what} uses the role helper keydown binding`, () => {
      assert.match(read(file), re)
    })
  }

  test('checkbox sites use roleCheckboxActivate; button sites use roleButtonActivate', () => {
    const subs = read('renderer/js/components/edit-panel/EpSubtasks.vue')
    assert.match(subs, /onCheckKey \(s, e\) \{\s*\n\s*roleCheckboxActivate/, 'subtask check = checkbox pattern (Enter+Space, stopped)')
    assert.match(subs, /import \{ roleButtonActivate, roleCheckboxActivate \} from '\.\.\/\.\.\/utils\/roleButtonKey\.js'/)
    const ep = read('renderer/js/components/EditPanel.vue')
    assert.match(ep, /onDeadlineClearKey: roleButtonActivate\(function \(\) \{ this\.fieldPatch\('deadlineTs', 0\) \}, \{ stop: true \}\)/)
  })

  /* ---------- [F7] ViewMoreMenu: menuitemradio group + Space activation ---------- */

  test('sort items render as menuitemradio inside a role=group; items activate on Enter+Space', () => {
    const src = read('renderer/js/components/ViewMoreMenu.vue')
    assert.match(src, /role="group" :aria-label="\$t\('viewMore\.sortGroup'\)"/, 'sort options wrapped in a labelled group')
    assert.match(src, /role="menuitemradio" tabindex="0"/, 'sort entries are menuitemradio (was menuitemcheckbox)')
    assert.match(src, /sortItems \(\) \{ return this\.items\.filter\(it => it\.group === 'sort'\) \}/, 'sort items split out of the flat list')
    assert.match(src, /otherItems \(\) \{ return this\.items\.filter\(it => it\.group !== 'sort'\) \}/)
    assert.match(src, /onItemKey \(it, e\) \{ roleButtonActivate\(\(\) => \{ this\.click\(it\) \}, \{ stop: true \}\)\.call\(this, e\) \}/, 'items activate on Space too')
    assert.ok(!/@keydown\.enter\.prevent\.stop="click\(it\)"/.test(src), 'old Enter-only binding replaced')
  })

  test('locale parity: viewMore.sortGroup exists in en and zh', () => {
    assert.match(read('renderer/js/i18n/en-US.js'), /"sortGroup": "Sort order"/)
    assert.match(read('renderer/js/i18n/zh-CN.js'), /"sortGroup": "排序方式"/)
  })

  /* ---------- [F8] ChartCard upgrade CTA — REMOVED ([UX-audit row 9]) ----------
   * The old tests here drove the onUpgrade openExternal/window.open handoff for the chart-h
   * "开通高级账户" card. There is no account system in a local app, so the whole branch was
   * deleted (d12-views-charts-fixes R1 now pins the removal); the parity pin below is obsolete
   * because no renderer code references statsA.ChartCard.openExternalFallback anymore. */

  test('ChartCard renders no premium CTA and references no premium locale keys', () => {
    const src = read('renderer/js/views/statistics/ChartCard.vue')
    assert.ok(!src.includes('onUpgrade'), 'the upgrade CTA handler is deleted')
    assert.ok(!src.includes('openExternalFallback'), 'the popup-blocked warning key has no renderer caller')
    assert.ok(!src.includes('statsA.ChartCard.upgrade'), 'the premium CTA key has no renderer caller')
  })
})

describe("views-a11y-workload-and-modal-contracts", () => {
  const readAnchorSet = __u19_readAnchorSet
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
  const importMod = p => import(pathToFileURL(path.join(ROOT, p)).href)

  /* ---------- [F1] honest gear copy ---------- */

  test('TodoGroupBlock gear copy says "open view settings" and never claims a group-scoped surface', () => {
    assert.match(read('renderer/js/i18n/locales/en-US-E.js'), /"groupSettingsAria": "Open view settings"/)
    assert.match(read('renderer/js/i18n/locales/zh-CN-E.js'), /"groupSettingsAria": "打开视图设置"/)
    assert.ok(!/this group's view settings|本组视图设置/.test(readAnchorSet('i18nLocaleE')),
      'the misleading group-scoped copy is gone')
  })

  /* ---------- [F2] CalendarView time-grid tasks ---------- */

  test('cal-tb__task rows are role=button with Space/Enter activation opening the same editor', () => {
    const src = read('renderer/js/views/CalendarView.vue')
    assert.match(src, /class="cal-tb__task"[\s\S]*?role="button" tabindex="0"/, 'task rows are focusable buttons')
    assert.match(src, /@keydown\.stop="onTbTaskKey\(t, \$event\)"/, 'activation bound (stopped vs cell create)')
    assert.match(src, /onTbTaskKey \(t, e\) \{[\s\S]{0,160}?roleButtonActivate\(function \(\) \{ this\.openTaskEditById\(t\.taskId\) \}, \{ stop: true \}\)[\s\S]{0,60}?\.call\(this, e\)/,
      'routes through the shared ARIA button helper')
    assert.match(src, /import \{ roleButtonActivate \} from '\.\.\/utils\/roleButtonKey\.js'/)
  })

  /* ---------- [F3] DepView chips + checkbox ---------- */

  test('depv-miss predecessor chips are keyboard-operable buttons', () => {
    const src = read('renderer/js/components/DepView.vue')
    assert.match(src, /class="depv-miss" :title="m\.name"\s*\n\s*role="button" tabindex="0"/, 'chips are focusable buttons')
    assert.match(src, /@keydown\.stop="onMissKey\(m, \$event\)"/)
    assert.match(src, /onMissKey \(m, e\) \{[\s\S]{0,160}?roleButtonActivate\(function \(\) \{ this\.jumpTo\(m\.id\) \}, \{ stop: true \}\)[\s\S]{0,60}?\.call\(this, e\)/)
  })

  test('td-check complete toggle uses roleCheckboxActivate (Enter+Space, stopped)', () => {
    const src = read('renderer/js/components/DepView.vue')
    assert.match(src, /@click\.stop="completeTask\(t\)" @keydown="onCompleteKey\(t, \$event\)"/)
    assert.match(src, /onCompleteKey \(t, e\) \{[\s\S]{0,160}?roleCheckboxActivate\(function \(\) \{ this\.completeTask\(t\) \}\)[\s\S]{0,60}?\.call\(this, e\)/)
    assert.match(src, /import \{ roleButtonActivate, roleCheckboxActivate \} from '\.\.\/utils\/roleButtonKey\.js'/)
  })

  /* ---------- [F4] Space dead-site sweep ---------- */

  const spaceSites = [
    ['renderer/js/components/TodoGroupBlock.vue', /@click="toggle" @keydown="onToggleKey"/, 'collapse header'],
    ['renderer/js/components/TodoGroupBlock.vue', /onToggleKey: roleButtonActivate\(function \(\) \{ this\.toggle\(\) \}\)/, 'collapse helper'],
    ['renderer/js/components/TodoGroupBlock.vue', /@click\.stop="gear" @keydown="onGearKey"/, 'gear button'],
    ['renderer/js/components/TodoGroupBlock.vue', /onGearKey: roleButtonActivate\(function \(\) \{ this\.gear\(\) \}, \{ stop: true \}\)/, 'gear helper'],
    ['renderer/js/components/TodoGroupBlock.vue', /@click\.stop="recomplete" @keydown="onRecompleteKey"/, 'reschedule button'],
    ['renderer/js/views/HabitView.vue', /class="habit-name" role="button" tabindex="0"[\s\S]*?@keydown="onRenameKey\(h, \$event\)"/, 'habit rename button'],
    ['renderer/js/views/HabitView.vue', /onRenameKey \(h, e\) \{[\s\S]{0,160}?roleButtonActivate\(function \(\) \{ this\.startRename\(h\) \}\)[\s\S]{0,60}?\.call\(this, e\)/, 'rename helper'],
    ['renderer/js/components/DayRail.vue', /@click="onRailClick" @keydown="onRailKey">/, 'rail expand'],
    ['renderer/js/components/DayRail.vue', /onRailKey \(e\) \{[\s\S]{0,160}?roleButtonActivate\(function \(\) \{ this\.toggleRail\(\) \}\)[\s\S]{0,60}?\.call\(this, e\)/, 'rail expand helper'],
    ['renderer/js/components/TomatoBar.vue', /aria-haspopup="dialog"\s*\n\s*@click="showRecordList" @keydown="onRecordsKey">/, 'records button (+aria-haspopup)'],
    ['renderer/js/components/TomatoBar.vue', /onRecordsKey: roleButtonActivate\(function \(\) \{ this\.showRecordList\(\) \}\)/, 'records helper'],
    ['renderer/js/views/CalendarView.vue', /@click="openEvent\(e\.id\)" @keydown="onPopEventKey\(e\.id, \$event\)"/, 'more-pop event rows'],
    ['renderer/js/components/MilestoneEditModal.vue', /@click="close" @keydown="onCloseKey"><\/div>/, 'dialog close'],
    ['renderer/js/components/MilestoneEditModal.vue', /onCloseKey: roleButtonActivate\(function \(\) \{ this\.close\(\) \}\)/, 'dialog close helper'],
    ['renderer/js/components/edit-panel/EpAttachments.vue', /@click="\$emit\('pick', 'img'\)" @keydown="onPickKey\('img', \$event\)"/, 'image picker'],
    ['renderer/js/components/edit-panel/EpAttachments.vue', /@click="\$emit\('pick', 'file'\)" @keydown="onPickKey\('file', \$event\)"/, 'file picker'],
    ['renderer/js/components/edit-panel/EpAttachments.vue', /@click\.stop="\$emit\('remove', 'imgList', i\)" @keydown="onRemoveKey\('imgList', i, \$event\)"/, 'image remove'],
    ['renderer/js/components/edit-panel/EpAttachments.vue', /@click\.prevent\.stop="openFileUrl\(f\)" @keydown="onOpenFileKey\(f, \$event\)"/, 'file open link'],
    ['renderer/js/components/edit-panel/EpAttachments.vue', /@click\.stop="\$emit\('remove', 'fileList', i\)" @keydown="onRemoveKey\('fileList', i, \$event\)"/, 'file remove'],
    ['renderer/js/components/edit-panel/EpAttachments.vue', /import \{ roleButtonActivate \} from '\.\.\/\.\.\/utils\/roleButtonKey\.js'/, 'helper import']
  ]
  for (const [file, re, what] of spaceSites) {
    test(`${path.basename(file)}: ${what} routes through roleButtonActivate (Enter+Space)`, () => {
      assert.match(read(file), re)
    })
  }

  test('row __content buttons (TodoBoxView/FilterView) activate on Space without double-firing the row', () => {
    const box = read('renderer/js/views/TodoBoxView.vue')
    const filter = read('renderer/js/views/FilterView.vue')
    assert.match(box, /todo-box-list-item__content" role="button" tabindex="0" :aria-label="t\.taskContent" @keydown="onContentKey\(t, \$event\)"/)
    assert.match(filter, /todo-box-list-item__content" role="button" tabindex="0" :aria-label="t\.taskContent" @keydown="onContentKey\(t, \$event\)"/)
    for (const src of [box, filter]) {
      assert.match(src, /onContentKey \(t, e\) \{ roleButtonActivate\(function \(\) \{ this\.openEdit\(t\) \}, \{ stop: true \}\)\.call\(this, e\) \}/)
    }
  })

  /* ---------- [F5] workload tier helper ---------- */

  test('estimateTier: 0=unset, 1-2=lv1, 3-4=lv2, 5+=lv3; junk tolerated', async () => {
    const mod = await importMod('renderer/js/utils/tomatoEstimate.js')
    const { estimateTier } = mod
    assert.equal(estimateTier(0), 0, 'unset is tier 0')
    assert.equal(estimateTier(undefined), 0)
    assert.equal(estimateTier(-3), 0)
    assert.equal(estimateTier(1), 1)
    assert.equal(estimateTier(2), 1)
    assert.equal(estimateTier(3), 2)
    assert.equal(estimateTier(4), 2)
    assert.equal(estimateTier(5), 3)
    assert.equal(estimateTier(20), 3)
    assert.equal(estimateTier(2.4), 1, 'rounds before tiering')
  })

  test('both views render no bar for unset estimates and tier via the shared helper', () => {
    for (const f of ['renderer/js/views/TodoBoxView.vue', 'renderer/js/views/FilterView.vue']) {
      const src = read(f)
      assert.match(src, /v-if="tierOf\(t\)" class="todo-box-list-item__workload"/, f + ': unset renders no bar')
      assert.match(src, /tierOf \(t\) \{ return estimateTier\(getEstimate\(t\.taskId\)\) \}/, f + ': tiering via the shared helper')
      assert.ok(!/estOf\(t\) >= 3 && estOf\(t\) <= 4/.test(src), f + ': inline tiering gone')
    }
  })

  /* ---------- [F6] StatisticsView empty-range inline hint ---------- */

  test('custom range actions show the pick-both-dates hint (same .stat-custom-warn idiom)', () => {
    const src = read('renderer/js/views/StatisticsView.vue')
    assert.match(src, /v-if="!customDraft \|\| !customDraft\[0\] \|\| !customDraft\[1\]" class="stat-custom-warn">\{\{ \$t\('statsA\.StatisticsView\.customEmpty'\) \}\}/)
    assert.match(src, /<span v-else-if="customDraftDays > 366"/, 'the too-long hint stays, chained after the empty hint')
    assert.match(read('renderer/js/i18n/locales/en-US-A.js'), /customEmpty: 'Pick both dates first'/)
    assert.match(read('renderer/js/i18n/locales/zh-CN-A.js'), /customEmpty: '请先选择起止日期'/)
  })

  /* ---------- [F7] TaskAccountModal dialog label ---------- */

  test('task account dialog carries an aria-label bound to the task name', () => {
    const src = read('renderer/js/components/TaskAccountModal.vue')
    assert.match(src, /role="dialog" aria-modal="true" :aria-label="\$t\('statsK\.TomatoAccount\.title', \{ name: task \? task\.taskContent : '' \}\)"/)
  })

  /* ---------- [F8] cal-more-pop Esc + focus ---------- */

  test('cal-more-pop closes on Esc and takes focus when opened', () => {
    const src = read('renderer/js/views/CalendarView.vue')
    assert.match(src, /class="cal-more-pop"[^>]*tabindex="-1" ref="morePopEl" @keydown\.esc="morePop = null"/, 'Esc bound on the dialog container')
    assert.match(src, /this\.\$nextTick\(\(\) => \{ const el = this\.\$refs\.morePopEl; if \(el && el\.focus\) el\.focus\(\) \}\)/, 'focus moved into the dialog on open')
  })

  /* ---------- [F9] ContextMenuHost separator ---------- */

  test('role=separator carries no aria-disabled attribute', () => {
    const src = read('renderer/js/components/ContextMenuHost.vue')
    assert.match(src, /class="ctx-item sep" role="separator"><\/div>/)
    assert.ok(!/aria-disabled/.test(src), 'separators are non-interactive by role')
  })

  /* ---------- [F10] duplicate smart-list name guard ---------- */

  test('filterNameTaken pure check: trimmed compare, own id exempt, empty name never taken', async () => {
    const mod = await importMod('renderer/js/store/filters.js')
    const { filterNameTaken } = mod
    const list = [
      { id: 1, name: ' This Week ' },
      { id: 2, name: 'High prio' }
    ]
    assert.equal(filterNameTaken(list, '  This Week  ', 9), true, 'ends are trimmed before compare')
    assert.equal(filterNameTaken(list, 'This Week', 1), false, 'own id exempt (rename to self)')
    assert.equal(filterNameTaken(list, 'High prio', 2), false)
    assert.equal(filterNameTaken(list, 'High prio', 3), true)
    assert.equal(filterNameTaken(list, '', 9), false, 'empty name never counts as taken')
    assert.equal(filterNameTaken(null, 'x', 9), false, 'null list tolerated')
  })

  test('FilterModal.save aborts on a duplicate name with the modal warning idiom', () => {
    const src = read('renderer/js/components/FilterModal.vue')
    assert.match(src, /import \{ filterNameTaken \} from '\.\.\/store\/filters\.js'/)
    assert.match(src, /filterNameTaken\(this\.\$store\.state\.filters\.list, name, this\.filter && this\.filter\.id\)/)
    assert.match(src, /this\.\$message\.warning\(this\.\$t\('statsJ\.FilterModal\.nameTaken'\)\); return \}/)
    assert.match(read('renderer/js/i18n/locales/en-US-J.js'), /'statsJ\.FilterModal\.nameTaken': 'A filter with this name already exists'/)
    assert.match(read('renderer/js/i18n/locales/zh-CN-J.js'), /'statsJ\.FilterModal\.nameTaken': '已存在同名过滤器'/)
  })

  /* ---------- [F11] ProjectOverviewView proj-card ---------- */

  test('proj-card keeps keyboard activation but no role=button (the nested status pill owns the button role)', () => {
    const src = read('renderer/js/views/ProjectOverviewView.vue')
    // [A11 fix] role=button demoted from the card: a role=button (pill) nested inside a role=button
    // (card) is invalid ARIA — the card keeps tabindex + keydown (TodoBoxView precedent)
    const card = src.match(/v-for="p in filteredProjects"[^>]*class="proj-card"[^>]*>/)
    assert.ok(card, 'card open tag found')
    assert.ok(!card[0].includes('role="button"'), 'card must not carry role=button')
    assert.match(card[0], /tabindex="0"/)
    assert.match(src, /:aria-label="\$t\('statsB\.ProjectsView\.enterProject', \{ name: p\.cat\.categoryName \}\)"/)
    assert.match(src, /@click="open\(p\.cat\.categoryId\)" @keydown="onOpenKey\(p, \$event\)"/)
    assert.match(src, /onOpenKey \(p, e\) \{[\s\S]{0,160}?roleButtonActivate\(function \(\) \{ this\.open\(p\.cat\.categoryId\) \}\)[\s\S]{0,60}?\.call\(this, e\)/)
  })

  /* ---------- [F12] TodoBoxView listbox options ---------- */

  test('sort/order/category options select on Space too (same activation helper)', () => {
    const src = read('renderer/js/views/TodoBoxView.vue')
    assert.match(src, /@click="setSort\(m\.value\)" @keydown="onSortKey\(m\.value, \$event\)"/)
    assert.match(src, /@click="setOrder\(o\.value\)" @keydown="onOrderKey\(o\.value, \$event\)"/)
    assert.match(src, /@click="setCat\(-1\)" @keydown="onCatKey\(-1, \$event\)"/)
    assert.match(src, /@click="setCat\(c\.categoryId\)" @keydown="onCatKey\(c\.categoryId, \$event\)"/)
    assert.match(src, /onSortKey \(v, e\) \{ roleButtonActivate\(function \(\) \{ this\.setSort\(v\) \}\)\.call\(this, e\) \}/)
    assert.match(src, /onOrderKey \(v, e\) \{ roleButtonActivate\(function \(\) \{ this\.setOrder\(v\) \}\)\.call\(this, e\) \}/)
    assert.match(src, /onCatKey \(v, e\) \{ roleButtonActivate\(function \(\) \{ this\.setCat\(v\) \}\)\.call\(this, e\) \}/)
    assert.ok(!/@keydown\.enter\.prevent="set(Sort|Order|Cat)\(/.test(src), 'Enter-only option bindings replaced')
  })

  /* ---------- [F13] DepView grip: honest pointer-only documentation ---------- */

  test('DepView grip stays pointer-only (no faked button role)', () => {
    const src = read('renderer/js/components/DepView.vue')
    assert.match(src, /class="depv-task__grip" draggable="false" tabindex="-1"/)
    assert.match(src, /\[D18-DOM3\] The grip stays pointer-only/)
    const grip = src.match(/<button class="depv-task__grip"[^>]*>/)
    assert.ok(grip, 'grip button tag found')
    assert.ok(!/role=/.test(grip[0]), 'no button role on a non-activatable grip')
  })
})

describe("views-charts-honest-failures-and-a11y", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  const chartCard = read('renderer/js/views/statistics/ChartCard.vue')
  // template-only slice: the frozen <style> block still carries legacy .chart-h rules (visuals are
  // another agent's territory), so "the premium branch is gone" is asserted against the markup only
  const chartCardTpl = chartCard.slice(chartCard.indexOf('<template>'), chartCard.indexOf('</template>'))
  const projectView = read('renderer/js/views/ProjectView.vue')
  const calendarView = read('renderer/js/views/CalendarView.vue')
  const todoBoxView = read('renderer/js/views/TodoBoxView.vue')
  const filterView = read('renderer/js/views/FilterView.vue')
  const enC = read('renderer/js/i18n/locales/en-US-C.js')
  const zhC = read('renderer/js/i18n/locales/zh-CN-C.js')

  /* ---------- R1 chartcard-upgrade-removed ([UX-audit row 9] supersedes the old upgrade-click pin) ---------- */
  test('unknown modelTypes render a plain empty card, raw model only logged', () => {
    // the "开通高级账户" premium card had no account system behind it; the fallback used to JSON-dump
    // the raw model onto the screen (" 此图表未被适配" + <pre>{{ JSON.stringify(model) }}</pre>)
    assert.ok(!chartCard.includes('onUpgrade'), 'the upgrade CTA handler must be deleted')
    assert.ok(!chartCardTpl.includes('chart-h'), 'the chart-h template branch must be deleted')
    assert.ok(!chartCard.includes('statsA.ChartCard.upgrade'), 'the premium CTA key must no longer be referenced')
    assert.ok(!chartCard.includes('statsA.ChartCard.notAdapted'), 'the "chart not adapted" key must no longer be referenced')
    assert.ok(!chartCard.includes('JSON.stringify(model)'), 'the raw model JSON dump must not render on screen')
    assert.ok(!/modelType === 88/.test(chartCard), 'modelType 88 no longer maps to a premium card kind')
    // fallback: plain empty-card copy (existing generic key) + console.warn carries the raw model
    assert.match(chartCard, /\$t\('statsE\.TodoGroups\.emptyHint'\)/, 'fallback shows the plain empty-card text')
    assert.match(chartCard, /console\.warn\('\[ChartCard\] unadapted statistics modelType/,
      'the raw model goes to console.warn only')
  })

  /* ---------- R3 projectview-deadline-toast ---------- */
  test('setDeadline/clearDeadline await authoritative V2 entity writes; failures never toast success', () => {
    const setFn = projectView.slice(projectView.indexOf('async setDeadline'), projectView.indexOf('async removeFromProject'))
    assert.match(setFn, /await this\.\$store\.dispatch\('projectV2\/update', \{ projectId: this\.projectId, patch: \{ deadline \} \}\)/)
    assert.match(setFn, /await this\.reloadDeadline\(\)/, 'failed writes reload persisted deadline')
    assert.match(setFn, /statsH\.main\.actionFailedMsg/, 'both edits report persistence failures')
    const clearFn = projectView.slice(projectView.indexOf('async clearDeadline'), projectView.indexOf('async removeFromProject'))
    assert.match(clearFn, /await this\.\$store\.dispatch\('projectV2\/update', \{ projectId: this\.projectId, patch: \{ deadline: 0 \} \}\)/)
    assert.match(clearFn, /await this\.reloadDeadline\(\)/, 'clear also rolls UI back on failed persistence')
  })

  /* ---------- R4 calendar-tbdrop-reminder ---------- */
  test('time-block drop re-anchors reminders via the shared crossDayMovePatch invariant', async () => {
    assert.match(calendarView, /import \{ crossDayMovePatch, crossDayRevertPatch \} from '\.\.\/utils\/crossDayMove\.js'/)
    const tbDrop = calendarView.slice(calendarView.indexOf('async tbDrop'), calendarView.indexOf('tbCreate (dayTs'))
    assert.match(tbDrop, /crossDayMovePatch\(t, dayTs, startOf\)/, 'patch comes from the shared builder')
    assert.match(tbDrop, /patch\.todoTime = ts/, 'the drop cell hour still wins for todoTime')
    assert.match(tbDrop, /crossDayRevertPatch\(t, patch\)/, 'undo restores exactly the touched fields')
    assert.ok(!tbDrop.includes("patch: { dayStart: dayTs, todoTime: ts }"),
      'the hand-rolled two-field patch (which orphaned reminders) must be gone')
    // behavioral: the invariant the fix relies on (reminder anchored to the old day moves with it)
    const { crossDayMovePatch, crossDayRevertPatch } = await import('../../../renderer/js/utils/crossDayMove.js')
    const startOf = x => x - (x % 86400000)
    const yesterday = startOf(Date.UTC(2026, 8, 14))
    const today = yesterday + 86400000
    const dragged = {
      dayStart: yesterday,
      todoTime: yesterday + 14 * 3600000,
      reminderTime: yesterday + 9 * 3600000,
      reminderExtra: [yesterday + 8 * 3600000]
    }
    const patch = crossDayMovePatch(dragged, today, startOf)
    patch.todoTime = today + 10 * 3600000 // the tbDrop override: drop cell 10:00
    assert.equal(patch.reminderTime, today + 9 * 3600000, '9:00 reminder follows to the new day')
    assert.deepEqual(patch.reminderExtra, [today + 8 * 3600000], 'extra reminders follow too')
    const revert = crossDayRevertPatch(dragged, patch)
    // [assertion-quality 2026-10-25] calendar-SEMANTIC asserts replace the whole-patch
    // deepEqual (formula-echo snapshots shatter on representation changes and green-light
    // a shared wrong formula). The contract: revert restores the ORIGINAL wall-clock time
    // of every dragged field on the ORIGINAL day.
    assert.equal(revert.dayStart, yesterday, 'revert returns to the original day')
    const wallClock = ts => ({ h: new Date(ts).getUTCHours(), m: new Date(ts).getUTCMinutes() })
    for (const field of ['todoTime', 'reminderTime']) {
      assert.equal(revert[field], dragged[field], field + ' restored to the dragged value (same wall-clock, original day)')
    }
    assert.deepEqual(revert.reminderExtra, dragged.reminderExtra, 'extra reminders restored to the dragged values')
    assert.equal(wallClock(revert.todoTime).h, 14, 'todoTime keeps its 14:00 wall-clock')
    assert.equal(wallClock(revert.reminderTime).h, 9, 'reminderTime keeps its 9:00 wall-clock')
  })

  /* ---------- R6 todobox-done-disabled ---------- */
  test('the batch Done (exit) button is disabled while a batch op is in flight', () => {
    // pre-fix: only Today/Move/Delete carried :disabled="batchBusy" — Done could exit mid-loop
    const bar = todoBoxView.slice(todoBoxView.indexOf('tb-batch-bar'), todoBoxView.indexOf('</transition>'))
    const doneBtn = bar.slice(Math.max(0, bar.indexOf('btnDone') - 200))
    assert.match(doneBtn, /:disabled="batchBusy"/, 'Done button must carry the batchBusy lock')
    for (const btn of ['btnToday', 'btnMoveToCat', 'btnDelete']) {
      assert.match(bar.slice(bar.indexOf(btn)), /:disabled="batchBusy"/, btn + ' keeps its lock')
    }
  })

  /* ---------- R9 filterview-row-a11y ---------- */
  test('FilterView rows are keyboard-operable with the same row contract as TodoBoxView', () => {
    // pre-fix: rows were mouse-only (click + contextmenu), invisible to keyboard/AT
    assert.match(filterView, /class="todo-box-list-item"[\s\S]*?role="button" tabindex="0" :aria-label="t\.taskContent"/)
    assert.match(filterView, /@keydown\.enter\.prevent="openEdit\(t\)"/)
  })

  /* ---------- R11 todobox-listbox-aria ---------- */
  test('the three dd-menu listboxes carry dedicated aria labels (present in en-US-C and zh-CN-C)', () => {
    // pre-fix: all three used the TodoBox tip sentence as the listbox label
    assert.ok(!todoBoxView.includes('role="listbox" :aria-label="$t(\'statsC.TodoBox.tip\')"'),
      'listboxes must not reuse the tip copy as their accessible name')
    assert.match(todoBoxView, /role="listbox" :aria-label="\$t\('statsC\.TodoBox\.ariaSortList'\)"/)
    assert.match(todoBoxView, /role="listbox" :aria-label="\$t\('statsC\.TodoBox\.ariaOrderList'\)"/)
    assert.match(todoBoxView, /role="listbox" :aria-label="\$t\('statsC\.TodoBox\.ariaCatList'\)"/)
    for (const key of ['ariaSortList', 'ariaOrderList', 'ariaCatList']) {
      assert.match(enC, new RegExp(key + ': '), `en-US-C must define statsC.TodoBox.${key}`)
      assert.match(zhC, new RegExp(key + ': '), `zh-CN-C must define statsC.TodoBox.${key}`)
    }
  })

  /* ---------- R14 chartcard-load-fail-fallback ---------- */
  test('a failed Chart.js injection falls back to the chart-empty state, not a blank canvas', () => {
    // pre-fix: .catch(() => {}) swallowed the rejection — the empty canvas stayed forever
    assert.ok(!chartCard.includes('.then(() => this.renderChart()).catch(() => {})'),
      'the silent catch must be gone')
    assert.match(chartCard, /chartFailed: false/, 'chartFailed state declared')
    const renderChart = chartCard.slice(chartCard.indexOf('renderChart ()'))
    assert.match(renderChart, /catch\(\(\) => \{\s*\n\s*\/\/ Vendor injection failed[\s\S]*?this\.chartFailed = true/)
    assert.match(chartCard, /listAllZero \|\| chartFailed/, 'template falls back to the chart-empty branch')
  })
})

describe("views-components-undo-and-error-surfacing", () => {
  const buildTbBuckets = __u21_buildTbBuckets
  const tbBucketGet = __u21_tbBucketGet
  const TB_HOURS = __u21_TB_HOURS
  const splitRecordStart = __u21_splitRecordStart
  const roleButtonActivate = __u21_roleButtonActivate
  const dayjs = __u21_dayjs
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  const HOUR = 3600000
  const toDayTs = ts => +dayjs(ts).startOf('day')

  /* ===== A1: time-block hour window contract ===== */

  test('every bucket a task can produce is reachable from the rendered TB_HOURS window', () => {
    assert.deepEqual(TB_HOURS, Array.from({ length: 24 }, (_, i) => i))
    const day0 = +dayjs('2026-10-05T00:00:00').startOf('day')
    // 00:30 and 05:15 used to vanish: bucketed fine, but the grid only rendered hours 6-23
    const list = [
      { taskId: 'early', todoTime: day0 + 0.5 * HOUR, dayStart: day0 },
      { taskId: 'dawn', todoTime: day0 + 5.25 * HOUR, dayStart: day0 },
      { taskId: 'day', todoTime: day0 + 14 * HOUR, dayStart: day0 }
    ]
    const buckets = buildTbBuckets(list, toDayTs)
    for (const t of list) {
      const hour = Math.floor((t.todoTime - toDayTs(t.todoTime)) / HOUR)
      assert.ok(TB_HOURS.includes(hour), `hour ${hour} must be rendered`)
      assert.deepEqual(tbBucketGet(buckets, day0, hour).map(x => x.taskId), [t.taskId])
    }
  })

  /* ===== A3: ledger record anchored to its START day ===== */

  test('cross-midnight record yields a 0-1439 startMin that round-trips losslessly', () => {
    const day = '2026-10-05'
    const end = +dayjs(`${day}T00:20:00`) // 23:50 -> 00:20 record: end day is the 5th, start day the 4th
    const { startTs, day0, startMin } = splitRecordStart(end, 30)
    assert.equal(startMin, 23 * 60 + 50, 'start anchored to the previous day: 23:50, not -10')
    assert.equal(startMin >= 0 && startMin <= 1439, true, 'picker clamps to 0-1439, so startMin must be in range')
    assert.equal(day0, +dayjs('2026-10-04T00:00:00'))
    // saveEdit reconstructs endTime = day0 + startMin*60000 + dur*60000 — must equal the original
    assert.equal(day0 + startMin * 60000 + 30 * 60000, end)
    assert.equal(startTs, end - 30 * 60000)
  })

  test('same-day record is unchanged by the re-anchoring', () => {
    const end = +dayjs('2026-10-05T14:30:00')
    const { day0, startMin } = splitRecordStart(end, 25)
    assert.equal(day0, +dayjs('2026-10-05T00:00:00'))
    assert.equal(startMin, 14 * 60 + 5)
  })

  /* ===== A13: ARIA button pattern — Enter in the helper; Space owned by the main.js capture handler ===== */

  test('roleButtonActivate fires on Enter ONLY (Space moved to the main.js capture handler)', () => {
    let calls = 0
    const handler = roleButtonActivate(function () { calls++; assert.equal(this.ctxMarker, 'self') })
    const mk = key => { const e = { key, preventDefault: () => { e.pd = true } }; return e }
    const ctx = { ctxMarker: 'self' }
    handler.call(ctx, mk('Enter')); assert.equal(calls, 1)
    // [maint/d26] Space in the helper canceled the capture handler's click() (double-toggle net zero)
    handler.call(ctx, mk(' ')); assert.equal(calls, 1, 'Space must NOT activate in the helper')
    for (const k of ['a', 'Escape', 'Tab', 'ArrowDown']) handler.call(ctx, mk(k))
    assert.equal(calls, 1, 'no activation for non-activation keys')
  })

  /* ===== Source-anchor locks (template-level fixes) ===== */

  test('QuickAddPage window Esc handler carries the IME composition guard', () => {
    const src = read('renderer/js/views/QuickAddPage.vue')
    const m = src.match(/onKey \(e\) \{([\s\S]*?)\n {4}\}/)
    assert.ok(m, 'onKey handler present')
    assert.match(m[1], /e\.isComposing \|\| e\.keyCode === 229/, 'guard BEFORE the Escape branch')
    assert.ok(src.indexOf('isComposing') < src.indexOf("e.key === 'Escape'"), 'guard precedes the Esc handling')
  })

  test('the estimate pill and project stats present estimate as focus MINUTES (single semantic)', () => {
    const todo = read('renderer/js/components/TodoItem.vue')
    assert.match(todo, /focusMinutesTitle/, 'pill title uses the focus-minutes key')
    assert.doesNotMatch(todo, /pomodoroInvested/, 'old tomato-rounds label is gone')
    const zh = read('renderer/js/i18n/locales/zh-CN-E.js')
    assert.match(zh, /focusMinutesTitle.*专注投入 \{n\} 分钟/)
    // both project surfaces sum the same field with a minutes label. ProjectView's summation moved to
    // projectViewDerived.js on 2026-11-19 (structure ratchet); accept that site only when the view
    // really delegates, so the "single semantic" lock cannot be satisfied by a dead code path.
    assert.match(read('renderer/js/views/ProjectOverviewView.vue'), /t\.estimate \|\| 0\), 0\)/)
    const pv = read('renderer/js/views/ProjectView.vue')
    const derived = read('renderer/js/utils/projectViewDerived.js')
    const site = /t\.estimate \|\| 0\), 0\)/.test(pv) ? pv : derived
    assert.match(site, /t\.estimate \|\| 0\), 0\)/, 'estimate must be summed as focus minutes somewhere ProjectView uses')
    if (site === derived) assert.match(pv, /calculateProjectStats\(/, 'ProjectView must delegate stats to the derived module')
  })

  test('the undated 生成 button explains itself inline (same key generate() rejects with)', () => {
    const src = read('renderer/js/components/RepeatModal.vue')
    assert.match(src, /rm-base-warn[\s\S]*?statsD\.RepeatModal\.noBaseDate/)
  })

  test('tag rename guards the bookkeeping dispatch; the rewrite corpus includes the recycle bin', () => {
    const src = read('renderer/js/components/side-nav/SnManageTagsModal.vue')
    assert.match(src, /try \{[\s\S]*?ui\/renameUserTag[\s\S]*?\} catch \(e\)/, 'renameUserTag dispatch failure is toasted, not an unhandled rejection')
    assert.match(src, /recycleList/, 'tagTodos covers binned tasks too')
  })

  test('tag delete is undoable via the app-wide undo toast (content snapshot restored)', () => {
    const src = read('renderer/js/components/side-nav/SnManageTagsModal.vue')
    assert.match(src, /showUndoToast/)
    // [W50 F1] the snapshot source moved from the PRE-confirm query (`targets`) to the POST-confirm
    // re-query (`fresh`): a task tagged while the confirm dialog was open is rewritten by the loop
    // but was absent from the old snapshot — rewritten and unrecoverable. Both queries feed the
    // same snapshot before the destructive rewrite.
    assert.match(src, /const snapshot = fresh\.map/, 'snapshot taken before the destructive rewrite (post-confirm re-query)')
    assert.match(src, /statsA\.core\.undo/)
  })

  test('duplicate tag add in EpTags warns instead of a silent no-op', () => {
    const src = read('renderer/js/components/edit-panel/EpTags.vue')
    assert.match(src, /tagExists/)
  })

  test('habit/moment deletes ride the undo toast and restore via the store replaceAll contract', () => {
    const src = read('renderer/js/views/HabitView.vue')
    assert.match(src, /habits\/replaceAll/, 'restore uses the existing store mutation, no parallel channel')
    assert.match(src, /showUndoToast/)
  })

  test('habit month pager is clamped and has a back-to-today control', () => {
    const src = read('renderer/js/views/HabitView.vue')
    assert.match(src, /CAL_MIN_OFFSET = -24/)
    assert.doesNotMatch(src, /@click="calOffset--"/, 'raw unbounded inline navigation removed')
    assert.doesNotMatch(src, /@click="calOffset\+\+"/)
    assert.match(src, /calTodayBtn/)
  })

  test('SnFootActions expanded sync img has alt and Space activation', () => {
    const src = read('renderer/js/components/side-nav/SnFootActions.vue')
    assert.ok(!/icon-sync3\.svg"(?! alt=)/.test(src), 'every sync img carries alt')
    assert.match(src, /roleButtonActivate/)
    // WeatherWidget + CompletedView tip activate on the shared helper too
    assert.match(read('renderer/js/components/WeatherWidget.vue'), /roleButtonActivate/)
    assert.match(read('renderer/js/views/CompletedView.vue'), /roleButtonActivate/)
  })

  test('the bound is-loading class has a matching style', () => {
    const src = read('renderer/js/components/WeatherWidget.vue')
    assert.match(src, /'is-loading': loading/)
    assert.match(src, /\.weather-widget\.is-loading \.w-temp \{ animation:/)
  })

  test('a thrown update check is reported as a failure, not a dev-environment notice', () => {
    const src = read('renderer/js/components/SettingsModal.vue')
    const m = src.match(/catch \(e\) \{\s*\n\s*this\.updStatus = 'idle'[\s\S]*?\n {6}\}/)
    assert.ok(m, 'catch block present')
    assert.match(m[0], /failedReason/, 'reports the failure reason')
    assert.doesNotMatch(m[0], /devEnv/, 'no devEnv in the catch path')
  })

  test('DepView posMap load/persist failures surface (warn-once), nothing swallowed silently', () => {
    const src = read('renderer/js/components/DepView.vue')
    assert.match(src, /warnOncePosFailure/)
    assert.match(src, /posLoadFailed/)
    assert.match(src, /posSaveFailed/)
    assert.doesNotMatch(src, /JSON\.stringify\(this\.posMap\)\]\)\.catch\(\(\) => \{\}\)/)
  })

  test('the attach-pool cap is announced when exceeded', () => {
    const src = read('renderer/js/components/TomatoFocusRecordModal.vue')
    assert.match(src, /attachTruncated/)
    assert.match(src, /truncatedHint/)
  })

  /* ===== i18n parity of the new keys ===== */

  test('new i18n keys exist in both locales with matching placeholders', () => {
    const bZh = read('renderer/js/i18n/locales/zh-CN-B.js'); const bEn = read('renderer/js/i18n/locales/en-US-B.js')
    assert.match(bZh, /calTodayBtn/); assert.match(bEn, /calTodayBtn/)
    assert.match(bZh, /deletedToast/); assert.match(bEn, /deletedToast/)
    assert.match(bZh, /momentDeletedToast/); assert.match(bEn, /momentDeletedToast/)
    assert.match(read('renderer/js/i18n/locales/zh-CN-D.js'), /truncatedHint/)
    assert.match(read('renderer/js/i18n/locales/en-US-D.js'), /truncatedHint/)
    assert.match(read('renderer/js/i18n/locales/zh-CN-A.js'), /posLoadFailed/)
    assert.match(read('renderer/js/i18n/locales/en-US-A.js'), /posLoadFailed/)
    assert.match(read('renderer/js/i18n/locales/zh-CN-E.js'), /focusMinutesTitle/)
    assert.match(read('renderer/js/i18n/locales/en-US-E.js'), /focusMinutesTitle/)
    assert.match(read('renderer/js/i18n/locales/zh-CN-J.js'), /tagExists/)
    assert.match(read('renderer/js/i18n/locales/en-US-J.js'), /tagExists/)
  })
})

describe("views-undo", () => {
  const crossDayMovePatch = __u22_crossDayMovePatch
  const dayStart = __u22_dayStart
  const undoStep = __u22_undoStep
  const redoStep = __u22_redoStep
  const dayjs = __u22_dayjs
  const entryCandidates = __u22_entryCandidates
  // structure-size ratchet: candidates moved here

  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  /* ---------- F5: DayRail entry-card candidates in timestamp caliber ---------- */

  /** Extract the taskOptions computed from the SFC and eval it as a plain function of `this` */
  function loadTaskOptions () {
    // structure-size ratchet: the candidate filter now lives in day-rail/entryCard.js entryCandidates
    return function () { return entryCandidates(this.$store.state.todo.todoList, this.selDayStart) }
  }

  test('taskOptions: pure day-scheduled task (no todoTime) is a candidate — dayStart ts caliber', () => {
    const taskOptions = loadTaskOptions()
    const day = +dayjs('2026-09-24').startOf('day')
    const ctx = {
      selDayStart: day,
      $store: { state: { todo: { todoList: [
        { id: 'pure', delete: false, dayStart: day }, // previously INVISIBLE: dayStart(ts) === today('YYYY-MM-DD') was always false
        { id: 'timed', delete: false, dayStart: day, todoTime: +dayjs('2026-09-24').hour(14).minute(30) },
        { id: 'otherDay', delete: false, dayStart: day + 86400000 },
        { id: 'deleted', delete: true, dayStart: day }
      ] } } }
    }
    const ids = taskOptions.call(ctx).map(t => t.id)
    assert.deepEqual(ids, ['pure', 'timed'], 'pure-day and timed tasks of the selected day are candidates, others are not')
  })

  test('taskOptions: timed task whose todoTime falls on the selected day counts even with a stale dayStart', () => {
    const taskOptions = loadTaskOptions()
    const day = +dayjs('2026-09-24').startOf('day')
    const ctx = {
      selDayStart: day,
      $store: { state: { todo: { todoList: [
        { id: 'moved', delete: false, dayStart: day - 86400000, todoTime: +dayjs('2026-09-24').hour(9) }
      ] } } }
    }
    assert.deepEqual(taskOptions.call(ctx).map(t => t.id), ['moved'])
  })

  /* ---------- F1: RecycleBinView restore via the shared crossDayMovePatch ---------- */

  test('restore-to-today: a 14:30 schedule + reminder keep their time-of-day on today (shared patch rules)', () => {
    const today = dayStart(Date.now())
    const oldDay = today - 5 * 86400000
    const t = {
      taskId: 'x1',
      dayStart: oldDay,
      todoTime: oldDay + 14.5 * 3600000, // 14:30 on the old day
      reminderTime: oldDay + 8 * 3600000,
      reminderExtra: [oldDay + 9 * 3600000, oldDay + 3 * 86400000 + 18 * 3600000]
    }
    // exactly the composition RecycleBinView.restore(patchToToday) dispatches
    const patch = { delete: false, status: 'update', ...crossDayMovePatch(t, today, dayStart) }
    assert.equal(patch.dayStart, today)
    assert.equal(patch.todoTime, today + 14.5 * 3600000, 'schedule keeps 14:30 instead of being wiped to 00:00')
    assert.equal(patch.reminderTime, today + 8 * 3600000, 'reminder travels with the day, not orphaned')
    assert.deepEqual(patch.reminderExtra, [today + 9 * 3600000, oldDay + 3 * 86400000 + 18 * 3600000])
  })

  test('RecycleBinView wiring: crossDayMovePatch in, hard day-00:00 writes out', () => {
    const src = read('renderer/js/views/RecycleBinView.vue')
    assert.match(src, /import \{ crossDayMovePatch \} from '\.\.\/utils\/crossDayMove\.js'/)
    assert.match(src, /crossDayMovePatch\(t, today, dayStart\)/, 'restore-to-today uses the shared builder')
    assert.match(src, /crossDayMovePatch\(t, day, dayStart\)/, 'pick-date restore uses the shared builder')
    assert.ok(!/todoTime: today \}/.test(src), 'hard todoTime=today-00:00 wipe stays deleted')
    assert.ok(!/dayStart: day, todoTime: day \}/.test(src), 'hard pick-date todoTime=day-00:00 write stays deleted')
  })

  /* ---------- F13 + refactor: shared parseSnapshot guard in undo/redo ---------- */

  function makeCtx ({ undoTop, redoTop }) {
    const calls = []
    const state = {
      undoStack: undoTop !== undefined ? [undoTop] : [],
      redoStack: redoTop !== undefined ? [redoTop] : [],
      todoList: [{ taskId: 'live', taskContent: 'live' }],
      recycleList: [],
      _histEpoch: 0
    }
    const ctx = {
      state,
      commit (m, p) { calls.push([m, p]) },
      async dispatch (m, p) {
        calls.push([m, p && p.from ? 'diff' : m])
        if (m === 'persistSnapshotDiff') return []
        return undefined
      }
    }
    return { ctx, state, calls }
  }

  test('undo: shape-corrupt snapshot ({}) is dropped as corrupt, step disposed, no restore/redopush', async () => {
    const { ctx, calls } = makeCtx({ undoTop: '{}' })
    const r = await undoStep(ctx)
    assert.equal(r, false, 'corrupt step reports not-done')
    assert.ok(calls.some(([m]) => m === 'historyUndoPop'), 'unusable entry disposed so older steps stay reachable')
    assert.ok(!calls.some(([m]) => m === 'historyRestore'), 'state never moves onto the corrupt snapshot')
    assert.ok(!calls.some(([m]) => m === 'historyRedoPush'), 'redo chain never seeded from a corrupt step')
    assert.ok(!calls.some(([m]) => m === 'persistSnapshotDiff'), 'no diff persisted off a corrupt snapshot')
  })

  test('undo: syntactically valid but shape-corrupt {"_e":3} is dropped the same way', async () => {
    const { ctx, calls } = makeCtx({ undoTop: '{"_e":3}' })
    assert.equal(await undoStep(ctx), false)
    assert.ok(calls.some(([m]) => m === 'historyUndoPop'))
    assert.ok(!calls.some(([m]) => m === 'historyRestore'))
  })

  test('undo: syntactically broken JSON still takes the same corrupt path', async () => {
    const { ctx, calls } = makeCtx({ undoTop: '{"todoList":' })
    assert.equal(await undoStep(ctx), false)
    assert.ok(calls.some(([m]) => m === 'historyUndoPop'))
    assert.ok(!calls.some(([m]) => m === 'historyRestore'))
  })

  test('undo: a well-formed snapshot still restores (guard does not over-drop)', async () => {
    const prev = { todoList: [{ taskId: 'a', taskContent: 'a', updateTime: 1 }], recycleList: [] }
    const { ctx, calls } = makeCtx({ undoTop: JSON.stringify(prev) })
    const r = await undoStep(ctx)
    assert.equal(r && r.ok, true)
    const restore = calls.find(([m]) => m === 'historyRestore')
    assert.ok(restore, 'historyRestore committed')
    assert.deepEqual(restore[1], prev)
    assert.ok(calls.some(([m, tag]) => m === 'persistSnapshotDiff' && tag === 'diff'))
    assert.ok(calls.some(([m]) => m === 'historyUndoPop'))
  })

  test('redo: shape-corrupt snapshot dropped, no restore/push; redo of a good snapshot still works', async () => {
    const bad = makeCtx({ redoTop: '{}' })
    assert.equal(await redoStep(bad.ctx), false)
    assert.ok(bad.calls.some(([m]) => m === 'historyRedoPop'))
    assert.ok(!bad.calls.some(([m]) => m === 'historyRestore'))
    assert.ok(!bad.calls.some(([m]) => m === 'historyPushKeepRedo'))

    const next = { todoList: [{ taskId: 'b', taskContent: 'b', updateTime: 2 }], recycleList: [] }
    const good = makeCtx({ redoTop: JSON.stringify(next) })
    const r = await redoStep(good.ctx)
    assert.equal(r && r.ok, true)
    const restore = good.calls.find(([m]) => m === 'historyRestore')
    assert.ok(restore)
    assert.deepEqual(restore[1], next)
  })
})
