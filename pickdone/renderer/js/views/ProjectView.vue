<template>

  <div class="page project-page" :key="catId">
    <!-- Whole page scrolls as one column: the header (milestone timeline/strip/cards) grows with
         project data, and pinning it above the scroller used to starve the tab body down to ~0px
         so nothing could scroll. Single scroller keeps header + tabs + body reachable. -->
    <div ref="scrollEl" class="page__main proj-scroll">
    <div v-if="cat" ref="headEl" class="proj-head">
      <div class="proj-head__title">
        <span class="sn-dot" :style="{borderColor:cat.categoryColor, background:cat.categoryColor}"></span>
        <span class="proj-head__name">{{cat.categoryName}}</span>
        <span v-if="deadlineTs" class="proj-head__dl" :class="{'proj-head__dl--over': daysLeft < 0}"
              :title="$t('statsB.ProjectView.deadlineTip', { d: fmtDate(deadlineTs) })">{{daysLeft >= 0 ? $t('statsB.ProjectView.daysLeftText', { n: daysLeft }) : $t('statsB.ProjectView.overdueDays', { n: -daysLeft })}}</span>
        <el-select class="proj-head__status" size="small" :model-value="projStatus"
                   :aria-label="$t('projQ.statusAria', { s: $t(statusKey(projStatus)) })" @change="setStatus">
          <el-option v-for="s in statusOptions" :key="s" :value="s" :label="$t(statusKey(s))"/>
        </el-select>
        <em class="proj-head__pct">{{stats.progress}}%</em>
        <!-- [unify-2026-12-05] the el-dropdown "dots" menu moved to the standard layout-mounted ⋮
             (ViewMoreMenu MENUS['todo-list-project'], same mount as today/category pages); the four
             actions come back over the todo:view-cmd window bus (see mounted) -->
      </div>
      <div class="proj-head__bar"><i :style="{width: stats.progress + '%', background: cat.categoryColor || 'var(--brand)'}"></i></div>
      <div class="proj-head__meta">
        <span>{{ $t('statsB.ProjectView.startedOn', { d: fmtDate(stats.startedAt) }) }}</span>
        <span>{{ $t('statsB.ProjectView.tasks', { done: stats.doneCount, total: stats.total }) }}</span>
        <span :title="$t('statsB.ProjectView.focusTip')">{{ $t('statsB.ProjectView.focusMin', { n: stats.focusMinutes }) }}</span>
        <span v-if="stats.lastActivity">{{ $t('statsB.ProjectView.lastActive', { d: fmtDate(stats.lastActivity) }) }}</span>
        <span v-if="trend7.some(d => d.n > 0)" class="proj-head__trend" :title="$t('statsB.ProjectView.trendTip', { list: trend7.map(d => d.label + ' ' + d.n).join($t('statsI.ProjectView.listSep')) })">
          <i v-for="(d, i) in trend7" :key="i" class="proj-trend-bar"
             :style="{height: Math.max(2, Math.min(14, d.n * 3)) + 'px'}" :data-label="d.label"></i>
        </span>
        <span class="proj-head__colorrow">
          {{ $t('statsB.ProjectView.recolor') }}
          <i v-for="c in colorPalette" :key="c" role="button" tabindex="0" class="proj-head__swatch"
             :class="{active: cat.categoryColor === c}" :style="{background: c}"
             :aria-label="$t('statsB.ProjectView.swatchAria', { c })" @click="setColor(c)" @keydown.enter.prevent="setColor(c)"></i>
        </span>
      </div>
      <!-- Milestone timeline v2: solid past / dashed future + today line across + node bubbles (hover/focus reveals title and date); click node = edit, deletion in the card below.
           No second rail: the old bottom strip duplicated this axis (same dates, same click-to-edit)
           and the cards below already carry progress — removed per the duplicate-feature rule. -->
      <div class="proj-ms">
        <div class="proj-ms__main">
        <div class="proj-ms__track">
          <i class="proj-ms__seg proj-ms__seg--past" :style="{ left: 0, width: timeline.todayPct + '%' }" aria-hidden="true"></i>
          <i class="proj-ms__seg proj-ms__seg--future" :style="{ left: timeline.todayPct + '%', right: 0 }" aria-hidden="true"></i>
          <i class="proj-ms__today" :style="{ left: timeline.todayPct + '%' }" aria-hidden="true"></i>
          <i v-for="m in timeline.marks" :key="(m.type==='start'?'s':m.type==='today'?'t':m.type==='deadline'?'d':m.id)" class="proj-ms__mark" :class="['proj-ms__mark--' + m.type, { 'proj-ms__mark--new': m.ms && m.ms.id === msNewId }]"
             :style="{ left: m.pct + '%' }" :data-tip="m.label"
             :role="m.ms ? 'button' : null" :tabindex="m.ms ? 0 : null" :aria-label="m.label"
             @click="m.ms && editMilestone(m.ms)"
             @keydown.enter.prevent="m.ms && editMilestone(m.ms)">
            <template v-if="m.type==='done' || (m.ms && m.state==='done')">✓</template>
            <template v-else-if="m.ms && m.state==='overdue'">✗</template>
            <template v-else-if="m.type==='deadline'">⚑</template>
            <template v-else-if="m.type==='start' || m.type==='today'">◦</template>
            <template v-else>◆</template>
          </i>
        </div>
        </div>
        <button class="proj-ms__add" :title="$t('statsB.ProjectView.addMsTip')" @click="addMilestone"><app-icon name="plus" :size="11"/> {{ $t('statsB.ProjectView.milestone') }}</button>
      </div>
      <div v-if="!milestones.length" class="proj-ms__empty">{{ $t('statsB.ProjectView.msEmptyTip') }}</div>
      <!-- Milestone card: ring progress (linked task completion ratio) + plain-words countdown + status color; click card = edit -->
      <div v-if="milestoneRows.length" class="proj-ms-list">
        <div v-for="r in milestoneRows" :key="r.m.id" class="proj-ms-row" :class="{'proj-ms-row--soon': r.due !== 'ok' && r.state !== 'done'}"
             role="button" tabindex="0" :aria-label="r.m.title" @click="editMilestone(r.m)" @keydown.enter.prevent="editMilestone(r.m)">
          <svg class="ms-ring" viewBox="0 0 36 36" width="30" height="30" role="img"
               :aria-label="$t('statsB.ProjectView.linkProgress', { done: r.progress ? r.progress.done : 0, total: r.progress ? r.progress.total : 0 })">
            <circle class="ms-ring__track" cx="18" cy="18" r="15.5" fill="none"/>
            <circle class="ms-ring__bar" :class="{'ms-ring__bar--done': r.state === 'done', 'ms-ring__bar--overdue': r.state === 'overdue'}" cx="18" cy="18" r="15.5" fill="none"
                    :stroke-dasharray="String(2 * Math.PI * 15.5)" :stroke-dashoffset="String(2 * Math.PI * 15.5 * (1 - r.ringPct / 100))"/>
            <text x="18" y="22" text-anchor="middle" class="ms-ring__num">{{ r.ringPct }}%</text>
          </svg>
          <div class="proj-ms-row__main">
            <div class="proj-ms-row__line">
              <span class="proj-ms-row__title">{{r.m.title}}</span>
              <em v-if="r.focus" class="proj-ms-row__tag">{{ $t('statsB.ProjectView.now') }}</em>
              <em v-if="r.state !== 'done' && r.due === 'overdue'" class="proj-ms-row__tag proj-ms-row__tag--danger">{{ r.countdown.text }}</em>
              <em v-else-if="r.state !== 'done' && r.countdown.text" class="proj-ms-row__tag" :class="'proj-ms-row__tag--' + r.countdown.tone">{{ r.countdown.text }}</em>
            </div>
            <div class="proj-ms-row__line proj-ms-row__line--sub">
              <span class="proj-ms-row__date">{{fmtDate(r.m.date)}}</span>
              <span v-if="r.linkedN" class="proj-ms-row__linked">{{ $t('statsB.ProjectView.linkedN', { n: r.linkedN }) }}</span>
              <span v-if="r.progress" class="proj-ms-row__frac">{{r.progress.done}}/{{r.progress.total}}</span>
            </div>
          </div>
          <div class="proj-ms-row__ops">
            <button class="proj-ms-row__link" :title="$t('statsB.ProjectView.linkTasks')" @click.stop="toggleMsExpand(r.m.id)">{{ $t('statsB.ProjectView.linkTasks') }}</button>
            <button class="proj-ms-row__del" :title="$t('statsB.ProjectView.delMsTip')" :aria-label="$t('statsB.ProjectView.delMsTip')" @click.stop="removeMilestone(r.m)"><app-icon name="x" :size="11"/></button>
          </div>
        </div>
        <div v-for="r in milestoneRows" :key="'x' + r.m.id" v-show="msExpanded[r.m.id]" class="proj-ms-tasks">
          <div class="proj-ms-tasks__tip">{{ $t('statsB.ProjectView.msTasksTip') }}</div>
          <label v-for="t in inCat.filter(t => !t.delete)" :key="t.taskId" class="proj-ms-tasks__item">
            <input type="checkbox" :checked="(r.m.taskIds || []).includes(t.taskId)" @change="toggleMsTask(r.m, t.taskId)"/>
            <span :class="{done: t.complete}">{{t.taskContent}}</span>
          </label>
        </div>
      </div>
    </div>
      <!-- Downgraded from role=tablist to a plain button group: the tab roles promised a keyboard
           contract (arrow-key navigation, roving tabindex) the component never implemented. Without
           a controlled tab panel relationship, aria-selected/tab roles are lies to AT; toggled buttons
           with aria-pressed keep the state honest. -->
      <div class="proj-tabs" role="group" :aria-label="$t('statsB.ProjectView.tabsAria')">
        <button class="proj-tab" :class="{on: tab === 'overview'}" type="button" :aria-pressed="tab === 'overview'" @click="tab = 'overview'">{{ $t('statsB.ProjectView.tabOverview') }}</button>
        <!-- Deps tab rides the same single-switch gate as the today deps view (showDepsModule alone since the pd20 promotion) -->
        <button v-if="settings.showDepsModule" class="proj-tab" :class="{on: tab === 'deps'}" type="button" :aria-pressed="tab === 'deps'" @click="tab = 'deps'">{{ $t('statsB.ProjectView.tabDeps') }}</button>
        <button class="proj-tab" :class="{on: tab === 'docs'}" type="button" :aria-pressed="tab === 'docs'" @click="tab = 'docs'">{{ $t('statsB.ProjectView.tabDocs') }}</button>
      </div>
      <div v-if="tab === 'deps' && settings.showDepsModule" ref="boardEl" class="proj-body proj-body--deps">
        <pd-dep-view :fixed-project-id="projectId"/>
      </div>
      <div v-else-if="tab === 'docs'" class="proj-body">
        <project-docs :cat-id="catId"/>
      </div>
      <div v-else class="proj-body">
        <!-- pd20 P1-01 work-handoff overview: collapsible same-source section (component owns
             its read op + filter toggle; keeps this view under the size ratchet) -->
        <project-handoff v-if="settings.workEpisode === true" :cat-id="projectId"/>
        <!-- pd20 P1 multi-view (2026-11-06): the PRD's user-selectable list/board/timeline.
             One switcher, persisted per profile; every branch reads the SAME store/op source. -->
        <div class="proj-taskviews" role="group" :aria-label="$t('statsB.ProjectView.viewsAria')">
          <button v-for="v in TASK_VIEWS" :key="v" class="proj-tab proj-taskviews__btn" type="button"
                  :class="{ on: taskView === v }" :aria-pressed="taskView === v"
                  :data-task-view="v"
                  @click="setTaskView(v)">{{ $t('statsB.ProjectView.view' + v[0].toUpperCase() + v.slice(1)) }}</button>
        </div>
        <project-board v-if="taskView === 'board'" :cat-id="projectId" :tasks="inCat"/>
        <project-timeline v-else-if="taskView === 'timeline'" :cat-id="projectId"/>
        <template v-else>
          <empty-state v-if="!groups.length"><template #text>{{ $t('statsB.ProjectView.empty') }}</template></empty-state>
          <div v-else class="todo-list-item-group-list">
            <group-block v-for="g in groups" :key="g.key"
               :title="$t(g.titleKey || g.title)" :count="g.todos.length" :todos="g.todos"
              :color="g.color || ''" :show-date="!!g.showDate"
              :has-settings="!!g.hasSettings" :has-recomplete="!!g.hasRecomplete"
              :collapsed="collapsedMap[g.key]" @update:collapsed="v => setCol(g.key, v)" @recomplete="recomplete"/>
          </div>
        </template>
      </div>
    </div>
    <milestone-edit-modal v-if="msModal" :milestone="msModal.mode === 'edit' ? msModal.ms : null"
                          @close="msModal = null" @save="onMsSave"/>
  </div>
</template>

<script lang="ts">
/**
 * Project view (route todo-list-project /project/:id)
 * Project identity and task membership use the independent projectV2 model.
 */
import {dayjs, DAY_MS, rescheduleExpired, FMT, rangeDays } from '../utils/core.js'
import { buildProjectTrend7, buildProjectTimeline, calculateProjectStats } from '../utils/projectViewDerived.js'
import { dayStart } from '../utils/todayBounds.js'
import { batchMoveWithUndo, confirmDangerous } from '../utils/confirm.js'
import { crossDayRevertPatch } from '../utils/crossDayMove.js' // [reschedule-undo-reminder fix]
import { buildExpiryGroups, staleDoneExclusive } from '../utils/expiryGroups.js'
import { loadMilestones, saveMilestones, parseMilestoneDate, milestoneState, milestoneProgress, dueStateOf, newMilestoneId } from '../utils/milestones.js'
import { COLOR_PALETTE } from '../store/category.js'
import { PROJECT_STATUSES, statusI18nKey } from '../utils/projectStatus.js'
import TodoGroupBlock from '../components/TodoGroupBlock.vue'
import DepView from '../components/DepView.vue'
import ProjectDocs from '../components/ProjectDocs.vue'
import EmptyState from '../components/EmptyState.vue'
import MilestoneEditModal from '../components/MilestoneEditModal.vue'
import ProjectHandoff from '../components/ProjectHandoff.vue'
import ProjectBoard from '../components/ProjectBoard.vue'
import ProjectTimeline from '../components/ProjectTimeline.vue'

// pd20 P1 multi-view: the persisted task-area view choice (PRD "user-selectable"). localStorage
// keeps it per profile across restarts without adding a settings-manifest surface.
const TASK_VIEW_KEY = 'pd20-project-taskview'
const TASK_VIEWS = ['list', 'board', 'timeline']

// [navgate-fix] pure-start (extracted by tests/views-navgate-ui-behaviour.test.mjs)
/** Entrance-animation target for a freshly added milestone: saveMilestones returns the list sorted
 *  by date, so "last of saved" can be an older entry — resolve the new node by its own
 *  pre-generated id instead, and degrade to null if the save dropped it */
function resolveMsNewId (entryId, saved) {
  return (Array.isArray(saved) && saved.some(m => m && m.id === entryId)) ? entryId : null
}
// [navgate-fix] pure-end

export default {
  name: 'ProjectView',
  components: { GroupBlock: TodoGroupBlock, PdDepView: DepView, ProjectDocs, EmptyState, MilestoneEditModal, ProjectHandoff, ProjectBoard, ProjectTimeline },
  data () {
    return {
      tab: 'overview',
      taskView: 'list',
      TASK_VIEWS,
      collapsedMap: { catExpDone: true, catExpUndo: false, catToday: false, catTomorrow: false, catDat: false, catUpcoming: false, catNoDate: false, projDone: true },
      milestones: [] as any,
      deadlineTs: 0,
      colorPalette: COLOR_PALETTE,
      msExpanded: {} as any,
      msNewId: null as any,
      msModal: null as any // null | {mode:'add'} | {mode:'edit', ms}
    }
  },
  created () {
    this.$store.dispatch('projectV2/refresh')
      .then(() => { this.reloadMilestones(); this.reloadDeadline() })
      .catch(() => { this.reloadMilestones(); this.reloadDeadline() })
    // pd20 P1 multi-view: restore the persisted task-area view (default list)
    try {
      const saved = window.localStorage.getItem(TASK_VIEW_KEY)
      if (TASK_VIEWS.includes(saved)) this.taskView = saved
    } catch { /* storage unavailable → keep the default */ }
  },
  mounted () {
    // Deps board height = measured, not a magic viewport constant (G3 P2): the header is
    // data-driven (milestone strip/cards grow it), so a hardcoded `100vh - 500px` starved the
    // board back as the header grew. Re-measure whenever the header or the window resizes and
    // publish --depv-board-h for the CSS below.
    this.measureBoard()
    if (typeof ResizeObserver !== 'undefined' && this.$refs.headEl) {
      this._boardRo = new ResizeObserver(() => this.measureBoard())
      this._boardRo.observe(this.$refs.headEl)
    }
    window.addEventListener('resize', this.measureBoard)
    // Y7 (sync-coverage-2): milestones/deadline were read once at created() — an inbound sync round
    // (or a CLI milestone/deadline meta write) never refreshed an already-open view. Re-read on
    // todos-changed broadcasts (meta writes ride the same notify channel), throttled.
    if (window.todoAPI && window.todoAPI.onTodosChanged) {
      this._offTodosChanged = window.todoAPI.onTodosChanged(() => {
        const now = Date.now()
        if (this._msRefreshAt && now - this._msRefreshAt < 2000) return
        this._msRefreshAt = now
        try {
          this.reloadMilestones()
          this.reloadDeadline()
          this.$store.dispatch('projectV2/refresh')
        } catch { /* keep current view state */ }
      })
    }
    // [unify-2026-12-05] the project "dots" menu moved into the standard layout ⋮ (ViewMoreMenu
    // MENUS['todo-list-project']); its action items come back over this window bus event. Guarded
    // by route name so a stale event can never act on a different page.
    this._onViewCmd = (e) => {
      if (this.$route.name !== 'todo-list-project') return
      const map = {
        'project-rename': this.renameProject,
        'project-deadline': this.setDeadline,
        'project-deadline-clear': this.clearDeadline,
        'project-unproject': this.removeFromProject
      }
      const fn = e && e.detail && map[e.detail.cmd]
      if (fn) fn()
    }
    window.addEventListener('todo:view-cmd', this._onViewCmd)
  },
  beforeUnmount () {
    if (this._boardRo) this._boardRo.disconnect()
    window.removeEventListener('resize', this.measureBoard)
    window.removeEventListener('todo:view-cmd', this._onViewCmd)
    if (this._offTodosChanged) { try { this._offTodosChanged() } catch { /* already off */ } }
  },
  watch: {
    // Navigating project -> project reuses this component instance: the root :key re-keys a plain
    // div only (no remount), so created() never runs again and the per-project data would go stale
    '$route.params.id' (nval) {
      if (!nval) return
      // per-project UI state resets too: landing on B's deps tab because A's was open is confusing
      this.tab = 'overview'
      this.msExpanded = {}
      this.msModal = null
      this.reloadMilestones()
      this.reloadDeadline()
    }
  },
  computed: {
    projectId () {
      const input = String(this.$route.params.id || '')
      return /^\d+$/.test(input) ? 'prj_legacy_' + input : input
    },
    project () { return this.$store.getters['projectV2/byId'](this.projectId) },
    catId () { return (this.project && this.project.legacyCategoryId) || this.projectId },
    cat () {
      const p = this.project
      if (!p) return null
      const old = p.legacyCategoryId ? this.$store.getters['category/byId'](p.legacyCategoryId) : null
      return { categoryId: this.catId, categoryName: p.name, categoryColor: p.color || (old && old.categoryColor) || 'var(--brand)' }
    },
    settings () { return this.$store.state.settings },
    todayTs () { return this.$store.state.todo.todayTimestamp },
    /* ---- Lifecycle status (meta projectStatus:<id>, contract shared with the CLI); selector sits next to the deadline pill ---- */
    statusOptions () { return PROJECT_STATUSES },
    projStatus () { return (this.project && this.project.status) || 'active' },
    /* ---- Deadline (meta projectDeadline:<id>, same source as the CLI); daysLeft<0 means overdue ---- */
    daysLeft () {
      if (!this.deadlineTs) return null
      // W74-F1: calendar day diff instead of raw-ms division (banned by buckets.js) — a DST 25h
      // day made ceil report "2 days left" for tomorrow, and ceil disagreed with dueStateOf on
      // time-bearing deadlines. dayStart (the todayBounds single source) on both sides agrees
      // with dueStateOf below.
      return dayjs(dayStart(this.deadlineTs)).diff(dayjs(dayStart(this.todayTs)), 'day')
    },
    /* ---- N2 milestone management rows: once tasks are linked, progress = linked task completion ratio (Linear style); otherwise purely date-driven ---- */
    milestoneRows () {
      const live = this.inCat.filter(t => !t.delete)
      return this.milestones.map(m => {
        // Pass live tasks so an overdue milestone with unfinished linked tasks is 'overdue', not 'done'
        const state = milestoneState(m, this.todayTs, live)
        const progress = milestoneProgress(m, live)
        return {
          m,
          state,
          focus: this.currentMilestone && this.currentMilestone.id === m.id && state !== 'done',
          due: dueStateOf(m.date, this.todayTs),
          progress,
          linked: (m.taskIds || []).map(id => live.find(t => t.taskId === id)).filter(Boolean),
          // Countdown (in plain words): due today / due tomorrow / N days left / overdue by N days; hidden when done
          countdown: this.countdownOf(m, state),
          ringPct: progress ? progress.pct : 0,
          linkedN: (m.taskIds || []).length
        }
      })
    },
    /* ---- Milestone strip (bottom rail under the timeline): dots ordered by date; reuses milestoneRows state/progress/linked tasks, no extra fetches ---- */
    /* ---- N3 proximity alert: deadline within 3 days turns warning color ---- */
    deadlineState () { return this.deadlineTs ? dueStateOf(this.deadlineTs, this.todayTs) : 'ok' },
    /* ---- N4 last-7-days completion mini trend (completedAt distribution, today at the far right) ---- */
    trend7 () {
      return buildProjectTrend7({ todayTs: this.todayTs, tasks: this.inCat, t: (...args) => this.$t(...args) })
    },
        /* ---- Milestone timeline: projects start/today/milestones onto the same horizontal axis (positioned proportionally by date) ---- */
    currentMilestone () {
      // Current focus = the nearest future milestone (Linear mode: one glance shows which stage you're at)
      const t = this.todayTs
      return this.milestones.filter(m => m.date >= t)[0] || null
    },
    /* ---- Shared date->percent scale for both the timeline track and the strip rail ---- */
    msScale () {
      const start = this.stats.startedAt || this.todayTs
      const bounds = [this.todayTs, start, this.deadlineTs].filter(Boolean).concat(this.milestones.map(m => m.date))
      const lo = Math.min(...bounds)
      const hi = Math.max(...bounds)
      const span = Math.max(hi - lo, DAY_MS) // span of at least one day to avoid division by zero
      return { pos: ts => Math.min(98, Math.max(2, (ts - lo) / span * 100)) }
    },
    timeline () {
      return buildProjectTimeline({
        milestones: this.milestones, startedAt: this.stats.startedAt,
        todayTs: this.todayTs, deadlineTs: this.deadlineTs,
        pos: this.msScale.pos, currentMilestone: this.currentMilestone,
        tasks: this.inCat, t: (...args) => this.$t(...args),
        fmtDate: ts => this.fmtDate(ts)
      })
    },
        inCat () {
      if (!this.project) return []
      return this.$store.getters['projectV2/tasksOf'](this.projectId, this.$store.state.todo.todoList)
    },
    /* ---- Header's four questions ---- */
    stats () { return calculateProjectStats(this.inCat) },
        groups () {
      // Wave-5 dedup: same 7-bucket expiry grouping as CategoryView (single source in
      // utils/expiryGroups.js); ProjectView adds the full-completed fallback group (projDone,
      // collapsed by default — "past completed" above only covers the last N days, this is the
      // full-set fallback). Group keys stay the unchanged UI contract.
      return buildExpiryGroups({
        list: this.inCat,
        settings: this.settings,
        today: this.todayTs,
        t: this.$t,
        keys: {
          expDone: 'statsB.ProjectView.expDoneTitle',
          expUndo: 'statsB.ProjectView.expUndoTitle',
          upcoming: 'statsB.ProjectView.upcoming',
          noDate: 'statsB.ProjectView.noDate'
        },
        // [D13 A2] today's completions moved into the shared catTodayDone bucket (exactly-one-group
        // invariant) — projDone keeps covering only completions OUTSIDE the today bucket.
        // [w21] exclusive predicate (see CategoryView): also excludes catExpDone / catTomorrow /
        // catDat members so no completed row double-renders.
        extraGroups: [{ key: 'projDone', titleKey: 'statsB.ProjectView.done', filter: t => staleDoneExclusive(t, this.todayTs, rangeDays(this.settings.expiredCompletedTodoRange, 7)), props: { showDate: true } }]
      })
    }
  },
  methods: {
    // pd20 P1 multi-view: switch + persist the task-area view (PRD user-selectable)
    setTaskView (v) {
      if (!TASK_VIEWS.includes(v)) return
      this.taskView = v
      try { window.localStorage.setItem(TASK_VIEW_KEY, v) } catch { /* best effort */ }
    },
    measureBoard () {
      const sc = this.$refs.scrollEl; const bd = this.$refs.boardEl
      if (!sc || !bd || !bd.offsetHeight) return
      const top = bd.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop
      const h = Math.max(420, Math.round(sc.clientHeight - top - 25)) // 25 = page bottom padding
      bd.style.setProperty('--depv-board-h', h + 'px')
    },
    statusKey (s) { return statusI18nKey(s) },
    async setStatus (status) {
      if (!status) return
      // [D13 A3] Same class-complete contract as ProjectOverviewView.cycleStatus: the awaited
      // setProjectStatus action rethrows on a failed meta put (after rolling the in-memory
      // status back), and this caller must surface that failure — swallowing the rejection
      // showed the optimistic status while the write silently reverted on the next launch.
      try {
        await this.$store.dispatch('projectV2/update', { projectId: this.projectId, patch: { status } })
      } catch (e) {
        if (this.$message) this.$message.error(this.$t('projQ.statusChangeFailed', { m: (e && e.message) ? e.message : e }))
      }
    },
    /** Countdown in plain words: due today / due tomorrow / N days left / overdue by N days; returns empty when done (the card shows the done state) */
    countdownOf (m, state) {
      if (state === 'done') return { text: this.$t('statsB.ProjectView.done'), tone: 'done', days: 0 }
      // W83-F1: calendar day diff (same caliber as daysLeft above) — raw-ms ceil counted a DST
      // 25h day as 2 days for tomorrow's milestone.
      const days = dayjs(dayStart(m.date)).diff(dayjs(dayStart(this.todayTs)), 'day')
      if (days === 0) return { text: this.$t('statsB.ProjectView.dueToday'), tone: 'warn', days: 0 }
      if (days === 1) return { text: this.$t('statsB.ProjectView.dueTomorrow'), tone: 'warn', days: 1 }
      if (days > 1) return { text: this.$t('statsB.ProjectView.daysLeftN', { n: days }), tone: 'ok', days }
      return { text: this.$t('statsB.ProjectView.overdueN', { n: -days }), tone: 'danger', days }
    },
    fmtDate (ts) { return ts ? dayjs(ts).format(FMT.date) : '—' },
    setCol (key, val) { this.collapsedMap[key] = val },
    async reloadMilestones () { this.milestones = await loadMilestones(this.catId) },
    async reloadDeadline () {
      if (this.project && this.project.deadline != null) { this.deadlineTs = Number(this.project.deadline) || 0; return }
      try { this.deadlineTs = Number(await window.todoAPI.dbCall('getMeta', 'projectDeadline:' + this.catId)) || 0 } catch { this.deadlineTs = 0 }
    },
    /** Add milestone: ONE dialog (title + date together) — the old two-step prompt chain made
     *  date editing look broken. parseMilestoneDate survives only for the date-text shorthands
     *  the deadline prompt still uses. */
    addMilestone () { this.msModal = { mode: 'add' } },
    /** Edit milestone (click node/card): same single dialog, pre-filled */
    editMilestone (m) { this.msModal = { mode: 'edit', ms: m } },
    /** [F3 fix] ONE confirmed-write path for EVERY milestone mutation (add / edit / remove /
     *  toggleMsTask): saveMilestones exposes the durable write on .savePromise (utils/milestones.js
     *  — consumed here, never modified). The four call sites used to assign the returned array
     *  unconditionally and toast success even when the meta put failed, so the UI showed the edit
     *  while the next launch silently reverted it. Now: await the write; on failure keep the UI at
     *  the pre-write list and toast the shared actionFailedMsg; success only after the put landed. */
    async saveMilestonesConfirmed (next) {
      const prev = this.milestones
      const saved = saveMilestones(this.catId, next)
      let ok = false
      try { ok = await saved.savePromise } catch { ok = false }
      if (ok !== true) {
        this.milestones = prev
        this.$message.error(this.$t('statsH.main.actionFailedMsg'))
        return null
      }
      this.milestones = saved
      return saved
    },
    async onMsSave ({ title, date }) {
      const modal = this.msModal
      this.msModal = null
      if (!modal) return
      const parsed = parseMilestoneDate(date)
      if (!parsed) return this.$message.warning(this.$t('statsB.ProjectView.badDate'))
      if (modal.mode === 'add') {
        // Pre-generate the id (saveMilestones keeps caller-supplied ids): the entrance animation must
        // target the just-added entry, not whichever entry happens to carry the latest date
        const entry = { id: newMilestoneId(), title, date: parsed }
        const saved = await this.saveMilestonesConfirmed([...this.milestones, entry])
        if (!saved) return
        this.msNewId = resolveMsNewId(entry.id, saved) // entrance animation for the new node
        setTimeout(() => { this.msNewId = null }, 1200)
        this.$message.success(this.$t('statsB.ProjectView.msAdded'))
      } else {
        const ms = modal.ms
        // Y7 merge guard: the list may have changed while the dialog was open (peer sync round /
        // CLI write). Re-read the latest from meta and edit ON that base — per-key LWW on the meta
        // blob plus the conflict backup keep this safe; we only surface a console-level note
        // (scope kept minimal, no extra UI).
        let base = this.milestones
        try {
          const latest = await loadMilestones(this.catId)
          if (latest.length !== base.length || latest.some((m, i) => (base[i] && (base[i].id !== m.id || base[i].date !== m.date || base[i].title !== m.title)))) {
            console.info('[ProjectView] milestones changed while edit dialog open — rebasing on latest meta')
            base = latest
          }
        } catch { /* re-read failure: fall back to the open-time snapshot */ }
        const saved = await this.saveMilestonesConfirmed(base.map(x => x.id === ms.id ? { ...x, title, date: parsed } : x))
        if (!saved) return
        this.$message.success(this.$t('statsB.ProjectView.msUpdated'))
      }
    },
    async removeMilestone (m) {
      // [UX-B 2026-12-04] milestone removal is NOT undoable (no undo toast, the meta write is
      // final): shared cancel-focused helper, title/confirm name the object+outcome
      // (删除里程碑) instead of the generic 提示.
      try {
        await confirmDangerous(this, this.$t('statsB.ProjectView.msRemoveConfirm', { title: m.title }), this.$t('statsB.ProjectView.msRemoveTitle'), { type: 'warning', confirmButtonText: this.$t('statsB.ProjectView.msRemoveTitle') })
      } catch { return }
      await this.saveMilestonesConfirmed(this.milestones.filter(x => x.id !== m.id))
    },
    toggleMsExpand (id) { this.msExpanded = { ...this.msExpanded, [id]: !this.msExpanded[id] } },
    /** Link/unlink tasks to a milestone (N2): progress grows automatically with the task completion ratio */
    async toggleMsTask (ms, taskId) {
      const ids = new Set(ms.taskIds || [])
      ids.has(taskId) ? ids.delete(taskId) : ids.add(taskId)
      await this.saveMilestonesConfirmed(this.milestones.map(x => x.id === ms.id ? { ...x, taskIds: [...ids] } : x))
    },
    /* ---- Project editing (the ... menu; same data path as CLI/manage categories) ---- */
    async renameProject () {
      // [F3 fix] the old single try/catch wrapped BOTH the $prompt and the persist, so every
      // rejection — including a real persistence failure — fell into the "user cancelled" swallow
      // and died silently. Cancel handling is now scoped to the dialog await ONLY; everything
      // after it reports honestly (cancel / duplicate-name / persist failure are distinct paths).
      let value
      try {
        ({ value } = await this.$prompt(this.$t('statsB.ProjectView.namePrompt'), this.$t('statsB.ProjectView.renameTitle'), { inputValue: this.cat.categoryName, inputPattern: /\S/, inputErrorMessage: this.$t('statsB.ProjectView.nameRequired') }))
      } catch { return } // user cancelled the dialog — nothing to report
      const name = (value || '').trim()
      if (!name || name === this.cat.categoryName) return
      // [A4 fix] the store persist is async: only toast success once the SQLite write confirmed;
      // on failure keep the in-memory rename but say so (was: unconditional success toast).
      // Duplicate live names are rejected by the store with CATEGORY_EXISTS — that gets its own
      // warning (same fix family as ProjectOverviewView.createProject); any OTHER rejection is a
      // real persistence error and now surfaces instead of being read as a cancel.
      try {
        // [W94 F1] projectV2/update contract: returns the updated entity on success and THROWS on
        // any failure (duplicate name, storage error). The old `ok === false` guard was dead code
        // written against the category-store boolean contract — failures now surface via this
        // try/catch only.
        await this.$store.dispatch('projectV2/update', { projectId: this.projectId, patch: { name } })
        this.$message.success(this.$t('statsB.ProjectView.renamed'))
      } catch (e) {
        if (e && (e.code === 'CATEGORY_EXISTS' || e.message === 'PROJECT_V2_DUPLICATE_NAME')) { this.$message.warning(this.$t('statsG.SideNav.catNameExistsWarn')); return }
        // [UX-E 2026-12-04] prefix-only toast; raw error to the console
        console.error('[project] rename failed:', e)
        this.$message.error(this.$t('statsH.main.actionFailedMsg'))
      }
    },
    async setColor (color) {
      try {
        await this.$store.dispatch('projectV2/update', { projectId: this.projectId, patch: { color } })
      } catch (e) {
        // [UX-E 2026-12-04] prefix-only toast; raw error to the console
        console.error('[project] set color failed:', e)
        this.$message.error(this.$t('statsH.main.actionFailedMsg'))
      }
    },
    async setDeadline () {
      let value
      try {
        ({ value } = await this.$prompt(this.$t('statsB.ProjectView.deadlinePrompt'), this.$t('statsB.ProjectView.deadlineTitle'), {
          inputValue: this.deadlineTs ? dayjs(this.deadlineTs).format(FMT.date) : '',
          inputPattern: /\S/, inputErrorMessage: this.$t('statsB.ProjectView.dateRequired'),
          inputValidator: v => (parseMilestoneDate(v) ? true : this.$t('statsB.ProjectView.badDate'))
        }))
      } catch { return }
      const deadline = parseMilestoneDate(value)
      if (!deadline) return this.$message.warning(this.$t('statsB.ProjectView.badDate'))
      try {
        await this.$store.dispatch('projectV2/update', { projectId: this.projectId, patch: { deadline } })
        this.deadlineTs = deadline
        this.$message.success(this.$t('statsB.ProjectView.deadlineSet'))
      } catch (e) {
        // [UX-E 2026-12-04] prefix-only toast; raw error to the console
        console.error('[project] set deadline failed:', e)
        await this.reloadDeadline()
        this.$message.error(this.$t('statsH.main.actionFailedMsg'))
      }
    },
    async clearDeadline () {
      // [unify-2026-12-05] the ⋮ menu shows this entry unconditionally (the old el-dropdown hid
      // it when no deadline was set): without this guard the entry would be a fake-success toast
      // no-op on projects without a deadline.
      if (!this.deadlineTs) return
      try {
        await this.$store.dispatch('projectV2/update', { projectId: this.projectId, patch: { deadline: 0 } })
        this.deadlineTs = 0
        this.$message.success(this.$t('statsB.ProjectView.deadlineCleared'))
      } catch (e) {
        // [UX-E 2026-12-04] prefix-only toast; raw error to the console
        console.error('[project] clear deadline failed:', e)
        await this.reloadDeadline()
        this.$message.error(this.$t('statsH.main.actionFailedMsg'))
      }
    },
    async removeFromProject () {
      // [UX-B 2026-12-04] archived projects stay restorable from the overview page, but the
      // dialog still gets the safe defaults: object-naming title (取消项目), outcome-named
      // confirm, default focus on 取消 (Enter can't archive by accident).
      try {
        await confirmDangerous(this, this.$t('statsB.ProjectView.unprojectConfirm', { name: this.cat.categoryName }), this.$t('statsB.ProjectView.unprojectTitle'), { type: 'warning', confirmButtonText: this.$t('statsB.ProjectView.unprojectTitle') })
      } catch { return }
      try { await this.$store.dispatch('projectV2/update', { projectId: this.projectId, patch: { deleted: true } }) }
      // [UX-E 2026-12-04] prefix-only toast; raw error to the console
      catch (e) { console.error('[project] unproject failed:', e); this.$message.error(this.$t('statsH.main.actionFailedMsg')); return }
      if (this.$store.getters['projectV2/byId'](this.projectId)) {
        return this.$message.error(this.$t('statsH.main.actionFailedMsg'))
      }
      this.$message.success(this.$t('statsB.ProjectView.archivedProject'))
      this.$router.push({ name: 'todo-list-projects' }).catch(() => {})
    },
    /** "Reschedule": expired uncompleted in this project -> today */
    async recomplete () {
      const ts = this.todayTs
      // [A2 fix] mirror CategoryView's guard: a failed reschedule used to bubble as an unhandled
      // rejection with no toast; surface it with the same i18n key.
      try {
        const { n, snap }: any = await rescheduleExpired(this.$store.dispatch, this.inCat, ts)
        if (n) {
          batchMoveWithUndo(this, {
            label: this.$t('statsB.ProjectView.rescheduled'),
            snap,
            revertOf: r => this.$store.dispatch('todo/updateTodoFields', { taskId: r.id, patch: crossDayRevertPatch(r.orig, r.patch) })
          })
        } else {
          // [maint-0924 A13] n=0 was silent — say there is nothing to reschedule
          this.$message.info(this.$t('statsB.ProjectView.noOverdue'))
        }
      } catch (e) {
        // [UX-E 2026-12-04] prefix-only toast ("重新安排失败" is already a complete sentence);
        // raw error to the console
        console.error('[project] reschedule failed:', e)
        this.$message.error(this.$t('statsE.CategoryView.rescheduleFailed'))
      }
    }
  },

}
</script>
<style>
/* Global (unscoped) styles extracted verbatim to projectView.css (structure-size ratchet) */
@import "./projectView.css";
</style>
