<template>

  <div class="page box-page">
    <div class="page__header">
      <div class="title">
        <div class="title__prepend">
          <i class="icon-prepend"></i>
          <div class="title__text"> {{ $t('statsC.TodoBox.title') }} </div>
          <!-- [D17-DOM4] click trigger + focusable reference (same fixed pattern as CompletedView's tip):
               hover-only was unreachable by keyboard/touch; default (closed) rendering unchanged -->
          <el-popover placement="top-start" width="300" trigger="click"
                      :content="$t('statsC.TodoBox.tip')">
            <template #reference><span class="icon-append tip-icon dd-q" role="button" tabindex="0"
                                       :aria-label="$t('statsC.TodoBox.tip')" @keydown="onTipKey">?</span></template>
          </el-popover>
        </div>
        <div class="title__append">
          <div class="dropdown-select" :class="{ 'is-open': openDd === 'sort' }">
            <el-popover ref="popSort" placement="bottom-start" width="160" trigger="click" :hide-after="0" popper-class="dd-pop" @show="openDd = 'sort'" @hide="openDd = null">
              <ul class="dd-menu" role="listbox" :aria-label="$t('statsC.TodoBox.ariaSortList')" @keydown="ddMenuKey($event, 'popSort')">
                <li v-for="m in sortMethodOptions" :key="m.value" tabindex="0" role="option" :aria-selected="m.value === settings.todoBoxSortMethod ? 'true' : 'false'"
                    :class="{ on: m.value === settings.todoBoxSortMethod }" @click="setSort(m.value)" @keydown="onSortKey(m.value, $event)">{{ m.label }}</li>
              </ul>
              <template #reference><span class="dropdown-select__label" role="button" tabindex="0" aria-haspopup="listbox" :aria-expanded="openDd === 'sort' ? 'true' : 'false'" @keydown="onTriggerKey">{{ sortMethodLabel }}<i class="dd-caret">&#9662;</i></span></template>
            </el-popover>
          </div>
          <div class="dropdown-select" :class="{ 'is-open': openDd === 'order' }">
            <el-popover ref="popOrder" placement="bottom-start" width="120" trigger="click" :hide-after="0" popper-class="dd-pop" @show="openDd = 'order'" @hide="openDd = null">
              <ul class="dd-menu" role="listbox" :aria-label="$t('statsC.TodoBox.ariaOrderList')" @keydown="ddMenuKey($event, 'popOrder')">
                <li v-for="o in sortOrderOptions" :key="o.value" tabindex="0" role="option" :aria-selected="o.value === settings.todoBoxSortOrder ? 'true' : 'false'"
                    :class="{ on: o.value === settings.todoBoxSortOrder }" @click="setOrder(o.value)" @keydown="onOrderKey(o.value, $event)">{{ o.label }}</li>
              </ul>
              <template #reference><span class="dropdown-select__label" role="button" tabindex="0" aria-haspopup="listbox" :aria-expanded="openDd === 'order' ? 'true' : 'false'" @keydown="onTriggerKey">{{ sortOrderLabel }}<i class="dd-caret">&#9662;</i></span></template>
            </el-popover>
          </div>
          <div class="dropdown-select" :class="{ 'is-open': openDd === 'cat' }">
            <el-popover ref="popCat" placement="bottom-start" width="180" trigger="click" :hide-after="0" popper-class="dd-pop" @show="openDd = 'cat'" @hide="openDd = null">
              <ul class="dd-menu" role="listbox" :aria-label="$t('statsC.TodoBox.ariaCatList')" @keydown="ddMenuKey($event, 'popCat')">
                <li :class="{ on: settings.todoBoxCategoryId === -1 }" tabindex="0" role="option" :aria-selected="settings.todoBoxCategoryId === -1 ? 'true' : 'false'" @click="setCat(-1)" @keydown="onCatKey(-1, $event)">{{ $t('statsC.TodoBox.allCats') }}</li>
                <li v-for="c in cats" :key="c.categoryId" tabindex="0" role="option" :aria-selected="c.categoryId === settings.todoBoxCategoryId ? 'true' : 'false'"
                    :class="{ on: c.categoryId === settings.todoBoxCategoryId }" @click="setCat(c.categoryId)" @keydown="onCatKey(c.categoryId, $event)">{{ c.categoryName }}</li>
              </ul>
              <template #reference><span class="dropdown-select__label" role="button" tabindex="0" aria-haspopup="listbox" :aria-expanded="openDd === 'cat' ? 'true' : 'false'" @keydown="onTriggerKey">{{ settings.todoBoxCategoryId === -1 ? $t('statsC.TodoBox.allCats') : catNameOf(settings.todoBoxCategoryId) }}<i class="dd-caret">&#9662;</i></span></template>
            </el-popover>
          </div>
          <button class="mini" :class="{ primary: batchMode }" @click="toggleBatch">{{ batchMode ? $t('statsC.TodoBox.batchExit') : $t('statsC.TodoBox.batchManage') }}</button>
        </div>
      </div>
    </div>
    <div class="page__main page__main--flow-top">
      <!-- [F3 2026-10-18] init failure used to render as a permanent empty list: distinguish the error state (retry offered) from a genuinely empty todo box -->
      <empty-state v-if="!list.length">
        <template #text>{{ initError ? $t('statsC.TodoBox.initFailed') : $t('statsC.TodoBox.empty') }}</template>
        <template v-if="initError" #action><button type="button" class="mini primary" @click="retryInit">{{ $t('statsC.TodoBox.retryInit') }}</button></template>
        <!-- D6 (P3 2026-10-22): a genuinely empty box (not the error state) offers the create entry
             instead of dead space — same QuickAdd summon channel as main.js focusQuickAdd -->
        <template v-else #action><button type="button" class="mini primary" @click="openQuickAdd">{{ $t('statsC.TodoBox.emptyCreate') }}</button></template>
      </empty-state>
      <div v-else class="todo-box-list">
        <!-- [A7] role=button demoted from the row to the content (same TodoItem pattern): a button
             role wrapping role=checkbox children is broken ARIA nesting; the row stays a focusable
             container, the "open/check" semantics live on the content -->
        <div v-for="t in list" :key="t.taskId" class="todo-box-list-item"
             :class="{ 'todo-box-list-item--selected': selectedId === t.taskId, 'todo-box-list-item--checked': batchMode && checkedIds.includes(t.taskId) }"
             tabindex="0"
             @click="batchMode ? toggleCheck(t) : openEdit(t)" @keydown.enter.prevent="batchMode ? toggleCheck(t) : openEdit(t)" @contextmenu.prevent="ctxMenu(t, $event)">
          <span v-if="batchMode" class="tb-batch-check" :class="{ on: checkedIds.includes(t.taskId) }" role="checkbox" tabindex="0"
                :aria-checked="checkedIds.includes(t.taskId) ? 'true' : 'false'" :aria-label="$t('statsC.TodoBox.ariaCheck')" @click.stop="toggleCheck(t)" @keydown="onBatchCheckKey(t, $event)">✓</span>
          <span class="todo-box-list-item__category-dot tb-dot-check" :style="{ color: dotColor(t) }" role="checkbox"
                :aria-checked="t.complete ? 'true' : 'false'" :aria-label="$t('statsC.TodoBox.ariaComplete')" :title="$t('statsC.TodoBox.titleComplete', { name: t.taskContent })" tabindex="0"
                @click.stop="completeItem(t)" @keydown="onCompleteKey(t, $event)">
            <svg viewBox="0 0 512 512"><path fill="currentColor" d="M256 8C119 8 8 119 8 256s111 248 248 248 248-111 248-248S393 8 256 8zm0 448c-110.5 0-200-89.5-200-200S145.5 56 256 56s200 89.5 200 200-89.5 200-200 200z"/></svg>
          </span>
          <div class="todo-box-list-item__container">
            <div class="todo-box-list-item__drop-placeholder"></div>
            <div class="todo-box-list-item__content" role="button" tabindex="0" :aria-label="t.taskContent" @keydown="onContentKey(t, $event)"> {{ t.taskContent }} </div>
            <!-- Workload bar: the difficulty field is retired, tiered by estimated pomodoros (1-2/3-4/5+) — estimated pomodoros are the single workload ledger -->
            <!-- [D18-DOM3] no estimate = no bar (a full level-1 bar read as 1-2 pomodoros); tiering via utils/tomatoEstimate.estimateTier -->
            <div v-if="tierOf(t)" class="todo-box-list-item__workload"
                 :class="{ 'todo-box-list-item__workload--lv2': tierOf(t) === 2, 'todo-box-list-item__workload--lv3': tierOf(t) === 3 }"></div>
          </div>
        </div>
      </div>
      <transition name="fade">
        <div v-if="batchMode && checkedIds.length" class="tb-batch-bar">
          <span aria-live="polite">{{ $t('statsC.TodoBox.selectedCount', { n: checkedIds.length }) }}</span>
          <span class="ml-auto"></span>
          <button class="mini" :disabled="batchBusy" @click="batchToday">{{ $t('statsC.TodoBox.btnToday') }}</button>
          <el-dropdown trigger="click" :disabled="batchBusy" @command="batchCat">
            <button class="mini" :disabled="batchBusy">{{ $t('statsC.TodoBox.btnMoveToCat') }}</button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item :command="0">{{ $t('statsC.TodoBox.uncategorized') }}</el-dropdown-item>
                <el-dropdown-item v-for="c in cats" :key="c.categoryId" :command="c.categoryId">{{ c.categoryName }}</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <button class="mini danger" :disabled="batchBusy" @click="batchDelete">{{ $t('statsC.TodoBox.btnDelete') }}</button>
          <!-- [R6] Done (exit batch) is gated by the same batchBusy lock as its siblings: while an
               awaited batch op is in flight, exiting wiped checkedIds mid-loop and desynced the bar -->
          <button class="mini" :disabled="batchBusy" @click="toggleBatch">{{ $t('statsC.TodoBox.btnDone') }}</button>
        </div>
      </transition>
    </div>
  </div>
</template>

<script lang="ts">
/**
 * Todo box (project baseline route todo-list-todo-box)
 * Structure aligned with the project baseline render function:
 *   todo-page-layout > .page__header > .title
 *     .title__prepend: i.icon-prepend (todo box icon) + .title__text + question-circle hint bubble
 *     .title__append: three dropdowns for sort mode / sort order / category filter
 *   body: [empty] .empty "no schedules"; [non-empty] .todo-box-list > .todo-box-list-item*
 * Item = i.__category-dot (list-colored dot) + .__container (.__content + .__workload difficulty bar)
 */
import { taskContextMenu } from '../utils/taskMenu.js'
import { DEFAULT_CAT_COLOR } from '../utils/core.js'
import { toggleCompleteWithUndo } from '../utils/completeAction.js'
import { batchMoveWithUndo, isRepeatTask } from '../utils/confirm.js'
import { getEstimate, estimateTier } from '../utils/tomatoEstimate.js'
import { crossDayMovePatch, crossDayRevertPatch } from '../utils/crossDayMove.js' // [maint-0924 A1]
import EmptyState from '../components/EmptyState.vue'
import { roleButtonActivate, roleCheckboxActivate } from '../utils/roleButtonKey.js' // [A8/A9] Space+Enter activation

// [navgate-fix] pure-start (extracted by tests/views-navgate-ui-behaviour.test.mjs)
/** Split a batch selection for deletion (same repeat criterion as utils/confirm.js deleteWithUndo:
 *  repeatId is a valid repeatId). Recurring instances must not bypass the dedicated scope-confirm
 *  modal, and the modal handles one repeat group per pass, so only the first returns as repeatAsk
 *  and the rest return as repeatRest (the view keeps them checked for the next pass). Plain rows
 *  all go through the unified deleteWithUndo exit, semantics identical to single-item delete. */
function splitBatchDelete (rows) {
  const isRepeat = isRepeatTask
  const plain = []
  let repeatAsk = null
  const repeatRest = []
  for (const t of rows || []) {
    if (!isRepeat(t)) plain.push(t)
    else if (!repeatAsk) repeatAsk = t
    else repeatRest.push(t)
  }
  return { plain, repeatAsk, repeatRest }
}
// [navgate-fix] pure-end

export default {
  name: 'TodoBoxView',
  components: { EmptyState },
  data () {
    return { batchMode: false, checkedIds: [], openDd: null, batchBusy: false }
  },
  computed: {
    settings () { return this.$store.state.settings },
    initError () { return this.$store.state.todo.initError },
    // value is the persisted stable key; label is the display text resolved via $t
    sortMethodOptions () {
      // [J3 2026-10-22] no 按截止日期 here: the box only holds UNDATED rows, so a due sort has
      // nothing to sort by — dueOf falls back to createTime and the option silently duplicated
      // 按创建时间 (live-verified journey finding J3). A legacy persisted 'due' keeps working
      // (comparator default branch) and labels as 按创建时间 via the sortMethodLabel fallback.
      return [
        { value: 'created', labelKey: 'statsC.TodoBox.sortByCreate' },
        { value: 'difficulty', labelKey: 'statsC.TodoBox.sortByDifficulty' }
      ].map(o => ({ ...o, label: this.$t(o.labelKey) }))
    },
    sortOrderOptions () {
      return [
        { value: 'desc', labelKey: 'statsC.TodoBox.orderDesc' },
        { value: 'asc', labelKey: 'statsC.TodoBox.orderAsc' }
      ].map(o => ({ ...o, label: this.$t(o.labelKey) }))
    },
    sortMethodLabel () { const o = this.sortMethodOptions.find(x => x.value === this.settings.todoBoxSortMethod); return o ? o.label : this.$t('statsC.TodoBox.sortByCreate') }, // [J3] legacy 'due' labels as created, never the raw key
    sortOrderLabel () { const o = this.sortOrderOptions.find(x => x.value === this.settings.todoBoxSortOrder); return o ? o.label : this.settings.todoBoxSortOrder },
    cats () { return this.$store.state.category.list.filter(c => !c.delete) },
    list () { return this.$store.getters['todo/views'].todoBox },
    selectedId () { const ed = this.$store.state.ui.rightSidebarTodoEdit; return ed.visible ? ed.taskId : null }
  },
  watch: {
    // [W73 F1] switching the category filter while batch mode is on must drop the checked set:
    // checkedIds previously kept the now-invisible rows, so the count badge promised N and a
    // batch op silently hit rows the user could no longer see (toggleBatch clears too, but the
    // filter switch does not exit batch mode).
    'settings.todoBoxCategoryId' () {
      if (this.batchMode && this.checkedIds.length) this.checkedIds = []
    }
  },
  methods: {
    // [F3 2026-10-18] retry after a failed todo/init — reruns the full load (getAll + computeViews)
    // [W52 F1] the retry dispatch was bare: a second failure escaped as an unhandled rejection
    // with zero feedback. Catch and report (actionFailedMsg), same shape as CompletedView.
    retryInit () { this.$store.dispatch('todo/init', {}).catch(() => { this.$message.error(this.$t('statsH.main.actionFailedMsg')) }) },
    // D6 (P3 2026-10-22): empty-box create entry — focus the QuickAdd bar when mounted; on views
    // where it is not mounted, route to Today first (which always mounts it), then focus
    openQuickAdd () {
      if (document.querySelector('.qa-wrap')) { window.dispatchEvent(new CustomEvent('todo:focus-quickadd')); return }
      this.$router.push({ name: 'todo-list-today' }).then(() => {
        setTimeout(() => window.dispatchEvent(new CustomEvent('todo:focus-quickadd')), 120)
      }).catch(() => {})
    },
    // keyboard activation for the sort/filter dropdown triggers; the cast lives here because the
    // structure guard rejects TS `as` expressions inside templates (silent-undefined identifier scan)
    tbTriggerKey (e) { (e.currentTarget as HTMLElement).click() },
    /* [A9] dropdown trigger buttons: Space joins Enter as activation keys (same .prevent, no .stop, as before) */
    onTriggerKey: roleButtonActivate(function (e) { this.tbTriggerKey(e) }),
    // TS cast lives here (same reason as tbTriggerKey): the structure guard rejects `as` in templates
    tipTrigger (e) { (e.currentTarget as HTMLElement).click() },
    /* [D17-DOM4] "?" tip widget: Space joins Enter as activation keys (CompletedView tip pattern) */
    onTipKey: roleButtonActivate(function (e) { this.tipTrigger(e) }),
    /* [A8] batch check checkbox: Space joins Enter, stopped so the row's own activation doesn't double-fire */
    onBatchCheckKey (t, e) {
      roleCheckboxActivate(function () { this.toggleCheck(t) }).call(this, e)
    },
    /* [A8] complete checkbox: Space joins Enter, stopped so the row's own activation doesn't double-fire */
    onCompleteKey (t, e) {
      roleCheckboxActivate(function () { this.completeItem(t) }).call(this, e)
    },
    // [maint-0924 A8] listbox keyboard semantics for the three custom dd-menus: ArrowDown/ArrowUp
    // cycle focus across the options, Escape closes the popover and returns focus to its trigger
    ddMenuKey (e, popRef) {
      const ul = e.currentTarget
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const items = Array.prototype.slice.call(ul.querySelectorAll('li'))
        if (!items.length) return
        const i = items.indexOf(document.activeElement)
        const j = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length
        if (items[j]) items[j].focus()
      } else if (e.key === 'Escape') {
        e.stopPropagation()
        this.openDd = null
        const pop = this.$refs[popRef]
        try { if (pop && typeof pop.hide === 'function') pop.hide() } catch (err) { /* popover already gone */ }
        // the popper content is teleported to body — recover the trigger inside the component tree instead
        const idx = { popSort: 0, popOrder: 1, popCat: 2 }[popRef]
        const triggers = this.$el ? this.$el.querySelectorAll('.dropdown-select__label') : []
        if (triggers[idx]) (triggers[idx] as HTMLElement).focus()
      }
    },
    estOf (t) { return getEstimate(t.taskId) },
    /* [D18-DOM3] workload tiering: 0=unset(no bar) 1=1-2 2=3-4 3=5+ (pure helper, unit-tested) */
    tierOf (t) { return estimateTier(getEstimate(t.taskId)) },
    /* [D18-DOM3] listbox options: Space joins Enter as selection */
    onSortKey (v, e) { roleButtonActivate(function () { this.setSort(v) }).call(this, e) },
    onOrderKey (v, e) { roleButtonActivate(function () { this.setOrder(v) }).call(this, e) },
    onCatKey (v, e) { roleButtonActivate(function () { this.setCat(v) }).call(this, e) },
    /* [D18-DOM3] row __content is the focusable "open" button: Space joins Enter; stopped so the
       row container's own Enter activation never double-fires the edit */
    onContentKey (t, e) { roleButtonActivate(function () { this.openEdit(t) }, { stop: true }).call(this, e) },
    taskContextMenu (t, e) { taskContextMenu(this, t, e) },
    set (patch) { this.$store.commit('settings/updateSettings', patch) }, // the box order reads settings directly: the views getter re-derives
    setSort (v) { this.set({ todoBoxSortMethod: v }) },
    setOrder (v) { this.set({ todoBoxSortOrder: v }) },
    setCat (v) { this.set({ todoBoxCategoryId: v }) },
    catNameOf (id) {
      const c = this.cats.find(x => x.categoryId === id)
      return c ? c.categoryName : ''
    },
    dotColor (t) {
      const c = t.categoryId && this.$store.getters['category/byId'](t.categoryId)
      return (c && c.categoryColor) || DEFAULT_CAT_COLOR
    },
    openEdit (t) {
      const raw = this.$store.state.todo.todoList.find(x => x.taskId === t.taskId) || t
      this.$store.commit('ui/openEdit', raw)
    },
    /* Dot doubles as the checkbox: the todo box item's completion entry matches other views; undated tasks get completedAt=now and count toward today */
    completeItem (t) {
      const raw = this.$store.state.todo.todoList.find(x => x.taskId === t.taskId) || t
      toggleCompleteWithUndo({ store: this.$store, message: this.$message, todo: raw, announce: this.$announce })
    },
    /* ===== Batch management ===== */
    toggleBatch () {
      this.batchMode = !this.batchMode
      this.checkedIds = []
    },
    toggleCheck (t) {
      const i = this.checkedIds.indexOf(t.taskId)
      if (i >= 0) this.checkedIds.splice(i, 1)
      else this.checkedIds.push(t.taskId)
    },
    // Batch move goes through the unified utils exit (snapshots original values, one undo within 5s restores the whole group), same layer as single-item moveWithUndo.
    // [maint-0924 A6] _batchBusy-style re-entrancy lock: the loop awaits per-row dispatches, so a
    // double-click used to run the whole batch twice (double toasts, double snapshots)
    // [maint-0924 A1] per-row patches go through the shared crossDayMovePatch: a task scheduled at
    // 14:30 keeps 14:30 on today (the old hard todoTime=today 00:00 wiped the time-of-day and
    // orphaned reminders on the old day)
    async batchToday () {
      if (this.batchBusy) return
      this.batchBusy = true
      try {
        const ts = +window.dayjs().startOf('day')
        const startOf = x => +window.dayjs(x).startOf('day')
        // Filter against the current list first: dead ids deleted elsewhere during batching are excluded so the toast count matches reality
        const alive = this.checkedIds.filter(id => this.$store.state.todo.todoList.some(x => x.taskId === id))
        const snap = []
        let failed = 0
        for (const id of alive) {
          const raw = this.$store.state.todo.todoList.find(x => x.taskId === id)
          if (!raw) continue
          try {
            const patch = crossDayMovePatch(raw, ts, startOf)
            // [J9 batch-undo fix 2026-10-22] snapshot BEFORE the awaited dispatch: updateTodoFields's
            // upsertLocal mutates the live row in place (store/todo.js Object.assign), so reading
            // `raw` after the await recorded the NEW values and the undo toast re-applied the move —
            // a silent no-op (live-verified: rows still dated today after undo AND page reload).
            // Same live-ref lesson as side-nav/categoryDelete.js's shallow copies; utils/core.js
            // rescheduleExpired is the in-repo correct shape. Pop on dispatch failure so a dead row
            // never gains a phantom undo entry.
            snap.push({ id, revert: crossDayRevertPatch(raw, patch) })
            await this.$store.dispatch('todo/updateTodoFields', { taskId: id, patch })
          } catch { failed++; snap.pop() } // per-row catch mirrors batchDelete: one dead row must not abort the rest
        }
        this.$message.closeAll()
        if (snap.length) {
          batchMoveWithUndo(this, {
            label: this.$t('statsC.TodoBox.msgToday', { n: snap.length }),
            snap,
            revertOf: r => this.$store.dispatch('todo/updateTodoFields', { taskId: r.id, patch: r.revert })
          })
        }
        if (failed) this.$message.warning(this.$t('statsC.TodoBox.msgPartialFail', { n: failed }))
        this.checkedIds = []
      } finally { this.batchBusy = false }
    },
    async batchCat (catId) {
      if (this.batchBusy) return
      this.batchBusy = true
      try {
        const alive = this.checkedIds.filter(id => this.$store.state.todo.todoList.some(x => x.taskId === id))
        const snap = []
        let failed = 0
        for (const id of alive) {
          const raw = this.$store.state.todo.todoList.find(x => x.taskId === id)
          if (!raw) continue
          try {
            // [J9 batch-undo fix 2026-10-22] capture the PRE-dispatch categoryId: raw is the live
            // store row and updateTodoFields mutates it in place, so reading it after the await
            // snapshotted the NEW category and the undo toast was a silent no-op (same root cause
            // as batchToday above).
            const prevCatId = raw.categoryId
            await this.$store.dispatch('todo/updateTodoFields', { taskId: id, patch: { categoryId: catId } })
            snap.push({ id, categoryId: prevCatId })
          } catch { failed++ }
        }
        this.$message.closeAll()
        if (snap.length) {
          batchMoveWithUndo(this, {
            label: this.$t('statsC.TodoBox.msgMoveCat', { n: snap.length, name: this.catNameOf(catId) || this.$t('statsC.TodoBox.uncategorized') }),
            snap,
            revertOf: r => this.$store.dispatch('todo/updateTodoFields', { taskId: r.id, patch: { categoryId: r.categoryId } })
          })
        }
        if (failed) this.$message.warning(this.$t('statsC.TodoBox.msgPartialFail', { n: failed }))
        this.checkedIds = []
      } finally { this.batchBusy = false }
    },
    async batchDelete () {
      // [batchdelete-no-busy-guard fix] same batchBusy re-entrancy lock as batchToday/batchCat:
      // during the awaited confirm + delete phase the (enabled) button could be re-clicked and a
      // second run interleaved on the same checkedIds.
      if (this.batchBusy) return
      this.batchBusy = true
      try {
        await this._batchDeleteInner()
      } finally { this.batchBusy = false }
    },
    async _batchDeleteInner () {
      const n = this.checkedIds.length
      // [F5 2026-10-21] confirm button named with the existing btnDelete key (no new i18n key)
      try { await this.$confirm(this.$t('statsC.TodoBox.confirmDelete', { n }), this.$t('statsC.TodoBox.confirmTitle'), { type: 'warning', confirmButtonText: this.$t('statsC.TodoBox.btnDelete') }) } catch { return }
      // Resolve against the live list first (dead ids deleted elsewhere during batching are excluded),
      // then split: recurring instances divert to ui/askRepeatDelete (RepeatDeleteModal owns their
      // deletion), plain tasks are deleted in bulk below
      const rows = this.checkedIds
        .map(id => this.$store.state.todo.todoList.find(x => x.taskId === id))
        .filter(Boolean)
      const { plain, repeatAsk, repeatRest } = splitBatchDelete(rows)
      // [w14 P2] the plain rows STAY in checkedIds until the dispatch settles: the old code pruned
      // them to repeatRest BEFORE deleteTodosMany, so a thrown dispatch (dead row mid-batch) left the
      // selection desynced from reality — the batch bar vanished and there was no retry entry for the
      // rows that never got deleted. Now: success -> selection keeps only the repeatRest pass-over;
      // failure -> the (still alive) plain rows stay checked next to the repeatRest ones.
      // Undo semantics unchanged: the snapshot is still built from the ids deleteTodosMany RETURNED
      // (the success subset), so a total failure yields no phantom undo toast.
      // Aggregate undo: delete all plain rows first, then ONE batch undo toast restoring the whole
      // group — per-row deleteWithUndo would stack N toasts for an N-row selection while sibling
      // batch ops (batchToday/batchCat) aggregate via batchMoveWithUndo + closeAll
      // F-C1: batch delete — ONE snapshot push / ONE computeViews / ONE putMany (the per-row
      // deleteTodo loop used to push a whole-table undo snapshot per row)
      let snap = []
      let failed = 0 // [d21-A1] a failed deleteTodosMany must surface, not vanish
      try {
        const ids = await this.$store.dispatch('todo/deleteTodosMany', plain)
        // [undo-delete-bypasses-restoreFromRecycle fix] capture each row's repeatId at delete time;
        // the undo path below goes through todo/restoreFromRecycle so the planChips snapshot restore
        // and the B5 dangling-repeatId guard apply — a bare {delete:false} patch skipped both.
        snap = ids.map(id => {
          const row = (plain || []).find(t => t.taskId === id)
          // Only a REAL repeatId feeds the B5 guard — the legacy 'null' string sentinel must not
          // trigger a pointless repeatRule meta lookup on every undo
          return { id, repeatId: isRepeatTask(row) ? row.repeatId : undefined }
        })
      } catch { failed++ } // [d21-A1] a TOTAL delete failure used to be swallowed silently — count it like the per-row siblings do
      this.$message.closeAll()
      if (snap.length) {
        batchMoveWithUndo(this, {
          label: this.$t('statsC.TodoBox.msgDeleted', { n: snap.length }),
          snap,
          revertOf: r => this.$store.dispatch('todo/restoreFromRecycle', { taskId: r.id, repeatId: r.repeatId })
        })
      }
      // [d21-A1] honest-failure feedback, same shape as batchToday/batchCat (msgPartialFail reuse)
      if (failed) this.$message.warning(this.$t('statsC.TodoBox.msgPartialFail', { n: failed }))
      // [w14 P2] selection update AFTER the dispatch: keep the recurring pass-over checked (so the
      // next confirm asks about the next repeat group); on failure also keep the plain rows checked
      // — they were never deleted, so the batch bar (and its delete button) stays as the retry entry.
      this.checkedIds = failed
        ? [...repeatRest.map(t => t.taskId), ...plain.map(t => t.taskId)]
        : repeatRest.map(t => t.taskId)
      if (repeatAsk) this.$store.commit('ui/askRepeatDelete', repeatAsk.taskId)
    },
    ctxMenu (t, e) {
      // Unified task context menu (2026-08-31 consistency consolidation): one set of semantics for edit/complete/move date/pomodoro/copy/recycle bin
      taskContextMenu(this, t, e)
    }
  },

}
</script>
<style>
/* ---- I. 工具栏下拉 label（原 DropdownSelect 的 .dropdown-select__label）---- */
.dropdown-select{display:flex;gap:8px}
.dropdown-select__label{display:inline-flex;align-items:center;gap:5px;padding:4px 11px;line-height:20px;border-radius:var(--radius-pill);font-size:var(--fs-md);color:var(--text-2);cursor:pointer;transition:background .15s,color .15s}
.dropdown-select__label:hover{background:var(--gray-bg);color:var(--text-1)}
.dropdown-select__label:active{background:var(--line)}
.dropdown-select.is-open .dropdown-select__label{background:var(--gray-bg);color:var(--text-1)}
.dropdown-select__label:disabled{cursor:not-allowed;opacity:.5}
.dropdown-select__label:disabled:hover{background:transparent}
.dropdown-select__label:hover .dd-caret::before{border-color:var(--text-2)}
.dropdown-select.is-open .dd-caret::before{transform:rotate(225deg) translate(-1px,-1px)}
/* 其它 */
html[data-theme="dark"] .dropdown-select__label { color: var(--text-1); }
html[data-theme="dark"] .dropdown-select__label:hover,
html[data-theme="dark"] .dropdown-select.is-open .dropdown-select__label { background: var(--hover-bg); color: var(--text-1); }
.icon-append{display:block;color:var(--text-4);font-size:16px;line-height:20px}
/* ---- F1. 待办箱条目（原 TodoBoxListItem scoped，限定于 .todo-box-list 下）---- */
.todo-box-list .todo-box-list-item{position:relative;border-bottom:1px solid var(--line);background-color:var(--panel, #fff);padding:10px 26px;transition:all var(--dur-slow) cubic-bezier(.23,1,.32,1);box-sizing:border-box;display:flex}
.todo-box-list .todo-box-list-item__prepend{flex-shrink:0}
.todo-box-list .todo-box-list-item__category-dot{display:flex;flex-shrink:0;align-items:center;justify-content:center;width:20px;height:20px;margin-right:8px;font-size: var(--fs-sm)}
.todo-box-list .todo-box-list-item__category-dot>svg{display:block}
.todo-box-list .todo-box-list-item__container{flex:1;overflow:hidden}
.todo-box-list .todo-box-list-item__content{display:-webkit-box;overflow:hidden;color:var(--text-1);font-weight:400;font-size: var(--fs-base);line-height:20px;white-space:pre-line;text-overflow:ellipsis;overflow-wrap:break-word;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.todo-box-list .todo-box-list-item__workload{position:absolute;top:8px;left:0;bottom:8px;background-color:transparent;width:3px}
.todo-box-list .todo-box-list-item__workload--lv2{background-color:#f49a4f}
.todo-box-list .todo-box-list-item__workload--lv3{background-color:var(--danger)}
.todo-box-list .todo-box-list-item__tools{display:flex;gap:15px}
.todo-box-list .todo-box-list-item:hover{background-color:var(--hover-bg)}
.todo-box-list .todo-box-list-item:active{background-color:var(--active-bg)}
/* 键盘可达:行可聚焦,焦点环与 hover 同语义(对照 TodoItem.vue 行 / RecycleBinView .row-btn:focus-visible) */
.todo-box-list .todo-box-list-item:focus-visible{outline:2px solid var(--brand);outline-offset:-2px;background-color:var(--hover-bg)}
.todo-box-list .todo-box-list-item--selected,.todo-box-list .todo-box-list-item--selected:hover{background-color:var(--brand-light)}
/* 裸文字按钮仅限待办箱条目（旧 scoped id）；回收站条目用原版药丸组（见 F2 补充） */
.todo-box-list .todo-box-list-item__tools .btn{padding:0;color:var(--brand-dark);font-size: var(--fs-sm);background:none;border:none;cursor:pointer;transition:all var(--dur-fast)}
.todo-box-list .todo-box-list-item__tools .btn:focus{outline:0}
.todo-box-list .todo-box-list-item__tools .btn:hover{color:var(--brand-hover)}
.todo-box-list .todo-box-list-item__tools .btn:active{color:var(--brand-active)}
.todo-box-list .todo-box-list-item__tools .btn--dark{color:#4f4f4f}
.todo-box-list .todo-box-list-item__tools .btn--dark:focus{outline:0}
.todo-box-list .todo-box-list-item__tools .btn--dark:hover{color:#474747}
.todo-box-list .todo-box-list-item__tools .btn--dark:active{color:#3b3b3b}
/* [F4] dark-mode override: #4f4f4f/#474747/#3b3b3b sit below 3:1 on the dark panel (same
   gap as the .dropdown-select__label dark branch above); resolve to the theme-mutating
   muted-text tokens instead */
html[data-theme="dark"] .todo-box-list .todo-box-list-item__tools .btn--dark{color:var(--text-2)}
html[data-theme="dark"] .todo-box-list .todo-box-list-item__tools .btn--dark:hover{color:var(--text-1)}
html[data-theme="dark"] .todo-box-list .todo-box-list-item__tools .btn--dark:active{color:var(--text-1)}
/* 工具栏下拉菜单（原 DropdownSelect 的弹出层无独立样式文件，按设计稿设计语言补齐：白底/分隔/主色高亮） */
.dd-menu{list-style:none;margin:0 -4px;padding:0;font-size: var(--fs-sm);color:var(--text-1)}
.dd-menu li{padding:7px 16px;cursor:pointer;white-space:nowrap;border-radius: var(--radius-md)}
.dd-menu li:hover{background:var(--gray-bg, #f5f7fa)}
.dd-menu li.on{color:var(--brand);font-weight:600}
/* 下拉面板（popper 挂 body，须 popper-class 钩住）：紧内边距+圆角投影，过渡 120ms 干脆利落 */
.dd-pop{--el-popover-padding:6px;border-radius:var(--radius-lg) !important;box-shadow:0 10px 32px rgba(0,0,0,.13) !important}
.dd-menu li{padding:7px 12px}
.dd-pop.el-fade-in-linear-enter-active{transition:opacity .12s ease,transform .12s ease}
.dd-pop.el-fade-in-linear-enter-from{opacity:0;transform:translateY(-5px) scale(.97)}
.dd-pop.el-fade-in-linear-leave-active{transition:opacity .06s ease-out;pointer-events:none}
.dd-pop.el-fade-in-linear-leave-to{opacity:0}
.dd-caret{font-style:normal;font-size:0;line-height:1;flex-shrink:0}
.dd-caret::before{content:"";display:block;width:6px;height:6px;border-right:1.5px solid var(--text-3);border-bottom:1.5px solid var(--text-3);transform:rotate(45deg) translate(-1px,-1px);transition:transform .18s,border-color .15s}
.dd-q,.tip-q{
  width:16px;height:16px;margin-left:2px;border:1px solid currentColor;border-radius:50%;
  font-size: var(--fs-xs);line-height:15px;text-align:center;text-indent:1px;cursor:pointer;
  color:var(--text-4);flex-shrink:0;
}
</style>
