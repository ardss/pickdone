<template>

  <!-- eslint-disable vue/use-v-on-exact -- @keydown.up 与 @keydown.ctrl.up 并存是刻意设计(Ctrl+Up 双路由),
       加 .exact 会改变现有键位行为,且锚点测试锁定 @keydown.up.prevent 原文 -->
  <div class="td-item" :class="{'is-complete':todo.complete, selected, dragging, 'td-item--enter': entering, 'pd-hoverlink': hoverLink, ['prio-'+(todo.priority||0)]: (todo.priority||0)>0}"
       :draggable="!todo.complete"
       tabindex="0"
       @dragstart.stop="onDragStart" @dragover.stop.prevent="onDragOver" @dragleave.stop="onDragLeave"
       @drop.stop="onDrop" @dragend="onDragEnd"
       @click.stop="openEdit" @keydown.enter.prevent="openEdit" @contextmenu.stop.prevent="ctxMenu($event)"
       @keydown.ctrl.up.prevent="keyboardMove(-1)" @keydown.ctrl.down.prevent="keyboardMove(1)"
       @keydown.up.prevent="focusRow(-1)" @keydown.down.prevent="focusRow(1)"
       @keydown.shift.delete.prevent="quickDelete"
       :aria-keyshortcuts="todo.dayStart ? 'Control+ArrowUp Control+ArrowDown ArrowUp ArrowDown Shift+Delete' : 'ArrowUp ArrowDown Shift+Delete'">
       <!-- [maint-0924 A15] role=button demoted from the row to the title: a button role wrapping
            checkboxes/buttons is broken ARIA nesting; the row stays a focusable container for the
            shortcut keys (announced via aria-keyshortcuts), the "open" semantics live on the title -->
       <!-- Ctrl+Up/Down only reorders within the same day (keyboardMove no-ops for undated tasks), so the
            shortcut is only announced for dated tasks; Shift+Delete always applies -->
    <span class="td-check" :class="{on:todo.complete}" :style="todo.complete?{background:checkboxColor,borderColor:checkboxColor}:{}"
          role="checkbox" :aria-checked="todo.complete ? 'true' : 'false'" :aria-label="$t('statsE.TodoItem.markComplete')"
          tabindex="0" @click.stop="onCheckClick" @keydown="onCheckKey">
      <app-icon v-if="todo.complete" name="check" :size="12" class="td-check-svg"/>
    </span>
    <div class="td-body">
      <div class="td-title" :class="{'td-title--empty': !todo.taskContent}" :title="todo.taskContent"
           role="button" tabindex="0" :aria-label="$t('statsE.TodoItem.openTaskAria', { name: todo.taskContent || $t('statsE.TodoItem.untitled') })"
           @click.stop="openEdit" @keydown="onTitleKey">
        <!-- U-15: wire the search highlight (query prop existed but was never rendered; SearchView passes it) -->
        <!-- [J4 2026-10-22] the title renders the tag-stripped displayTitle: the #tag chips below
             already show every tag, and the old raw title echoed each token a second time on one row -->
        <span v-if="query" v-html="highlightedTitle"></span>
        <template v-else>{{ displayTitle }}</template>
      </div>
      <div v-if="todo.taskDescribe" class="td-desc" :style="descLineClamp">{{todo.taskDescribe}}</div>
      <div v-if="subtasks.length" class="td-subs">
        <div v-for="(s, si) in subtasks" :key="s.text + '#' + si" class="td-sub" role="checkbox"
             :aria-checked="s.checked ? 'true' : 'false'" tabindex="0"
             @click.stop="toggleSub(s)" @keydown="onSubKey(s, $event)">
          <span class="td-sub-check" :class="{on:s.checked}"><app-icon v-if="s.checked" name="check" :size="9"/></span>
          <span :class="{strike:s.checked}">{{s.text}}</span>
        </div>
      </div>
      <div class="td-meta">
        <!-- W23 (2026-10-31) list-row thumbnail: the old `img` computed (firstImageOfList) was dead
             code — a pasted-image task showed no trace in the list. Render ONE 28px rounded
             thumbnail + an overflow count badge. Beacon contract preserved: only urls passing
             isRenderableAttachmentUrl (local://) get a :src; synced remote metadata rows never
             render here. Broken loads fall back to the '！' placeholder (ep-img-broken twin). -->
        <span v-if="listThumbs.length" class="td-imgthumb" :class="{'is-broken': thumbBroken}"
              role="button" tabindex="0" :title="$t('statsJ.EditPanel.zoomImage')"
              :aria-label="$t('statsJ.EditPanel.zoomImage')"
              @click.stop="openEdit" @keydown="onTitleKey">
          <img :src="listThumbs[0].url" alt="" loading="lazy" @error="onThumbErr">
          <b v-if="listThumbs.length>1" class="td-imgthumb__n">{{ listThumbs.length }}</b>
        </span>
        <span v-if="todo.reminderTime>0 && !todo.complete" class="td-remind" :title="$t('statsE.TodoItem.reminderLabel')" :aria-label="$t('statsE.TodoItem.reminderLabel')">
          <app-icon name="clock" :size="14" class="td-ico"/>{{dayjs(todo.reminderTime).format(FMT.time)}}
        </span>
        <span v-if="subtasks.length" class="td-subprog" :class="{'td-subprog--done': subDone===subtasks.length}" :title="$t('statsE.TodoItem.subtaskProgress')" :aria-label="subDone+'/'+subtasks.length+' '+$t('statsE.TodoItem.subtaskProgress')">
          <app-icon name="list" :size="12"/>{{subDone}}/{{subtasks.length}}
        </span>
        <button v-for="tg in tags.slice(0,4)" :key="tg" class="td-tag" @click.stop="goTag(tg)">#{{tg}}</button>
        <!-- [component-r5] +N overflow badge for tags beyond the first 4 (title lists the hidden ones) -->
        <button v-if="tags.length>4" class="td-tag td-tag--more"
                :title="$t('statsE.TodoItem.moreTagsTip', { tags: tags.slice(4).join(', ') })"
                :aria-label="$t('statsE.TodoItem.moreTagsTip', { tags: tags.slice(4).join(', ') })"
                @click.stop="goTag(tags[4])">+{{ tags.length - 4 }}</button>
        <!-- Project badge (today view only, opt-in via project-badge): colored dot + project name, click navigates to the project detail view -->
        <button v-if="projCat" class="td-proj" :style="{ '--proj-c': projCat.categoryColor }"
                :title="$t('todayT.badgeTip', { name: projCat.categoryName })"
                :aria-label="$t('todayT.badgeTip', { name: projCat.categoryName })"
                @click.stop="goProject">
          <i class="td-proj-dot" aria-hidden="true"></i><span class="td-proj-name">{{ projCat.categoryName }}</span>
        </button>
        <app-icon v-if="isRepeat" name="repeat" :size="14" class="td-ico" :title="$t('statsE.TodoItem.repeatLabel')" :aria-label="$t('statsE.TodoItem.repeatLabel')"/>
        <app-icon v-if="fileCount" name="file" :size="14" class="td-ico" :title="fileCount+$t('statsE.TodoItem.attachmentsUnit')" :aria-label="fileCount+$t('statsE.TodoItem.attachmentsUnit')"/>
        <!-- [D15-B12] `todo.estimate` holds ACCUMULATED FOCUS MINUTES post-X2 (db-rows.js maps
             estimate: r.focusMinutes; bumpSnow increments minutes) — the old "pomodoro invested" title
             presented 25 focus minutes as 25 tomato rounds. The project pages sum the same field
             and label it minutes (statsB focusMin); the pill now uses the same single semantic. -->
        <span v-if="(todo.estimate||0)>0" class="td-snow" :title="$t('statsE.TodoItem.focusMinutesTitle', { n: todo.estimate })" :aria-label="$t('statsE.TodoItem.focusMinutesTitle', { n: todo.estimate })"><app-icon name="snow" :size="12"/>{{todo.estimate}}</span>
        <span v-if="(todo.priority||0)>0" class="td-prio" :class="'p'+todo.priority" :title="$t('statsE.TodoItem.priorityPrefix')+['',$t('statsJ.TodoItem.prioLow'),$t('statsJ.TodoItem.prioMedium'),$t('statsJ.TodoItem.prioHigh')][todo.priority||0]" :aria-label="$t('statsE.TodoItem.priorityPrefix')+['',$t('statsJ.TodoItem.prioLow'),$t('statsJ.TodoItem.prioMedium'),$t('statsJ.TodoItem.prioHigh')][todo.priority||0]">
          <i class="prio-flag"></i>{{['',$t('statsJ.TodoItem.prioLow'),$t('statsJ.TodoItem.prioMedium'),$t('statsJ.TodoItem.prioHigh')][todo.priority||0]}}
        </span>
        <!-- D14-A3: overdue fires only from TOMORROW backwards (day-level compare), matching
             milestones.js dueStateOf (days<0 = overdue) — a deadline today used to show the red
             chip all day while the project page showed the amber due-soon state -->
        <span v-if="todo.deadlineTs>0 && !todo.complete" class="td-deadline" :class="{overdue: deadlineOverdue}" :title="$t('statsJ.TodoItem.deadlineColon', { d: dayjs(todo.deadlineTs).format(FMT.dateTime) })" :aria-label="$t('statsJ.TodoItem.deadlineColon', { d: dayjs(todo.deadlineTs).format(FMT.dateTime) })">
          {{ $t('statsJ.TodoItem.deadlineSpace', { d: dayjs(todo.deadlineTs).format(FMT.cnDate) }) }}
        </span>
        <span v-if="cat && showDateBadge===false" class="td-cat" :style="{color:cat.categoryColor}">{{cat.categoryName}}</span>
        <!-- [win-bind T8] bound-window chip: click = bring the window back, ✕ = unbind -->
        <WinBindBadge :task-id="todo.taskId"></WinBindBadge>
      </div>
    </div>
    <!-- [c-wave 20261013] v-if guards only the date badge: the td-right container always renders, or undated
         rows (empty dateLabel in SearchView which passes show-date-badge unconditionally) lose the
         tomato capsule and quick-delete too. td-datetime itself guards dateLabel||timeLabel. -->

    <div v-if="showDateBadge" class="td-right">
      <!-- Integrated pomodoro control (user-finalized 2026-09-03): start segment + ledger segment in one capsule; clicking the capsule = select this task and arm start
           (setTomatoTimer's attach semantics, clicking again on the same task cancels); ledger detail lives in the edit panel/context menu, one single action per capsule -->
      <span class="td-tom" role="button" tabindex="0"
            :class="{ghost: todo.complete, active: $store.state.tomato.attachTodo && $store.state.tomato.attachTodo.taskId === todo.taskId}"
            :aria-pressed="$store.state.tomato.attachTodo && $store.state.tomato.attachTodo.taskId === todo.taskId ? 'true' : 'false'"
            :title="$t('statsE.TodoItem.togglePomodoroFocus')"
            @click.stop="setTomatoTimer" @keydown="onTomatoKey">
        <span class="td-tom__start">
          <app-icon name="timer" :size="13"/>
        </span>
        <span v-if="tomatoEstimateN>0" class="td-tom__count" :class="{overrun: tomatoActualN > tomatoEstimateN}"><span class="td-tom-pips" aria-hidden="true"><i v-for="n in Math.min(tomatoEstimateN,6)" :key="n" :class="{done: n<=tomatoActualN}"></i></span><span class="td-tom-n">{{ tomatoActualN }}/{{ tomatoEstimateN }}</span></span>
      </span>
      <button class="td-quick-del" :title="$t('statsE.TodoItem.moveToRecycleBin')" :aria-label="$t('statsE.TodoItem.moveToRecycleBin')"
              @click.stop.prevent="quickDelete">
        <app-icon name="trash" :size="14"/>
      </button>
      <div v-if="dateLabel || timeLabel" class="td-datetime" :style="{color:badgeColor}">{{dateLabel}}<span v-if="timeLabel" class="td-datetime__time">{{ timeLabel }}</span></div>
      <!-- Quick delete: appears on hover/keyboard focus (Microsoft To Do pattern), soft delete + undoable, no confirmation dialog -->
    </div>
  </div>
</template>

<script lang="ts">
/**
 * Todo item -- aligned with the todo-list-item reference: square checkbox / relaxed line spacing / thin separators / light gray on hover
 */
import {dayjs, formatDayLabel, parseSubtasks, isRenderableAttachmentUrl, subsCompleteTarget, FMT } from '../utils/core.js' // W23: firstImageOfList dropped — its computed was dead code, superseded by listThumbs
import { dateBadgeColor } from '../utils/core.js'
import { extractTags, highlightHTML, stripTagTokens } from '../utils/search.js'
import { deleteWithUndo, moveWithUndo } from '../utils/confirm.js'
import { toggleCompleteWithUndo } from '../utils/completeAction.js'
import { chkColor, neighborInList } from '../utils/taskRow.js'
import { getEstimate, ensureEstimate } from '../utils/tomatoEstimate.js'
import { normalizeSortMode } from '../utils/sortMode.js'
import { reorderScale } from '../../../shared/sort-core.mjs' // F-B2: reorder scale single source (the CLI's sortTask consumes the same module)
import { crossDayMovePatch, crossDayRevertPatch } from '../utils/crossDayMove.js' // [maint-0924 A1] shared cross-day rules
import { taskContextMenu } from '../utils/taskMenu.js' // [maint-0925 A16] one menu builder for all views
import { descLineClampStyle } from '../utils/descLines.js' // [B6 fix] consumes settings.todoDescriptionDisplayLineNumber
import { roleButtonActivate, roleCheckboxActivate } from '../utils/roleButtonKey.js' // [A8/A9] Space+Enter activation
import { isReleaseOutsideViewport, isCompletedDragRelease, isRejectedDropRelease } from '../utils/winbindGeometry.js' // [win-bind T8] pure release-point gate + [QA r1 #3] accepted-release gate + [QA r1-P1] rejected-release gate
import WinBindBadge from './WinBindBadge.vue' // [win-bind T8] bound-window chip in the meta strip
// [W62 F1] cross-highlight as LOCAL row state: the shared store hover field was a render
// dependency of every mounted row (one hover step re-rendered them all); rows now register in
// utils/hoverLink and only the rows whose flag flips re-render. Visible behavior unchanged
// (DayRail still owns the hover source of truth and broadcasts it here).
import { registerHoverRow, unregisterHoverRow } from '../utils/hoverLink.js'

// Module-level drag-in-progress flag: a document.querySelector('.td-item.dragging') on every
// dragover is O(document); this is set on dragstart and cleared on dragend/drop.
let dragActive = false
// D6 (P3 2026-10-22): set at dragstart when the current sort is non-custom (reorder writes are
// ignored there) — suppresses the drop-time duplicate of the sortIgnored toast in _writeSort;
// reset in onDragEnd, which always fires after a drag (drop included)
let dragSortBlocked = false
// [W82-F1 P2] same-day reorder comparator normalizer (same shape as expiryGroups.js): CLI/legacy
// rows can carry non-numeric taskSort; raw subtraction returned NaN and made Array.sort's order
// implementation-defined, so the dirty order was batch-written back by _writeSort. Missing
// taskSort -> -Infinity (bottom in desc order, same custom-mode fallback as sortMode.js).
const numOrTaskSort = v => (typeof v === 'number' && Number.isFinite(v)) ? v : -Infinity
// [QA r1-P1] Escape-key evidence for the dropEffect==='none' outside release. That value is
// ambiguous BY NATURE: an Esc cancel and a real release onto an OLE target that refuses
// text/move (mspaint & friends) both report 'none' at dragend — nothing inside the event
// object separates them (buttons is synthesized 0 in both, measured in QA r1 #3). Live probe
// 2026-10-29 (isolated instance + real SendInput drags): an Esc cancel delivers the Escape
// keydown/keyup to the drag-source DOM ~12ms AFTER dragend (Chromium re-routes the OLE
// drag-loop keys once the modal loop exits), while a rejected real release delivers no key
// events at all. Capture-phase document tracker, armed once per renderer session; a key seen
// BEFORE this drag's dragstart (last row's cancel, a closed dialog) must not poison this drag,
// hence the dragStartedAt baseline recorded in onDragStart.
let lastEscKeyAt = -Infinity
let dragStartedAt = 0
function escKeyTracker (e) { if (e && e.key === 'Escape') lastEscKeyAt = performance.now() }
try {
  document.addEventListener('keydown', escKeyTracker, true)
  document.addEventListener('keyup', escKeyTracker, true)
} catch (err) { /* non-DOM host (source-anchor tests never execute this module) — tracker stays inert */ }

// [maint-0924 A1] Cross-day move patch builder moved to utils/crossDayMove.js (single source now
// shared with DayDeck.onDrop and TodoBoxView.batchToday — same time-of-day preservation rules,
// plus reminderExtra shifting); imported below.

export default {
  name: 'TodoItem',
  components: { WinBindBadge }, // [win-bind T8] locally registered: today/list views only (scope freeze)
  props: {
    todo: { type: Object, required: true },
    groupKey: { type: String, default: '' },
    query: { type: String, default: '' },
    showDateBadge: { type: Boolean, default: true }, // most list views in the project baseline show the date in the right column
    // Project association badge: opt-in (today view only) so every other list renders exactly as before
    projectBadge: { type: Boolean, default: false }
  },
  data () { return { dragging: false, dropAfter: false, entering: false, thumbBroken: false, hoverLink: false } },
  watch: {
    // [W62 F1] v-for reuse can swap the row's task: rebind the hover registration to the new id
    // (typeof guards: import-stripping component-eval test harnesses define neither helper)
    'todo.taskId' () {
      if (typeof unregisterHoverRow === 'function') unregisterHoverRow(this)
      if (typeof registerHoverRow === 'function') registerHoverRow(this)
    },
    // W23: when the row's attachment metadata changes (upload lands, sync arrives), re-arm the
    // broken-placeholder state so a healed url re-renders its thumbnail.
    'todo.image' () { this.thumbBroken = false },
    // New task entrance animation: "drops into" the today group from the quick-add bar
    '$store.state.todo.recentlyAddedTaskId': {
      immediate: true,
      handler (id) {
        if (id && id === this.todo.taskId) {
          this.entering = true
          clearTimeout(this._enterTimer)
          this._enterTimer = setTimeout(() => { this.entering = false }, 1500)
        }
      }
    }
  },
  beforeUnmount () {
    clearTimeout(this._enterTimer)
    if (typeof unregisterHoverRow === 'function') unregisterHoverRow(this) // [W62 F1] dead rows must not receive hover flips
  },
  mounted () {
    // [win-bind T8] hydrate task↔window bindings once per renderer session (the store action
    // itself is session-once guarded — every row dispatching here is fine)
    this.$store.dispatch('winbind/initFromList')
    // [W62 F1] local-state cross-highlight (see import note); typeof-guarded for the
    // import-stripping component-eval test harnesses
    if (typeof registerHoverRow === 'function') registerHoverRow(this)
  },
  computed: {
    cat () { return this.$store.getters['category/byId'](this.todo.categoryId) },
    // D14-A3: deadline chip red only when the due DAY has passed (dueStateOf semantics: days<0
    // = overdue; today = due-soon) — the old `deadlineTs < Date.now()` fired on the due day itself
    // [w19 midnight fix]: the "today" side reads the reactive store owner (todo.todayTimestamp,
    // maintained by setTodayTs across midnight — same W9 caliber as RecycleBinView.isOverdue)
    // instead of a bare dayjs(): a wall-clock read has no reactive dependency, so this computed
    // cached its pre-midnight value and the red chip never appeared after the day flipped.
    deadlineOverdue () {
      if (!(this.todo.deadlineTs > 0) || this.todo.complete) return false
      return dayjs(this.todo.deadlineTs).startOf('day').valueOf() < this.$store.state.todo.todayTimestamp
    },
    // [B6 fix] the "Description visible lines" slider (todoDescriptionDisplayLineNumber) had a settings
    // UI but no consumer — the description never clamped. Apply the configured clamp to .td-desc.
    descLineClamp () { return descLineClampStyle(this.$store.state.settings.todoDescriptionDisplayLineNumber) },
    // Resolved project for this task's category (null unless the category is flagged as a project and the badge is enabled).
    // Module gate first (nav-gate authority: projects ride on showProjectsModule alone) — with the
    // module off there is no badge, and goProject's !projCat guard keeps the row un-navigable
    projCat () {
      if (!this.$store.state.settings.showProjectsModule) return null
      if (!this.projectBadge) return null
      const forTask = this.$store.getters['projectV2/forTask']
      const byId = this.$store.getters['projectV2/byId']
      const pid = forTask && this.todo.taskId ? forTask(this.todo.taskId) : null
      if (pid && byId) {
        const p = byId(pid)
        if (p) return { categoryId: p.projectId, categoryName: p.name, categoryColor: p.color || '#0f9d8f', isV2: true }
      }
      if (!this.todo.categoryId) return null
      const projects = this.$store.getters['category/projects'] || []
      return projects.find(p => p.categoryId === this.todo.categoryId) || null
    },
    /* U8: lazy read-through — first render of an id memoizes one getMeta; the reactive state update
       re-evaluates this computed when the fetch lands. Boot no longer scans all task ids. */
    tomatoEstimateN () { ensureEstimate(this.todo.taskId); return getEstimate(this.todo.taskId) },
    /* Pomodoro ledger: pomodoros already invested in this task (attributed by record, abandoned excluded) — list item = unit of outcome, tomato = currency of workload (design-final) */
    tomatoActualN () {
      const id = this.todo.taskId
      if (!id) return 0
      return this.$store.getters['tomato/actualCountByTask'].get(id) || 0
    },
    checkboxColor () { return chkColor(this.$store, this.todo) },
    // [w19 midnight fix] same reactive-today caliber as deadlineOverdue above: the label's
    // "today/yesterday/tomorrow" comparison now reads todo.todayTimestamp instead of Date.now(),
    // so the badge re-renders at rollover instead of showing a stale "today" all next day.
    dateLabel () { return formatDayLabel(this.todo.dayStart || this.todo.todoTime, this.$store.state.todo.todayTimestamp, this.$t.bind(this)) },
    // UX walk 2026-10-12: NL quick-add stores a clock time ("周四下午3点" → todoTime 15:00) but the
    // row only showed the date, so the time looked silently dropped. Surface the time-of-day when
    // the timestamp carries one (all-day tasks are midnight → no label).
    timeLabel () {
      const t = this.todo && this.todo.todoTime
      if (!t) return ''
      const d = dayjs(t)
      return (d.hour() || d.minute()) ? d.format('HH:mm') : ''
    },

    badgeColor () { return dateBadgeColor(this.todo, this.$store) },
    subtasks () { return parseSubtasks(this.todo.subtasks) },
    subDone () { return this.subtasks.filter(s => s.checked).length },
    // W23: replaced the dead `img` computed (firstImageOfList result never rendered). The thumb
    // list keeps ONLY renderable (local://) attachment urls — synced remote metadata rows keep the
    // beacon contract (no :src, never fetched) and simply don't show here. First entry renders,
    // the count badge carries the overflow.
    listThumbs () {
      let arr = null
      try { arr = JSON.parse(this.todo.image || 'null') } catch (e) { arr = null }
      if (!Array.isArray(arr)) return []
      return arr.filter(x => x && isRenderableAttachmentUrl(x.url))
    },
    fileCount () { try { return JSON.parse(this.todo.files || '[]').length } catch { return 0 } },
    tags () { return extractTags(this.todo.taskContent, this.todo.taskDescribe) },
    // [J4 2026-10-22] the visible title drops the tag tokens (the chips below already show them);
    // an only-tag title falls back to the raw content so the row never goes blank. The tooltip
    // (:title) and aria-label keep the full raw content.
    displayTitle () {
      const raw = this.todo.taskContent
      if (!raw) return this.$t('statsE.TodoItem.untitled')
      return stripTagTokens(raw) || raw
    },
    // U-15: escape+wrap the query match (highlightHTML escapes first, safe for v-html)
    highlightedTitle () { return highlightHTML(this.displayTitle, this.query) },
    selected () { const ed = this.$store.state.ui.rightSidebarTodoEdit; return ed.visible && ed.taskId === this.todo.taskId },
    isRepeat () { return !!(this.todo.repeatId && this.todo.repeatId !== 'null') },
    hasExtras () {
      return (this.todo.reminderTime > 0 && !this.todo.complete) || this.isRepeat ||
             this.fileCount > 0 || (this.todo.estimate || 0) > 0
    }
  },
  methods: {
    /* W23: thumbnail load failure → '！' placeholder (same contract as EpAttachments.onImgErr),
       not Chromium's broken-image glyph */
    onThumbErr () { this.thumbBroken = true },
    /* [A8] checkbox keys: Space + Enter both toggle, stop so the row's own activation doesn't double-fire */
    onCheckKey: roleCheckboxActivate(function (e) { this.onCheckClick(e) }),
    /* [A8] subtask checkboxes: factory re-created per event is fine (cheap closure); `this` is the component */
    onSubKey (s, e) {
      roleCheckboxActivate(function () { this.toggleSub(s) }).call(this, e)
    },
    /* [A9] title button + tomato capsule: Space joins Enter as activation keys */
    onTitleKey: roleButtonActivate(function (e) { this.openEdit(e) }, { stop: true }),
    onTomatoKey: roleButtonActivate(function (e) { this.setTomatoTimer(e) }, { stop: true }),
    /* ===== Drag sorting (midpoint insertion into taskSort, aligned with the task_sort reference semantics) ===== */
    onDragStart (e) {
      // W53 F1: the module flags only reset in onDragEnd — when dragend is lost (the source row
      // is deleted or moved out of the DOM mid-drag by a sync reorder), the stale dragActive
      // short-circuits every dragover and a stale dragSortBlocked eats both the reorder and the
      // ignore toast of the NEXT drag. Reset both unconditionally here: every drag starts clean,
      // then the flags are armed for this drag's mode.
      dragActive = false
      dragSortBlocked = false
      // D6 (P3 2026-10-22): taskSort only matters in the 'custom' sort (see _writeSort) — announce
      // the ignore at drag START (none drop effect + one toast) instead of only after the row
      // snaps back on drop. The flag suppresses the drop-time duplicate in _writeSort.
      if (normalizeSortMode(this.$store.state.settings.sortMode) !== 'custom') {
        e.dataTransfer.dropEffect = 'none'
        dragSortBlocked = true
        if (this.$message) this.$message.info(this.$t('statsH.main.sortIgnored'))
      }
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', this.todo.taskId)
      this.dragging = true
      dragActive = true
      dragStartedAt = performance.now() // [QA r1-P1] baseline: an Escape seen before this drag is not this drag's cancel
    },
    onDragOver (e) {
      if (!dragActive) return
      e.preventDefault()
      if (dragSortBlocked) { e.dataTransfer.dropEffect = 'none'; return } // D6: no reorder affordance in non-custom sorts
      e.dataTransfer.dropEffect = 'move'
      const rect = this.$el.getBoundingClientRect()
      this.dropAfter = (e.clientY - rect.top) > rect.height / 2
      // 插入指示线走伪元素类(见 base.css 拖拽排序语言),不再改边框色
      this.$el.classList.toggle('drag-below', this.dropAfter)
      this.$el.classList.toggle('drag-above', !this.dropAfter)
    },
    onDragLeave () { this.$el.classList.remove('drag-above', 'drag-below') },
    onDragEnd (e) {
      this.$el.classList.remove('drag-above', 'drag-below'); this.dragging = false; dragActive = false; dragSortBlocked = false
      // [win-bind T8] dragend fires on the source row after ANY native-dnd release, including
      // outside this window (no drop event arrives then, so reorder is naturally skipped).
      // Release OUTSIDE the window bounds = bind intent; inside (or Esc-drag-back) keeps the
      // original behavior untouched. The gate is a pure predicate; cancel semantics (button still
      // down / desktop / own window) are resolved by the main process and cancel silently.
      // [QA r1 #3] isCompletedDragRelease (dropEffect === 'move') is the ACCEPTED-release fast
      // path: an Esc-cancelled drag reports 'none', and the identify would race a fast
      // Esc→release — so the accepted case is dispatched with zero extra ceremony.
      // [QA r1-P1] the 'none' case is NO LONGER a hard no-op: dropEffect is negotiated with the
      // OLE drop target under the cursor, so a REAL release onto a target that refuses text/move
      // (mspaint & friends — the whole class of non-text drop targets) also reports 'none',
      // which used to make the bind silently dead there. The dispatch still leaves immediately
      // (identify snapshots the cursor while it is still at the release point, and the main
      // process's buttonDown probe still catches a cancel while the button is held); the store
      // then holds that snapshot for a short re-check window during which the Esc evidence
      // recorded by the module-level tracker above decides cancelled-vs-completed (Escape keydown
      // arrives ~12ms after dragend on a cancel; never on a rejected release).
      if (e && isReleaseOutsideViewport(e, window) && isCompletedDragRelease(e)) this.$store.dispatch('winbind/releaseOutside', { taskId: this.todo.taskId })
      else if (e && isReleaseOutsideViewport(e, window) && isRejectedDropRelease(e)) this.$store.dispatch('winbind/releaseOutside', { taskId: this.todo.taskId, wasCancelled: () => lastEscKeyAt >= dragStartedAt })
    },
    async onDrop (e) {
      e.preventDefault()
      dragActive = false
      // dragend only fires on the dragged source row: the drop-target row must clear its own
      // insertion-indicator classes here, or the line stays on the list until the next dragover
      this.$el.classList.remove('drag-above', 'drag-below')
      const draggedId = e.dataTransfer.getData('text/plain')
      if (!draggedId || draggedId === this.todo.taskId) return
      const st = this.$store.state.todo
      const dragged = st.todoList.find(t => t.taskId === draggedId)
      const target = this.rawOf()
      if (!dragged || !target) return
      // [W54 F1] c-wave contract "completed tasks are immovable": the cross-day reschedule path
      // (MatrixGrid/taskMenu/keyboardMove all guard) leaked here — a done row must not be
      // reschedulable by dropping it onto another day's group.
      if (dragged.complete) return
      // Cross-day drag = reschedule the task to the target day (e.g. yesterday's unfinished task -> drag into the today group)
      if ((dragged.dayStart || 0) !== (target.dayStart || 0)) {
        const newDay = target.dayStart || +dayjs().startOf('day')
        // [W82-F1 P3] dropping a dated row onto a NO-DATE row: newDay falls back to today, which
        // can equal the dragged row's own dayStart (same-day) — the "move" was then a no-op write
        // that still announced "moved to <today>". A genuine no-date -> today move keeps working
        // (missing dayStart -> 0 !== newDay). Silent return: no write, no toast.
        if (newDay === (dragged.dayStart || 0)) return
        // Preserve the task's time-of-day: todoTime/reminderTime/reminderExtra follow the new day only when they
        // were anchored to the old day; a real datetime (e.g. 14:30) must survive the move
        // (mirrors DayDeck.onDrop semantics)
        const startOf = ts => +dayjs(ts).startOf('day')
        const patch = crossDayMovePatch(dragged, newDay, startOf)
        const revertPatch = crossDayRevertPatch(dragged, patch)
        // Unified exit moveWithUndo (hover pauses / ✕ closes); the hand-rolled $message version was removed (interaction contract ①)
        moveWithUndo(this, {
          label: this.$t('statsJ.TodoItem.movedTo', { d: dayjs(newDay).format(FMT.cnDate) }),
          apply: () => this.$store.dispatch('todo/updateTodoFields', { taskId: dragged.taskId, patch }),
          revert: () => this.$store.dispatch('todo/updateTodoFields', { taskId: dragged.taskId, patch: revertPatch })
        })
        return
      }
      // Take the same-day ordered list; after reordering, refresh taskSort for the affected segment via the midpoint algorithm (one batched DB write)
      const list = st.todoList
        .filter(t => !t.delete && !t.complete && t.dayStart === target.dayStart)
        .sort((a, b) => numOrTaskSort(b.taskSort) - numOrTaskSort(a.taskSort))
      const from = list.findIndex(t => t.taskId === draggedId)
      const to = list.findIndex(t => t.taskId === target.taskId)
      if (from < 0 || to < 0) return
      // dropAfter draws the "insert below" indicator, so honor it: arguments evaluate left-to-right,
      // the inner splice(at `from`) runs first — when `from` < `to` the target shifts up by one, so
      // plain `to` already lands after it; otherwise offset by +1/-1 explicitly.
      const insertAt = this.dropAfter
        ? (from < to ? to : to + 1)
        : (from < to ? to - 1 : to)
      list.splice(insertAt, 0, list.splice(from, 1)[0])
      this._writeSort(list)
    },
    /** Batch midpoint write of taskSort in the new order.
     *  P2-4 (maint/dw 2026-09-23): taskSort only drives order in the "custom" manual sort — in
     *  created/difficulty modes computeViews re-sorts every rebuild, so the row visibly snapped
     *  straight back while the UI announced "moved". Same honest-guard as pinEvent (main.js D6-F5):
     *  non-custom modes show the ignore hint and skip the write. Covers drag-drop too (onDrop
     *  funnels through here). Returns false when the write was blocked. */
    _writeSort (list) {
      if (normalizeSortMode(this.$store.state.settings.sortMode) !== 'custom') {
        // [maint-0924 A4] dedicated copy: this guard also fires for drag/keyboard REORDERING, which has nothing to do with pinning
        // D6 (P3 2026-10-22): a drag that STARTED in a non-custom sort already announced the ignore
        // (dragstart toast) — suppress the drop-time duplicate; the keyboard path still announces here
        if (!dragSortBlocked && this.$message) this.$message.info(this.$t('statsH.main.sortIgnored'))
        return false
      }
      // F-B2 (dw wave 3): the 9999→-9999 linear scale moved to shared/sort-core.mjs reorderScale —
      // single source with the CLI's sortTask (moveWithin); arithmetic unchanged.
      const scores = reorderScale(list.length)
      const updates = []
      list.forEach((t, idx) => {
        if (Math.abs(scores[idx] - t.taskSort) > 0.01) updates.push({ taskId: t.taskId, taskSort: scores[idx] })
      })
      if (updates.length) this.$store.dispatch('todo/reorderTodos', updates)
      return true
    },
    /** Keyboard sorting alternative (WCAG 2.1.1): Ctrl+Up/Down is equivalent to drag sorting, moving only within the same day */
    keyboardMove (dir) {
      const st = this.$store.state.todo
      const raw = this.rawOf()
      if (!raw || raw.delete || raw.complete || !raw.dayStart) return
      const list = st.todoList
        .filter(t => !t.delete && !t.complete && t.dayStart === raw.dayStart)
        .sort((a, b) => numOrTaskSort(b.taskSort) - numOrTaskSort(a.taskSort))
      const i = list.findIndex(t => t.taskId === raw.taskId)
      const j = i + dir
      if (i < 0 || j < 0 || j >= list.length) return
      list.splice(j, 0, list.splice(i, 1)[0])
      if (!this._writeSort(list)) return // blocked by the non-custom guard (hint toast already shown): no false "moved" announce
      // Standalone complete sentence (moving is not a completion): concatenating donePrefix produced the English malapropism "Completed Moved down: xxx"
      if (this.$announce) this.$announce(this.$t(dir > 0 ? 'statsJ.TodoItem.moveDownAnnounce' : 'statsJ.TodoItem.moveUpAnnounce', { t: raw.taskContent || '' }))
    },
    /** D4-keyboard fix (2026-10-02): plain ArrowUp/ArrowDown moves FOCUS between rows (roving
     *  focus over the rendered .td-item list, scoped to the current view container so it never
     *  jumps into another widget). Each row previously cost 5 Tab stops with no arrow navigation
     *  at all; Ctrl+Up/Down keeps its move-the-row meaning, Enter on a row opens the editor. */
    focusRow (dir) {
      const host = (this.$el && this.$el.closest) ? (this.$el.closest('.view-page') || this.$el.closest('.page') || this.$el.ownerDocument) : null
      if (!host) return
      const rows = Array.from(host.querySelectorAll('.td-item'))
      const next = neighborInList(rows, this.$el, dir)
      if (next) next.focus()
    },
    onCheckClick (e) {
      e.stopPropagation()
      this.$el.classList.add('pop')
      // Capture the el reference: if the row is re-rendered or the route unmounts within 260ms, this.$el is already null and a dangling callback would throw uncaught
      const el = this.$el
      setTimeout(() => { if (el) el.classList.remove('pop') }, 260)
      toggleCompleteWithUndo({ store: this.$store, message: this.$message, todo: this.rawOf(), fromEl: this.$el, announce: this.$announce })
    },
    rawOf () {
      return this.$store.state.todo.todoList.find(t => t.taskId === this.todo.taskId) ||
             this.$store.state.todo.recycleList.find(t => t.taskId === this.todo.taskId) || this.todo
    },
    /** Reference setTomatoTimer: clicking the same task cancels, otherwise selects */
    setTomatoTimer () {
      const st = this.$store.state.tomato
      // Must go through tomato/attach (which includes patch persistence + cross-window broadcast): mutating state directly does not write localStorage,
      // so the float window would miss the attach, it would be lost after restart, and float window completion bookkeeping would lack focus context
      const attach = st.attachTodo && st.attachTodo.taskId === this.todo.taskId
        ? null
        : this.todo.taskId
      this.$store.dispatch('tomato/attach', attach)
    },
    // Right-click quick day move: change the date to yesterday/today (dayStart is derived by updateTodoFields)
    // [maint-0925 A1] single patch source: goes through crossDayMovePatch like the drag path, so a
    // task scheduled at 14:30 keeps its 14:30 after "postpone to tomorrow" and its reminder is not
    // orphaned on the old day (the hand-written { todoTime: target } patch used to wipe both).
    moveDay (offset) {
      const cur = this.rawOf()
      // [w17] base prefers the task's own dayStart: a PURE-DATE task (dayStart in the future, no
      // todoTime) "+1 day" used to be Math.max-pulled back to tomorrow (direction inverted) because
      // the base defaulted to bare today, ignoring the scheduled date.
      const base = cur.dayStart
        ? dayjs(cur.dayStart)
        : (cur.todoTime ? dayjs(cur.todoTime) : dayjs().startOf('day'))
      const target = offset === 0
        ? +dayjs().startOf('day')
        // Postpone: at least to tomorrow; unexpired tasks are pushed forward from their original date
        : Math.max(+dayjs().add(offset, 'day').startOf('day'), +base.add(offset, 'day').startOf('day'))
      const startOf = ts => +dayjs(ts).startOf('day')
      const patch = crossDayMovePatch(cur, target, startOf)
      const revertPatch = crossDayRevertPatch(cur, patch)
      moveWithUndo(this, {
        // [D17-DOM4] honest copy: the postpone target is max(today+1, base+1), so for a task not
        // scheduled today it lands on ITS next day, not "tomorrow" — announce the real date
        // (reuses the existing movedTo key with date interpolation; movedToToday stays accurate)
        label: offset === 1 ? this.$t('statsJ.TodoItem.movedTo', { d: dayjs(target).format(FMT.cnDate) }) : this.$t('statsJ.TodoItem.movedToToday'),
        apply: () => this.$store.dispatch('todo/updateTodoFields', {
          taskId: cur.taskId,
          patch: { ...patch, status: 'update' }
        }),
        revert: () => this.$store.dispatch('todo/updateTodoFields', {
          taskId: cur.taskId,
          patch: { ...revertPatch, status: 'update' }
        })
      })
    },
    openEdit () {
      const raw = this.rawOf()
      // Clicking an already-selected item = toggle collapse/expand (clicking the same item while collapsed must expand it again)
      if (this.selected) {
        const st = this.$store.state.ui.rightSidebarTodoEdit
        this.$store.commit(st.collapsed ? 'ui/expandEdit' : 'ui/collapseEdit')
        return
      }
      this.$store.commit('ui/openEdit', raw)
    },
    ctxMenu (e) {
      // [maint-0925 A16] the hand-copied item list drifted from buildTaskMenu (this copy lacked the
      // shared guards and duplicated copy/delete verbatim). One builder for all views; view-specific
      // rows (reorder / repeat-scope delete) ride in as `extra`, tomato stays off the row menu.
      taskContextMenu(this, this.rawOf(), e, { tomato: false, recycle: !!this.todo.delete, winbind: true }, [
        (!this.todo.complete && this.todo.dayStart) ? { icon: 'chevron-up', label: this.$t('statsE.TodoItem.moveUp'), fn: () => this.keyboardMove(-1) } : null,
        (!this.todo.complete && this.todo.dayStart) ? { icon: 'chevron-down', label: this.$t('statsE.TodoItem.moveDown'), fn: () => this.keyboardMove(1) } : null,
        this.isRepeat ? { icon: 'repeat', label: this.$t('statsE.TodoItem.repeatDeleteMenu'), fn: () => this.$store.commit('ui/askRepeatDelete', this.todo.taskId), danger: true } : null
      ].filter(Boolean))
    },
    /** End-of-row trash quick delete (shared by hover icon / Delete key): same semantics as the context menu.
     *  Recurring task deletion has a dedicated confirm dialog (askRepeatDelete) that must not be bypassed */
    quickDelete () {
      if (this.isRepeat) { this.$store.commit('ui/askRepeatDelete', this.todo.taskId); return }
      deleteWithUndo(this, this.$store, this.rawOf())
    },
    goTag (t) { this.$router.push({ name: 'todo-list-tag', params: { id: t } }).catch(() => {}) },
    // Project badge click -> project detail view (route param id = categoryId, ProjectView reads Number(params.id))
    goProject () {
      if (!this.projCat) return
      this.$router.push({ name: 'todo-list-project', params: { id: this.projCat.categoryId } }).catch(() => {})
    },
    // [A5] the optimistic checkbox flip is now guarded: a failed write reverts s.checked and toasts
    // (same failure semantics as EditPanel's saveFailed banner) instead of leaving the UI lying.
    async toggleSub (s) {
      s.checked = !s.checked
      try {
        await this.$store.dispatch('todo/updateTodoFields', { taskId: this.todo.taskId, patch: { subtasks: JSON.stringify(this.subtasks) } })
      } catch (e) {
        s.checked = !s.checked
        // [UX-audit row 11] keep the short human prefix; the raw exception goes to the console
        console.error('[TodoItem] subtask save failed:', e)
        if (this.$message) this.$message.error(this.$t('statsE.TodoItem.subSaveFailed'))
        return
      }
      // [maint-0924 A5] read-screen feedback for the toggle itself (the parent-linkage announce
      // below only fires when the flip completes/uncompletes the WHOLE task, not on plain toggles)
      if (this.$announce) this.$announce(this.$t(s.checked ? 'statsE.TodoItem.subCheckedAnnounce' : 'statsE.TodoItem.subUncheckedAnnounce', { s: s.text }))
      // Subtask <-> parent linkage: all completed -> parent auto-completes; unchecking any subtask under a completed parent -> parent returns to incomplete
      const target = subsCompleteTarget(this.subtasks, this.todo.complete)
      if (target !== null) {
        // 两分支同体合并(2026-09-04 三轮扫荡:if/else if 逐字相同=复制粘贴僵尸);联动走统一完成出口带撤销 toast
        toggleCompleteWithUndo({ store: this.$store, message: this.$message, todo: this.rawOf(), announce: m => this.$announce && this.$announce(m) })
      }
    }
  },

}
</script>
<style>/* Completed-check app-icon: white stroke on the colored checkbox + the same 250ms draw-in
   the old inline polyline had (td-check-draw keyframes live in base.css; dash 24 covers the
   ~23-unit check path so the dashoffset animation reveals it fully) */
.td-check .td-check-svg { color: #fff; }
.td-check .td-check-svg path { stroke-dasharray: 24; stroke-dashoffset: 24; animation: td-check-draw .25s cubic-bezier(.2, .8, .2, 1) .06s forwards; }
/* 11. 待办 meta 徽章（日期/标签）hover 色过渡 */
.td-meta .td-ico, .td-datetime, .sn-badge { transition: color var(--dur-fast), background-color var(--dur-fast); }
/* 行内时刻（NL 快捷输入带入的 todoTime 时刻）：与日期同排、稍加字重区分 */
.td-datetime__time { margin-left: 4px; font-weight: 600; }
/* ==================== 3. TodoItem 条目微交互 ==================== */
/* 整行选中高亮：设计稿 .todo-list-item--selected{background-color:#f5fafb}
   （base.css 用的是 brand-light，这里对齐设计稿） */
.td-item.selected, .td-item.selected:hover { background-color: var(--hover-bg, #f5fafb); }
.td-meta .td-ico, .td-meta .td-snow {
  opacity: 0; transition: opacity var(--dur-mid) cubic-bezier(.4, 0, .2, 1);
}
/* [c-wave 20261013] td-meta 元信息显影契约与 base.css 的 .td-remind .td-ico/.td-quick-del 对齐:
   重复/附件图标与专注分钟胶囊原本 opacity:0 且 hover/键盘焦点都不显影(永久隐身) */
.td-item:hover .td-meta .td-ico, .td-item:focus-within .td-meta .td-ico,
.td-item:hover .td-meta .td-snow, .td-item:focus-within .td-meta .td-snow { opacity: 1; }
/* —— 4. 主列表条目：设计稿 .todo-list-item[scoped]
      padding:10px 15px 10px 28px transition all .3s cubic-bezier(.23,1,.32,1) —— */
.td-item { padding: 10px 15px 10px 28px; transition: all var(--dur-slow) cubic-bezier(.23, 1, .32, 1); }
/*（重复声明已并入上方主规则）*/

/* 番茄一体控件(2026-09-03用户定稿):开始段+账目段同舱胶囊,替代散装的btn-tomato+td-tomcount
   (旧td-tomcount无样式继承杂色红#D9534F与删除同色太有攻击性)。hover整舱品牌高亮,
   专注附着中整舱品牌色;账目段显示 pips+0/1 可点开账目弹窗;完成后整舱ghost占位 */
.td-right .td-tom {
  display: inline-flex; align-items: center; min-height: 28px;
  border: 1px solid var(--line); border-radius: var(--radius-pill); background: var(--gray-bg);
  overflow: hidden; cursor: pointer; user-select: none;
  transition: border-color var(--dur-fast), background-color var(--dur-fast);
}
.td-right .td-tom:hover { border-color: var(--brand); background: var(--brand-light); }
.td-right .td-tom.active { border-color: var(--brand); background: var(--brand-light); }
.td-right .td-tom.active .td-tom__start { color: var(--brand); }
.td-right .td-tom.ghost { visibility: hidden; pointer-events: none; }
/* The capsule belongs to TodoItem, not Onboarding; make the icon centered
   with or without its optional ledger count (symmetrical 28px hit area). */
.td-right .td-tom__start {
  display: inline-flex; align-items: center; justify-content: center;
  box-sizing: border-box; width: 28px; min-width: 28px; height: 26px;
  padding: 0; flex-shrink: 0; color: var(--text-3);
}
.td-right .td-tom__count {
  display: inline-flex; align-items: center; gap: var(--space-1);
  align-self: stretch; padding: 0 7px 0 5px;
  font-size: var(--fs-xs); color: var(--text-3); border-left: 1px solid var(--line);
  font-variant-numeric: tabular-nums;
}
.td-right .td-tom__count.overrun {
  color: var(--danger, #e05252);
  background: color-mix(in srgb, var(--danger, #e05252) 10%, transparent);
}
/* 番茄预估胶囊（自重构分支移植的功能点） */
.td-right .td-tom-est { display: inline-flex; align-items: center; gap: 2px; font-size: var(--fs-sm); color: var(--brand); background: var(--brand-light); border-radius: var(--radius-pill); padding: 1px 7px; margin-right: 6px; }
/* ===== Project badge (today view only, opt-in via project-badge prop): chip in the row's meta
   strip following the existing td-tag/td-deadline pill language — project color dot + truncated name,
   hover tints with the project color (color-mix pattern already used in DayRail) ===== */
.td-proj {
  display: inline-flex; align-items: center; gap: 4px; max-width: 140px;
  border: 0; border-radius: var(--radius-sm); padding: 1px 6px;
  font-size: var(--fs-xs); color: var(--text-2); background: var(--gray-bg); cursor: pointer;
  transition: background-color var(--dur-fast), color var(--dur-fast);
}
.td-proj:hover { color: var(--text-1); background: color-mix(in srgb, var(--proj-c, var(--brand)) 14%, transparent); }
.td-proj-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--proj-c, var(--brand)); flex-shrink: 0; }
.td-proj-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
/* ===== W23 (2026-10-31) list-row attachment thumbnail: one 28px rounded image + overflow count,
   first item of the todo's renderable (local://) image list. Lives in the meta strip, before the
   reminder chip; click opens the edit panel (row activation contract). ===== */
.td-imgthumb {
  position: relative; display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; border-radius: var(--radius-sm, 6px); overflow: hidden;
  background: var(--gray-bg); cursor: zoom-in; flex-shrink: 0;
  vertical-align: middle; align-self: center;
}
.td-imgthumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
/* broken-load fallback: centered '！' instead of Chromium's broken-image glyph (ep-img-broken twin) */
.td-imgthumb.is-broken::after { content: '！'; color: var(--text-3); font-size: 14px; }
.td-imgthumb.is-broken img { display: none; }
.td-imgthumb__n {
  position: absolute; right: -2px; bottom: -2px; min-width: 13px; height: 13px;
  padding: 0 3px; border-radius: 8px; background: var(--brand); color: #fff;
  font-size: 9px; font-weight: 600; line-height: 13px; text-align: center;
  box-shadow: 0 0 0 1.5px var(--bg, #fff);
}
</style>
