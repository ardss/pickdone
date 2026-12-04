<template>

  <div class="page habit-page">
    <div class="page__header page__header--no-shadow">
      <div class="title">
        <div class="title__prepend"><div class="title__text">{{ $t('statsB.HabitView.title') }}</div></div>
        <div class="title__append"></div>
      </div>
    </div>
    <div class="page__main page__main--flow-top">

      <!-- Create habit (with frequency selection) -->
      <div class="habit-add">
        <input v-model="newHabit" class="habit-add-input" :placeholder="$t('statsB.HabitView.habitPlaceholder')"
               :aria-label="$t('statsB.HabitView.habitAria')" @keydown.enter.prevent="e => { if (e.isComposing || e.keyCode === 229) return; addHabit() }"/>
        <select v-model="freqType" class="habit-add-input habit-freq-select" :aria-label="$t('statsP.HabitView.freqAria')">
          <option value="daily">{{ $t('statsB.HabitView.freqDaily') }}</option>
          <option value="weekdays">{{ $t('statsB.HabitView.freqWeekdays') }}</option>
          <option value="interval">{{ $t('statsB.HabitView.freqInterval') }}</option>
        </select>
        <span v-if="freqType==='weekdays'" class="habit-weekday-picker" role="group" :aria-label="$t('statsB.HabitView.freqWeekdays')">
          <button v-for="(w,i) in WD" :key="i" type="button" class="habit-wd" :class="{on: freqWeekdays.includes(i)}"
                 :aria-pressed="freqWeekdays.includes(i) ? 'true' : 'false'"
                 @click="freqWeekdays.includes(i) ? freqWeekdays=freqWeekdays.filter(x=>x!==i) : freqWeekdays.push(i)">{{ w }}</button>
        </span>
        <span v-if="freqType==='interval'" class="habit-interval">{{ $t('statsB.HabitView.everyN') }}
          <input v-model.number="freqIntervalN" type="number" min="2" max="30" class="habit-interval-n" :aria-label="$t('statsE.HabitView.intervalAria')"/>
        </span>
        <button class="mini primary" @click="addHabit">{{ $t('statsB.HabitView.create') }}</button>
      </div>

      <empty-state v-if="!habits.length"><template #text>{{ $t('statsB.HabitView.empty') }}</template></empty-state>

      <!-- Habit cards -->
      <div v-for="h in habits" :key="h.id" class="habit-card">
        <div class="habit-card__head">
          <span v-if="isDueToday(h)" class="habit-check" role="checkbox" tabindex="0"
                :aria-checked="h.records && h.records[todayKey] ? 'true' : 'false'"
                :class="{ on: h.records && h.records[todayKey] }"
                :style="h.records && h.records[todayKey] ? { background: h.color, borderColor: h.color } : {}"
                @click="check(h)" @keydown="onCheckKey(h, $event)">✓</span>
          <template v-if="editingId === h.id">
            <input ref="renameInput" v-model="editName" class="habit-rename" @keydown.enter.prevent="e => { if (e.isComposing || e.keyCode === 229) return; saveRename(h) }" @blur="saveRename(h)"
                   @keydown.esc.prevent="cancelRename(h)"/>
          </template>
          <template v-else>
            <span class="habit-name" role="button" tabindex="0" :title="$t('statsE.HabitView.renameTip')" :aria-label="$t('statsE.HabitView.renameTip')" @click="startRename(h)" @keydown="onRenameKey(h, $event)">{{ h.name }}</span>
          </template>
          <span class="habit-freq-label">{{ freqLabel(h) }}</span>
          <!-- [W8] not scheduled today: the missing check circle used to read as a rendering gap —
               say so explicitly (isDueToday = frequency says this weekday/interval hits today).
               [fix 2026-10-25] standalone v-if, NOT v-else-if: the adjacent v-if/v-else chain
               belongs to the rename template above (an intervening span/comment breaks an
               else-if chain = build failure); the condition is already the exact negative of
               the check circle's v-if, so semantics are unchanged. -->
          <span v-if="!isDueToday(h)" class="habit-not-due" role="note">{{ $t('statsE.HabitView.notDueToday') }}</span>
          <span class="habit-streak" :title="$t('statsB.HabitView.streakTip')"><app-icon name="flame" :size="12"/> {{ $t('statsB.HabitView.streak', { n: streakOf(h.id) }) }}</span>
          <button class="mini danger habit-del" @click.stop="delHabitConfirm(h)">{{ $t('statsB.HabitView.del') }}</button>
        </div>
        <div class="habit-grid" aria-hidden="true">
          <i v-for="d in last30(h.id)" :key="d.key" class="habit-grid__cell" :class="{ on: d.on }"
             :style="d.on ? { background: h.color } : {}" :title="gridTip(d)"></i>
        </div>
      </div>

      <!-- Monthly check-in calendar -->
      <div class="habit-cal-sec">
        <div class="habit-cal-nav">
          <!-- [D15-A11] the month pager used to be unbounded (`calOffset++/--` inline) with no way
               back: calOffset could drift years away and the only recovery was re-mounting. Clamped
               like TomatoFocusRecordModal's ledger offset, with an explicit back-to-today control. -->
          <button class="mini" :title="$t('statsB.HabitView.prevMonthAria')" :aria-label="$t('statsB.HabitView.prevMonthAria')"
                  :disabled="calOffset <= calMinOffset" @click="prevMonth">‹</button>
          <span class="habit-cal-label">{{ calLabel }}</span>
          <button class="mini" :title="$t('statsB.HabitView.nextMonthAria')" :aria-label="$t('statsB.HabitView.nextMonthAria')"
                  :disabled="calOffset >= 0" @click="nextMonth">›</button>
          <button v-if="calOffset !== 0" class="mini habit-cal-today" :title="$t('statsB.HabitView.calTodayBtn')" :aria-label="$t('statsB.HabitView.calTodayBtn')"
                  @click="calOffset = 0">{{ $t('statsB.HabitView.calTodayBtn') }}</button>
        </div>
        <div class="habit-cal-grid">
          <span v-for="w in WD" :key="w" class="habit-cal-wd">{{ w }}</span>
          <span v-for="(d,i) in calDays" :key="i" class="habit-cal-day"
                :class="{ out: !d.inMonth, today: d.isToday,
                          checked: monthChecks[d.key] > 0,
                          due: habits.some(h => isDueOn(h, d.key)) && d.inMonth }">
            {{ d.dom }}
            <i v-if="monthChecks[d.key]" class="habit-cal-dot"></i>
          </span>
        </div>
        <div class="habit-cal-legend">
          <span><i class="dot" style="background:var(--brand)"></i>{{ $t('statsP.HabitView.legendChecked') }}</span>
          <span><i class="dot" style="background:var(--gray-bg);border:1px solid var(--line)"></i>{{ $t('statsP.HabitView.legendUnchecked') }}</span>
        </div>
      </div>

      <!-- Countdown/anniversary moments -->
      <div class="moment-sec">
        <div class="habit-add moment-add">
          <span class="moment-sec-title">{{ $t('statsB.HabitView.momentTitle') }}</span>
          <input v-model="newMoment" class="habit-add-input" :placeholder="$t('statsB.HabitView.momentNamePlaceholder')" :aria-label="$t('statsB.HabitView.momentNameAria')"
                 @keydown.enter.prevent="e => { if (e.isComposing || e.keyCode === 229) return; addMoment() }"/>
          <input v-model="newMomentDate" type="date" class="habit-add-input" :aria-label="$t('statsB.HabitView.dateAria')" :max="newMomentKind === 'memorial' ? todayKey : null"
                 @keydown.enter.prevent="e => { if (e.isComposing || e.keyCode === 229) return; addMoment() }"/>
          <select v-model="newMomentKind" class="habit-add-input" :aria-label="$t('statsB.HabitView.kindAria')"
                  @keydown.enter.prevent="e => { if (e.isComposing || e.keyCode === 229) return; addMoment() }">
            <option value="countdown">{{ $t('statsB.HabitView.countdown') }}</option>
            <option value="memorial">{{ $t('statsB.HabitView.memorial') }}</option>
          </select>
          <button class="mini primary" @click="addMoment">{{ $t('statsB.HabitView.add') }}</button>
        </div>
        <div v-if="moments.length" class="moment-list">
          <div v-for="m in moments" :key="m.id" class="moment-item">
            <span class="moment-name">{{ m.name }}</span>
            <span class="moment-date">{{ m.date }}</span>
            <span class="moment-days" :class="m.kind">{{ daysText(m) }}</span>
            <button class="mini danger" @click="delMomentConfirm(m)">{{ $t('statsB.HabitView.del') }}</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/** Habit tracking + countdown/anniversary page (route todo-list-habit)
 *  1. Today's habit check-ins (frequency filter: daily / specific weekdays / every N days)
 *  2. Monthly calendar check-in table (switch months, colored coverage)
 *  3. Countdown/anniversary moments */
import { dayjs, FMT } from '../utils/core.js'
import { clampIntervalN } from '../utils/limits.js'
import { showUndoToast } from '../utils/undoToast.js'
import { confirmDangerous } from '../utils/confirm.js' // [UX-B 2026-12-04] cancel-focused confirms with outcome-named buttons
import { localDayKey } from '../../../shared/date-key.mjs'
import { daysDiffFromToday } from '../utils/momentDays.js'
import EmptyState from '../components/EmptyState.vue'
import { roleCheckboxActivate, roleButtonActivate } from '../utils/roleButtonKey.js' // [A8/D18-DOM3] Space+Enter activation

// Monday-first weekday keys (labels via statsP.HabitView.wd1..wd7)
const WD_KEYS = ['wd1', 'wd2', 'wd3', 'wd4', 'wd5', 'wd6', 'wd7']

// [D15-A11] month pager bounds: two years back is plenty for a check-in review calendar; forward
// is pointless (future months can't hold check-ins) so 0 = current month is the ceiling.
const CAL_MIN_OFFSET = -24

export default {
  name: 'HabitView',
  components: { EmptyState },
  data () {
    return {
      newHabit: '', editingId: null, editName: '',
      // Frequency for new habits
      freqType: 'daily', freqWeekdays: [0, 1, 2, 3, 4], freqIntervalN: 2,
      // Month calendar
      calOffset: 0, // 0 = this month, -1 = last month...
      newMoment: '', newMomentDate: '', newMomentKind: 'countdown'
    }
  },
  computed: {
    /** Monday-first weekday labels (Monday-first) */
    WD () { return WD_KEYS.map(k => this.$t('statsP.HabitView.' + k)) },
    calMinOffset () { return CAL_MIN_OFFSET },
    habits () { return this.$store.state.habits.habits },
    moments () { return this.$store.state.habits.moments },
    // 2026-10-03: derived from the REACTIVE store.todo.todayTimestamp (the previous
    // dayjs()-wall-clock computed had zero reactive dependencies and cached its first value, so
    // post-midnight check-ins were written into YESTERDAY's bucket until an unrelated rerender)
    todayKey () { return localDayKey(this.$store.state.todo.todayTimestamp) },
    /** Start date of the current calendar month (Monday). [D19] Derives from the REACTIVE
     *  store.todo.todayTimestamp, not the dayjs() wall clock: with only calOffset reactive the
     *  computed cached its month across a midnight rollover and the calendar stayed on the old
     *  month until an unrelated rerender (same class of fix as todayKey above). */
    calMonth () { return dayjs(this.$store.state.todo.todayTimestamp).startOf('month').add(this.calOffset, 'month') },
    calLabel () { return this.$t('statsP.HabitView.calLabel', { y: this.calMonth.year(), m: this.calMonth.month() + 1 }) },
    /** Calendar cells: 42 cells (6 rows x 7 columns), Monday-first */
    calDays () {
      const first = this.calMonth.startOf('month')
              const offset = (first.day() + 6) % 7 // Monday=0
      const gridStart = first.subtract(offset, 'day')
      return Array.from({ length: 42 }, (_, i) => {
        const d = gridStart.add(i, 'day')
        const key = d.format(FMT.date)
        return { key, dom: d.date(), inMonth: d.month() === this.calMonth.month(), isToday: key === this.todayKey }
      })
    },
    /** Which days in the rendered 42-cell grid have check-ins.
     *  [W84-F1 P3] keyed by the GRID's full range (first..last cell), not the current-month
     *  prefix: the 6x7 grid leads/trails with adjacent-month filler cells, and the old
     *  startsWith('YYYY-MM') filter left those filler days permanently dot-less even when
     *  they had check-ins. YYYY-MM-DD keys compare correctly as strings. */
    monthChecks () {
      const days = this.calDays
      if (!days.length) return {}
      const first = days[0].key
      const last = days[days.length - 1].key
      const map = {}
      for (const h of this.habits) {
        for (const k of Object.keys(h.records || {})) {
          if (k >= first && k <= last) map[k] = (map[k] || 0) + 1
        }
      }
      return map
    }
  },
  methods: {
    /* [A8] habit check-in toggle: Space joins Enter (stopPropagation is safe here — the card has no ancestor keydown handler) */
    onCheckKey (h, e) {
      roleCheckboxActivate(function () { this.check(h) }).call(this, e)
    },
    streakOf (id) { return this.$store.getters['habits/streakOf'](id) },
    /** 30-day grid tooltip: localized date (dayjs) instead of the raw YYYY-MM-DD key, check mark appended when checked */
    gridTip (d) { return dayjs(d.key).format(FMT.cnDate) + (d.on ? ' ✓' : '') },
    last30 (id) { return this.$store.getters['habits/last30'](id) },
    isDueToday (h) { return this.$store.getters['habits/isDue'](h.id, this.todayKey) },
    isDueOn (h, dateKey) { return this.$store.getters['habits/isDue'](h.id, dateKey) },
    freqLabel (h) {
      const f = h.frequency || { type: 'daily' }
      if (f.type === 'daily') return this.$t('statsB.HabitView.freqDaily')
      if (f.type === 'weekdays') return (f.weekdays || []).slice().sort((a, b) => a - b).map(w => this.WD[w]).join(' ')
      return this.$t('statsB.HabitView.freqEveryN', { n: f.intervalN || 1 })
    },
    addHabit () {
      const n = this.newHabit.trim()
      // [d21-A14] an empty name used to be a silent dead button — warn; [fix 2026-10-09] copy now
      // names the actual missing field (the name — habits have no date field)
      if (!n) { this.$message.warning(this.$t('statsB.HabitView.habitNameRequired')); return }
      // Validate the frequency form before committing: an empty weekday set or an out-of-range interval (keyboard can type 0/99) must not become a habit config
      if (this.freqType === 'weekdays' && !this.freqWeekdays.length) {
        this.$message.warning(this.$t('statsE.HabitView.freqWeekdaysRequired'))
        return
      }
      const freq: any = { type: this.freqType }
      if (this.freqType === 'weekdays') freq.weekdays = this.freqWeekdays
      if (this.freqType === 'interval') {
        freq.intervalN = clampIntervalN(this.freqIntervalN) // U-21: boundary behavior extracted to utils/limits.js (unit-tested)
        if (freq.intervalN !== this.freqIntervalN) {
          this.freqIntervalN = freq.intervalN
          this.$message.warning(this.$t('statsE.HabitView.freqIntervalClamped', { min: 2, max: 30 }))
        }
      }
      this.$store.commit('habits/addHabit', { name: n, frequency: freq })
      // [maint-0924 A12] creation feedback (was silent)
      this.$message.success(this.$t('statsB.HabitView.addedToast', { n }))
      this.newHabit = ''
    },
    /* [D18-DOM3] rename button: Space joins Enter (ARIA button pattern); the tip also ships as
       aria-label so it is announced instead of being hover-only via the native title */
    onRenameKey (h, e) {
      roleButtonActivate(function () { this.startRename(h) }).call(this, e)
    },
    startRename (h) { this.editingId = h.id; this.editName = h.name },
    // [component-r5] Esc restores the original name and leaves edit mode (blur-save semantics kept; cancel channel added)
    cancelRename (h) { this.editName = h.name; this.editingId = null },
    saveRename (h) {
      const n = this.editName.trim()
      // [maint-0924 A11] empty name warns and STAYS in edit mode (was a silent exit, misaligned
      // with SideNav's empty-name handling which keeps the editor open)
      // [A11 fix] empty name warns and STAYS in edit mode; the warning fires from the input's blur
      // handler, so re-focus the editor after nextTick (the blur removed focus) — otherwise the user
      // is left with a zombie inline editor that must be clicked again
      if (!n) {
        this.$message.warning(this.$t('statsE.HabitView.renameEmpty'))
        this.$nextTick(() => {
          // the input lives in a v-for, so the ref may be collected as an array
          const r = this.$refs.renameInput
          const el = Array.isArray(r) ? r[0] : r
          if (el) el.focus()
        })
        return
      }
      this.$store.commit('habits/renameHabit', { id: h.id, name: n })
      this.editingId = null
    },
    // Check-in is a one-click explicit toggle on data: same undo layer as task completion (silent before; consolidated 2026-09-01)
    check (h) {
      // [W47-F1] capture the day once: the undo closure re-reading this.todayKey wrote the
      // PRE-action snapshot into the NEW day when midnight rolled over before the click.
      const day = this.todayKey
      const was = !!(h.records || {})[day]
      this.$store.commit('habits/toggleCheck', { id: h.id, day })
      // [w56 F1] hold OUR toast handle (confirm.js F2 contract, W53 completeAction idiom):
      // the undo click closes exactly this toast — closeAll() also killed any concurrent
      // undo toast still inside its own 5s window.
      const undoMsg = showUndoToast(this.$message.bind(this), [
        this.$t(was ? 'statsB.HabitView.uncheckedToast' : 'statsB.HabitView.checkedToast', { n: h.name }) + '　',
        window.Vue.h('a', {
          style: { color: 'var(--brand)', cursor: 'pointer' },
          // [A6 fix] undo restores the PRE-action snapshot via the store's explicit setter —
          // a second toggleCheck here re-toggled whatever the current state is, so a fast
          // double-check (or an interleaved action) silently corrupted the day's state.
          onClick: () => {
            this.$store.commit('habits/setCheck', { id: h.id, day, on: was })
            try { if (undoMsg && typeof undoMsg.close === 'function') undoMsg.close() } catch { /* mock or already closed */ }
          }
        }, this.$t('statsA.core.undo'))
      ])
    },
    // [D15-A11] clamped navigation (was unbounded calOffset-- / calOffset++ in the template)
    prevMonth () { if (this.calOffset > CAL_MIN_OFFSET) this.calOffset-- },
    nextMonth () { if (this.calOffset < 0) this.calOffset++ },
    // [D15-A10] habit/moment deletes now ride the app-wide undo-toast contract (same as the
    // check-in toggle above): snapshot, restore on Undo via a store mutation.
    // [W10 2026-10-26] undo snapshots carried force:true + the WHOLE blob (replaceAll restore
    // path). [W11 2026-10-26 P2] that wholesale force-restore rolled back AND re-persisted every
    // interleaved edit made during the toast window (a check-in on another habit, an added
    // moment, a rename) — silent data loss. The undo now snapshots ONLY the deleted entry and
    // revives it via the targeted habits/reviveHabit / habits/reviveMoment mutations, which
    // splice just that entry back and clear its tombstone; everything else in state is untouched.
    delHabitWithUndo (h) {
      // [W38-F1] the snapshot must carry recordsAt / uncheckedAt too: without them a revived habit
      // loses its per-day check-in stamps and un-check tombstones, and filterUncheckedDays
      // (store/habits.js) then treats every historical check-in as tombstone-covered and silently
      // deletes it on the next merge pass.
      const snap = { habit: {
        ...h,
        records: { ...(h.records || {}) },
        recordsAt: { ...(h.recordsAt || {}) },
        uncheckedAt: { ...(h.uncheckedAt || {}) }
      }, savedAt: Date.now() }
      this.$store.commit('habits/delHabit', h.id)
      this.undoToastFor(this.$t('statsB.HabitView.deletedToast', { n: h.name }),
        { mutation: 'habits/reviveHabit', payload: { habit: snap.habit } })
    },
    delMomentWithUndo (m) {
      const snap = { moment: { ...m }, savedAt: Date.now() }
      this.$store.commit('habits/delMoment', m.id)
      this.undoToastFor(this.$t('statsB.HabitView.momentDeletedToast', { n: m.name }),
        { mutation: 'habits/reviveMoment', payload: { moment: snap.moment } })
    },
    undoToastFor (text, revive) {
      // [w56 F1] hold OUR toast handle (confirm.js F2 contract, W53 completeAction idiom):
      // the undo click closes exactly this toast — closeAll() also killed any concurrent
      // undo toast (e.g. a check-in) still inside its own 5s window.
      const undoMsg = showUndoToast(this.$message.bind(this), [
        text + '　',
        window.Vue.h('a', {
          style: { color: 'var(--brand)', cursor: 'pointer' },
          onClick: () => {
            // [W11] targeted revive (habits/reviveHabit | habits/reviveMoment) — replaces the W10
            // wholesale habits/replaceAll force-restore that rolled back interleaved edits
            this.$store.commit(revive.mutation, revive.payload)
            try { if (undoMsg && typeof undoMsg.close === 'function') undoMsg.close() } catch { /* mock or already closed */ }
          }
        }, this.$t('statsA.core.undo'))
      ])
    },
    async delHabitConfirm (h) {
      // [F5 2026-10-21] named confirm buttons — then [UX-B 2026-12-04] the borrowed generic
      // TodoBox "删除" label became an OUTCOME label of its own
      // (statsB.HabitView.btnDeleteConfirm "删除习惯"), and the shared helper parks the default
      // focus on 取消 so Enter never starts the delete (the delete itself stays undoable).
      try {
        await confirmDangerous(this, this.$t('statsB.HabitView.delConfirm', { name: h.name }), this.$t('statsB.HabitView.delTitle'), { confirmButtonText: this.$t('statsB.HabitView.btnDeleteConfirm') })
      } catch { return }
      this.delHabitWithUndo(h)
    },
    async delMomentConfirm (m) {
      // [UX-B 2026-12-04] same treatment as delHabitConfirm: outcome-named button, cancel focused.
      try {
        await confirmDangerous(this, this.$t('statsB.HabitView.delMomentConfirm', { name: m.name }), this.$t('statsB.HabitView.delMomentTitle'), { confirmButtonText: this.$t('statsB.HabitView.delMomentBtn') })
      } catch { return }
      this.delMomentWithUndo(m)
    },
    addMoment () {
      if (!this.newMoment.trim() || !this.newMomentDate) return this.$message.warning(this.$t('statsB.HabitView.nameAndDateRequired'))
      // [w7] a memorial (anniversary) dated in the future renders a nonsense "已保持 N 天":
      // reject at submit (the :max on the date input is only a picker hint, keyboard entry bypasses it)
      if (this.newMomentKind === 'memorial' && this.newMomentDate > this.todayKey) {
        return this.$message.warning(this.$t('statsE.w7.memorialFutureDate'))
      }
      const n = this.newMoment.trim()
      this.$store.commit('habits/addMoment', { name: n, date: this.newMomentDate, kind: this.newMomentKind })
      // [maint-0924 A12] creation feedback (was silent)
      this.$message.success(this.$t('statsB.HabitView.momentAddedToast', { n }))
      this.newMoment = ''; this.newMomentDate = ''
    },
    daysDiff (m) {
      // A14 (2026-10-02): derive "today" from the reactive store.todo.todayTimestamp instead of the
      // dayjs() wall clock — same staleness class as todayKey above (a wall-clock computed has no
      // reactive dependencies and keeps serving its first value after midnight). Pure helper in
      // utils/momentDays.js so the calendar math is unit-testable without a component harness.
      return daysDiffFromToday(m.date, this.$store.state.todo.todayTimestamp)
    },
    daysText (m) {
      const diff = this.daysDiff(m)
      if (diff < 0) return this.$t('statsB.HabitView.daysAgo', { n: Math.abs(diff) })
      if (diff === 0) return this.$t('statsB.HabitView.isToday')
      return m.kind === 'countdown'
        ? this.$t('statsB.HabitView.countdownLeft', { n: diff })
        : this.$t('statsB.HabitView.memorialKept', { n: diff })
    }
  },

}
</script>

<style>
/* 习惯打卡：频率选择 + 月历打卡表 */
.habit-freq-select { flex: 0 0 auto; width: auto; min-width: 90px; }




.habit-weekday-picker { display: inline-flex; gap: 4px; flex-shrink: 0; }




.habit-wd {
  width: 24px; height: 24px; border-radius: 50%; border: 1px solid var(--line);
  display: inline-flex; align-items: center; justify-content: center;
  font-size: var(--fs-xs); color: var(--text-3); cursor: pointer;
  transition: all var(--dur-fast); appearance: none; padding: 0; background: transparent; font-family: inherit;
}
.habit-wd:focus-visible { outline: 2px solid var(--brand); outline-offset: 1px; }




.habit-wd.on { background: var(--brand); border-color: var(--brand); color: #fff; }




.habit-interval { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; font-size: var(--fs-sm); color: var(--text-2); }




.habit-interval-n { width: 44px; height: 28px; text-align: center; border: 1px solid var(--line-strong, var(--line)); border-radius: var(--radius-sm); background: var(--panel); color: var(--text-1); }




.habit-freq-label { font-size: var(--fs-xs); color: var(--text-3); flex-shrink: 0; }
/* [W8] "not scheduled today" note for non-due habits (sits where the check circle would be) */
.habit-not-due { font-size: var(--fs-xs); color: var(--text-3); flex-shrink: 0; }





.habit-cal-sec { margin-top: 18px; }




.habit-cal-nav { display: flex; align-items: center; justify-content: center; gap: 12px; margin-bottom: 8px; }
/* [D15-A11] back-to-today chip next to the month pager */
.habit-cal-today { font-size: var(--fs-xs); }




.habit-cal-label { font-size: var(--fs-base); font-weight: 600; color: var(--text-1); min-width: 100px; text-align: center; }




.habit-cal-grid {
  display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px;
  max-width: 320px; margin: 0 auto;
}




.habit-cal-wd { text-align: center; font-size: var(--fs-xs); color: var(--text-3); padding: 4px 0; }




.habit-cal-day {
  position: relative; aspect-ratio: 1; display: flex; align-items: center; justify-content: center;
  font-size: var(--fs-sm); color: var(--text-1); border-radius: 50%; cursor: default;
}




.habit-cal-day.out { color: var(--text-4); }




.habit-cal-day.today { border: 1.5px solid var(--brand); font-weight: 600; }




.habit-cal-day.checked { background: var(--brand-light); }




.habit-cal-dot {
  position: absolute; bottom: 2px; left: 50%; transform: translateX(-50%);
  width: 4px; height: 4px; border-radius: 50%; background: var(--brand);
}




.habit-cal-legend {
  display: flex; gap: 14px; justify-content: center; margin-top: 10px;
  font-size: var(--fs-xs); color: var(--text-3);
}




.habit-cal-legend .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; vertical-align: -1px; }

/* 习惯打卡页 */
.habit-add { display: flex; gap: 8px; margin-bottom: 14px; }




.habit-add-input {
  flex: 1; min-width: 0; height: 34px; padding: 0 12px; font-size: var(--fs-md); color: var(--text-1);
  background: var(--gray-bg); border: 1px solid var(--line); border-radius: var(--radius-md); outline: none;
}




.habit-add-input:focus { border-color: var(--brand); }




.habit-card {
  background: var(--panel, #fff); border: 1px solid var(--line); border-radius: var(--radius-lg);
  padding: 12px 14px; margin-bottom: 12px;
}




.habit-card__head { display: flex; align-items: center; gap: 10px; }




.habit-check {
  width: 26px; height: 26px; border-radius: 50%; border: 2px solid var(--line-strong); background: var(--panel, #fff);
  display: inline-flex; align-items: center; justify-content: center;
  font-size: var(--fs-md); color: transparent; cursor: pointer; flex-shrink: 0;
  transition: all var(--dur-fast), transform var(--dur-fast);
}




.habit-check:hover { transform: scale(1.08); }




.habit-check.on { color: #fff; }




.habit-name { font-size: var(--fs-base); color: var(--text-1); cursor: text; }




.habit-rename {
  flex: 0 0 200px; height: 26px; font-size: var(--fs-md); border: 0; outline: none;
  border-bottom: 1.5px solid var(--brand); background: none; color: var(--text-1);
}




.habit-streak { margin-left: auto; font-size: var(--fs-sm); color: #d97706; }




.habit-del { flex-shrink: 0; }




.habit-grid { display: flex; gap: 3px; margin-top: 10px; }




.habit-grid__cell { flex: 1; height: 12px; border-radius: var(--radius-xs); background: var(--gray-bg); }




.habit-grid__cell.on { opacity: 1; }
</style>
