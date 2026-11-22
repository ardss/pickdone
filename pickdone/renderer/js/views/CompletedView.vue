<template>

  <div class="page completed-page">
    <div class="page__header">
      <div class="title">
        <div class="title__prepend">
          <i class="icon-prepend"></i>
          <div class="title__text"> {{ $t('statsC.Completed.title') }} </div>
          <!-- [component-r5] click trigger + focusable reference: keyboard (Enter/Space) and touch can open the tip too; default (closed) rendering unchanged -->
          <el-popover placement="bottom-start" width="320" trigger="click">
            <ul class="tip-completed-list">
              <li>{{ $t('statsC.Completed.tip1') }}</li>
              <li>{{ $t('statsC.Completed.tip2') }}</li>
            </ul>
            <template #reference>
              <span class="tip-icon tip-q" role="button" tabindex="0" :aria-label="$t('statsC.Completed.tipAria')"
                    @keydown="onTipKey">?</span>
            </template>
          </el-popover>
        </div>
        <div class="title__append">
          <span class="grp-toggle-btn" role="button" tabindex="0"
                :aria-label="anyCollapsed ? $t('statsC.Completed.expandAll') : $t('statsC.Completed.collapseAll')"
                @click="toggleAllGroups" @keydown.enter.prevent="toggleAllGroups">
            <app-icon :name="anyCollapsed ? 'chevron-down' : 'chevron-up'" :size="12"/>
            {{ anyCollapsed ? $t('statsC.Completed.expandAll') : $t('statsC.Completed.collapseAll') }}
          </span>
        </div>
      </div>
    </div>
    <div class="page__main page__main--flow-top">
      <!-- [F3 2026-10-18] init failure used to render as a permanent empty list: distinguish the error state (retry offered) from a genuinely empty completed view -->
      <empty-state v-if="!groups.length">
        <template #text>{{ initError ? $t('statsC.Completed.initFailed') : $t('statsC.Completed.empty') }}</template>
        <template v-if="initError" #action><button type="button" class="mini primary" @click="retryInit">{{ $t('statsC.Completed.retryInit') }}</button></template>
      </empty-state>
      <div v-for="g in groups" :key="g.key" class="todo-list-item-group" :class="{'todo-list-item-group--collapsed': isCol(g.key)}">
        <div class="todo-list-item-group__header-container">
          <div class="todo-list-item-group__header" role="button" tabindex="0"
               :aria-expanded="isCol(g.key) ? 'false' : 'true'"
               :aria-label="$t('statsC.Completed.ariaGroup', { name: g.title })"
               @click="toggleCol(g.key)" @keydown="onHeadKey(g.key, $event)">
            <div class="todo-list-item-group__arrow">
              <svg viewBox="0 0 256 512"><path fill="currentColor" d="M143 352.3L7 216.3c-9.4-9.4-9.4-24.6 0-33.9l22.6-22.6c9.4-9.4 24.6-9.4 34 0l96.4 96.4 96.4-96.4c9.4-9.4 24.6-9.4 34 0l22.6 22.6c9.4 9.4 9.4 24.6 0 33.9l-136 136c-9.2 9.4-24.4 9.4-33.8 0z"/></svg>
            </div>
            <div class="todo-list-item-group__title"> {{ $t(g.titleKey || g.title) }} </div>
            <div class="todo-list-item-group__count"> {{ g.todos.length }} </div>
          </div>
        </div>
        <div class="todo-list-item-group-container">
          <transition name="collapse">
          <div v-show="!isCol(g.key)" class="todo-list-item-group-container__list">
            <transition-group name="listfade" tag="div">
              <div v-for="t in g.todos" :key="t.taskId" class="done-row-orig row-btn-row">
                <todo-item :todo="t" :show-date-badge="true"/>
                <button class="row-btn" @click.stop="undo(t)">{{ $t('statsC.Completed.btnUndo') }}</button>
              </div>
            </transition-group>
          </div>
          </transition>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/**
 * Completed view (project baseline route todo-list-completed, component scope)
 * Structure aligned with the project baseline render function:
 *   todo-page-layout > .page__header > .title
 *     .title__prepend: i.icon-prepend (completed icon) + .title__text + hover bubble (TipCompleted copy)
 *   body: [empty] .empty "no schedules"; [non-empty] grouped by completion time (today/yesterday/2 days ago/7 days ago/30 days ago)
 * Rows still reuse the shared <todo-item> component; "restore to incomplete" reuses the toggleComplete logic.
 */
import TodoItem from '../components/TodoItem.vue'
import EmptyState from '../components/EmptyState.vue'
import { buildCompletedBuckets } from '../utils/buckets.js'
import { roleButtonActivate } from '../utils/roleButtonKey.js'

import { toggleCompleteWithUndo } from '../utils/completeAction.js'

export default {
  name: 'CompletedView',
  components: { TodoItem, EmptyState },
  data () {
    // [F4] fold state moved to the shared settings ledger (foldedTodoList, same key TodoGroups
    // uses) — the old component-local map was lost on every view switch.
    return { }
  },
  computed: {
    list () { return this.$store.getters['todo/views'].completed },
    initError () { return this.$store.state.todo.initError },
    // D14-B5: honor settings.expiredCompletedTodoRange (was a dead hard 30-day cap here, while
    // category/project pages already followed the setting via buildExpiryGroups)
    // [w68 F5] pass the store's day anchor explicitly: the old `undefined` today fell back to a
    // bare wall-clock startOf('day') inside buckets.js (zero reactive deps), so the computed's
    // day bucketing could drift from the store caliber around midnight. Same source sibling views use.
    groups () { return buildCompletedBuckets(this.list, this.$store.state.todo.todayTimestamp, this.$store.state.settings.expiredCompletedTodoRange) },
    // [F4] completed buckets use stable keys ('done-today'/'done-yesterday'/…, no drifting
    // expired-<ts> prefix) so no TodoGroups-style pruning is needed; defaults keep every
    // group expanded (unchanged behavior)
    folded () { return this.$store.state.settings.foldedTodoList },
    anyCollapsed () { return this.groups.some(g => this.folded.includes(g.key)) }
  },
  methods: {
    // [F3 2026-10-18] retry after a failed todo/init — reruns the full load (getAll + computeViews)
    // [W52 F1] the retry dispatch was bare: a second failure escaped as an unhandled rejection
    // with zero feedback. Catch and report (actionFailedMsg), same shape as ProjectView.setColor.
    retryInit () { this.$store.dispatch('todo/init', {}).catch(() => { this.$message.error(this.$t('statsH.main.actionFailedMsg')) }) },
    isCol (key) { return this.folded.includes(key) },
    // TS cast lives here: the structure guard rejects `as` expressions inside templates
    triggerTip (e) { (e.currentTarget as HTMLElement).click() },
    // [D15-A13] ARIA button pattern on the tip widget: Space activates too (was Enter-only)
    onTipKey: roleButtonActivate(function (e) { this.triggerTip(e) }),
    /* [D17-DOM4] ARIA button pattern on group headers: Space joins Enter as activation keys */
    onHeadKey (key, e) { roleButtonActivate(() => { this.toggleCol(key) }).call(this, e) },
    // [F4] persist through the shared settings commit (same double-write ledger as TodoGroups)
    toggleCol (key) {
      const next = this.folded.includes(key) ? this.folded.filter(k => k !== key) : [...this.folded, key]
      this.$store.commit('settings/updateSettings', { foldedTodoList: next })
    },
    toggleAllGroups () {
      const expand = this.anyCollapsed
      const next = [...this.folded]
      for (const g of this.groups) {
        const i = next.indexOf(g.key)
        if (expand && i !== -1) next.splice(i, 1)
        else if (!expand && i === -1) next.push(g.key)
      }
      this.$store.commit('settings/updateSettings', { foldedTodoList: next })
    },
    undo (t) {
      // Uniformly go through toggleCompleteWithUndo: bidirectional undo toast shared with the whole app (2026-08-31 consistency consolidation)
      toggleCompleteWithUndo({ store: this.$store, message: this.$message, todo: t, announce: m => this.$announce && this.$announce(m) })
    }
  },

}
</script>
<style>/* ---- C. 页头左侧图标（资源沿用，按视图根类区分）---- */
.icon-prepend{display:block;width:20px;height:20px;background-repeat:no-repeat;background-position:50%;background-size:contain}
.completed-page .icon-prepend{background-image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 16 16%22><circle cx=%228%22 cy=%228%22 r=%226%22 fill=%22%23ccc%22/></svg>')}
/* ---- J. 提示问号（原 已达成页 .tip-icon）与分组设置按钮（原 __btn-settings cog）---- */
.tip-icon{color:var(--text-4)}
.tip-icon>svg,.icon-append>svg{display:block}
.done-row-orig{display:flex;align-items:stretch}
.done-row-orig>:first-child{flex:1;min-width:0}
.tip-q{margin-left:8px;color:var(--text-4);border-color:var(--text-4)}
/* 已达成页提示气泡文案列表（原 TipCompleted 内容，样式按设计稿 tip 12px 灰字） */
.tip-completed-list{list-style:none;margin:0;padding:0;font-size: var(--fs-sm);color:var(--text-2);line-height:20px}
.tip-completed-list li{padding:2px 0}
/* 条目右侧悬停操作按钮的显示时机：悬停所在行时出现；键盘聚焦到按钮时同样可见（对照 RecycleBinView .row-btn:focus-visible）
   [F4] the bare `.__tools` opacity selector was removed: it was a global (non-scoped) rule
   that leaked out of this view onto TodoBoxView/RecycleBin rows. This view itself only uses
   .row-btn (revealed by the hover/focus rules below), so the visible behavior is unchanged. */
.done-row-orig:hover .row-btn{opacity:1}
.done-row-orig:focus-within .row-btn{opacity:1}
.done-row-orig .row-btn:focus-visible{opacity:1;outline:2px solid var(--brand);outline-offset:2px}
</style>
