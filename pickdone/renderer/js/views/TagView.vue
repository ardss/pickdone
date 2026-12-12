<template>

  <div class="page tag-page">
    <!-- [unify-2026-12-05] standard page header: tag icon + the #tag name (the sidebar's tag
         identity), same .title grammar as TodoBoxView/CompletedView -->
    <div class="page__header">
      <div class="title">
        <div class="title__prepend">
          <app-icon name="tag" :size="20"/>
          <div class="title__text">#{{ tag }}</div>
        </div>
      </div>
    </div>
    <div class="page__main page__main--flow-top">
      <empty-state v-if="!groups.length"><template #text>{{ $t('statsC.Tag.empty') }}</template></empty-state>
      <div v-else class="todo-list-item-group-list">
        <group-block v-for="g in groups" :key="g.key"
           :title="$t(g.titleKey || g.title)" :count="g.todos.length" :todos="g.todos"
          :color="g.color || ''" :show-date="!!g.showDate"
          :has-settings="!!g.hasSettings" :has-recomplete="!!g.hasRecomplete"
          :collapsed="collapsedMap[g.key]" @update:collapsed="v => setCol(g.key, v)" @recomplete="recomplete"/>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/**
 * Tag view (project baseline route todo-list-tag /tag/:id)
 * Project baseline structure = grouping identical to recent todos (no standalone page header):
 *   todo-page-layout > .page__main > .todo-list-item-group-list >
 *     past completed (within X) / expired uncompleted (within X, color2, reschedule) /
 *     today/tomorrow/day after tomorrow (color3, M/D weekX) / later schedules / no date
 * Tag filtering is exact match (fuzzy matching would wrongly fold #worksummary into #work and also affect batch re-sorting); rows reuse <todo-item>.
 */
import { calTitle } from '../utils/buckets.js'
import { dayShift } from '../utils/todayBounds.js'
import { tagStaleDone } from '../utils/expiryGroups.js' // [B9] completed fallback predicate
import { rescheduleExpired, rangeLabel, rangeDays } from '../utils/core.js'
import { batchMoveWithUndo } from '../utils/confirm.js'
import { crossDayRevertPatch } from '../utils/crossDayMove.js' // [reschedule-undo-reminder fix]
import { extractTags } from '../utils/search.js'
import TodoGroupBlock from '../components/TodoGroupBlock.vue'
import EmptyState from '../components/EmptyState.vue'

// [W82-F1 P2] shared numeric normalizer (same shape as expiryGroups.js): CLI/legacy rows can
// carry non-numeric taskSort/updateTime/dayStart; raw subtraction comparators returned NaN
// (implementation-defined order in every group). taskSort missing -> -Infinity (bottom in desc
// order, same custom-mode fallback as sortMode.js), timestamps missing -> 0.
const numOr = (v, fb) => (typeof v === 'number' && Number.isFinite(v)) ? v : fb

export default {
  name: 'TagView',
  components: { GroupBlock: TodoGroupBlock, EmptyState },
  data () {
    return {
      collapsedMap: { tagExpDone: true, tagExpUndo: false, tagToday: false, tagTodayDone: true, tagTomorrow: false, tagDat: false, tagUpcoming: false, tagNoDate: false }
    }
  },
  computed: {
    tag () { return this.$route.params.id },
    /** All events under this tag (#tag matched in title and description), sorted by update time descending */
    tagged () {
      // [w36 F1] live rows only: recycle-bin rows (t.delete) leaked into the tag page and their
      // "reschedule" could silently rewrite dayStart/todoTime/reminderTime — same live caliber
      // as store/helpers/todoComputeViews.js
      return this.$store.state.todo.todoList
        .filter(t => !t.delete && extractTags(t.taskContent, t.taskDescribe).some(x => x.toLowerCase() === String(this.tag).toLowerCase()))
        // [W82-F1 P2] CLI/legacy rows can carry non-numeric updateTime; the raw subtraction
        // returned NaN (implementation-defined order). Same numOr caliber as expiryGroups.js:
        // timestamps missing -> 0 (sinks to the bottom in this desc order).
        .sort((a, b) => (numOr(b.updateTime, 0) - numOr(a.updateTime, 0)))
    },
    todayTs () { return this.$store.state.todo.todayTimestamp },
    groups () {
      const s = this.$store.state.settings
      // [W82-F1 P2] shared rangeDays() (utils/core.js) instead of a hand-rolled parseInt:
      // expiredCompletedTodoRange='today'/'yesterday' are semantic options (1/2 days) that the
      // number extraction lost (it NaN-fell back to 7). The expired-uncompleted fallback aligns
      // with expiryGroups.js (30), replacing the dead '30d' string default here.
      const R1 = rangeDays(s.expiredCompletedTodoRange)
      const R2 = rangeDays(s.expiredUncompletedTodoRange, 30)
      const list = this.tagged
      const today = this.todayTs
      const doneIn = arr => arr.filter(t => t.complete && t.dayStart && t.dayStart < today && t.dayStart >= dayShift(today, -R1))
      const undoIn = arr => arr.filter(t => !t.complete && t.dayStart && t.dayStart < today && t.dayStart >= dayShift(today, -R2))
      const g = []
      const expDone = doneIn(list)
      if (expDone.length) g.push({ key: 'tagExpDone', title: this.$t('statsC.Tag.expDoneTitle', { n: rangeLabel(s.expiredCompletedTodoRange, this.$t) }), todos: expDone, showDate: true, hasSettings: true })
      const expUndo = undoIn(list).sort((a, b) => numOr(a.dayStart, 0) - numOr(b.dayStart, 0))
      if (expUndo.length) g.push({ key: 'tagExpUndo', title: this.$t('statsC.Tag.expUndoTitle', { n: rangeLabel(s.expiredUncompletedTodoRange, this.$t) }), todos: expUndo, showDate: true, color: 'color2', hasSettings: true, hasRecomplete: true })
      const bucket = f => list.filter(f).sort((a, b) => (numOr(b.taskSort, -Infinity) - numOr(a.taskSort, -Infinity)) || (numOr(b.createTime, 0) - numOr(a.createTime, 0)))
      const td = bucket(t => !t.complete && t.dayStart === today)
      if (td.length) g.push({ key: 'tagToday', title: this.calTitle(today), todos: td, color: 'color3' })
      // [D13 A1] a task scheduled today and completed today matched no bucket (doneIn requires
      // dayStart < today, the today bucket requires !complete) and vanished from the tag page
      // until tomorrow. Same shared invariant as buildExpiryGroups' catTodayDone bucket.
      const tdd = bucket(t => t.complete && t.dayStart === today)
      if (tdd.length) g.push({ key: 'tagTodayDone', title: this.calTitle(today), todos: tdd, color: 'color3' })
      const tm = bucket(t => t.dayStart === dayShift(today, 1))
      if (tm.length) g.push({ key: 'tagTomorrow', title: this.calTitle(dayShift(today, 1)), todos: tm, color: 'color3' })
      const dat = bucket(t => t.dayStart === dayShift(today, 2))
      if (dat.length) g.push({ key: 'tagDat', title: this.calTitle(dayShift(today, 2)), todos: dat, color: 'color3' })
      const up = bucket(t => !t.complete && t.dayStart > dayShift(today, 2))
      if (up.length) g.push({ key: 'tagUpcoming', title: this.$t('statsC.Tag.upcomingTitle'), todos: up, showDate: true, color: 'color3', hasSettings: true })
      // [B9] completed fallback (same D13-A2 projDone extraGroup as CategoryView/ProjectView):
      // a completion 3+ days out (tagUpcoming requires !complete) or older than the R1 window
      // matched NO bucket and vanished — its stale comment cited the project baseline wrongly.
      const staleDone = bucket(t => tagStaleDone(t, today, R1))
      if (staleDone.length) g.push({ key: 'projDone', title: this.$t('statsB.ProjectView.done'), todos: staleDone, showDate: true, color: 'color3' })
      const nd = bucket(t => !t.complete && !t.dayStart)
      if (nd.length) g.push({ key: 'tagNoDate', title: this.$t('statsC.Tag.noDateTitle'), todos: nd, hasSettings: true })
      return g
    }
  },
  methods: {
    calTitle (ts) { return calTitle(ts) },
    setCol (key, val) { this.collapsedMap[key] = val },
    async recomplete () {
      const ts = this.todayTs
      // [A4] a failed reschedule used to bubble as an unhandled rejection with no toast (same
      // guard FilterView's delete already has), and n===0 fell through silently. Surface both.
      try {
        // [w36 F1] reschedule only live rows — never recycle-bin rows
        const { n, snap }: any = await rescheduleExpired(this.$store.dispatch, this.$store.state.todo.todoList.filter(t => {
          if (t.delete) return false
          const tags = extractTags(t.taskContent, t.taskDescribe)
          return tags.some(x => x.toLowerCase() === String(this.tag).toLowerCase())
        }), ts)
        if (n) {
          batchMoveWithUndo(this, {
            label: this.$t('statsC.Tag.rescheduled'),
            snap,
            revertOf: r => this.$store.dispatch('todo/updateTodoFields', { taskId: r.id, patch: crossDayRevertPatch(r.orig, r.patch) })
          })
        } else {
          this.$message.info(this.$t('statsC.Tag.nothingToReschedule'))
        }
      } catch (e) {
        // [UX-audit row 11] short human text only; the raw exception goes to the console
        console.error('[TagView] rescheduleExpired failed:', e)
        this.$message.error(this.$t('statsC.Tag.rescheduleFailed'))
      }
    }
  },

}
</script>
