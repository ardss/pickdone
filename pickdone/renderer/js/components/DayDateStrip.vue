<template>

  <div class="day-strip">
    <button class="ds-arrow ds-arrow--prev" :title="$t('statsD.DayDateStrip.prevDay')" :aria-label="$t('statsD.DayDateStrip.prevDay')" @click="shift(-1)">‹</button>
    <span class="ds-days">
    <template v-for="d in days" :key="d.ts">
      <i v-if="d.newMonth" class="ds-mseam" aria-hidden="true"></i>
      <button class="ds-day" :class="{sel:d.isSel, today:d.isToday, dim:d.dim}" :aria-current="d.isSel ? 'date' : null" @click="pickDay(d.ts)">
        <span class="ds-num">{{ d.n }}<i v-if="d.isToday" class="ds-today-dot"></i></span>
        <span class="ds-wd">{{ d.wd }}</span>
        <!-- Statutory-holiday micro marker (off/work): weekday-sized glyph, whitened on the
             selected state (styles at the bottom of this file) -->
        <i v-if="d.hol" class="ds-hol" :class="'ds-hol--' + d.hol.kind" :title="d.hol.tip" aria-hidden="true">{{ d.hol.text }}</i>
      </button>
    </template>
    </span>
    <button class="ds-arrow ds-arrow--next" :title="$t('statsD.DayDateStrip.nextDay')" :aria-label="$t('statsD.DayDateStrip.nextDay')" @click="shift(1)">›</button>

    <!-- Date label: click to open the calendar (replaces the standalone 📅 button); "back to today" only appears when not today -->
    <span class="ds-label" :class="{on:showCal}" role="button" tabindex="0" :title="$t('statsD.DayDateStrip.selectDate')"
          aria-haspopup="dialog" :aria-expanded="showCal ? 'true' : 'false'"
          @click.stop="showCal=!showCal" @keydown="onLabelKey"
          @mouseenter="calEnter" @mouseleave="calLeave">
      <app-icon name="calendar" :size="13"/>{{label}}
    </span>
    <!-- Back to today: a text button beside the date, and only on days that are not today (owner
         report 2026-12-05: a lone tinted icon floating between the week and the view switch read
         as a stray control). On today there is nothing to go back to, so nothing is shown. -->
    <button v-if="!isToday" class="ds-today-btn" :title="$t('statsD.DayDateStrip.backTodayTitle')"
            @click="backToday">{{ $t('statsD.DayDateStrip.today') }}</button>

    <!-- Right-side extension slot: in-page tools like the view switch mount here (Option A, user-finalized) -->
    <slot name="append"></slot>

    <!-- Calendar popover -->
    <transition name="fade">
      <div v-if="showCal" v-click-outside="() => showCal = false" class="ds-cal-pop" @click.stop
           @keydown.esc.prevent.stop="showCal = false"
           @focusout="calFocusOut"
           @mouseenter="calEnter" @mouseleave="calLeave">
        <div class="ds-cal-head">
          <button @click="calNav(-12)" :title="$t('statsD.DayDateStrip.prevYear')" :aria-label="$t('statsD.DayDateStrip.prevYear')">«</button>
          <button @click="calNav(-1)" :title="$t('statsD.DayDateStrip.prevMonth')" :aria-label="$t('statsD.DayDateStrip.prevMonth')">‹</button>
          <b>{{ $t('statsD.DayDateStrip.calTitle', { y: calMonth.split('-')[0], m: Number(calMonth.split('-')[1]) }) }}</b>
          <button @click="calNav(1)" :title="$t('statsD.DayDateStrip.nextMonth')" :aria-label="$t('statsD.DayDateStrip.nextMonth')">›</button>
          <button @click="calNav(12)" :title="$t('statsD.DayDateStrip.nextYear')" :aria-label="$t('statsD.DayDateStrip.nextYear')">»</button>
        </div>
        <div class="ds-cal-grid">
          <i v-for="h in calWeekHeaders" :key="'h'+h" class="ds-cal-h">{{h}}</i>
          <button v-for="c in calCells" :key="c.key"
                  class="ds-cal-cell" :class="{out:!c.inMonth, today:c.isToday, sel:c.isSel}"
                  :title="calCellLabel(c)" :aria-label="calCellLabel(c)"
                  @click="pickDay(c.key)">
            <b>{{c.n}}</b>
            <i v-if="c.hasTasks" class="ds-cal-dot"></i>
          </button>
        </div>
      </div>
    </transition>
  </div>
</template>

<script lang="ts">
/**
 * Today-todo date quick-select strip -- alignment reference + calendar popover quick selection (green dot on days with tasks)
 * ‹ 25 26 27 [Today] 29 30 31 ›  📅  Aug 28, 2026 Today  ☀
 * 📅 Click to open the calendar popover: days with tasks show a green dot
 */
import { dayjs, FMT } from '../utils/core.js'
import { dayShift, dayStart } from '../utils/todayBounds.js'
import store from '../store/index.js'
import { calGridOffset, weekHeaderOrder } from '../utils/weekGrid.js'
import { roleButtonActivate } from '../utils/roleButtonKey.js' // [A9] Space+Enter button activation
import { holidayMarkerFor } from '../views/calendarOptions.js' // pure holiday-badge resolver (unit-tested)

// [component-fixes] pure-start — calGridOffset/weekHeaderOrder moved 2026-09-23 to utils/weekGrid.js
// (single source shared with CalendarView/FilterView/chartModels; the component imports them above).
/** U-16: the calendar-popover month that must be shown for a selected day ts (popover open syncs
 *  calMonth to this — deep links and ‹ › month-crossing week shifts used to leave a stale grid) */
function calMonthFor (ts) { return dayjs(ts).format('YYYY-MM') }
// [component-fixes] pure-end

export default {
  name: 'DayDateStrip',
  data () {
    return {
      showCal: false,
    calHover: false,
      calMonth: dayjs().format('YYYY-MM'),
      tick: 0
    }
  },
  watch: {
    // Calendar popover Esc only worked while focus was already inside (the @keydown.esc lives on
    // the popover div): focus the first header control on open so Esc and Enter are reachable
    showCal (v) {
      if (!v) return
      // U-16: sync the calendar month to the selected day — after a deep link or ‹ › week arrow
      // crossing a month boundary, calMonth still pointed at the old month and the popover opened
      // on the wrong grid (the selected day not even visible)
      this.calMonth = calMonthFor(this.selectedTs)
      this.$nextTick(() => {
        const pop = this.$el && this.$el.querySelector ? this.$el.querySelector('.ds-cal-pop') : null
        const first = pop && pop.querySelector('button')
        if (first) first.focus()
      })
    }
  },
  computed: {
    selectedTs () { return this.$store.state.ui.daySelectedTs || this.today0 },
    today0 () { return this.$store.state.todo.todayTimestamp },
    isToday () { return this.selectedTs === this.today0 },
    days () {
      // Always show one calendar week (Monday start; Sunday selectable in Settings), ‹ › switches whole weeks
      const base = this.selectedTs
      const d = dayjs(base)
      const weekFromSun = this.$store.state.settings.weekStartDay === 'sun'
      const off = calGridOffset(d.day(), weekFromSun)
      const start = +d.subtract(off, 'day').startOf('day')
      // Map week start order to the wd0(Sun)..wd6(Sat) i18n keys
      const order = weekHeaderOrder(weekFromSun)
      return Array.from({ length: 7 }, (_, i) => {
        const ts = dayShift(start, i)
        const dd = dayjs(ts)
        // Statutory-holiday micro marker: holidayList is injected once at boot (static table);
        // same resolver as the calendar month-grid badge
        const hol = holidayMarkerFor(dd.format(FMT.date), this.$store.state.todo.holidayList)
        // Cross-month/cross-year weeks: mark newMonth when the cell's month differs from the previous one (renders a seam), mark dim when not in the selected month (faded)
        const prev = i > 0 ? dayjs(dayShift(start, i - 1)) : null
        return {
          ts, n: dd.date(), wd: this.$t('statsD.DayDateStrip.wd' + order[i]),
          isSel: ts === base, isToday: ts === this.today0,
          newMonth: prev && dd.month() !== prev.month(),
          dim: dd.month() !== d.month(),
          hol: hol
            ? {
                kind: hol.kind,
                text: this.$t(hol.kind === 'off' ? 'statsD.DayDateStrip.holidayOff' : 'statsD.DayDateStrip.holidayWork'),
                tip: this.$t(hol.kind === 'off' ? 'statsD.DayDateStrip.holidayOffTip' : 'statsD.DayDateStrip.holidayWorkTip')
              }
            : null
        }
      })
    },
    label () {
      const d = dayjs(this.selectedTs)
      // Cross-year case (selected year ≠ current year) automatically includes the year, no suffix otherwise; "today" semantics are carried by the highlighted locate icon on the right, no longer by an appended suffix (constant width)
      // [w68 F4] compare against the store's reactive today (today0), not a bare dayjs(): the
      // computed's only dep was selectedTs, so a strip mounted in December kept the frozen
      // year comparison across Jan 1 and dropped/acquired the year suffix wrongly.
      const key = d.year() === dayjs(this.today0).year() ? 'labelPattern' : 'labelPatternYear'
      return this.$t('statsD.DayDateStrip.' + key, { y: d.year(), m: d.month() + 1, d: d.date(), w: this.$t('statsD.DayDateStrip.wd' + d.day()) })
    },
    /** Month grid of the calendar popover (start weekday honors settings.weekStartDay, same as the date strip above) */
    calCells () {
      const first = dayjs(this.calMonth + '-01')
      const weekFromSun = this.$store.state.settings.weekStartDay === 'sun'
      const offset = calGridOffset(first.day(), weekFromSun)
      const cells = []
      for (let i = offset; i > 0; i--) cells.push(this.calCell(first.subtract(i, 'day'), false))
      for (let d = 1; d <= first.daysInMonth(); d++) cells.push(this.calCell(first.date(d), true))
      while (cells.length % 7) cells.push(this.calCell(dayjs(cells[cells.length - 1].key).add(1, 'day'), false))
      return cells
    },
    /** Set of dates that have tasks */
    taskDays () {
      const set = new Set()
      for (const t of this.$store.state.todo.todoList) {
        // [w18] normalize to local midnight before adding: calCell probes with day-start ts, so a raw drifted/ISO-string dayStart never matched and the dot vanished
        if (!t.delete && t.dayStart) set.add(+dayjs(t.dayStart).startOf('day'))
      }
      return set
    },
    /** Calendar popover header (rotated to the same week start as calCells) */
    calWeekHeaders () {
      return weekHeaderOrder(this.$store.state.settings.weekStartDay === 'sun').map(i => this.$t('statsD.DayDateStrip.wd' + i))
    }
  },
  methods: {
    /* [D17-DOM4] ARIA button pattern on the date label: Space joins Enter as activation keys (same .prevent, no .stop, as before) */
    onLabelKey: roleButtonActivate(function () { this.showCal = !this.showCal }),
    calCell (d, inMonth) {
      const ts = dayStart(+d)
      return {
        key: ts, n: d.date(), inMonth,
        isToday: ts === this.today0,
        isSel: ts === this.selectedTs,
        hasTasks: this.taskDays.has(ts)
      }
    },
    // Day cells announce the full date — a bare number gives screen-reader users no month context
    // (the adjacent nav buttons already carry title + aria-label).
    // [W8] the ISO 'YYYY-MM-DD' read as "two zero two six..." with no words at all; announce the
    // localized FMT.cnDate form instead (same convention as DayRail/HabitView grid tooltips)
    calCellLabel (c) { return dayjs(c.key).format(FMT.cnDate) },
    pickDay (ts) {
      store.commit('ui/setDaySelected', ts)
      this.showCal = false
    },
    // Auto-collapse 1 second after the mouse leaves the button/popover, saving an extra click
    // D14-A8: NOT while keyboard focus lives inside the popover — the mouse-leave timer used to
    // slam the popover shut under keyboard users mid-navigation; focusout/Escape close it instead
    focusInCal () {
      const pop = this.$el && this.$el.querySelector ? this.$el.querySelector('.ds-cal-pop') : null
      return !!(pop && pop.contains(document.activeElement))
    },
    calEnter () { this.calHover = true; clearTimeout(this._calCloseTimer) },
    calLeave () {
      this.calHover = false
      if (this.focusInCal()) { clearTimeout(this._calCloseTimer); return }
      clearTimeout(this._calCloseTimer)
      this._calCloseTimer = setTimeout(() => { if (!this.calHover) this.showCal = false }, 1000)
    },
    // Focus left the popover entirely (Tab out / click elsewhere): close, mouse-position irrelevant
    calFocusOut () {
      this.$nextTick(() => {
        if (this.showCal && !this.focusInCal()) this.showCal = false
      })
    },
    shift (dir) {
      store.commit('ui/setDaySelected', dayShift(this.selectedTs, dir * 7))
    },
    backToday () { store.commit('ui/setDaySelected', this.today0) },
    calNav (dir) { this.calMonth = dayjs(this.calMonth + '-01').add(dir, 'month').format('YYYY-MM') },
  },
  beforeUnmount () {
    clearTimeout(this._calCloseTimer)
  },

}
</script>
<style>
/* Layout (2026-12-04 UI system pass): one flat toolbar row, no box —
     [‹ ›] [date title, opens the calendar] [today, only off today] ···· [week ×7] ···· [#append]
   The DOM keeps its historical order (arrows, days, label, locate); `order` below arranges it.
   Weekday and selected date are shown ONCE each (the title no longer repeats the weekday).
   Three fixed zones (owner report 2026-12-05): the week is pinned to the exact centre of the row,
   so nothing that changes on the left (a longer date, the "today" button appearing) or on the
   right (a hidden view button, a project name) can move it. Below 840px of column width the row
   is too narrow for three zones and the week goes back into the flow (see the container query). */
.day-strip { display: flex; position: relative; }
/* spacer between the week and the right-hand tools: pushes them flush right */
.day-strip::after { content: ''; order: 3; margin-left: auto; }
.ds-arrow {
  width: 22px; height: 24px; padding: 0; border: 0; border-radius: var(--radius-ctl, 6px); background: none;
  color: var(--text-3); font-size: var(--fs-lg); line-height: 1; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; order: 0;
}
.ds-arrow--next { margin-right: 2px; }
.ds-arrow:hover { color: var(--brand); background: var(--gray-bg); }
.ds-label { order: 1; margin-right: 0; }
.ds-today-btn { order: 1; }
/* the week is centred on the row itself, independent of both tool clusters */
.ds-days {
  order: 2; display: inline-flex; align-items: center; gap: var(--space-1);
  position: absolute; left: 50%; transform: translateX(-50%);
}
@container (max-width: 840px) {
  .ds-days { position: static; transform: none; margin: 0 auto; }
}
.day-strip > .pd-view-seg { order: 4; }
.ds-day {
  position: relative; min-width: 40px; height: 42px; padding: 3px 0 1px; box-sizing: border-box;
  border-radius: var(--radius-ctl, 6px); border: 0; background: none;
  font-size: var(--fs-base); color: var(--text-1);
  display: inline-flex; flex-direction: column-reverse; align-items: center; justify-content: center; gap: 1px;
}
.ds-day:hover { background: var(--gray-bg); }
/* selected = brand tint + brand text (the one selected-state grammar of the UI system), never a glow */
.ds-day.sel { background: var(--brand-light); color: var(--brand-text); font-weight: 600; }
.ds-num { line-height: 1; display: inline-flex; align-items: center; font-variant-numeric: tabular-nums; }
.ds-wd { font-size: 11px; line-height: 1; color: var(--text-3); }
.ds-day.sel .ds-wd { color: var(--brand-text); }
.ds-today-dot { position: absolute; left: 50%; bottom: 2px; transform: translateX(-50%); width: 4px; height: 4px; border-radius: 50%; background: var(--brand); }
/* Statutory-holiday micro marker (off/work): plain colored glyph at weekday size, no
   background — one notch weaker than the month-grid badge. Existing tokens only (root-level
   dark mappings in theme-dark.css); on the selected (brand) state both whiten together. */
.ds-hol { font-style: normal; font-size: var(--fs-2xs); line-height: 1; margin-left: 2px; }
.ds-hol--off { color: var(--danger); }
.ds-hol--work { color: var(--text-3); }
.ds-day.sel .ds-hol--off, .ds-day.sel .ds-hol--work { color: var(--brand-text); }
.ds-day.today:not(.sel) { color: var(--brand); font-weight: 600; }
.ds-day.today:not(.sel) .ds-wd { color: var(--brand); }
.ds-day.sel .ds-today-dot { background: var(--brand-text); }
/* 跨月/跨年周:月份边界 1px 分缝 + 非选中月整格淡显(与日历弹窗补位日变灰同一语言) */
.ds-mseam { width: 1px; height: 16px; background: var(--line, #e7e9ee); margin: 0 2px; flex-shrink: 0; }
/* 跨月淡显改实色中灰(opacity .5 混合后对比度不达标,a11y axe color-contrast);周名与数字同规则(ds-wd 为实际 DOM 类名,先前选择器笔误周名永不置灰) */
.ds-day.dim:not(.sel) .ds-num, .ds-day.dim:not(.sel) .ds-wd { color: var(--text-3); }
/* Date title: the one place the selected date is spelled out; click / hover opens the calendar popover */
.ds-label {
  display: inline-flex; align-items: center; gap: 6px; margin-left: var(--space-1);
  font-size: var(--fs-base); font-weight: 600; color: var(--text-1); line-height: 1; white-space: nowrap;
  height: 28px; padding: 0 8px; border-radius: var(--radius-ctl, 6px); cursor: pointer; transition: all var(--dur-fast);
}
.ds-label:hover, .ds-label.on { background: var(--gray-bg); color: var(--brand); }
.ds-label svg { stroke: currentColor; }
/* Back to today: same 28px control height as everything else in the row, quiet until hovered */
.ds-today-btn {
  height: 28px; margin-left: 4px; padding: 0 10px; border: 0; border-radius: var(--radius-ctl, 6px);
  background: none; color: var(--text-3); font-size: var(--fs-sm); line-height: 1; white-space: nowrap;
  cursor: pointer; transition: color var(--dur-fast), background-color var(--dur-fast);
}
.ds-today-btn:hover { color: var(--brand); background: var(--brand-light); }
.ds-cal-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: var(--space-2); }
.ds-cal-head button { border: 0; background: none; color: var(--text-3); font-size: var(--fs-base); cursor: pointer; padding: 2px 6px; }
.ds-cal-head b { font-size: var(--fs-md); color: var(--text-1); }
.ds-cal-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; }
.ds-cal-h { text-align: center; font-size: var(--fs-2xs); color: var(--text-3); padding: 2px 0; font-style: normal; }
.ds-cal-cell {
  position: relative; border: 0; background: none; border-radius: var(--radius-md); padding: 4px 0;
  font-size: var(--fs-sm); color: var(--text-1); cursor: pointer; text-align: center; min-height: 28px; font-variant-numeric: tabular-nums;
}
.ds-cal-cell:hover { background: var(--gray-bg); }
.ds-cal-cell.out { color: var(--text-4); }
.ds-cal-cell.today { border: 1px solid var(--brand); }
.ds-cal-cell.sel { background: var(--brand-light); color: var(--brand-text); font-weight: 600; }
/* [W8] keyboard parity: popover date cells and header nav buttons are focusable but had no
   visible focus ring (mouse-only hover feedback) */
.ds-cal-cell:focus-visible,
.ds-cal-head button:focus-visible { outline: 2px solid var(--brand); outline-offset: 1px; }
.ds-cal-dot {
  position: absolute; bottom: 2px; left: 50%; transform: translateX(-50%);
  width: 5px; height: 5px; border-radius: 50%; background: var(--brand);
}
</style>
