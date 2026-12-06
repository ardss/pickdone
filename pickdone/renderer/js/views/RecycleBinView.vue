<template>

  <div class="page recycle-page">
    <div class="page__header">
      <div class="title">
        <div class="title__prepend">
          <i class="icon-prepend"></i>
          <div class="title__text"> {{ $t('statsC.RecycleBin.title') }} </div>
        </div>
        <div class="title__append">
          <!-- [unify-2026-12-05] standard .mini.danger button grammar (was el-button danger small) -->
          <button v-if="list.length" type="button" class="mini danger" @click="clearAll"> {{ $t('statsC.RecycleBin.clear') }} </button>
          <span v-if="list.length" class="rc-count">{{ $t('statsC.RecycleBin.count', { n: list.length }) }}</span>
        </div>
      </div>
    </div>
    <div class="page__main page__main--flow-top">
      <empty-state v-if="!list.length"><template #text>{{ $t('statsC.RecycleBin.empty') }}</template></empty-state>
      <div v-else class="todo-list">
        <div v-for="t in list" :key="t.taskId" class="todo-box-list-item" @contextmenu.prevent="rowCtx(t, $event)">
          <div class="todo-box-list-item__container">
            <div class="todo-box-list-item__drop-placeholder"></div>
            <span class="td-check rc-check" :class="{on:t.complete}"
                  :style="t.complete ? { background: 'var(--brand)', borderColor: 'var(--brand)' } : {}"
                  role="checkbox" :aria-checked="t.complete ? 'true' : 'false'" :aria-label="$t('statsC.RecycleBin.ariaMarkComplete')"
                  tabindex="0" @click.stop="toggleComplete(t)" @keydown="onCheckKey(t, $event)">
              <svg v-if="t.complete" class="td-check-svg" viewBox="0 0 12 12" aria-hidden="true">
                <polyline points="2,6.2 5,9 10,3" fill="none" stroke="#fff" stroke-width="1.8"
                          stroke-linecap="round" stroke-linejoin="round" pathLength="1"/>
              </svg>
            </span>
            <div class="todo-box-list-item__content rc-editable" :title="$t('statsC.RecycleBin.clickEdit')" :class="{ 'rc-done': t.complete }"
                 role="button" tabindex="0" @click.stop="openEdit(t)" @keydown="onEditKey(t, $event)"> {{ t.taskContent }} </div>
            <div class="todo-box-list-item__tools">
              <div class="btn-group">
                <button class="btn" @click.stop="restore(t, false)"> {{ $t('statsC.RecycleBin.btnRestoreDate') }} </button>
                <button class="btn" @click.stop="restore(t, true)"> {{ $t('statsC.RecycleBin.btnRestoreToday') }} </button>
                <!-- [D19] This pill used to be a click no-op: only a click landing exactly on the
                     overlaid tabindex=-1 input opened the picker, and the keyboard path was unreachable.
                     Now it is a real button-like control (Enter/Space/click synthesize the input click). -->
                <div class="btn rc-pick-btn" role="button" tabindex="0"
                     :aria-label="$t('statsC.RecycleBin.btnPickDate')"
                     @click.stop="openPickDate($event)"
                     @keydown.enter.prevent="openPickDate($event)"
                     @keydown.space.prevent="openPickDate($event)"> {{ $t('statsC.RecycleBin.btnPickDate') }}
                  <el-date-picker class="rc-pick" size="small" value-format="x" type="date"
                                  :model-value="t.dayStart || null" @update:model-value="pickDate(t, $event)"/>
                </div>
                <button class="btn btn--danger rc-danger-btn" @click.stop="purge(t)"> {{ $t('statsC.RecycleBin.btnPurge') }} </button>
              </div>
            </div>
          </div>
          <div class="todo-box-list-item__prepend">
            <div class="datetime" :class="{ 'datetime--gray': !t.dayStart, 'datetime--alert': t.dayStart && isOverdue(t) }">{{ prependDate(t) }}</div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/**
 * Recycle bin (project baseline route todo-list-recycle-bin, component scope)
 * Structure aligned with the project baseline render function + RecycleBinItem (reuses .todo-box-list-item classes, component scope):
 *   todo-page-layout > .page__header > .title
 *     .title__prepend: i.icon-prepend (recycle bin icon) + .title__text
 *     .title__append: [when non-empty] .mini.danger button to clear all + row count
 *   body: [empty] .empty "no schedules"; [non-empty] .todo-list > .todo-box-list-item*
 * Item = recycle bin item component: .__container (.__content + .__tools>.btn-group pill group)
 *   first, then .__prepend (.datetime date suffix: gray when undated / red when overdue, right-aligned); earlier versions had no category dot
 */
import {dayjs, FMT } from '../utils/core.js'
import { crossDayMovePatch } from '../utils/crossDayMove.js' // [dw-wave6 F1] restore joins the shared cross-day rules
import { dayStart } from '../utils/todayBounds.js'
import { taskContextMenu } from '../utils/taskMenu.js'
import { toggleCompleteWithUndo } from '../utils/completeAction.js'
import { isRepeatTask, confirmDangerous } from '../utils/confirm.js' // [w36 F1] legacy 'null' repeatId sentinel guard; [UX-B 2026-12-04] cancel-focused dangerous confirms
import EmptyState from '../components/EmptyState.vue'
import { roleCheckboxActivate, roleButtonActivate } from '../utils/roleButtonKey.js' // [A8/A9] Space+Enter activation

export default {
  name: 'RecycleBinView',
  components: { EmptyState },
  computed: {
    list () { return this.$store.getters['todo/views'].recycleBin }
  },
  mounted () {
    // [component-r5] Hidden inline date pickers stay out of the Tab focus chain (opened via the pick button only)
    // — same placement as QuickAdd.vue's hidden calendar input
    this.pinPickTabindex()
  },
  watch: {
    // The list renders asynchronously (store view recompute): rows mounted after the initial patch
    // would keep focusable inputs unless the tabindex patch reruns on every list change
    list () { this.pinPickTabindex() }
  },
  methods: {
    /* [A8] recycle-bin checkbox: Space joins Enter, stopped so the row's edit activation doesn't double-fire */
    onCheckKey (t, e) {
      roleCheckboxActivate(function () { this.toggleComplete(t) }).call(this, e)
    },
    /* [A9] row edit button: Space joins Enter. The row task is captured per binding
       (d-wave 2026-10-14): the old openEdit(e) passed the KeyboardEvent itself as the
       task, so keyboard users opened an empty edit panel (taskId: undefined). */
    onEditKey (t, e) {
      roleButtonActivate(() => this.openEdit(t), { stop: true }).call(this, e)
    },
    pinPickTabindex () {
      this.$nextTick(() => {
        if (!this.$el || typeof this.$el.querySelectorAll !== 'function') return
        this.$el.querySelectorAll('.rc-pick input').forEach(inp => inp.setAttribute('tabindex', '-1'))
      })
    },
    /** [D19] Open the embedded date picker for this row. Direct clicks on the overlaid input
     *  keep el-date-picker's own toggle; every other activation (label click / Enter / Space)
     *  synthesizes the same input click. */
    openPickDate (e) {
      const wrap = e.currentTarget
      const inp = wrap && wrap.querySelector ? wrap.querySelector('.rc-pick input') : null
      if (inp && e.target !== inp) inp.click()
    },
    isOverdue (t) {
      // W9 (2026-10-26): the "today" side of the comparison reads the reactive store owner
      // (todo.todayTimestamp, maintained by the store's setTodayTs across midnight) instead of
      // wall-clock dayjs() — comparison semantics unchanged (day-granular, same <
      return t.dayStart && dayjs(t.dayStart).startOf('day').valueOf() < this.$store.state.todo.todayTimestamp
    },
    /** Reference prepend copy: "no date" / "overdue M/D weekX" / "M/D weekX" */
    prependDate (t) {
      if (!t.dayStart) return this.$t('statsC.RecycleBin.noDate')
      const d = dayjs(t.dayStart).startOf('day')
      const wk = this.$t('statsD.DayDateStrip.wd' + d.day())
      // day-caliber (W94 F2): the "current year" side reads the store's reactive today owner, not wall clock
      const sameYear=d.year()===dayjs(this.$store.state.todo.todayTimestamp).year(); const label=sameYear ? this.$t('statsA.core.md',{m:d.month()+1,d:d.date()}) + ' ' + wk : d.format(FMT.cnFull)
      return (this.isOverdue(t) ? this.$t('statsC.RecycleBin.overdue') : '') + label
    },
    /** Recycle bin context menu: capabilities trimmed to restore (original date/today) + delete permanently, completing the last cell of the global ctx coverage matrix */
    rowCtx (t, e) {
      taskContextMenu(this, t, e,
        { recycle: true, edit: false, complete: false, move: false, tomato: false, copy: false, del: false },
        [
          { icon: 'calendar', label: this.$t('statsC.RecycleBin.btnRestoreDate'), fn: () => this.restore(t, false) },
          { icon: 'clock', label: this.$t('statsC.RecycleBin.btnRestoreToday'), fn: () => this.restore(t, true) },
          // D14-A15: the row buttons expose 4 actions but the menu only had 3 — add pick-date
          // restore by opening the row's embedded (tabindex-pinned) date picker
          { icon: 'calendar', label: this.$t('statsC.RecycleBin.btnPickDate'), fn: () => this.openRowPicker(t, e) },
          { icon: 'trash', label: this.$t('statsC.RecycleBin.btnPurge'), danger: true, fn: () => this.purge(t) }
        ])
    },
    async restore (t, patchToToday) {
      // Re-entrancy guard: a double-click fired restoreFromRecycle twice — the second run
      // re-derived dayStart from the already-restored row and double-toasted (or false-failed).
      if (!t || !t.taskId || this._restoringId === t.taskId) return
      this._restoringId = t.taskId
      // day-caliber (W94 F2): restore-to-today reads the store's reactive today owner (same source
      // as isOverdue above) instead of un-routed wall clock — an app open across midnight no longer
      // restores "to today" onto the previous calendar day before the midnight tick fires.
      const today = this.$store.state.todo.todayTimestamp
      try {
        // dispatch 必须等待成功再报喜:异步恢复可能失败(db 写入错误),失败走 catch 提示而非假成功
        // [restore single-path fix] the bin view restores through todo/restoreFromRecycle (not bare
        // todo/updateTodoFields), so every restore entry shares: the one-shot chip snapshot restore,
        // the deletedAt reset, verify-then-commit ordering and the B5 dangling-repeatId guard.
        // [dw-wave6 F1] restore-to-today still goes through the shared crossDayMovePatch (passed as
        // dayPatch): time-of-day on todoTime/reminderTime/reminderExtra anchored to the old day
        // travels to the new day instead of being hard-wiped to 00:00.
        await this.$store.dispatch('todo/restoreFromRecycle', {
          taskId: t.taskId,
          // [w36 F1] the legacy 'null' string sentinel is not a repeatId — passing it verbatim hit
          // the store's bare-truthy twin pre-check (REPEAT_TWIN_EXISTS) and cancelled the restore
          // of a plain task. Single judgment source: utils/confirm.js isRepeatTask.
          repeatId: isRepeatTask(t) ? t.repeatId : undefined,
          dayPatch: patchToToday ? crossDayMovePatch(t, today, dayStart) : undefined
        })
        this.$message.success(this.$t(patchToToday ? 'statsC.RecycleBin.restoredToToday' : 'statsC.RecycleBin.restored', { name: t.taskContent || this.$t('statsJ.TodoItem.untitled') }))
      } catch (e) {
        // [UX-E 2026-12-04] raw exception text no longer reaches the toast (short human prefix
        // only; key text request: 恢复失败，请重试) — the original error goes to the console.
        console.error('[recycle] restore failed:', e)
        this.$message.error(this.$t('statsC.RecycleBin.restoreFailedMsg'))
      } finally { this._restoringId = null }
    },
    /** Earlier-version "pick date": a transparent date picker embedded in the button; picking restores to that date */
    async pickDate (t, ts) {
      if (!ts) return
      // Same re-entrancy guard as restore() (d-wave 2026-10-14): a double-fire from the
      // calendar overlay dispatched restoreFromRecycle twice and double-toasted.
      if (!t || !t.taskId || this._restoringId === t.taskId) return
      this._restoringId = t.taskId
      const day = +dayjs(ts).startOf('day')
        // Same semantics as restore(): await the dispatch, success toast only on success, error toast on failure
        // [dw-wave6 F1] pick-date restore also via crossDayMovePatch (as dayPatch): scheduled/reminder
        // times keep their time-of-day on the picked day; fields anchored elsewhere stay untouched
        try {
          await this.$store.dispatch('todo/restoreFromRecycle', {
            taskId: t.taskId,
            // [w36 F1] same 'null'-sentinel guard as restore(): legacy plain tasks must not hit
            // the store's twin pre-check (single judgment source: isRepeatTask)
            repeatId: isRepeatTask(t) ? t.repeatId : undefined,
            dayPatch: crossDayMovePatch(t, day, dayStart)
          })
        this.$message.success(this.$t('statsC.RecycleBin.restoredToDate', { name: t.taskContent || this.$t('statsJ.TodoItem.untitled') }))
      } catch (e) {
        // [UX-E 2026-12-04] same de-raw rule as restore(): prefix-only toast, error to console
        console.error('[recycle] pick-date restore failed:', e)
        this.$message.error(this.$t('statsC.RecycleBin.restoreFailedMsg'))
      } finally { this._restoringId = null }
    },
    /** Clicking the item content = open the right-side edit panel (consistent with the app-wide "click row to edit"); field changes auto-save while keeping the deleted state */
    openEdit (t) {
      // Type guard (d-wave 2026-10-14): a caller passing a non-task (e.g. the raw key
      // event) must be a no-op, never an edit panel with taskId: undefined
      if (!t || !t.taskId) return
      this.$store.commit('ui/openEdit', t)
    },
    /** Check complete directly inside the recycle bin (keeps the deleted state, avoiding the three steps restore -> back to list -> check) — goes through the unified completion layer: subtask cascade/recurring renewal/undo toast share the same semantics as other pages */
    toggleComplete (t) {
      toggleCompleteWithUndo({ store: this.$store, message: m => this.$message(m), todo: t, announce: m => this.$announce && this.$announce(m) })
    },
    purge (t) {
      // [P2 fix] raw t.taskContent interpolated an empty title as an empty string; sibling toasts in this file fall back to the untitled label — same guard here
      // [F5 2026-10-21] named confirm button (btnPurge, existing key): the single-item permanent
      // delete must not show a generic "OK" while clear-all's dialogs are already action-named
      // [UX-B 2026-12-04] irreversible purge: title names the outcome (彻底删除), the confirm
      // button keeps its outcome name, and the DEFAULT FOCUS sits on 取消 — Enter can never fire
      // the purge (shared confirmDangerous helper, element-plus autofocus:false mechanics).
      confirmDangerous(this,
        this.$t('statsC.RecycleBin.purgeConfirm', { name: t.taskContent || this.$t('statsJ.TodoItem.untitled') }),
        this.$t('statsC.RecycleBin.btnPurge'),
        { type: 'error', confirmButtonText: this.$t('statsC.RecycleBin.btnPurge') }
      ).then(async () => {
        // Await the dispatch and converge only on success: purgeIds swallows per-id failures
        // (reportError is console-only), so a silent IPC failure used to leave the row in the
        // bin with no user-visible feedback at all.
        const r = await this.$store.dispatch('todo/purgeIds', [t.taskId])
        if (!r || !r.done.length) this.$message.error(this.$t('statsC.RecycleBin.purgeFailedMsg'))
      }).catch((e) => {
        // D14-A4: Element's confirm rejects with 'cancel'/'close' on user cancel — only those are
        // "cancelled"; anything else is a REAL dispatch/IPC failure and used to be swallowed by
        // the same catch (same filter as SettingsDataTab.purgeRecycle)
        // [UX-E 2026-12-04] prefix-only toast (the key text is already a complete sentence),
        // original error to the console.
        if (e !== 'cancel' && e !== 'close') {
          console.error('[recycle] purge failed:', e)
          this.$message.error(this.$t('statsC.RecycleBin.purgeFailedMsg'))
        }
      })
    },
    clearAll () {
      const list = this.list
      if (!list.length) return
      const n = list.length
      // Triple confirmation: 1) warning 2) prompt to type a keyword 3) final confirmation with Enter (guards against accidental triggers)
      // [UX-B 2026-12-04] steps 1 and 3 go through the shared confirmDangerous helper: default
      // focus = 取消, titles name the object (清空回收站), and the FINAL step's confirm button
      // names the outcome (彻底删除) instead of a bare 继续. Step 2 stays a $prompt (a prompt
      // focuses its input by design — typing IS the guard).
      confirmDangerous(this, this.$t('statsC.RecycleBin.clearConfirm', { n }), this.$t('statsC.RecycleBin.clearKeyword'), {
        type: 'error',
        confirmButtonText: this.$t('statsC.RecycleBin.continueText')
      }).then(() => this.$prompt(
        this.$t('statsC.RecycleBin.clearKeywordPrompt', { n, kw: this.$t('statsC.RecycleBin.clearKeyword') }),
        this.$t('statsC.RecycleBin.dangerAction'),
        { confirmButtonText: this.$t('statsC.RecycleBin.continueText'), cancelButtonText: this.$t('statsC.RecycleBin.cancelText') }
      )).then(({ value }) => {
        if (String(value || '').trim() !== this.$t('statsC.RecycleBin.clearKeyword')) {
          this.$message.warning(this.$t('statsC.RecycleBin.clearKeywordMismatch'))
          return Promise.reject(new Error('keyword-mismatch'))
        }
        return confirmDangerous(this, this.$t('statsC.RecycleBin.clearFinalConfirm', { n }), this.$t('statsC.RecycleBin.clearKeyword'), {
          type: 'error',
          confirmButtonText: this.$t('statsC.RecycleBin.btnPurge')
        })
      }).then(async () => {
        // Dedicated purgeAllRecycle: a single clear in the main process + event snapshot before clearing (the previous per-item hardDelete missed the snapshot semantics)
        // Await + converge on the returned flag: the action resolves (not rejects) when the purge
        // IPC fails, so firing the success toast unconditionally used to claim "cleared" while
        // every row was still in the bin (same wait-for-success rule as restore()).
        const ok = await this.$store.dispatch('todo/purgeAllRecycle')
        if (ok) this.$message.success(this.$t('statsC.RecycleBin.cleared', { n }))
        else this.$message.error(this.$t('statsC.RecycleBin.purgeFailedMsg'))
      }).catch((e) => {
        // D14-A4: swallow only the user-cancel rejections ('cancel'/'close' and the deliberate
        // keyword-mismatch reject); a real purgeAllRecycle failure must not be silenced
        if (e !== 'cancel' && e !== 'close' && !(e instanceof Error && e.message === 'keyword-mismatch')) {
          console.error('[recycle] clear-all failed:', e)
          this.$message.error(this.$t('statsC.RecycleBin.purgeFailedMsg'))
        }
      })
    },
    /** D14-A15: context-menu "pick date" — open the row's embedded date picker (the menu closes
     *  itself after exec, so a direct click on the hidden input reaches the user) */
    openRowPicker (t, e) {
      const row = e && e.target && e.target.closest ? e.target.closest('.todo-box-list-item') : null
      const inp = row && row.querySelector('.rc-pick input')
      if (inp) inp.click()
    }
  },

}
</script>
<style>/* Header icon: data-uri SVG had hardcoded fill=%23ccc (invisible on dark) — use mask + currentColor, same pattern as QuickAdd's calendar icon */
.recycle-page .icon-prepend{background-color:currentColor;-webkit-mask:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 16 16%22><circle cx=%228%22 cy=%228%22 r=%226%22/></svg>') no-repeat 50% / contain;mask:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 16 16%22><circle cx=%228%22 cy=%228%22 r=%226%22/></svg>') no-repeat 50% / contain}
/* [A12] alert date uses the danger token (the hardcoded #bd401e never adapted to dark); the dark
   override lightens it the same way the sibling .rc-danger-btn's dark rule lightens its background */
.datetime--alert{color:var(--danger-strong, #bd401e)}
html[data-theme="dark"] .datetime--alert{color:var(--danger, #f56c6c)}
.datetime--gray{color:var(--text-dim)}
/* 完成/标签/清单等页在条目右侧的悬停操作（恢复为未完成等），颜色取自设计稿 .btn-group .btn */
.row-btn{flex-shrink:0;align-self:center;margin-right:14px;padding:0;color:var(--brand-dark);font-size: var(--fs-sm);background:none;border:none;cursor:pointer;transition:all var(--dur-fast);opacity:0}
.row-btn:focus-visible{opacity:1}
/* 待办箱：分类圆点使用圆形图标（原为 font-awesome far/fas circle），此处由内联 SVG 承担 */
.todo-box-list-item__category-dot svg{width:12px;height:12px;display:block}
/* 回收站页头计数与危险按钮微调（颜色取自设计稿 var(--danger) 系） */
.rc-count{font-size: var(--fs-sm);color:var(--text-dim)}
.rc-danger-btn{color:var(--danger) !important;background-color:var(--danger-soft) !important}
/* 暗色:--danger-soft 不随主题翻转,同 CalendarView 修法补组件级覆盖 */
html[data-theme="dark"] .rc-danger-btn{background-color:rgba(245,108,108,.16) !important}
.rc-danger-btn:hover{color:var(--danger-strong) !important}
@keyframes trash-pulse { 50% { transform: scale(1.05); } }
</style>
