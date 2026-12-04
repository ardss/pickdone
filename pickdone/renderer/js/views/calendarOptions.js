/**
 * FullCalendar options builder for CalendarView (extracted verbatim from CalendarView.vue —
 * structure-size ratchet). `buildCalendarOptions(self)` receives the component instance (`self`
 * inside the old renderCalendar) and returns the exact same calOptions object.
 * Also hosts the locale-aware format helpers previously at CalendarView module level.
 */
import { dayjs, FMT } from '../utils/core.js'
import { getLocale } from '../i18n/index.js'
import { moveWithUndo } from '../utils/confirm.js'
import { crossDayMovePatch, crossDayRevertPatch } from '../utils/crossDayMove.js'
import { today0, dayStart } from '../utils/todayBounds.js'

// Date formats follow the locale: FMT.cn* are Chinese format constants; English locale uses English formats, otherwise the toolbar mixes scripts
const EN = () => getLocale() === 'en-US'
export const fmtMonth = d => EN() ? d.format('MMMM YYYY') : d.format(FMT.cnMonth)
export const fmtDate = d => EN() ? d.format('MMM D') : d.format(FMT.cnDate)
export const fmtFull = d => EN() ? d.format('dddd, MMM D, YYYY') : d.format(FMT.cnFull)

// Weekday labels: shared at module level (wd0 = Sunday-first, aligned with dayjs.day())
export function wdLabel (t, d) { return t('statsJ.CalendarView.wd' + (((d % 7) + 7) % 7)) }

// ===== Statutory-holiday day marker (pure, unit-tested) =====
/** Resolve a calendar date against the store's `todo/holidayList` into a badge descriptor.
 *  Data shape (shared/holidays.mjs convention): [{ dateString: 'YYYY-MM-DD', holiday: boolean, name?: string }]
 *  where holiday:true = day off (休) and holiday:false = adjusted make-up workday (班).
 *  Contract:
 *    - dateStr: local 'YYYY-MM-DD' key (the same FMT.date caliber dayCellContent already builds)
 *    - holidayList: the raw store array (or null/undefined — tolerated)
 *    - returns null for a normal day, empty/malformed input, or an entry without a strict
 *      boolean `holiday`; otherwise { kind: 'off' | 'work', name?: string } with `name`
 *      passed through only when the entry carries a non-empty string (current data ships
 *      without names; the field is future-proofing, not invented copy).
 */
export function holidayMarkerFor (dateStr, holidayList) {
  if (!dateStr || !Array.isArray(holidayList)) return null
  for (const h of holidayList) {
    if (h && h.dateString === dateStr) {
      if (h.holiday === true) {
        const off = { kind: 'off' }
        if (typeof h.name === 'string' && h.name) off.name = h.name
        return off
      }
      if (h.holiday === false) {
        const work = { kind: 'work' }
        if (typeof h.name === 'string' && h.name) work.name = h.name
        return work
      }
      return null // entry present but no usable flag: render nothing rather than guess
    }
  }
  return null
}

/** Defensive read of the holiday list off a component instance (mocks/tests may pass a bare
 *  $store without state — absence simply means no markers, never a render crash). */
function holidayListOf (self) {
  const st = self && self.$store && self.$store.state
  return (st && st.todo) ? st.todo.holidayList : null
}
// Called via this in data/computed context — module top level has no this, so this._i18n is passed into the function;
// actual calls all go through the this.wd(d) method (in CalendarView), keeping Vue template compilation friendly.

export function buildCalendarOptions (self, initialDateTs) {
  return {
    // Grid language follows the app locale (FullCalendar defaults to English, so locale must be passed explicitly; locale packs are fully loaded via locales-all)
    locale: getLocale() === 'en-US' ? 'en' : 'zh-cn',
    // Respect Settings -> Calendar -> "Week starts on" (mon = 1, sun = 0)
    firstDay: self.settings && self.settings.weekStartDay === 'sun' ? 0 : 1,
    // The page ships its own cal-toolbar (title/today/paging/view switch); FullCalendar's native header is not rendered to avoid double toolbars
    headerToolbar: false,
    // 不折叠(dayMaxEvents 默认 false):格子内滚动看全部(2026-09-04 用户定稿,弃 "+N"弹窗形式);
    // 高度封顶由 CSS .fc-daygrid-day-events 的 max-height+overflow-y 承担。moreLinkClick 留作防御。
    initialView: self.view,
    initialDate: initialDateTs || undefined,
    // On view/date change, refresh the "today" anchor visibility and the year-month panel selection (drives template re-render)
    datesSet (info) {
      const t = dayjs(today0())
      // [w68 F2] currentEnd is an EXCLUSIVE bound (first day of the next month for a month grid).
      // startOf('day') treated it as covered, so Dec 1 counted as inside the November grid and the
      // today highlight lingered after midnight on range boundaries. Compare against the raw end.
      self.todayInView = !t.isBefore(dayjs(info.view.currentStart).startOf('day')) &&
                         t.valueOf() < +info.view.currentEnd
      // Reactive cursor: rangeText is a computed, but cal.getDate() is non-reactive — once computed, it's cached forever,
      // freezing the title after paging (a real regression, caught by the corrupted ui-smoke). Title/month panel are both driven from here.
      const d = dayjs(info.view.currentDate || info.view.currentStart)
      self.cursorTs = dayStart(d)
      self.selMonthTs = +d.startOf('month')
    },
    // "+N" -> 自绘日浮层(与格子右上角展开钮共用 openDayPeek)
    moreLinkClick (info) {
      self.openDayPeek(dayStart(info.date), info.dayEl)
      return false
    },
    // Drag to reschedule (interaction plugin); only changing the start date is allowed, not stretching the span
    editable: true,
    eventDurationEditable: false,
    eventDrop (info) {
      self._droppedAt = Date.now()
      // [uiux-j4 P0 2026-10-01] FullCalendar fires eventDragStop BEFORE eventDrop, and
      // eventDragStop resets self._dragInfo = null — the old `self._dragInfo &&` guard could never
      // pass, so day-grid drag-to-reschedule silently persisted nothing while the chip visually
      // landed on the target day (FullCalendar's optimistic MERGE_EVENTS ghost) until re-sync.
      // The move is now captured from info.oldEvent (FullCalendar hands us the pre-drop snapshot),
      // so no drag-state bookkeeping is involved. Reminder re-anchoring rides the shared
      // crossDayMovePatch invariant (same [R4] rule as tbDrop / TodoItem drag / DayDeck drop):
      // todoTime/reminder fields anchored to the old day keep their time-of-day on the new day.
      const origTs = dayStart(info.oldEvent && info.oldEvent.start)
      const ts = dayStart(info.event.start)
      if (!origTs || ts === origTs) return
      const raw = self.taskById.get(info.event.id)
      if (!raw) { if (typeof info.revert === 'function') info.revert(); return }
      // [W85 F1] completed chips are read-only on the calendar (same guard as tbDrop / DayDeck /
      // MatrixGrid / taskMenu): a day-grid drag must not reschedule an already-done task.
      if (raw.complete) { if (typeof info.revert === 'function') info.revert(); return }
      const patch = crossDayMovePatch(raw, ts, dayStart)
      // Day-grid drop targets the day, not an hour: a pure midnight marker stays a marker via
      // crossDayMovePatch; anything without an old-day-anchored todoTime still lands on the day.
      if (patch.todoTime === undefined) patch.todoTime = ts
      const revert = crossDayRevertPatch(raw, patch)
      // Same semantics as list/card drag: moveWithUndo provides the unified "moved to X + undo"
      moveWithUndo(self, {
        label: self.$t('statsJ.TodoItem.movedTo', { d: fmtDate(dayjs(ts)) }),
        apply: () => self.$store.dispatch('todo/updateTodoFields', { taskId: info.event.id, patch }),
        revert: () => {
          const cur = self.taskById.get(info.event.id)
          if (cur) self.$store.dispatch('todo/updateTodoFields', { taskId: info.event.id, patch: revert })
        }
      })
    },
    eventDragStart (info) {
      // [W86 F1] a previous drag whose eventDragStop never fired (a background re-render can
      // abort the native drag) leaves its mousemove listener on document; installing a new one
      // without removing the stale handler stacks listeners (edge-flip timers multiply).
      if (self._onDragMove) document.removeEventListener('mousemove', self._onDragMove)
      self._dragInfo = { taskId: info.event.id, origTs: dayStart(info.event.start) }
      self._autoNav = 0
      self._edgeDir = 0
      self._edgeTimer = null
      // Hovering on the calendar's left/right edge for 1s during a drag auto-flips to the previous/next month (cross-month dragging)
      self._onDragMove = (e) => {
        const cell = self.$refs.fcEl
        if (!cell) return
        const r = cell.getBoundingClientRect()
        const dir = e.clientX - r.left < 40 ? -1 : (r.right - e.clientX < 40 ? 1 : 0)
        if (dir !== self._edgeDir) {
          self._edgeDir = dir
          clearTimeout(self._edgeTimer)
          if (dir) {
            self._edgeTimer = setTimeout(() => {
              self._autoNav = dir
              dir > 0 ? self.cal.next() : self.cal.prev()
            }, 1000)
          }
        }
      }
      document.addEventListener('mousemove', self._onDragMove)
    },
    eventDragStop () {
      document.removeEventListener('mousemove', self._onDragMove)
      clearTimeout(self._edgeTimer)
      const auto = self._autoNav
      self._autoNav = 0
      // Page-flip re-render interrupts the native drag (eventDrop not fired): shift the event by one month along the edge direction,
      // the user can then keep dragging it to the desired date in the new month view
      if (auto && self._dragInfo && Date.now() - (self._droppedAt || 0) > 200) {
        const t = self.taskById.get(self._dragInfo.taskId)
        // [W85 F1] completed chips are read-only: the edge page-flip must not shift a done task's month
        if (t && !t.complete && t.dayStart) {
          const ts = +dayjs(t.dayStart).add(auto > 0 ? 1 : -1, 'month').startOf('day')
          // [P2 2026-10-08] This used to dispatch a bare `patch: { todoTime: ts }` — ts is local
          // midnight, so a 14:30 schedule silently became all-day AND its reminderTime/extra
          // stayed anchored to the OLD month (the exact orphan class crossDayMovePatch exists to
          // prevent; the eventDrop path already routes through it). Same invariant as eventDrop:
          // time-of-day and old-day-anchored reminders follow the move.
          const patch = crossDayMovePatch(t, ts, dayStart)
          // Edge-flip targets the day, not an hour: a task without an old-day-anchored todoTime
          // still lands on the new day (same fallback rule as eventDrop).
          if (patch.todoTime === undefined) patch.todoTime = ts
          const revert = crossDayRevertPatch(t, patch)
          // Part of the drag gesture, but a whole-month silent shift is too easy to miss: same moveWithUndo as eventDrop
          moveWithUndo(self, {
            label: self.$t('statsJ.TodoItem.movedTo', { d: fmtDate(dayjs(ts)) }),
            apply: () => self.$store.dispatch('todo/updateTodoFields', { taskId: t.taskId, patch }),
            revert: () => {
              const cur = self.taskById.get(t.taskId)
              if (cur) self.$store.dispatch('todo/updateTodoFields', { taskId: t.taskId, patch: revert })
            }
          })
        }
      }
      self._dragInfo = null
    },
    // Keyboard accessibility (WCAG 2.1.1): date cells and event chips are focusable, Enter equals click
    dayCellDidMount (arg) {
      const key = dayjs(arg.date).format(FMT.date)
      if (self.busyDays && !self.busyDays.has(key) && self.view === 'dayGridWeek') {
        arg.el.classList.add('xs-day-empty')
      }
      arg.el.setAttribute('tabindex', '0')
      arg.el.setAttribute('role', 'gridcell') // valid child role of row (a button would make axe report aria-required-children/nested-interactive)
      arg.el.setAttribute('aria-label', self.$t('statsJ.CalendarView.pressEnterCreate', { d: fmtDate(dayjs(arg.date)) }))
    },
    eventDidMount (info) {
      info.el.setAttribute('tabindex', '0')
      info.el.setAttribute('role', 'button')
      info.el.title = info.event.title
      info.el.setAttribute('aria-label', info.event.title + self.$t('statsE.CalendarView.pressEnterSuffix'))
      info.el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          const raw = self.taskById.get(info.event.id)
          if (raw) self.$store.commit('ui/openEdit', raw)
        }
      })
    },
    eventClick (info) {
      info.jsEvent.preventDefault()
      const raw = self.taskById.get(info.event.id)
      if (raw) self.$store.commit('ui/openEdit', raw)
    },
    // Weekday display (finalized after user request, known-UX 2026-08-28: its own row under the number, mirroring the date strip's two-line style)
    dayCellContent (arg) {
      const d = dayjs(arg.date)
      const key = d.format(FMT.date)
      // 农历/节气徽标只服务中文面：solarlunar 产出是中文词（初一/白露/中秋节），
      // 英文界面下无法翻译，直接不渲染（2026-09-06 混语言审查）。
      // getLocale() 读 localStorage（locale 唯一来源），$i18n 在本组件不可达
      const zhSurface = getLocale() !== 'en-US'
      const lunar = zhSurface ? self.lunarMap[key] : ''
      const num = arg.dayNumberText
      const week = wdLabel(self.$t.bind(self), d.day())
      // Statutory-holiday badge (off/work): holidayList is a static table injected once at boot,
      // so no reactivity is needed; always shown by design — the old dead showHolidayMarkers key
      // was removed and is deliberately NOT resurrected as a setting.
      const hol = holidayMarkerFor(key, holidayListOf(self))
      const holBadge = hol
        ? `<span class="todo-holiday todo-holiday--${hol.kind}" title="${self.$t(hol.kind === 'off' ? 'statsJ.CalendarView.holidayOffTip' : 'statsJ.CalendarView.holidayWorkTip')}${hol.name ? ' · ' + hol.name : ''}">${self.$t(hol.kind === 'off' ? 'statsJ.CalendarView.holidayOff' : 'statsJ.CalendarView.holidayWork')}</span>`
        : ''
      return {
        html: `<div class="todo-daycell"><b>${num}</b>${holBadge}<span class="todo-week">${week}</span>` +
          (lunar ? `<span class="todo-lunar${/节|元|春|国/.test(lunar) ? ' todo-festival' : ''}">${lunar}</span>` : '') +
          `<span class="day-cell-actions"><button type="button" class="day-create-btn" data-create-date="${key}" title="${self.$t('statsE.CalendarView.dayCreateTip')}" aria-label="${self.$t('statsE.CalendarView.dayCreateTip')}"><svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button><button type="button" class="day-expand-btn" data-expand-date="${key}" title="${self.$t('statsE.CalendarView.dayExpandTip')}" aria-label="${self.$t('statsE.CalendarView.dayExpandTip')}"><svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M6 3h7v7M13 3L8.5 7.5M10 13H3V6M3 13l4.5-4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button></span>` +
          '</div>'
      }
    },
    events (info, success) {
      success(self.fcEvents)
      // Record dates that have events, used for the week view's empty-day guidance
      self.busyDays = new Set(self.fcEvents.map(ev => dayjs(ev.start).format(FMT.date)))
      self.$nextTick(() => self.markEmptyDays())
    }
  }
}
