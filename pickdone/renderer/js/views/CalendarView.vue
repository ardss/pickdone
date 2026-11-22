<template>

  <div class="view-page cal-page" :class="['cal-font-'+settings.calendarFontSize, {'cal-show-done': settings.isShowCalendarCompleted}]">
    <div class="toolbar cal-toolbar">
      <!-- Left group: navigation and movement -->
      <span class="cal-nav-group">
        <button class="mini" @click="nav(-1)" :title="$t('statsE.CalendarView.prevPageBtn')" :aria-label="$t('statsE.CalendarView.prevPageBtn')">‹</button>
        <button class="cal-title-btn" @click.stop="toggleMonthPop" :aria-expanded="monthPop ? 'true' : 'false'"
                :title="$t('statsE.CalendarView.pickMonthBtn')" aria-haspopup="dialog">
          <h3 class="cal-title" style="display:inline">{{ rangeText() }}</h3>
          <app-icon name="chevron-down" :size="11"/>
        </button>
        <button class="mini" @click="nav(1)" :title="$t('statsE.CalendarView.nextPageBtn')" :aria-label="$t('statsE.CalendarView.nextPageBtn')">›</button>
        <!-- Year-month direct-jump panel anchored to the nav group itself (was a hardcoded left:251px from
             the page edge, which drifted right whenever sidebar width/page padding differed) -->
        <transition name="fade">
          <div v-if="monthPop" v-click-outside="() => monthPop = false" class="cal-month-pop" role="dialog" tabindex="-1" ref="monthPopEl" :aria-label="$t('statsE.CalendarView.pickMonthBtn')" @click.stop @keydown.esc.stop="monthPop = false">
            <div class="ds-cal-head">
              <button @click="popNav(-1)" :aria-label="$t('statsE.CalendarView.prevYearBtn')">‹</button>
              <b>{{ $t('statsJ.CalendarView.yearN', { y: popYear }) }}</b>
              <button @click="popNav(1)" :aria-label="$t('statsE.CalendarView.nextYearBtn')">›</button>
            </div>
            <div class="cal-month-grid">
              <button v-for="m in 12" :key="m" class="cal-month-cell"
                      :class="{sel: popYear === selYear && m === selMonth, today: popYear === thisYear && m === thisMonth}"
                      @click="pickMonth(m)">{{ $t('statsJ.CalendarView.monthN', { m }) }}</button>
            </div>
          </div>
        </transition>
      </span>
      <!-- Right group: perspective and display -->
      <span class="ml-auto"></span>
      <span class="cal-seg" role="group" :aria-label="$t('statsE.CalendarView.switchViewBtn')">
        <button :class="{on:view==='dayGridMonth'}" @click="setView('dayGridMonth')">{{ $t('statsE.CalendarView.monthViewLabel') }}</button>
        <button :class="{on:view==='dayGridWeek'}" @click="setView('dayGridWeek')">{{ $t('statsE.CalendarView.weekViewLabel') }}</button>
        <button :class="{on:view==='timeblock'}" @click="setView('timeblock')">{{ $t('statsE.CalendarView.timeBlocksViewLabel') }}</button>
      </span>
      <label class="chk"><input type="checkbox" :checked="settings.isShowCalendarCompleted" @change="$store.commit('settings/updateSettings',{isShowCalendarCompleted:$event.target.checked})">{{ $t('statsE.CalendarView.showCompletedToggle') }}</label>
      <!-- Blur schedule moved behind developer-mode gating (decided 2026-09-01: the toggle causes layout jumps; treat as experimental and hide by default) -->
      <label v-if="settings.developerMode" class="chk"><input type="checkbox" :checked="settings.isShowCalendarPrivacyMode" @change="$store.commit('settings/updateSettings',{isShowCalendarPrivacyMode:$event.target.checked})">{{ $t('statsE.CalendarView.blurScheduleToggle') }}</label>
      <!-- Back to today: icon button at the right edge, always fully visible.
           Two earlier treatments both failed user acceptance: v-if removal caused toolbar width jumps,
           ghost dimming (opacity .35) made the icon effectively invisible — users read it as "no button".
           Now always rendered active; clicking when already on today is a harmless no-op. -->
      <button class="cal-today-btn" @click="today()" :title="$t('statsE.CalendarView.backToTodayBtn')" :aria-label="$t('statsE.CalendarView.backToTodayBtn')"><app-icon name="locate" :size="14"/></button>
    </div>
    <div v-if="view!=='timeblock'" ref="fcEl" class="cal-fc" :class="{blur:settings.isShowCalendarPrivacyMode, dim:settings.isShowCalendarCompleted && settings.isCalendarDimUncompleted, 'show-done':settings.isShowCalendarCompleted}"></div>
    <div v-else-if="view==='timeblock'" class="cal-tb" :class="{blur:settings.isShowCalendarPrivacyMode}">
      <div class="cal-tb__pool">
        <span class="cal-tb__pool-label">{{ $t('statsE.CalendarView.unscheduledLabel') }}</span>
        <span v-for="t in tbPool" :key="t.taskId" class="cal-tb__chip" draggable="true"
              :title="t.taskContent + $t('statsE.CalendarView.dragToTimeGridTip')" @dragstart="tbDragStart(t, $event)">{{ t.taskContent || $t('statsJ.CalendarView.untitled') }}</span>
        <span v-if="!tbPool.length" class="cal-tb__pool-empty">{{ $t('statsE.CalendarView.allScheduledMsg') }}</span>
      </div>
      <div class="cal-tb__scroll">
        <div class="cal-tb__grid">
          <div class="cal-tb__corner"></div>
          <div v-for="d in tbDays" :key="d.ts" class="cal-tb__dayhead" :class="{today:d.isToday}">
            {{ d.label }}<i>{{ $t('statsJ.CalendarView.dayN', { n: d.dom }) }}</i>
          </div>
          <template v-for="h in tbHours" :key="h">
            <div class="cal-tb__hour" :style="{height: tbRowH+'px'}">{{ String(h).padStart(2,'0') }}:00</div>
            <div v-for="d in tbDays" :key="d.ts+'-'+h" class="cal-tb__cell"
                 :class="{today:d.isToday}" :data-day="d.ts" :data-hour="h"
                 @dragover.prevent @drop.prevent="tbDrop(d.ts, h, $event)"
                 @click="tbCreate(d.ts, h)">
              <div v-for="t in tbTasksOf(d.ts, h)" :key="t.taskId" class="cal-tb__task"
                   draggable="true" :title="t.taskContent + $t('statsE.CalendarView.dragToAdjustTimeTip')"
                   role="button" tabindex="0"
                   @dragstart="tbDragStart(t, $event)" @click.stop="openTaskEditById(t.taskId)"
                   @keydown.stop="onTbTaskKey(t, $event)"
                         @contextmenu="taskContextMenu(t, $event)">
                {{ (t.taskContent || $t('statsE.TodoItem.untitled')) }}
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>
    <div v-if="morePop" v-click-outside="() => morePop = null" class="cal-more-pop" :style="{left: morePop.left+'px', top: morePop.top+'px'}" role="dialog" tabindex="-1" ref="morePopEl" @keydown.esc="morePop = null" :aria-label="fmtDate(morePop.date)+$t('statsE.CalendarView.allEventsSuffix')">
      <div class="cal-more-pop__head"><b>{{ fmtDate(morePop.date) }}</b>
        <button type="button" class="cal-more-pop__x close-x close-x--sm" :title="$t('statsE.SettingsModal.closeBtn')" :aria-label="$t('statsE.SettingsModal.closeBtn')"
              @click="morePop=null" @keydown.enter.prevent="morePop=null"></button></div>
      <div class="cal-more-pop__body">
        <div v-for="e in morePop.events" :key="e.id" class="cal-more-pop__item"
             :style="{background: e.backgroundColor}" role="button" tabindex="0"
             @click="openEvent(e.id)" @keydown="onPopEventKey(e.id, $event)">{{ e.title || $t('statsE.TodoItem.untitled') }}</div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/**
 * Calendar overview —— built on the FullCalendar library (@fullcalendar/core+daygrid+interaction, v6 IIFE global)
 * Month/week view switching, events = category-colored task chips, today highlight, privacy blur, completion strikethrough, lunar/festival badges
 */
import {dayjs, safeSet, FMT } from '../utils/core.js'
import { taskContextMenu } from '../utils/taskMenu.js'
import { moveWithUndo } from '../utils/confirm.js'
import { crossDayMovePatch, crossDayRevertPatch } from '../utils/crossDayMove.js' // [R4] shared reminder re-anchoring invariant
import { ensureFullCalendar } from '../utils/lazy-script.js'
// Locale-aware format helpers + FullCalendar options builder (extracted verbatim — structure-size ratchet)
import { fmtMonth, fmtDate, fmtFull, wdLabel, buildCalendarOptions } from './calendarOptions.js'

import { weekGridStart } from '../utils/weekGrid.js'
import { today0, dayStart, dayShift } from '../utils/todayBounds.js'
// Perf (domain-5, 2026-09-23): O(1) time-block bucket lookups + task index + cursor-window
// event trimming. Pure helpers, equivalence-guarded by tests/unit/renderer/dw5-calendar-perf.test.mjs
import { buildTbBuckets, tbBucketGet, indexById, inCursorWindow, TB_HOURS } from '../utils/calendarBuckets.js'
// solarlunar → FullCalendar adapter lives in utils/lunarAdapter.js (structure-size ratchet)
import LUNAR from '../utils/lunarAdapter.js'
import { roleButtonActivate } from '../utils/roleButtonKey.js' // [D18-DOM3] Space+Enter button activation

export default {
  name: 'CalendarView',
  data () {
    return { cal: null, cursorTs: 0, lunarMap: {}, view: 'dayGridMonth', tbWeekStart: 0, tbDragTask: null, morePop: null, busyDays: null, monthPop: false, popYear: dayjs().year(), selMonthTs: 0, todayInView: true }
  },
  computed: {
    /* ===== Time block view ===== */
    // Fix (domain-3, 2026-09-23): the time-block week now follows settings.weekStartDay instead of
    // the dayjs default (Sunday — no dayjs locale is set in the renderer), matching DayDateStrip's grid.
    // [w28 P3 fix 2026-11-01] week anchor fallback derives from todayTimestamp (reactive) instead
    // of a bare Date.now(): the old expression had NO reactive dependency when tbWeekStart was 0,
    // so the time-block grid froze on the week of first render across a Sunday rollover.
    tbWeekAnchor () { return this.tbWeekStart || weekGridStart(this.today0Ts, this.settings.weekStartDay === 'sun') },
    tbDays () {
      const start = this.tbWeekAnchor
      const today = this.today0Ts
      return Array.from({ length: 7 }, (_, i) => {
        const ts = dayShift(start, i)
        return { ts, label: wdLabel(this.$t.bind(this), dayjs(ts).day()), dom: dayjs(ts).date(), isToday: ts === today }
      })
    },
    // [D15-A1] the rendered hour window is the shared contract (was a local 6-23 constant that
    // silently swallowed buckets for 00:00-05:59 schedules — see calendarBuckets.TB_HOURS)
    tbHours () { return TB_HOURS },
    tbRowH () { return 56 },
    // Perf-E1: one O(n) bucketing pass per todoList change replaces 126 full-table
    // filters per render (7×18 grid cells each .filter'ing the whole todoList).
    tbBuckets () { return buildTbBuckets(this.$store.state.todo.todoList, dayStart) },
    // Perf-E2: taskId → row index for every click/drop/edit entry point (was linear .find each time)
    taskById () { return indexById(this.$store.state.todo.todoList) },
    tbPool () {
      const start = this.tbWeekAnchor
      const end = dayShift(start, 7)
      return this.$store.state.todo.todoList.filter(t => {
        if (t.complete || t.delete || !t.dayStart || t.dayStart < start || t.dayStart >= end) return false
        return !t.todoTime || t.todoTime === t.dayStart
      })
    },
    settings () { return this.$store.state.settings },
    editVisible () { return this.$store.state.ui.rightSidebarTodoEdit.visible },
    editCollapsed () { return this.$store.state.ui.rightSidebarTodoEdit.collapsed },
    selYear () { return this.selMonthTs ? dayjs(this.selMonthTs).year() : -1 },
    selMonth () { return this.selMonthTs ? dayjs(this.selMonthTs).month() + 1 : -1 },
    // [w28 P3 fix 2026-11-01] the year/month panel's "today" highlight used to freeze on the wall
    // clock of first render (zero-dependency computed): crossing a month boundary while the page
    // stayed open kept highlighting the stale date. Anchor to the store's todayTimestamp (same
    // midnight-caliber the rest of the calendar uses via todayBounds).
    today0Ts () { return this.$store.state.todo.todayTimestamp || today0() },
    thisYear () { return dayjs(this.today0Ts).year() },
    thisMonth () { return dayjs(this.today0Ts).month() + 1 },
    fcEvents () {
      // Caution: this array must never read settings — any settings change goes through the watcher and triggers a full FullCalendar re-layout,
      // and the relayout causes layout drift (event widths flickering large/small). Hiding for "show completed" is now done via container CSS
      // (when .cal-fc lacks show-done, display:none the completed events); busyDays is filtered separately per settings in the watcher.
      // Perf-E2: pre-trim to the cursor month ±2 months (cursorTs is maintained by datesSet) so the
      // watcher's setOption('events') no longer hands FullCalendar the whole history to re-parse on
      // every todoList change. The visible grid only ever spans adjacent-month days, well inside the
      // window; a not-yet-set cursor (first render, before datesSet) falls back to TODAY so the very
      // first render is also trimmed — the month grid always opens on today, so the visible range is
      // still fully covered, but a dense multi-year corpus is no longer handed over in one chunk
      // (the 928ms first-paint long task: options build + full-corpus event parse in one task).
      return this.$store.state.todo.todoList
        .filter(t => !t.delete && t.dayStart && inCursorWindow(t.dayStart, this.cursorTs || today0()))
        .map(t => ({
          id: t.taskId,
          title: t.taskContent,
          start: t.dayStart,
          allDay: true,
          done: !!t.complete,
          // Project baseline does not gray out: keep the category color; completed items are distinguished by translucency + strikethrough (CSS .todo-done-strike)
          backgroundColor: this.catColor(t),
          borderColor: 'transparent',
          classNames: [
            'todo-cal-event',
            // Completed items are always struck through (consistent with the list page standard); strikethrough no longer has its own toggle
            t.complete ? 'todo-done-strike' : ''
            // Blurred schedule / dim-incomplete no longer attach event-level classes: all toggle-driven styles moved to container-level pure CSS (.cal-fc.blur / .cal-fc.dim).
            // Previously fcEvents read settings, so any settings change rebuilt events and triggered a full FullCalendar re-layout,
            // whose layout drift made event widths flicker (measured width/cell ratio 0.96↔3.78)
          ].filter(Boolean)
        }))
    }
  },
  methods: {
    taskContextMenu (t, e) { taskContextMenu(this, t, e) },
    wd (d) { return this.$t('statsJ.CalendarView.wd' + ((d + 6) % 7)) },
    /** 直接在该日创建「未命名」事件并打开编辑(格子角标 + / 键盘 Enter 共用) */
    /* [maint/d23 FIX-3b] shared double-submit guard across all three inline-create paths
       (createAt / tbCreate / the container keydown proxy, which now delegates to createAt):
       a double click / double Enter used to mint multiple empty tasks while markInlineCreate
       only ever stored ONE id — every orphan became a permanent "(untitled)" row. */
    createAt (ts) {
      if (this._createBusy) return Promise.resolve(null)
      this._createBusy = true
      // D6-F1: mark the panel task as inline-created so an empty close (Esc/outside click) cleans it up
      // [A9 fix] IPC failure must surface a toast instead of dying as a silent no-op
      // (same guard as the sibling tbCreate inline-create path)
      return this.$store.dispatch('todo/addTodo', { todoContent: '', todoDate: ts })
        .then(t => { this.$store.commit('ui/openEdit', t); this.$store.commit('ui/markInlineCreate', t && t.taskId) })
        .catch(e => { console.error('[calendar] createAt addTodo failed:', e); this.$message.error(this.$t('statsD.QuickAdd.createFailed')) })
        .finally(() => { this._createBusy = false })
    },
    catColor (t) {
      const c = this.$store.getters['category/byId'](t.categoryId)
      // Fallback must not use DEFAULT_CAT_COLOR (brand cyan; white contrast 3.36 fails): use the same-family deep teal as --brand-text, white contrast 5.9
      return c ? c.categoryColor : '#0a6f62'
    },
    async loadLunarMap (anchorTs) {
      try {
        // [w49 F1] the mounted snapshot froze: lazily merge the missing ranges so lunarMap always covers cursor ±2 months
        const month0 = dayjs(anchorTs || undefined).startOf('month'); const winStart = month0.subtract(2, 'month'); const winEnd = month0.add(2, 'month').endOf('month')
        const covered = d => this._lunarWinStart && this._lunarWinEnd && !d.isBefore(this._lunarWinStart) && !d.isAfter(this._lunarWinEnd)
        if (covered(winStart) && covered(winEnd)) return
        const mod: any = await LUNAR()
        const cal = mod.calendar || mod.default || mod
        const m = this.lunarMap || {} // merge into the existing map (incremental, never clobber)
        for (let d = winStart; !d.isAfter(winEnd); d = d.add(1, 'day')) {
          if (covered(d)) continue // previously covered range: keep the merged entry
          const r = cal.solar2lunar(d.year(), d.month() + 1, d.date())
          if (r) m[d.format(FMT.date)] = r.festival || r.lunarFestival || r.Term || (r.IDayCn === '初一' ? r.IMonthCn : r.IDayCn)
        }
        this.lunarMap = m
        this._lunarWinStart = winStart; this._lunarWinEnd = winEnd
        if (this.cal) this.cal.render()
      } catch (e) { /* lunar calendar is optional */ }
    },
    /** Container-level size observation: FC only listens to window resize and cannot sense container changes (sidebar/edit rail/time track).
     *  Triple protection against re-entrancy crashes (history: RO directly calling updateSize once crashed the more-popover with null offsetParent):
     *  2px width threshold to filter jitter + rAF frame coalescing + skip while the more-popover is open */
    attachSizeObserver () {
      const el = this.$refs.fcEl
      if (!el) return
      if (!this._ro) {
        this._lastW = 0
        this._ro = new ResizeObserver(entries => {
          const w = entries[0].contentRect.width
          if (Math.abs(w - this._lastW) < 2) return
          this._lastW = w
          if (document.querySelector('.fc-more-popover')) return
          requestAnimationFrame(() => this.cal && this.cal.updateSize())
        })
      }
      if (this._roTarget !== el) { this._ro.disconnect(); this._ro.observe(el); this._roTarget = el }
    },
    /** Delegate keydown/click listeners onto the CURRENT fcEl. View switching swaps in a new
     *  fcEl via v-if, so whenever renderCalendar runs the handlers must be re-bound to the fresh
     *  element — the listeners used to be attached once in mounted() and after a
     *  timeblock → month/week round trip they stayed on the discarded element, permanently
     *  killing keyboard task creation and the day-cell expand/+ buttons for the session. */
    bindFcElDelegates () {
      const el = this.$refs.fcEl
      if (!el) return
      if (this._onKey) {
        if (this._fcElBound) this._fcElBound.removeEventListener('keydown', this._onKey)
        el.addEventListener('keydown', this._onKey)
      }
      if (this._onExpandClick) {
        if (this._fcElBound) this._fcElBound.removeEventListener('click', this._onExpandClick, true)
        el.addEventListener('click', this._onExpandClick, true)
      }
      this._fcElBound = el
    },
    renderCalendar (initialDateTs) {
      const el = this.$refs.fcEl
      if (!el) return
      // FullCalendar lazy load (2026-09-02 startup optimization): inject the whole bundle only on first render of the calendar page
      if (!window.FullCalendar) {
        ensureFullCalendar().then(() => { if (!this._destroyed) this.renderCalendar(initialDateTs) }).catch(() => {})
        return
      }
      if (this.cal) { this.cal.destroy(); this.cal = null }
      // View switching swaps in a new fcEl via v-if, so the observer must be re-attached to the new element
      if (typeof ResizeObserver !== 'undefined') this.attachSizeObserver()
      this.bindFcElDelegates()
      const self = this
      // initialDate: keep the user's current month on fallback rebuilds during navigation, don't jump back to today
      // markRaw: FullCalendar instances must not enter Vue's reactive proxy — proxy wrapping breaks its internal render scheduling
      // Full option set (locale, drag/keyboard handlers, day-cell content, event source) lives in ./calendarOptions.js
      const calOptions = buildCalendarOptions(self, initialDateTs)
      this.cal = window.Vue.markRaw(new window.FullCalendar.Calendar(el, calOptions))
      this.cal.render()
    },
    markEmptyDays () {
      if (this.view !== 'dayGridWeek' || !this.busyDays) return
      this.$nextTick(() => {
        document.querySelectorAll('.cal-fc .fc-dayGridWeek-view .fc-daygrid-day').forEach(el => {
          const key = (el.getAttribute('data-date') || '').trim()
          el.classList.toggle('xs-day-empty', !!key && !this.busyDays.has(key))
        })
      })
    },
    setView (v) {
      const wasTb = this.view === 'timeblock'
      this.view = v
      // Collapse the month picker bubble when switching views (otherwise it still overlays the time block and can only be closed by clicking outside)
      this.monthPop = false
      // Time block is not a FullCalendar view: entering it must destroy the instance (v-if removes fcEl from the DOM,
      // the old instance is bound to a destroyed element, and after switching back to month view prev/next advance the internal date but the UI never updates);
      // leaving time block requires a full rebuild instead of changeView — the new fcEl is a brand-new element the old instance can't touch
      if (v === 'timeblock') {
        if (this.cal) { this.cal.destroy(); this.cal = null }
      } else if (wasTb || !this.cal) {
        const d = this.cal ? dayStart(this.cal.getDate()) : 0
        this.$nextTick(() => this.renderCalendar(d))
      } else {
        this.cal.changeView(v)
      }
      safeSet('mainCalendarView', v)
      // View goes into route query: preserve state across refresh
      const want = v === 'dayGridWeek' ? 'week' : undefined
      if (this.$route.query.view !== want) this.$router.replace({ query: want ? { view: want } : {} }).catch(() => {})
    },
    today () {
      if (this.view === 'timeblock') this.tbWeekStart = 0
      if (this.cal) this.cal.today()
      this.monthPop = false
    },
    /* ===== Time block view methods ===== */
    // O(1) lookup into the tbBuckets computed (the former whole-table .filter per cell is gone)
    tbTasksOf (dayTs, hour) {
      return tbBucketGet(this.tbBuckets, dayTs, hour)
    },
    tbDragStart (t, e) {
      this.tbDragTask = t
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', String(t.taskId))
    },
    async tbDrop (dayTs, hour, e) {
      // Cross-view delivery: prefer dataTransfer (drag-ins from list/matrix/card deck); fall back to component state for drags within this view
      let t = this.tbDragTask
      this.tbDragTask = null
      if (!t && e) {
        const id = e.dataTransfer.getData('text/plain')
        if (id) t = this.taskById.get(id)
      }
      if (!t) return
      // [W73 F1] "completed tasks are immovable" — same W54 F1 / W53 F1 contract as DayDeck.onDrop
      // and the list-row drag guard: the row can flip complete mid-drag, and a done row must not
      // be reschedulable by dropping it into a time-block cell.
      if (t.complete) return
      const ts = dayTs + hour * 3600000
      // [R4] reminder re-anchoring rides the shared crossDayMovePatch invariant (same root fix as
      // TodoItem drag / DayDeck drop / TodoBoxView batch-today): a reminder anchored to the old day
      // must move to the new day keeping its time-of-day — the old hand-rolled {dayStart, todoTime}
      // patch orphaned it on the expired day and the bell kept firing for a schedule that moved.
      // todoTime is then overridden to the exact drop cell (crossDayMovePatch only preserves
      // time-of-day; the time-block drop targets a concrete hour).
      const startOf = x => +dayjs(x).startOf('day')
      const patch = crossDayMovePatch(t, dayTs, startOf)
      patch.todoTime = ts
      const revert = crossDayRevertPatch(t, patch)
      moveWithUndo(this, {
        label: this.$t('statsJ.CalendarView.movedTo', { d: fmtDate(dayjs(ts)) + ' ' + dayjs(ts).format('HH:mm') }),
        apply: () => this.$store.dispatch('todo/updateTodoFields', { taskId: t.taskId, patch }),
        revert: () => this.$store.dispatch('todo/updateTodoFields', { taskId: t.taskId, patch: revert })
      })
    },
    tbCreate (dayTs, hour) {
      // [maint/d23 FIX-3b] same shared double-submit guard as createAt (see its comment)
      if (this._createBusy) return
      this._createBusy = true
      const ts = dayTs + hour * 3600000
      // D6-F1: same inline-create marking as createAt
      this.$store.dispatch('todo/addTodo', { todoContent: '', todoDate: dayTs, todoTime: ts })
        .then(t => { this.$store.commit('ui/openEdit', t); this.$store.commit('ui/markInlineCreate', t && t.taskId) })
      // [A9 fix] IPC failure must surface a toast instead of dying as an unhandled rejection
      // (same guard as the QuickAdd inline-create path)
        .catch(e => { console.error('[calendar] tbCreate addTodo failed:', e); this.$message.error(this.$t('statsD.QuickAdd.createFailed')) })
        .finally(() => { this._createBusy = false })
    },
    nav (dir) {
      if (this.view === 'timeblock') {
        this.tbWeekStart = dayShift(this.tbWeekStart || weekGridStart(Date.now(), this.settings.weekStartDay === 'sun'), dir * 7)
        return
      }
      if (!this.cal) return
      const firstBefore = (document.querySelector('.fc-daygrid-day') || { getAttribute: () => null }).getAttribute('data-date')
      dir === 1 ? this.cal.next() : this.cal.prev()
      // Fallback: in some environments FullCalendar's incremental render doesn't land in the DOM (internal date advances, grid unchanged),
      // after 600ms verify the first visible grid cell; if unchanged, fully rebuild at the current date (initialDate keeps the user's position)
      this.$nextTick(() => {
        setTimeout(() => {
          if (!this.cal) return
          const firstAfter = (document.querySelector('.fc-daygrid-day') || { getAttribute: () => null }).getAttribute('data-date')
          if (firstAfter && firstBefore && firstAfter === firstBefore) {
            this.renderCalendar(dayStart(this.cal.getDate()))
          }
        }, 600)
      })
    },
    /* Year-month direct-jump panel */
    toggleMonthPop () {
      if (this.monthPop) { this.monthPop = false; return }
      const d = dayjs(this.cal ? this.cal.getDate() : Date.now())
      this.popYear = d.year()
      this.monthPop = true
      // [fix 2026-10-09] the pop is a role=dialog: move focus into it on open (same as morePop),
      // so Esc — bound on the container itself — is reachable from the keyboard
      this.$nextTick(() => { const el = this.$refs.monthPopEl; if (el && el.focus) el.focus() })
    },
    // [maint/d23 FIX-3b] clamp to currentYear±20 (mirrors HabitView's CAL_MIN_OFFSET precedent):
    // the unbounded popYear could reach year 1, where the month grid blanks out
    popNav (dir) {
      const min = this.thisYear - 20
      const max = this.thisYear + 20
      this.popYear = Math.min(Math.max(this.popYear + dir, min), max)
    },
    pickMonth (m) {
      this.monthPop = false
      // Time block is not a FullCalendar view (setView destroys the instance): without this branch
      // this.cal is null here and the jump died silently. Align the week grid to the first grid
      // cell of the target month's first week (same calibers as today()/nav() in timeblock).
      if (this.view === 'timeblock') {
        const weekFromSun = this.settings.weekStartDay === 'sun'
        const firstOfMonth = dayjs(`${this.popYear}-${String(m).padStart(2, '0')}-01`)
        this.tbWeekStart = weekGridStart(+firstOfMonth, weekFromSun)
        return
      }
      if (this.cal) this.cal.gotoDate(`${this.popYear}-${String(m).padStart(2, '0')}-01`)
    },
    rangeText () {
      if (!this.cursorTs) return ''
      const d = dayjs(this.cursorTs)
      if (this.view === 'dayGridWeek') return fmtFull(d) + ' · ' + wdLabel(this.$t.bind(this), d.day())
      // Month view: show only year-month — the button's job is "pick year-month"; today info is carried by the highlighted grid cell and the "today" button,
      // concatenating it into the title would crowd the width and mismatch the button semantics (removed, finalized by user on 2026-08-30)
      return fmtMonth(d)
    },
    fmtDate (ts) {
      const d = dayjs(ts)
      return this.$t('statsJ.CalendarView.dateWithWeek', { d: fmtDate(d), w: wdLabel(this.$t.bind(this), d.day()) })
    },
    /* [D18-DOM3] ARIA button pattern on the time-grid task rows (was click-only): Space/Enter open
       the same editor as the click; stopped so the host cell's click-to-create never double-fires */
    onTbTaskKey (t, e) {
      roleButtonActivate(function () { this.openTaskEditById(t.taskId) }, { stop: true }).call(this, e)
    },
    /* [D18-DOM3] "+N more" popup event rows: Space joins Enter as activation */
    onPopEventKey (id, e) {
      roleButtonActivate(function () { this.openEvent(id) }).call(this, e)
    },
    openTaskEditById (taskId) {
      const raw = this.taskById.get(taskId)
      this.morePop = null
      if (raw) this.$store.commit('ui/openEdit', raw)
    },
    openEvent (id) {
      const raw = this.taskById.get(id)
      this.morePop = null
      if (raw) this.$store.commit('ui/openEdit', raw)
    },
    /** 日浮层:列出某天全部事件(含已完成/被折叠的),anchor=锚定日格;事件源实时取,防补录/勾选后过期 */
    openDayPeek (ts, dayEl) {
      const host = this.$refs.fcEl
      if (!host) return
      const hr = host.getBoundingClientRect()
      const pageRect = (this.$el && this.$el.getBoundingClientRect) ? this.$el.getBoundingClientRect() : hr // [w49 F1] single base = .cal-page root: it also holds the toolbar above fcEl
      const dr = (dayEl && dayEl.getBoundingClientRect) ? dayEl.getBoundingClientRect() : null
      const anchorX = dr ? dr.left + dr.width / 2 : pageRect.left + pageRect.width / 2
      const anchorY = dr ? dr.top + 20 : pageRect.top + 40
      this.morePop = {
        date: ts,
        // [w34 F1.2] normalized day matching (DayDateStrip [w18] caliber): drifted/ISO-string starts never matched `ts` under strict ===
        events: this.fcEvents.filter(ev => dayStart(ev.start) === dayStart(ts)),
        left: Math.min(Math.max(8, anchorX - pageRect.left - 110), Math.max(8, pageRect.width - 228)),
        top: Math.min(Math.max(8, anchorY - pageRect.top), Math.max(8, pageRect.height - 120))
      }
      // [D18-DOM3] the popup is a role=dialog: move keyboard focus into it on open (Esc is bound on
      // the container itself, so focus must land there for the close key to be reachable)
      this.$nextTick(() => { const el = this.$refs.morePopEl; if (el && el.focus) el.focus() })
    }
  },
  mounted () {
    // Date-cell keyboard proxy: cells are redrawn dynamically by FullCalendar, so Enter/Space is delegated on the container
    this._onKey = (e) => {
      if (e.key === 'Escape') { this.morePop = null; return }
      if (e.key !== 'Enter' && e.key !== ' ') return
      const cell = e.target.closest && e.target.closest('.fc-daygrid-day')
      if (!cell || !cell.dataset.date) return
      e.preventDefault()
      // [maint/d23 FIX-3b] delegate to createAt: identical payload, and it inherits the shared
      // double-submit guard (double Enter used to mint duplicate orphan "(untitled)" tasks)
      this.createAt(+dayjs(cell.dataset.date))
    }
    // 格子右上角展开钮:FC 动态重绘格子,事件委托到容器;挡住冒泡防触发 dateClick 建任务
    this._onExpandClick = (e) => {
      const create = e.target.closest && e.target.closest('.day-create-btn')
      if (create && create.dataset.createDate) {
        e.stopPropagation()
        e.preventDefault()
        this.createAt(dayStart(create.dataset.createDate))
        return
      }
      const btn = e.target.closest && e.target.closest('.day-expand-btn')
      if (!btn || !btn.dataset.expandDate) return
      e.stopPropagation()
      e.preventDefault()
      this.openDayPeek(dayStart(btn.dataset.expandDate), btn.closest('.fc-daygrid-day'))
    }
    // Both handlers defined — bind once via the shared rebinding helper (a second bindFcElDelegates
    // in renderCalendar() right below is idempotent and covers the initial timeblock-view swap)
    this.bindFcElDelegates()
    // Initial view: route query takes priority (deep link/refresh), then the localStorage memory (time block view is restored too; it used to be ignored and fall back to month view)
    const qView = this.$route.query.view
    if (qView === 'week') this.view = 'dayGridWeek'
    else {
      const saved = localStorage.getItem('mainCalendarView')
      if (saved === 'dayGridWeek' || saved === 'timeblock' || saved === 'dayGridMonth') this.view = saved
    }
    this.loadLunarMap()
    // External changes also go through the fcEvents watcher via setOption; no duplicated full replacement here (the same change used to trigger a double re-render)
    this._onChanged = () => {}
    this._offChanged = window.todoAPI.onTodosChanged(this._onChanged)
    this.renderCalendar()
    this.$watch('editVisible', () => { this.$nextTick(() => { this.cal && this.cal.updateSize() }) })
    this.$watch('editCollapsed', () => { this.$nextTick(() => { this.cal && this.cal.updateSize() }) })
    // 显示已完成切换必须整表重建:FC 原地重算(hidden 芯片参与旧高度快照)会把行高撑到 1200px+(2026-09-04 实测);
    // 全新渲染两种状态都正常,故走 renderCalendar 并保持当前月份不跳
    this.$watch(() => this.settings.isShowCalendarCompleted, () => {
      this.$nextTick(() => this.renderCalendar(+this.cursorTs))
    })
  },
  watch: {
    // [w46 F1 P3] grid language froze at build time: buildCalendarOptions evaluates getLocale()
    // once, so a SettingsModal language switch left the FullCalendar headers/weekday cells in
    // the OLD language until the view was left and re-entered. Rebuild the instance in place,
    // keeping the user's current month (cursorTs is maintained by datesSet). The timeblock view
    // needs no rebuild — its weekday labels run through reactive $t (tbDays computed).
    '$i18n.locale' () {
      if (this.view === 'timeblock' || !this.cal) return
      this.$nextTick(() => this.renderCalendar(+this.cursorTs || undefined))
    },
    // [w49 F1] lazy lunar window: re-anchor on navigation so badges never fall out of the mounted snapshot
    cursorTs (v) { this.loadLunarMap(+v || undefined) },
    fcEvents: {
      deep: false,
      handler (v) {
        // busyDays cannot rely only on the events source callback: after the watcher replaces statically via setOption, the source callback no longer fires
        const showDone = this.settings.isShowCalendarCompleted
        this.busyDays = new Set(v.filter(ev => showDone || !ev.done).map(ev => dayjs(ev.start).format(FMT.date)))
        if (this.cal) this.cal.setOption('events', v)
        this.$nextTick(() => this.markEmptyDays())
      }
    }
  },
  beforeUnmount () {
    this._destroyed = true
    if (this._offChanged) this._offChanged()
    if (this._ro) { this._ro.disconnect(); this._ro = null }
    // Listeners may live on an older (swapped-out) fcEl if a view switch raced unmount — remove
    // from the element bindFcElDelegates actually recorded, falling back to the current ref
    const bound = this._fcElBound || this.$refs.fcEl
    if (bound && this._onKey) bound.removeEventListener('keydown', this._onKey)
    if (bound && this._onExpandClick) bound.removeEventListener('click', this._onExpandClick, true)
    this._fcElBound = null
    if (this._onDragMove) document.removeEventListener('mousemove', this._onDragMove)
    clearTimeout(this._edgeTimer)
    if (this.cal) { this.cal.destroy(); this.cal = null }
  },

}
</script>
<style>
/* —— FullCalendar 关键皮肤参数（提取自 chunk-vendors 的 .fc 基础规则），套自绘网格 —— */
.cal-fc{--fc-page-bg-color:#fff;--fc-border-color:#ddd;--fc-today-bg-color:rgba(255,220,40,.15);--fc-event-bg-color:#3788d8;--fc-event-text-color:#fff;display:flex;flex-direction:column;height:100%;font-size:1em;background:var(--fc-page-bg-color)}
.cal-fc *,
.cal-fc :after,
.cal-fc :before{box-sizing:border-box}
/* ============ FullCalendar 轮子皮肤（对齐设计稿 .fc 参数） ============ */
.cal-fc.fc { font-family: inherit; }
.cal-fc.fc .fc-toolbar.fc-header-toolbar { display: none; }
.cal-fc.fc .fc-col-header-cell-cushion { color: var(--brand-dark); font-size: var(--fs-md); font-weight: 600; padding: 6px 0; text-decoration: none; }
.cal-fc.fc .fc-daygrid-day { background: var(--panel, #fff); }
.cal-fc.fc .fc-day-today { background: rgba(255, 220, 40, .15); }
.cal-fc.fc .fc-daygrid-day-number { color: var(--text-1); font-size: var(--fs-sm); padding: 4px 6px; text-decoration: none; }
.cal-fc.fc .fc-day-today .fc-daygrid-day-number { color: var(--brand); font-weight: 700; }
.cal-fc.fc .fc-daygrid-day-frame { min-height: 88px; }
.cal-fc.fc .fc-h-event { background: var(--brand); border: none; border-radius: var(--radius-sm); }
.cal-fc.fc .fc-h-event .fc-event-main { color: #fff; font-size: var(--fs-xs); padding: 1px 4px; }
.cal-fc.fc .fc-event.todo-cal-event { cursor: pointer; }
.cal-fc.fc .fc-daygrid-event { margin: 1px 2px; }
/* 芯片单行截断:长标题不撑宽;溢出事件在格子内滚动直读(用户定稿,弃折叠+弹窗) */
.cal-fc.fc .fc-daygrid-event .fc-event-title,
.cal-fc.fc .fc-daygrid-event .fc-event-title-container { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cal-fc.fc .fc-daygrid-day-events { overflow-y: auto; overflow-x: hidden; max-height: 140px; scrollbar-width: thin; scrollbar-color: var(--line, #d8dde2) transparent; overscroll-behavior: contain; }
.cal-fc.fc .fc-daygrid-day-events::-webkit-scrollbar { width: 6px; }
.cal-fc.fc .fc-daygrid-day-events::-webkit-scrollbar-thumb { background: var(--line, #d8dde2); border-radius: 3px; }
.cal-fc.fc .fc-daygrid-day-events::-webkit-scrollbar-track { background: transparent; }
/* FC 原生 more-popover 禁用(moreLinkClick 返回 false 拦不住):一律走自绘 cal-more-pop */
.cal-fc.fc .fc-more-popover { display: none !important; }
/* "+N 更多"折叠入口:弱化成文字链,悬浮可读 */
.cal-fc.fc .fc-daygrid-more-link,
.cal-fc.fc .fc-more-link { color: var(--text-2); font-size: var(--fs-xs); font-weight: 500; padding: 0 4px; }
.cal-fc.fc .fc-daygrid-more-link:hover { color: var(--brand-text, #0a6f62); background: var(--gray-bg, #f5f7f7); border-radius: var(--radius-sm); }
.cal-fc.fc .fc-daygrid-day-number .todo-daycell b { font-weight: 500; }
/* 显示已完成=容器开关:不挂 show-done 时已完成事件直接 display:none(数据常驻,防 FC 重排抖动) */
.cal-fc.fc:not(.show-done) .fc-event.todo-done-strike { display: none; }
/* 未完成淡化改容器级:settings 开关不再重建 events(防 FC 重排抖动,同 blur) */
.cal-fc.fc.dim .fc-event:not(.todo-done-strike) { filter: grayscale(1); opacity: .45; }
/* 模糊日程:容器级滤镜(开关不再触发 FC 重排,见 CalendarView events classNames 注释) */
.cal-fc.blur .fc-event, .cal-tb.blur .fc-event, .cal-tb.blur .tl-seg { filter: blur(3px); }
/* 事件标题超长时省略号截断，不溢出格子；单格放不下由 dayMaxEvents 折叠进 +N more */
.cal-fc.fc .fc-event-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cal-fc.fc .fc-daygrid-event { max-width: 100%; }
.cal-fc.fc .fc-daygrid-event-harness { pointer-events: auto; }
/* "+N more" 弹层：贴应用风格（圆角+阴影），关闭按钮可点 */
.cal-fc.fc .fc-more-popover { border: none; border-radius: var(--radius-lg); box-shadow: var(--shadow-pop); overflow: hidden; }
.cal-fc.fc .fc-more-popover .fc-popover-header { background: var(--gray-bg, #f5f7f7); padding: var(--space-2) 10px; font-size: var(--fs-sm); color: var(--text-2); }
.cal-fc.fc .fc-more-popover .fc-popover-close { cursor: pointer; opacity: .6; font-size: var(--fs-md); }
.cal-fc.fc .fc-more-popover .fc-popover-close:hover { opacity: 1; }
.cal-fc.fc .fc-more-popover .fc-popover-body { padding: var(--space-2) 10px; min-width: 160px; }
.cal-fc.fc .fc-more-popover .fc-daygrid-event { margin: 3px 0; }
/* 自绘 "+N more" 弹层（替代 FC 内置弹层，根除 offsetParent 崩溃） */
.cal-fc { position: relative; }
.cal-more-pop {
  position: absolute; z-index: var(--z-pop-top); width: 220px;
  background: var(--panel, #fff); border-radius: var(--radius-lg); box-shadow: var(--shadow-pop);
  overflow: hidden;
}
.cal-more-pop__head {
  display: flex; align-items: center; justify-content: space-between;
  background: var(--gray-bg, #f5f7f7); padding: var(--space-2) 10px; font-size: var(--fs-sm); color: var(--text-2);
}
.cal-more-pop__x { cursor: pointer; color: var(--text-3); font-size: var(--fs-sm); }
.cal-more-pop__x:hover { color: var(--text-1); }
.cal-more-pop__body { padding: 6px 8px; max-height: 200px; overflow-y: auto; }
.cal-more-pop__item {
  border-radius: var(--radius-sm); color: #fff; font-size: var(--fs-xs); padding: 3px 7px;
  margin: 3px 0; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.cal-more-pop__item:hover { filter: brightness(.92); }
/* 工具栏单行化：窄容器不再把开关挤到第二行(会被误读为弹层)，间距压缩保证 ~490px 下单行 */
.cal-toolbar { flex-wrap: nowrap; gap: 6px; white-space: nowrap; }
.cal-toolbar .chk { white-space: nowrap; }
/* 跨月淡显(a11y):FC 自身的 other-month 灰 #c2c2c2/#d3d5d7 对比度 1.5 不达标,压到 text-3
   须连 FC 挂色的宿主 A.fc-daygrid-day-number 一起压(axe 对比度按该宿主编造,只改内层不认账) */
.cal-fc.fc .fc-day-other .fc-daygrid-day-number,
.cal-fc.fc .fc-day-other .todo-daycell b,
.cal-fc.fc .fc-day-other .todo-week,
.cal-fc.fc .fc-day-other .todo-lunar { color: var(--text-3, #6d7278); }
/* FC 自身把 other-month 的日期头压到 opacity .3(渲染合成后≈#d3d5d7,1.47:1)——颜色调多深都会被
   这层透明度糊掉,必须摘掉透明度、淡显只交给上面的灰阶颜色承担 */
.cal-fc.fc .fc-day-other .fc-daygrid-day-top { opacity: 1; }
/* 今天格奶油底(#fffadf)上的品牌数字改用可读变体 */
.cal-fc.fc .fc-day-today .todo-daycell b { color: var(--brand-text, #0a6f62); }
/* 静态数字禁颜色过渡:否则 axe 采样会撞上 .3s 过渡中间帧(测得假低对比) */
.cal-fc.fc .todo-daycell b,
.cal-fc.fc .todo-daycell .todo-week,
.cal-fc.fc .todo-daycell .todo-lunar { transition: none; }
/* FullCalendar */
html[data-theme="dark"] .cal-fc {
  --fc-page-bg-color: var(--panel);
  --fc-border-color: var(--line);
}
/* 今日格高亮暗色覆盖：亮色的黄底 (0,3,0 前景权重) 在暗色面板上过亮且与暗色 token 冲突，
   用 theme-dark 的 today token（同 theme-dark.css .fc-day-today 值）覆盖；亮色保持不变 */
html[data-theme="dark"] .cal-fc.fc .fc-day-today { background: rgba(147, 160, 245, .10); }

.day-create-btn, .day-expand-btn {
  width: 20px; height: 20px;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: var(--radius-sm); cursor: pointer;
  background: transparent; color: var(--text-3);
}
.day-create-btn:hover, .day-expand-btn:hover { background: var(--gray-bg, #f5f7f7); color: var(--brand-text, #0a6f62); }
.day-create-btn svg, .day-expand-btn svg { display: block; }
.cal-title-btn {
  display: inline-flex; align-items: center; gap: var(--space-1); padding: 4px 10px;
  border: 0; background: none; cursor: pointer; border-radius: var(--radius-md); transition: all var(--dur-fast);
}
.cal-title-btn:hover, .cal-title-btn[aria-expanded="true"] { background: var(--gray-bg); }
.cal-title-btn:hover .cal-title, .cal-title-btn[aria-expanded="true"] .cal-title { color: var(--brand); }
.cal-title-btn { padding: 4px 8px; }
/* 日历格子展开钮(深色) */
html[data-theme="dark"] .day-expand-btn { color: var(--text-3, #8a919c); }
html[data-theme="dark"] .day-expand-btn:hover { background: var(--gray-bg, #22262e); color: var(--brand-text, var(--brand-bright, #35c2ae)); }
/* 实现页容器（本应用布局壳）：占满内容区，顶栏为 page__top 等价物 */
.cal-page{position:relative;padding:0;height:100%;display:flex;flex-direction:column}
.fc-col-header-cell{border-right:1px solid var(--fc-border-color);text-align:center;background:var(--fc-page-bg-color)}
.fc-col-header-cell:last-child{border-right:none}
.fc-col-header-cell-cushion{display:inline-block;padding:2px 4px;text-decoration:none}
.fc-daygrid-body{flex:1;display:flex;flex-direction:column;min-height:0}
.fc-daygrid-day{position:relative;border-right:1px solid var(--fc-border-color);cursor:pointer}
.fc-daygrid-day:last-child{border-right:none}
.fc-day-today{background-color:rgba(255,220,40,.15);background-color:var(--fc-today-bg-color,rgba(255,220,40,.15))}
.fc-highlight{background:none;border:1px solid #2cacab}
.fc-daygrid-day-frame{position:relative;min-height:100%;display:flex;flex-direction:column}
.fc-daygrid-day-top{display:flex;flex-direction:row-reverse}
.fc-daygrid-day-events{flex:1;margin-top:2px;padding:0 3px 2px;overflow:hidden}
.fc-daygrid-event-harness{position:relative;margin-top:1px}
.fc-event-title-container{line-height:1;cursor:pointer}
.fc-h-event .fc-event-title,
.fc .fc-daygrid-day-bottom{font-size: var(--fs-2xs)}
/* —— 日程事件 chip（vendors .fc-h-event/.fc-event-main/.fc-daygrid-event 参数）—— */
.fc-event{cursor:pointer;text-decoration:none}
.fc-daygrid-event{position:relative;white-space:nowrap;border-radius: var(--radius-xs);font-size:.85em;z-index: var(--z-float-base);margin-top:1px}
.fc-h-event{display:block;border:1px solid var(--ev-color,var(--fc-event-bg-color));background-color:var(--ev-color,var(--fc-event-bg-color))}
.fc-event-main{position:relative;z-index:2;color:var(--ev-text,#fff);height:100%;padding:1px 1px 0}
.fc-event-title{margin:.5em;padding:1px;display:inline-block;vertical-align:top;max-width:100%;overflow:hidden;font-style:normal;flex-grow:1;flex-shrink:1;min-width:0}
.fc-day-outside .fc-daygrid-day-number{opacity:.3}
.fc-daygrid-day-bottom{color:var(--text-1);font-size: var(--fs-2xs);margin:2px 3px 0;cursor:pointer}
.fc-daygrid-day-bottom:hover{color:var(--brand)}
/* 格子右上角操作组(新建+/展开):锚定日期头行(视觉=格子右上角)。禁止给 .fc-daygrid-day 加 position:relative——
   FC 用绝对定位 harness 排芯片,改它的包含块会在重渲染时把行高撑爆(2026-09-04 实测 1242px) */
.fc-daygrid-day-top { position: relative; }
.fc-daygrid-day:hover .day-cell-actions, .day-cell-actions:focus-within { opacity: 1; }
/* 未勾选"显示已完成"：已完成淡化+删除线；勾选后（.cal-show-done）已完成恢复彩色，未完成降灰 */
.todo-done-strike { opacity: .45; }
.cal-page.cal-show-done .todo-done-strike { opacity: 1; }
/* ============ 工具栏重排：左组(定位/移动) | 右组(视角/展示) ============ */
.cal-nav-group { display: inline-flex; align-items: center; position: relative; }
.cal-nav-group .mini { border-radius: 0; }
.cal-nav-group .mini:first-child { border-radius: 6px 0 0 6px; }
.cal-nav-group .mini:last-child { border-radius: 0 6px 6px 0; }
.cal-today-btn { border: 1px solid var(--line); }
.cal-today-btn:hover { border-color: var(--brand); color: var(--brand); }
/* 月/周分段控件 */
.cal-seg { display: inline-flex; margin-right: 10px; border: 1px solid var(--line); border-radius: var(--radius-md); overflow: hidden; }
.cal-seg button {
  border: 0; background: none; padding: 4px 14px; font-size: var(--fs-sm); color: var(--text-2); cursor: pointer;
}
.cal-seg button + button { border-left: 1px solid var(--line); }
.cal-seg button.on { background: var(--brand); color: #fff; font-weight: 600; }
.cal-seg button:not(.on):hover { background: var(--gray-bg); color: var(--text-1); }
/* 年月直达面板 */
/* 锚定在导航组自身下方(原先 left:251px 写死自页面左缘,侧边栏宽度/页边距变化即右漂) */
.cal-month-pop {
  position: absolute; top: calc(100% + 4px); left: 0; z-index: var(--z-pop); width: 236px;
  background: var(--panel, #fff); border-radius: var(--radius-lg); box-shadow: var(--shadow-pop); overflow: hidden;
}
.cal-month-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 2px; padding: 8px; }
.cal-month-cell {
  border: 0; background: none; border-radius: var(--radius-md); padding: 8px 0; font-size: var(--fs-sm);
  color: var(--text-1); cursor: pointer;
}
.cal-month-cell:hover { background: var(--gray-bg); }
.cal-month-cell.sel { background: var(--brand); color: #fff; font-weight: 600; }
.cal-month-cell.today { color: var(--brand); font-weight: 600; }
.cal-month-cell.sel.today { color: #fff; }
.cal-seg button { padding: 4px 10px; }
/* —— 设计稿对 .fc 的覆盖规则（chunk-common 沿用，剥 [data-v]）—— */
.fc-scroller::-webkit-scrollbar{width:6px}
.fc .fc-highlight{background:none;border:1px solid #2cacab}
.fc .fc-daygrid-day-number{display:flex;flex-direction:row-reverse;justify-content:flex-end;width:100%;padding:2px 2px 1px;font-size: var(--fs-md);line-height:1;text-decoration:none}
.fc .fc-daygrid-day-number .lunar{margin-left:5px;color:var(--text-3, #9b9b9b);font-size:inherit}
.fc .fc-daygrid-day-number .holiday{color:#fff;background:var(--brand)}
.fc .fc-daygrid-day-number .work{color:#016d6e;background:#c7e4e4}
/* 调休班徽标暗色:半透明品牌色(同09-18 #f5fafb 修法) */ html[data-theme="dark"] .fc .fc-daygrid-day-number .work{color:var(--brand-bright, #35c2ae);background:rgba(15, 157, 143, .18)}
.fc .fc-col-header-cell-cushion{color:var(--brand-dark);font-weight:400;font-size: var(--fs-base);padding:8px}
.fc .fc-daygrid-more-link{display:block}
.fc .fc-popover{position:fixed!important;z-index:var(--z-fc-popover)!important}
.fc .fc-popover-title{font-size: var(--fs-base)}
.fc .fc-more-popover .fc-popover-body{padding:5px}
.fc .fc-scrollgrid-section-sticky>*{z-index:1}
.fc .fc-col-header-cell-cushion{font-size: var(--fs-md)}
.day-cell-actions {
  position: absolute; top: 0; right: 0; z-index: var(--z-row);
  display: flex; align-items: center; gap: 1px; opacity: 0; transition: opacity var(--dur-fast) ease;
}
.todo-week { display: block; font-size: var(--fs-2xs); color: var(--text-3); line-height: 1.2; }
.todo-lunar { font-size: var(--fs-2xs); color: var(--text-3); margin-left: 3px; }
.todo-lunar.todo-festival { color: #f56c6c; }
.todo-done-strike .fc-event-title { text-decoration: line-through; }
/* 日历单击选中待建态：虚线品牌色描边 */
/* 顶部开关胶囊化：替代裸 checkbox */
.chk { padding: 4px 10px; border-radius: 13px; background: var(--gray-bg, #f2f2f2); cursor: pointer; transition: all var(--dur-fast); }
.chk:hover { color: var(--brand, #0c8172); }
.chk input[type="checkbox"] { accent-color: var(--brand, #0c8172); width: 13px; height: 13px; margin: 0; cursor: pointer; }
.hr { height: 1px; background-color: var(--line); margin: var(--space-2) 0; border: none; }
</style>
