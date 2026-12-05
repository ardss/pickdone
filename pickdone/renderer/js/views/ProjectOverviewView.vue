<template>

  <div class="page projects-page">
    <!-- Common page header (2026-12-04): the explanatory tagline is gone — a page does not
         need to describe itself, and the primary action belongs in the title bar like every
         other list page. -->
    <div class="page__header page__header--no-shadow">
      <div class="title">
        <div class="title__prepend"><div class="title__text">{{ $t('statsE.SideNav.projectsNav') }}</div></div>
        <div class="title__append">
          <button class="mini primary proj-new-btn" @click="createProject"><app-icon name="plus" :size="12"/> {{ $t('statsB.ProjectsView.newProject') }}</button>
        </div>
      </div>
    </div>
    <div class="page__main page__main--flow-top">
      <!-- Status filter chips (client-side filter; default All) -->
      <div v-if="projects.length" class="proj-filter" role="group" :aria-label="$t('projQ.filterAria')">
        <button v-for="f in statusFilters" :key="f" type="button" class="proj-filter__chip"
                :class="{ on: filter === f }" :aria-pressed="filter === f" @click="filter = f">
          {{ $t(filterKey(f)) }}
        </button>
      </div>
      <div v-if="filteredProjects.length" class="proj-grid">
        <!-- [A11 fix] no role=button on the card: it nested a role=button (status pill) inside a
             role=button (card), which is invalid ARIA. The card keeps tabindex+keydown so it stays
             keyboard-openable (TodoBoxView precedent); only the pill carries the button role. -->
        <div v-for="p in filteredProjects" :key="p.cat.categoryId" class="proj-card" tabindex="0"
             :title="$t('statsB.ProjectsView.enterProject', { name: p.cat.categoryName })"
             :aria-label="$t('statsB.ProjectsView.enterProject', { name: p.cat.categoryName })"
             @click="open(p.cat.categoryId)" @keydown="onOpenKey(p, $event)">
          <div class="proj-card__head">
            <span class="sn-dot" :style="{borderColor:p.cat.categoryColor, background:p.cat.categoryColor}"></span>
            <span class="proj-card__name">{{p.cat.categoryName}}</span>
            <svg class="proj-ring" viewBox="0 0 32 32" width="32" height="32" role="img" :aria-label="$t('statsB.ProjectsView.progressAria', { n: p.stats.progress })">
              <circle class="proj-ring__track" cx="16" cy="16" r="13"/>
              <circle class="proj-ring__fill" cx="16" cy="16" r="13"
                      :stroke="p.cat.categoryColor || 'var(--brand)'"
                      :stroke-dasharray="ring(p.stats.progress).dasharray"
                      :stroke-dashoffset="ring(p.stats.progress).dashoffset"/>
              <text class="proj-ring__text" x="16" y="20" text-anchor="middle">{{p.stats.progress}}</text>
            </svg>
          </div>
          <div class="proj-card__meta">
            <span class="proj-status" :class="'proj-status--' + p.status" role="button" tabindex="0"
                  :title="$t('projQ.statusChangeTip', { s: $t(statusKey(p.status)) })"
                  :aria-label="$t('projQ.statusAria', { s: $t(statusKey(p.status)) })"
                  @click.stop="cycleStatus(p.cat.categoryId, p.status)"
                  @keydown="onStatusKey(p, $event)">{{ $t(statusKey(p.status)) }}</span>
            <span>{{ $t('statsB.ProjectsView.tasks', { done: p.stats.doneCount, total: p.stats.total }) }}</span>
            <span :title="$t('statsB.ProjectsView.focusTip')">{{ $t('statsB.ProjectsView.focusMin', { n: p.stats.focusMinutes }) }}</span>
            <span v-if="loadThreshold > 0" class="proj-load" :class="{'proj-load--warn': p.loadWarn}"
                  :title="$t('projQ.loadTip', { n: p.load, t: loadThreshold })">{{ $t('projQ.loadChip', { n: p.load }) }}</span>
            <span v-if="p.stats.overdue" class="proj-card__overdue">{{ $t('statsB.ProjectsView.overdueCount', { n: p.stats.overdue }) }}</span>
            <span v-if="p.deadline" class="proj-card__dl" :class="deadlineClass(p.deadline)"
                  :title="$t('statsB.ProjectsView.deadlineTip', { d: fmtDate(p.deadline) })">{{deadlineText(p.deadline)}}</span>
            <span v-else-if="p.stats.startedAt" class="proj-card__start">{{ $t('statsB.ProjectsView.startedOn', { d: fmtDate(p.stats.startedAt) }) }}</span>
          </div>
          <div class="proj-card__facts">
            <!-- [UX-F 2026-12-04] the old first fact row re-stated the status pill (line above)
                 as "当前阶段" — the same fact twice on one card (UX audit 二/同一件事说了两遍).
                 The duplicate row is gone; the pill is the single status surface. The next
                 milestone remains on the project detail page (ProjectView milestone cards). -->
            <div :class="{'proj-card__risk': p.facts.overdueTasks || p.facts.overdueMilestones}"><b>{{ $t('statsJ.overview.risk') }}</b> {{ p.facts.overdueTasks || p.facts.overdueMilestones ? $t('statsJ.overview.overdueRisk', { tasks: p.facts.overdueTasks, milestones: p.facts.overdueMilestones }) : $t('statsJ.overview.noOverdue') }}</div>
            <div :title="p.facts.recentWork"><b>{{ $t('statsJ.overview.recent') }}</b> {{ p.facts.recentWork || $t('statsJ.ProjectView.handoffNoRecord') }}<span v-if="p.facts.recentAt"> · {{ fmtDate(p.facts.recentAt) }}</span></div>
            <div :title="p.facts.nextAction"><b>{{ $t('statsJ.overview.action') }}</b> {{ p.facts.nextAction || $t('statsJ.ProjectView.handoffNoRecord') }}</div>
          </div>
        </div>
      </div>
      <!-- 过滤无结果 ≠ 真没项目:区分文案 + 一键清除筛选出口;filter=all 仍走原有"暂无项目"空态 -->
      <!-- A legacy project with a damaged category name is still a project record.
           It must be visible without inventing a replacement name or reassigning tasks.
           Presented as "unnamed projects": no internal IDs, no integrity lecture — the user
           only needs the task count and one action, "name it". Records without tasks are kept
           in the DOM (recovery pin) but not shown: there is nothing for the user to act on. -->
      <section v-if="unnamedCount" class="proj-recovery" aria-label="Unnamed projects">
        <h3 class="proj-recovery__title">{{ $t('statsB.ProjectsView.recoveryTitle', { n: unnamedCount }) }}</h3>
        <details v-for="p in unresolvedLegacyProjects" v-show="p.tasks.length" :key="String(p.id)" class="proj-recovery__entry">
          <summary>{{ $t('statsB.ProjectsView.recoveryItem', { count: p.tasks.length, open: p.tasks.filter(t => !t.complete).length }) }}</summary>
          <button type="button" class="proj-recovery__recover" @click.stop="recoverLegacy(p.id)">{{ $t('statsB.ProjectsView.recoveryRename') }}</button>
          <div class="proj-recovery__tasks">
            <button v-for="t in p.tasks" :key="t.taskId" type="button" class="proj-recovery__task" :title="t.taskContent" @click="openRecoveredTask(t)">{{ t.taskContent }}</button>
          </div>
        </details>
      </section>
      <!-- Soft-archived projects remain recoverable without recreating a project or moving tasks. -->
      <section v-if="archivedProjects.length" class="proj-recovery" aria-label="Archived projects">
        <h3 class="proj-recovery__title">{{ $t('statsB.ProjectsView.archivedTitle', { n: archivedProjects.length }) }}</h3>
        <div v-for="p in archivedProjects" :key="p.projectId" class="proj-recovery__archived">
          <span>{{ p.name }}</span>
          <button type="button" class="proj-recovery__recover" @click="restoreArchived(p.projectId)">{{ $t('statsB.ProjectsView.archivedRestore') }}</button>
        </div>
      </section>
      <empty-state v-if="!filteredProjects.length && !unresolvedLegacyProjects.length && !archivedProjects.length">
        <template #text>
          <template v-if="filter !== 'all' && projects.length">{{ $t('projQ.filteredEmpty') }}</template>
          <template v-else>{{ $t('statsB.ProjectsView.empty') }}</template>
        </template>
        <template #action>
          <button v-if="filter !== 'all' && projects.length" type="button" class="proj-filter__clear" @click="filter = 'all'">{{ $t('projQ.clearFilter') }}</button>
          <button v-else type="button" class="mini primary" @click="createProject"><app-icon name="plus" :size="12"/> {{ $t('statsB.ProjectsView.newProject') }}</button>
        </template>
      </empty-state>
    </div>
  </div>
</template>

<script lang="ts">
/**
 * Projects overview view (route todo-list-projects /todo-list/projects)
 * A navigation page at the same level as today's todos/insights; progressive disclosure: with no projects the sidebar entry doesn't appear and this page is unreachable.
 * One progress card per project: name/progress bar/task completion ratio/focus minutes/overdue count; click to open the project detail (ProjectView).
 */
import { dayjs, FMT } from '../utils/core.js'
import { dueStateOf, loadMilestones } from '../utils/milestones.js'
import { dayStart } from '../utils/todayBounds.js'
import { projectOverviewFacts } from '../utils/projectOverviewFacts.mjs'
import { dayPlannedLoad, loadLevel } from '../utils/loadWarn.js'
import { getEstimate } from '../utils/tomatoEstimate.js'
import { PROJECT_STATUSES, normalizeStatus, statusI18nKey, STATUS_FILTER_I18N_KEYS } from '../utils/projectStatus.js'
import EmptyState from '../components/EmptyState.vue'
import { roleButtonActivate } from '../utils/roleButtonKey.js' // [A9] Space+Enter button activation

/** Project stats sharing the same semantics as ProjectView/stats and the CLI's projectStatus.
 *  W53 F1: recycle-bin rows are filtered here too (defense in depth beside the projects computed's
 *  source filter) — done/total/overdue/lastActivity must never count soft-deleted rows. */
function projectStats (list, today0) {
  const live = (list || []).filter(t => !t.delete)
  const done = live.filter(t => t.complete)
  const today0n = today0 || +dayjs().startOf('day')
  const started = live.reduce((m, t) => Math.min(m, t.createTime || m), Infinity)
  return {
    total: live.length,
    doneCount: done.length,
    progress: live.length ? Math.round(done.length / live.length * 100) : 0,
    // [D15-A5] `estimate` IS accumulated focus minutes post-X2 (db-rows.js: estimate=r.focusMinutes) —
    // summing it yields MINUTES and the "专注 {n} 分钟" label is the correct rendering. Same field,
    // same semantic as ProjectView's stats.focusMinutes and TodoItem's focus-minutes pill.
    focusMinutes: live.reduce((s, t) => s + (t.estimate || 0), 0),
    startedAt: isFinite(started) ? started : 0,
    lastActivity: done.reduce((m, t) => Math.max(m, t.completedAt || 0), 0),
    // [W85 F1] same dayStart caliber as the load chip below: a drifted (non-midnight) dayStart row
    // of today must count as planned-today, not overdue — normalize both compare sides.
    overdue: live.filter(t => !t.complete && t.dayStart > 0 && dayStart(t.dayStart) < dayStart(today0n || today0)).length
  }
}

export default {
  name: 'ProjectOverviewView',
  components: { EmptyState },
  data () {
    return {
      filter: 'all', // status filter chip: 'all' | one of PROJECT_STATUSES
      projectEvidence: {} as any
    }
  },
  computed: {
    statusFilters () { return ['all', ...PROJECT_STATUSES] },
    archivedProjects () { return this.$store.state.projectV2.projects.filter(p => p.deleted) },
    unresolvedLegacyProjects () {
      const cats = this.$store.state.category.list || []
      const liveNamed = new Set(cats.filter(c => !c.delete && String(c.categoryName || '').trim()).map(c => String(c.categoryId)))
      const ids = this.$store.state.category.projectIds || []
      const tasks = (this.$store.state.todo.todoList || []).filter(t => t && !t.delete)
      return [...new Set(ids.map(String))].filter(id => !liveNamed.has(id) && !this.$store.state.projectV2.projects.some(p => p.projectId === 'prj_legacy_' + id))
        .map(id => ({ id, tasks: tasks.filter(t => String(t.categoryId) === id) }))
        .sort((a, b) => b.tasks.length - a.tasks.length)
    },
    /** unnamed projects the user can act on (legacy records that still hold tasks) */
    unnamedCount () { return this.unresolvedLegacyProjects.filter(p => p.tasks.length).length },
    loadThreshold () { return Number(this.$store.state.settings.dailyLoadWarnThreshold) || 0 },
    projects () {
      const today0 = this.$store.state.todo.todayTimestamp || +dayjs().startOf('day')
      const threshold = this.loadThreshold
      const links = this.$store.state.projectV2.taskProjects
      const allTasks = this.$store.state.todo.todoList || []
      return this.$store.getters['projectV2/all'].map(entity => {
        // Project identity and membership come ONLY from V2. Legacy category metadata
        // is a read-only compatibility projection for colors/milestones/deadlines.
        const sourceId = entity.legacyCategoryId || entity.projectId
        const sourceCategory = this.$store.getters['category/byId'](sourceId)
        const c = {
          categoryId: entity.projectId,
          categoryName: entity.name,
          categoryColor: entity.color || (sourceCategory && sourceCategory.categoryColor) || 'var(--brand)'
        }
        const todos = allTasks.filter(t => !t.delete && links[t.taskId] === entity.projectId)
        const meta = (this.$store.getters['category/projectMeta'])[sourceId] || {}
        // [W85 F1] strict `t.dayStart === today0` excluded drifted rows whose dayStart was a
        // non-midnight ts of today, forking from the DayRail day caliber. Normalize both sides
        // through dayStart (todayBounds single source) so "planned today" matches the rail.
        const load = dayPlannedLoad(todos.filter(t => dayStart(t.dayStart) === dayStart(today0)), t => getEstimate(t.taskId))
        return {
          cat: c,
          stats: projectStats(todos, this.$store.state.todo.todayTimestamp),
          deadline: entity.deadline == null ? (meta.deadline || 0) : entity.deadline,
          facts: projectOverviewFacts(todos, (this.projectEvidence[entity.projectId] || {}).milestones || (meta.nextMilestone ? [meta.nextMilestone] : []),
            (this.projectEvidence[entity.projectId] || {}).episodes, today0),
          status: entity.status || 'active',
          load,
          loadWarn: loadLevel(load, threshold) === 'warn'
        }
      })
    },
    filteredProjects () {
      return this.filter === 'all' ? this.projects : this.projects.filter(p => p.status === this.filter)
    }
  },
  created () { this._evAlive = true; this.$store.dispatch('projectV2/refresh').then(() => this.reloadEvidence()).catch(() => {}) },
  mounted () {
    if (window.todoAPI && window.todoAPI.onTodosChanged) {
      this._offTodosChanged = window.todoAPI.onTodosChanged(() => {
        this.$store.dispatch('projectV2/refresh').catch(() => {})
        this.reloadEvidence()
      })
    }
  },
  beforeUnmount () { this._evAlive = false; if (this._offTodosChanged) this._offTodosChanged() },
  methods: {
    async reloadEvidence () {
      // Sequence token (same pattern as DepView.loadPos / WeatherWidget._shapeSeq): reloadEvidence
      // fires from BOTH created() and the onTodosChanged broadcast; overlapping invocations could
      // resolve out of order and let the older snapshot land last (stale evidence cards). Each
      // continuation only commits if it is still the newest invocation and the component is alive.
      const seq = this._evSeq = (this._evSeq || 0) + 1
      const projects = this.$store.getters['projectV2/all']
      const patch = {}
      await Promise.all(projects.map(async project => {
        const [milestones, episodes] = await Promise.all([
          loadMilestones(project.legacyCategoryId || project.projectId),
          window.todoAPI && window.todoAPI.dbCall
            ? window.todoAPI.dbCall('queryEpisodesByCategory', project.projectId).catch(() => null)
            : Promise.resolve(null)
        ])
        patch[project.projectId] = { milestones, episodes }
      }))
      if (seq !== this._evSeq || !this._evAlive) return
      this.projectEvidence = patch
    },
    /* [A9] status pill button: Space joins Enter, stopped so the card's open activation doesn't double-fire */
    /* [D18-DOM3] project card: ARIA button pattern (Space joins Enter); name ships as aria-label */
    onOpenKey (p, e) {
      roleButtonActivate(function () { this.open(p.cat.categoryId) }).call(this, e)
    },
    onStatusKey (p, e) {
      roleButtonActivate(function () { this.cycleStatus(p.cat.categoryId, p.status) }, { stop: true }).call(this, e)
    },
    statusKey (s) { return statusI18nKey(s) },
    filterKey (f) { return STATUS_FILTER_I18N_KEYS[f] || STATUS_FILTER_I18N_KEYS.all },
    /** Status pill on the card cycles through the lifecycle (compact card layout beats a dropdown here).
     *  Every switch toasts the new status; landing on 'cancelled' asks for confirmation first — a single
     *  accidental click must not silently kill a project's status.
     *  [D13 A3] the write now goes through the awaited setProjectStatus action: success is toasted
     *  only after the meta put lands; a failed write rolls the pill back and toasts an error
     *  (previously 'status changed' fired on the optimistic commit and the value silently
     *  reverted on the next launch). */
    cycleStatus (id, cur) {
      const i = PROJECT_STATUSES.indexOf(normalizeStatus(cur))
      const next = PROJECT_STATUSES[(i + 1) % PROJECT_STATUSES.length]
      const apply = async () => {
        try {
          await this.$store.dispatch('projectV2/update', { projectId: id, patch: { status: next } })
        } catch (e) {
          // [UX-E 2026-12-04] the raw exception no longer rides the toast; the {m} param is
          // dropped (key text request: 项目状态保存失败，请重试) and the error is logged here.
          console.error('[overview] project status change failed:', e)
          if (this.$message) this.$message.error(this.$t('projQ.statusChangeFailed'))
          return
        }
        if (this.$message) this.$message.success(this.$t('projQ.statusChanged', { s: this.$t(statusI18nKey(next)) }))
      }
      if (next === 'cancelled') {
        this.$confirm(this.$t('projQ.cancelConfirmText'), this.$t('projQ.cancelConfirmTitle'), { type: 'warning' })
          .then(apply).catch(() => {})
      } else apply()
    },
    fmtDate (ts) { return ts ? dayjs(ts).format(FMT.date) : '—' },
    deadlineText (ts) {
      // Wall-clock caliber: the day count must run against the store's todayTimestamp (the same
      // day-start anchor ProjectView.daysLeft uses), not a raw Date.now(). A deadline anchored
      // at today's 00:00 counted `ceil((0 - nowMs)/864e5)` = 0 or -1 depending on the wall time
      // of the visit — the card flipped between "overdue" and "0 days left" across midnight
      // while the project page (todayTs-based) correctly said "due today".
      const base = this.$store.state.todo.todayTimestamp || dayjs().startOf('day').valueOf()
      // W83-F1: calendar day diff from the same dueStateOf/dayStart caliber as the styling channel —
      // raw-ms ceil disagreed with the class channel on DST 25h days (text=2 days, class=soon).
      const d = dayjs(dayStart(ts)).diff(dayjs(dayStart(base)), 'day')
      if (d < 0) return this.$t('statsB.ProjectsView.overdue')
      if (d === 0) return this.$t('statsB.ProjectView.dueToday')
      return d <= 3 ? this.$t('statsB.ProjectsView.dueInDays3', { n: d }) : this.$t('statsB.ProjectsView.dueInDays', { n: d })
    },
    deadlineClass (ts) {
      // [w28 P3 fix 2026-11-01] deadlineText was moved to the store's todayTimestamp caliber but
      // the class channel was missed: pass the same anchor so the overdue/soon styling flips with
      // the text at midnight, not on a wall-clock-of-render schedule.
      const s = dueStateOf(ts, this.$store.state.todo.todayTimestamp)
      return s === 'overdue' ? 'proj-card__dl--over' : (s === 'soon' ? 'proj-card__dl--soon' : '')
    },
    open (id) { this.$router.push({ name: 'todo-list-project', params: { id: String(id) } }).catch(() => {}) },
    openRecoveredTask (t) { this.$store.commit('ui/openEdit', t) },
    async restoreArchived (projectId) {
      try {
        await this.$store.dispatch('projectV2/update', { projectId, patch: { deleted: false } })
      } catch (e) {
        // [UX-E 2026-12-04] prefix-only toast ("项目恢复失败" is already complete); raw error here
        console.error('[overview] archived-project restore failed:', e)
        this.$message.error(this.$t('statsB.ProjectsView.recoveryFailed'))
      }
    },
    async recoverLegacy (legacyCategoryId) {
      // Names are restored only after a deliberate human confirmation. No tag inference.
      let value
      try {
        ({ value } = await this.$prompt(this.$t('statsB.ProjectsView.recoveryPrompt'),
          this.$t('statsB.ProjectsView.recoveryRename'), {
            inputValue: '', inputPattern: /\S/, inputErrorMessage: this.$t('statsB.ProjectsView.nameRequired')
          }))
      } catch { return }
      const name = String(value || '').trim()
      if (!name) return
      try {
        const project = await this.$store.dispatch('projectV2/recoverLegacy', { legacyCategoryId, name })
        await this.reloadEvidence()
        this.open(project.projectId)
      } catch (e) {
        // [UX-E 2026-12-04] prefix-only toast; raw error to the console
        console.error('[overview] legacy project recovery failed:', e)
        this.$message.error(this.$t('statsB.ProjectsView.recoveryFailed'))
      }
    },

    /** Progress ring SVG parameters (r=13, viewBox 32) */
    ring (p) {
      const C = 2 * Math.PI * 13
      return { dasharray: C.toFixed(1), dashoffset: (C * (1 - p / 100)).toFixed(1) }
    },
    /** New projects are real entities, not a new category plus a hidden flag. */
    async createProject () {
      let value
      try {
        ({ value } = await this.$prompt(this.$t('statsB.ProjectsView.promptText'), this.$t('statsB.ProjectsView.promptTitle'), {
          inputValue: '', inputPattern: /\S/, inputErrorMessage: this.$t('statsB.ProjectsView.nameRequired')
        }))
      } catch { return }
      const name = String(value || '').trim()
      if (!name) return
      try {
        const project = await this.$store.dispatch('projectV2/create', { name })
        this.$message.success(this.$t('statsB.ProjectsView.created', { name }))
        this.open(project.projectId)
      } catch (e) {
        // [UX-E 2026-12-04] the key text already carries the full sentence; the raw exception
        // goes to the console instead of the toast
        console.error('[overview] project create failed:', e)
        this.$message.error(this.$t('statsB.ProjectsView.createFailed', { name }))
      }
    }
  },

}
</script>
<style>
.proj-card {
  padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--radius-md);
  background: var(--hover-bg); cursor: pointer; transition: box-shadow var(--t-base), transform var(--t-base);
}
.proj-card:hover { box-shadow: 0 4px 16px rgba(0, 0, 0, .08); transform: translateY(-1px); }
.proj-card__head { display: flex; align-items: center; gap: var(--space-2); }
.proj-card__name { font-size: var(--fs-base); font-weight: 600; color: var(--text-1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.proj-card__meta { display: flex; gap: var(--space-3); margin-top: var(--space-2); font-size: var(--fs-xs); color: var(--text-3); flex-wrap: wrap; }
.proj-card__overdue { color: var(--danger); font-weight: 600; }
.proj-card__start { margin-left: auto; }
.proj-card__head .proj-ring { margin-left: auto; flex-shrink: 0; }
.proj-card__dl { font-weight: 600; color: var(--brand-dark); }
.proj-card__dl--over { color: var(--danger); }
/* N3 截止/临近卡片色 */
.proj-card__dl--soon { color: var(--warn); }
html[data-theme="dark"] .proj-card { background: rgba(255, 255, 255, .03); }
/* 项目总览页（导航级入口的卡片栅格；渐进披露：无项目时整页不可达） */
.proj-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: var(--space-3); padding: 16px 28px; }
/* 项目总览页工具条：说明文案 + 新建项目按钮（入口常驻后的主创建路径） */
.proj-toolbar {
  display: flex; align-items: center; gap: var(--space-3);
  padding: 12px 28px 0;
}
.proj-toolbar__tip { font-size: var(--fs-xs); color: var(--text-3); }
.proj-new-btn { display: inline-flex; align-items: center; gap: 5px; }
/* 进度环（项目卡片右上角，进度=任务完成比） */
.proj-ring__track { fill: none; stroke: var(--track-bg); stroke-width: 3.4; }
.proj-ring__fill { fill: none; stroke-width: 3.4; stroke-linecap: round; transform: rotate(-90deg); transform-origin: 16px 16px; transition: stroke-dashoffset var(--t-slow); }
.proj-ring__text { font-size: var(--fs-2xs); font-weight: 600; fill: var(--text-2); }
/* ---- Project status: filter chips above the grid + status pill / today-load chip on each card ---- */
.proj-filter { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); padding: 12px 28px 0; }
.proj-filter__chip {
  font-size: var(--fs-xs); color: var(--text-2); background: var(--gray-bg);
  padding: 3px 12px; border: 1px solid transparent; border-radius: var(--radius-pill);
  transition: all var(--t-fast);
}
.proj-filter__chip:hover { color: var(--brand-text); background: var(--brand-light); }
.proj-filter__chip.on { color: var(--brand-text); border-color: var(--brand); background: var(--brand-light); font-weight: 600; }
.proj-filter__chip:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
/* 过滤空态的"清除筛选"出口(过滤无结果 ≠ 暂无项目,要能一键回到全部) */
.proj-filter__clear {
  margin-top: var(--space-2); font-size: var(--fs-xs); color: var(--brand-text);
  background: var(--brand-light); border: 1px solid var(--brand); border-radius: var(--radius-pill);
  padding: 3px 12px; cursor: pointer; transition: all var(--t-fast);
}
.proj-filter__clear:hover { background: var(--brand); color: #fff; }
.proj-status {
  font-style: normal; font-size: var(--fs-2xs); font-weight: 600; line-height: 1;
  padding: 3px 8px; border-radius: var(--radius-pill); cursor: pointer; flex-shrink: 0;
  transition: transform var(--t-fast);
}
.proj-status:hover { transform: scale(1.06); }
.proj-status:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
.proj-status--active { color: var(--brand-text); background: var(--brand-light); }
.proj-status--paused { color: var(--warn); background: rgba(230, 162, 60, .12); }
.proj-status--done { color: var(--ok, #2e9e44); background: rgba(46, 158, 68, .1); }
.proj-status--cancelled { color: var(--text-3); background: var(--gray-bg); }
.proj-load {
  font-variant-numeric: tabular-nums; color: var(--text-3); background: var(--gray-bg);
  padding: 1px 7px; border-radius: var(--radius-pill);
}
.proj-load--warn { color: var(--warn); background: rgba(230, 162, 60, .12); font-weight: 600; }
.proj-card__facts { margin-top: var(--space-2); padding-top: var(--space-2); border-top: 1px solid var(--line); font-size: var(--fs-xs); color: var(--text-2); line-height: 1.6; }
.proj-card__facts > div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.proj-card__facts b { color: var(--text-3); font-weight: 500; margin-right: 4px; }
.proj-card__facts .proj-card__risk { color: var(--danger); }
.proj-recovery { margin: 22px 28px; padding: 16px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--gray-bg); }
.proj-recovery__title { font-size: var(--fs-md); font-weight: 600; margin: 0 0 6px; color: var(--text-1); }
.proj-recovery__explain { font-size: var(--fs-xs); color: var(--text-3); line-height: 1.6; margin: 0 0 12px; }
.proj-recovery__entry { border-top: 1px solid var(--line); padding: 9px 0; color: var(--text-2); }
.proj-recovery__entry summary { cursor: pointer; font-size: var(--fs-sm); line-height: 1.5; overflow-wrap: anywhere; }
.proj-recovery__entry summary:hover { color: var(--brand-text); }
.proj-recovery__tasks { max-height: 210px; overflow-y: auto; display: flex; flex-direction: column; gap: 3px; padding: 7px 0 4px 16px; }
.proj-recovery__task { text-align: left; color: var(--text-2); font-size: var(--fs-xs); padding: 4px 7px; border-radius: var(--radius-sm); overflow-wrap: anywhere; }
.proj-recovery__task:hover, .proj-recovery__task:focus-visible { color: var(--brand-text); background: var(--brand-light); }
.proj-recovery__archived { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); border-top: 1px solid var(--line); padding: 8px 0; font-size: var(--fs-sm); }
.proj-recovery__recover { margin: 8px 0; padding: 5px 12px; font-size: var(--fs-xs); border: 1px solid var(--brand); color: var(--brand-text); border-radius: var(--radius-sm); }
.proj-recovery__recover:hover { background: var(--brand-light); }
.proj-recovery__empty { color: var(--text-3); font-size: var(--fs-xs); margin: 6px 0 0 18px; }
</style>
