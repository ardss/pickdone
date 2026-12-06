<template>

  <div class="page category-page" :key="catId">
    <!-- [unify-2026-12-05] standard page header: the list identity the sidebar shows (color dot +
         name), same .title grammar as TodoBoxView/CompletedView -->
    <div class="page__header">
      <div class="title">
        <div class="title__prepend">
          <span class="sn-dot" :class="{ none: !cat }" :style="{ borderColor: cat && cat.categoryColor, background: cat && cat.categoryColor }"></span>
          <div class="title__text">{{ cat ? cat.categoryName : $t('statsG.SideNav.uncategorized') }}</div>
        </div>
      </div>
    </div>
    <div class="page__main page__main--flow-top">
      <empty-state v-if="!groups.length"><template #text>{{ $t('statsI.CategoryView.empty') }}</template></empty-state>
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
 * Category list view (project baseline route todo-list-category /category/:id)
 * Project baseline structure matches recent todos (no standalone page header, list name shown in sidebar):
 *   todo-page-layout(key=id) > .page__main > .todo-list-item-group-list >
 *     past completed (within X) / expired uncompleted (within X, color2, reschedule) /
 *     today/tomorrow/day after tomorrow (color3, M/D weekX) / later schedules / no date
 * Events filtered by categoryId === route id; rows reuse <todo-item>.
 */
import { batchMoveWithUndo } from '../utils/confirm.js'
import { crossDayRevertPatch } from '../utils/crossDayMove.js' // [reschedule-undo-reminder fix]
import { rescheduleExpired } from '../utils/core.js'
import { buildExpiryGroups, staleDoneExclusive } from '../utils/expiryGroups.js'
import { rangeDays } from '../utils/core.js'
import TodoGroupBlock from '../components/TodoGroupBlock.vue'
import EmptyState from '../components/EmptyState.vue'

export default {
  name: 'CategoryView',
  components: { GroupBlock: TodoGroupBlock, EmptyState },
  data () {
    return {
      collapsedMap: { catExpDone: true, catExpUndo: false, catToday: false, catTodayDone: true, catTomorrow: false, catDat: false, catUpcoming: false, catNoDate: false, projDone: true }
    }
  },
  computed: {
    // `Number(x) || 0` collapsed NaN to 0, making the isNaN guard in inCat dead: a garbage
    // id like /category/abc silently rendered the uncategorized list. Keep NaN as NaN so the
    // guard is live (non-numeric ids take the uncategorized/no-category branch).
    catId () {
      const n = Number(this.$route.params.id)
      return Number.isNaN(n) ? NaN : n
    },
    // [unify-2026-12-05] header identity: the live category (null for id -1 / soft-deleted /
    // unknown ids -> the header falls back to the uncategorized label, same split as inCat)
    cat () { return this.$store.getters['category/byId'](this.catId) },
    settings () { return this.$store.state.settings },
    todayTs () { return this.$store.state.todo.todayTimestamp },
    inCat () {
      const id = this.catId
      if (id === -1 || isNaN(this.catId)) {
        // No category list: categoryId is 0 or does not belong to any existing category
        // [w36 F1] live rows only (t.delete = recycle bin) — same live caliber as todoComputeViews
        // [w49 F1] the `known` set used to include tombstone ids (setListFromDb intentionally keeps
        // them), while getters['category/byId'] answers null for soft-deleted categories (= the
        // uncategorized fallback): those tasks rendered with the uncategorized color yet never
        // entered THIS page. Only live rows count as "known".
        const known = new Set(this.$store.state.category.list.filter(c => !c.delete).map(c => c.categoryId))
        return this.$store.state.todo.todoList.filter(t => !t.delete && (!t.categoryId || !known.has(t.categoryId)))
      }
      // [w36 F1] live rows only (t.delete = recycle bin) — same live caliber as todoComputeViews
      return this.$store.state.todo.todoList.filter(t => !t.delete && t.categoryId === id)
    },
    groups () {
      // Wave-5 dedup: the 7-bucket expiry grouping was verbatim-identical with ProjectView's
      // groups(); only the i18n keys differ here (statsI/statsE shards). Single source in
      // utils/expiryGroups.js; group keys are an unchanged UI contract.
      return buildExpiryGroups({
        list: this.inCat,
        settings: this.settings,
        today: this.todayTs,
        t: this.$t,
        keys: {
          expDone: 'statsI.CategoryView.expDoneTitle',
          expUndo: 'statsI.CategoryView.expUndoTitle',
          upcoming: 'statsE.CategoryView.upcomingLabel',
          noDate: 'statsE.CategoryView.noDateLabel'
        },
        // [D13 A2] completed fallback (same as ProjectView's projDone): a completion outside the
        // R1 window (or today's completion when the builder predates the shared catTodayDone
        // bucket) must never be dropped — the "no completed task vanishes" invariant now holds
        // for category pages too.
        // [w21] exclusive predicate: exclude today / past-within-R1 (catExpDone) / day+1 / day+2
        // (catTomorrow/catDat) so a completed row renders in exactly ONE group, never twice.
        extraGroups: [{ key: 'projDone', titleKey: 'statsB.ProjectView.done', filter: t => staleDoneExclusive(t, this.todayTs, rangeDays(this.settings.expiredCompletedTodoRange, 7)), props: { showDate: true } }]
      })
    }
  },
  methods: {
    setCol (key, val) { this.collapsedMap[key] = val },
    /** "Reschedule": expired uncompleted in this list -> today */
    async recomplete () {
      const ts = this.todayTs
      // [A4] a failed reschedule used to bubble as an unhandled rejection with no toast (same
      // guard FilterView's delete already has), and n===0 fell through silently. Surface both.
      try {
        const { n, snap }: any = await rescheduleExpired(this.$store.dispatch, this.inCat, ts)
        if (n) {
          batchMoveWithUndo(this, {
            label: this.$t('statsE.CategoryView.overdueRescheduledMsg'),
            snap,
            revertOf: r => this.$store.dispatch('todo/updateTodoFields', { taskId: r.id, patch: crossDayRevertPatch(r.orig, r.patch) })
          })
        } else {
          this.$message.info(this.$t('statsE.CategoryView.nothingToReschedule'))
        }
      } catch (e) {
        // [UX-audit row 11] short human text only; the raw exception goes to the console
        console.error('[CategoryView] rescheduleExpired failed:', e)
        this.$message.error(this.$t('statsE.CategoryView.rescheduleFailed'))
      }
    }
  },

}
</script>
