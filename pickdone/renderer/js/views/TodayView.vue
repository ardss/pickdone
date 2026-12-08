<template>

  <div class="pd-view-page today-v1">
    <div class="today-body">
      <day-rail/>
      <div class="today-main">
        <!-- Quick add is the first row of this column (the time rail beside it runs from the very top) -->
        <div class="view-head today-qa"><quick-add class="qa-wrap"/></div>
        <!-- Option A (user-finalized): view switch folded into the right end of the date strip, saving a separate toolbar row -->
        <day-date-strip>
          <template #append>
            <div class="pd-view-seg" role="group" :aria-label="$t('statsE.TodayView.segLabel')">
              <button :class="{on: viewMode==='list'}" :title="$t('statsE.TodayView.listView')" :aria-label="$t('statsE.TodayView.listView')" :aria-pressed="viewMode==='list' ? 'true' : 'false'" @click="viewMode='list'"><pd-app-icon name="list" :size="14"/></button>
              <button :class="{on: viewMode==='matrix'}" :title="$t('statsE.TodayView.matrixView')" :aria-label="$t('statsE.TodayView.matrixView')" :aria-pressed="viewMode==='matrix' ? 'true' : 'false'" @click="viewMode='matrix'"><pd-app-icon name="matrix" :size="14"/></button>
              <button :class="{on: viewMode==='deck'}" :title="$t('statsE.TodayView.deckView')" :aria-label="$t('statsE.TodayView.deckView')" :aria-pressed="viewMode==='deck' ? 'true' : 'false'" @click="viewMode='deck'"><pd-app-icon name="copy" :size="14"/></button>
              <button v-if="settings.showDepsModule" :class="{on: viewMode==='deps'}" :title="$t('statsE.TodayView.depsView')" :aria-label="$t('statsE.TodayView.depsView')" :aria-pressed="viewMode==='deps' ? 'true' : 'false'" @click="viewMode='deps'"><pd-app-icon name="link" :size="14"/></button>
            </div>
            <!-- Project filter (today-page project association): compact dropdown in the same TodoBox dropdown-select language,
                 mounted at the right end of the date strip so the existing toolbar structure stays untouched.
                 Gated on the projects module switch (nav-gate authority: projects ride on their own switch alone) -->
            <div v-if="settings.showProjectsModule && projects.length" class="dropdown-select pd-proj-filter" :class="{ 'is-open': openDd === 'proj' }">
              <el-popover ref="popProj" placement="bottom-end" width="180" trigger="click" :hide-after="0" popper-class="dd-pop" @show="openDd = 'proj'" @hide="openDd = null">
                <!-- [W8] listbox/option roles + the shared dd-menu keyboard contract (arrow cycling,
                     Esc closes and refocuses the trigger) — same semantics as TodoBoxView's menus -->
                <ul class="dd-menu" role="listbox" :aria-label="$t('todayT.filterLabel')" @keydown="onProjMenuKey">
                  <li role="option" :aria-selected="!projFilter ? 'true' : 'false'" :class="{ on: !projFilter }" tabindex="0" @click="setProjFilter(0)" @keydown.enter.prevent="setProjFilter(0)">{{ $t('todayT.filterAll') }}</li>
                  <li v-for="p in projects" :key="p.categoryId" role="option" :aria-selected="p.categoryId === projFilter ? 'true' : 'false'" tabindex="0"
                      :class="{ on: p.categoryId === projFilter }" @click="setProjFilter(p.categoryId)" @keydown.enter.prevent="setProjFilter(p.categoryId)">
                    <i class="pd-proj-opt-dot" :style="{ background: p.categoryColor }" aria-hidden="true"></i>{{ p.categoryName }}
                  </li>
                </ul>
                <template #reference>
                  <span class="dropdown-select__label" role="button" tabindex="0"
                        :title="$t('todayT.filterLabel')" :aria-label="$t('todayT.filterLabel')"
                        :aria-expanded="openDd === 'proj' ? 'true' : 'false'" aria-haspopup="listbox"
                        @keydown="onProjTriggerKey"><i v-if="projFilter && projFilterDot" class="pd-proj-opt-dot" :style="{ background: projFilterDot }" aria-hidden="true"></i><span class="pd-proj-cur" :title="projFilterLabel">{{ projFilterLabel }}</span><i class="dd-caret">&#9662;</i></span>
                </template>
              </el-popover>
            </div>
          </template>
        </day-date-strip>
        <!-- Persistent planned-load band (stays visible even when DayRail collapses).
             One number for the whole app (owner decision 2026-12-05): planned comes from the
             shared loadWarn engine, the denominator is ALWAYS dailyTomatoTarget, and
             dailyLoadWarnThreshold only drives the warning colour / the over-by chip. -->
        <div v-if="workloadSummary.visible" class="today-workload-band" :class="'today-workload-band--' + workloadSummary.level" role="status">
          <span class="twb-label">{{ workloadSummary.isOtherDay ? $t('loadR.bandLabelDay') : $t('loadR.bandLabel') }}</span>
          <template v-if="workloadSummary.estimated">
            <span class="twb-meter" aria-hidden="true"><i class="twb-meter__fill" :style="{ width: workloadSummary.pct + '%' }"></i></span>
            <span class="twb-nums">{{ $t('loadR.bandPlanned', { planned: workloadSummary.planned, target: workloadSummary.target }) }}</span>
          </template>
          <span v-if="workloadSummary.allDone" class="twb-chip twb-chip--ok">{{ $t('loadR.bandAllDone') }}</span>
          <span v-else-if="workloadSummary.overBy > 0" class="twb-chip" :class="{ 'twb-chip--danger': workloadSummary.level === 'danger' }">{{ $t('loadR.bandOverload', { n: workloadSummary.overBy }) }}</span>
          <span v-if="!workloadSummary.allDone && !workloadSummary.estimated" class="twb-nums">{{ $t('loadR.bandUnestimatedAll', { n: workloadSummary.unestimated }) }}</span>
          <span v-else-if="workloadSummary.unestimated > 0" class="twb-unest">{{ $t('loadR.bandUnestimated', { n: workloadSummary.unestimated }) }}</span>
        </div>
        <!-- The timeline is shared by all three today-page views: planning context stays coherent across list/matrix/deck (finalized by user 2026-08-31) -->
        <div v-if="viewMode==='deps' && settings.showDepsModule" class="today-list"><pd-dep-view :project-filter="projFilter || null"/></div>
        <!-- [W8] an empty matrix must not render four empty drop quadrants (they read as broken
             UI and invite drags that have nothing to drop): same empty-state + create entry as
             the list view; MatrixGrid only mounts when there is something to quadrant -->
        <div v-else-if="viewMode==='matrix'" class="today-list">
          <empty-state v-if="!matrixTasks.length">
            <template #text>{{ emptyText }}</template>
            <template #action><button type="button" class="mini primary" @click="openQuickAdd">{{ $t('statsC.TodoBox.emptyCreate') }}</button></template>
          </empty-state>
          <pd-matrix-grid v-else :tasks="matrixTasks"/>
        </div>
        <div v-else-if="viewMode==='deck'" class="today-list"><pd-day-deck :tasks="deckTasks"/></div>
        <div v-else class="today-list"><todo-groups :groups="groups" :empty-text="emptyText" :project-badge="!!settings.showProjectsModule"/></div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { FMT } from '../utils/core.js'
import { dayStart } from '../utils/todayBounds.js' // [w17] consumer-side dayStart() normalization for the list bucketing (same caliber as the deck)
import { maybeRunTour } from '../utils/onboardingTours.js'
import { getEstimate, ensureEstimate } from '../utils/tomatoEstimate.js'
import { dayPlannedLoad, unestimatedCount } from '../utils/loadWarn.js' // unified planned-load engine (band + DayRail badge + project chip)
/** Today's todos —— expired uncompleted (collapsed groups by date) + today + completed today.
 *  The former "recent todos" page was removed (finalized by user on 2026-08-29): expired tasks roll into this page as a hierarchy,
 *  the "roll to today?" prompt logic stays unchanged — choosing "no" keeps the original date, still visible in this page's expired group. */
import TodoGroups from '../components/TodoGroups.vue'
import DayDateStrip from '../components/DayDateStrip.vue'
import MatrixGrid from '../components/MatrixGrid.vue'
import DayDeck from '../components/DayDeck.vue'
import DepView from '../components/DepView.vue'
import DayRail from '../components/DayRail.vue'
import EmptyState from '../components/EmptyState.vue'
import QuickAdd from '../components/QuickAdd.vue'
import { roleButtonActivate } from '../utils/roleButtonKey.js' // [A9] Space+Enter button activation
import { ddMenuKey } from '../utils/dd-menu.js' // [W8] shared dd-menu listbox keyboard contract

// [navgate-fix] pure-start (extracted by tests/views-navgate-ui-behaviour.test.mjs)
/** Restore the persisted today view mode: unknown/missing values fall back (matrix deep link
 *  honored), and a residual 'deps' preference must not resurrect a gated-off view — with
 *  showDepsModule off the segment button is hidden, which would leave the
 *  switch without any active state, so 'deps' falls back to 'list' */
function pickViewMode (saved, wantsMatrix, depsAllowed) {
  const mode = ['list', 'matrix', 'deck', 'deps'].includes(saved) ? saved : (wantsMatrix ? 'matrix' : 'list')
  return mode === 'deps' && !depsAllowed ? 'list' : mode
}
// [navgate-fix] pure-end

export default {
  name: 'TodayView',
  components: { TodoGroups, DayDateStrip, EmptyState, QuickAdd, PdMatrixGrid: MatrixGrid, PdDayDeck: DayDeck, PdDepView: DepView, DayRail },
  data () {
    // View selection persistence: keep the last used view across refresh/restart (fall back to list on missing/invalid value)
    let saved = null
    try { saved = localStorage.getItem('todayViewMode') } catch {}
    const s = this.$store.state.settings
    const mode = pickViewMode(saved, !!this.$route.query.matrix, !!s.showDepsModule)
    // projFilter: project categoryId the today list is filtered by (0 = All); openDd: which toolbar dropdown is open
    return { viewMode: mode, projFilter: 0, openDd: null }
  },
  mounted () {
    // Selected date goes into route query: preserve state across refresh/back-forward
    const q = this.$route.query.date
    if (q) {
      const ts = +window.dayjs(String(q)).startOf('day')
      if (!isNaN(ts)) this.$store.commit('ui/setDaySelected', ts)
    }
    // Project deep link: #/todo-list/today?project=<categoryId> opens today pre-filtered (project view -> today linking)
    this.syncProjFromRoute(this.$route.query.project)
    // First entry to the today page: spotlight mini tour (shown once; can be replayed from the settings page)
    maybeRunTour('today', 1500)
  },
  methods: {
    /** Route query -> filter state. Accepts a project categoryId; unknown ids fall back to All and the
     *  stale param is stripped from the URL. [W73 F1] the id must be a flagged PROJECT (projects.some) —
     *  the former byId fallback also accepted plain categories, silently filtering the list by a
     *  non-project category while projFilterLabel fell back to "All". The projects() watcher
     *  re-validates once the async project flags finish loading, so cold-start deep links are
     *  still covered. With the projects module off the filter is inert too (no dropdown to clear
     *  it otherwise). */
    syncProjFromRoute (v) {
      const raw = v != null ? String(v) : ''
      const id = raw.startsWith('prj_') ? raw : (Number(raw) || 0)
      const valid = !!(id && this.settings.showProjectsModule && this.projects.some(p => p.categoryId === id))
      const next = valid ? id : 0
      if (next !== this.projFilter) this.projFilter = next
      if (v != null && !valid) {
        this.$router.replace({ query: { ...this.$route.query, project: undefined } }).catch(() => {})
      }
    },
    /** Filter dropdown -> state (0 = All); the projFilter watcher mirrors the choice back into the route query */
    setProjFilter (id) { this.projFilter = id || 0 },
    /** Client-side project filter applied to every today group (supports both projectV2 prj_* and legacy categoryId) */
    fitProj (list) {
      if (!this.projFilter) return list
      if (typeof this.projFilter === 'string' && this.projFilter.startsWith('prj_')) {
        const forTask = this.$store.getters['projectV2/forTask']
        return list.filter(t => forTask && forTask(t.taskId) === this.projFilter)
      }
      return list.filter(t => t.categoryId === this.projFilter)
    },
    projTriggerKey (e) { (e.currentTarget as HTMLElement).click() },
    /* [A9] dropdown trigger button: Space joins Enter as activation keys (same .prevent, no .stop, as before) */
    onProjTriggerKey: roleButtonActivate(function (e) { this.projTriggerKey(e) }),
    /* [W8] listbox keyboard contract for the project filter menu: shared util handles arrow
       cycling; Esc hides the popover ref and returns focus to its trigger (popper content is
       teleported to body, so the trigger is recovered inside the component tree) */
    onProjMenuKey (e) {
      ddMenuKey(e, { onClose: () => this.closeProjDd() })
    },
    closeProjDd () {
      this.openDd = null
      const pop = this.$refs.popProj
      try { if (pop && typeof pop.hide === 'function') pop.hide() } catch (err) { /* popover already gone */ }
      const trigger = this.$el && this.$el.querySelector('.pd-proj-filter .dropdown-select__label')
      if (trigger) trigger.focus()
    },
    /* [W8] empty matrix view reuses the list view's create entry: same QuickAdd summon channel
       as TodoBoxView.openQuickAdd (main.js focusQuickAdd) */
    openQuickAdd () {
      if (document.querySelector('.qa-wrap')) { window.dispatchEvent(new CustomEvent('todo:focus-quickadd')); return }
      this.$router.push({ name: 'todo-list-today' }).then(() => {
        setTimeout(() => window.dispatchEvent(new CustomEvent('todo:focus-quickadd')), 120)
      }).catch(() => {}) // [W51-F1] redundant navigation must not become an unhandled rejection (main.js:600 shape)
    },
  },
  watch: {
    viewMode (m) { try { localStorage.setItem('todayViewMode', m) } catch {} },
    // The date param changing under the same route (browser back/forward, external navigation) must also sync the selected day — previously read only once in mounted
    '$route.query.date' (q) {
      if (!q) { this.$store.commit('ui/setDaySelected', 0); return }
      const ts = +window.dayjs(String(q)).startOf('day')
      if (!isNaN(ts)) this.$store.commit('ui/setDaySelected', ts)
    },
    // Bidirectional linking (project view -> today): ?project=<categoryId> applies the filter, arriving without it resets to All
    '$route.query.project' (v) { this.syncProjFromRoute(v) },
    // Filter -> route: keep the URL shareable (date param preserved), matching the date query pattern above
    projFilter (v) {
      const want = v ? String(v) : undefined
      if (want !== this.$route.query.project) {
        this.$router.replace({ query: { ...this.$route.query, ...(want ? { project: want } : { project: undefined }) } }).catch(() => {})
      }
    },
    // Re-validate once the async project flags finish loading (cold-start deep link) or when a project is unflagged/deleted
    projects () {
      if (this.projFilter && !this.projects.some(p => p.categoryId === this.projFilter)) this.projFilter = 0
    },
    '$store.state.ui.daySelectedTs' (ts) {
      const want = ts && ts !== +window.dayjs().startOf('day') ? window.dayjs(ts).format(FMT.date) : undefined
      const cur = this.$route.query.date
      if (want !== cur) this.$router.replace({ query: { ...this.$route.query, ...(want ? { date: want } : { date: undefined }) } }).catch(() => {})
    }
  },
  computed: {
    matrixTasks () {
      // W53 F1: the today-done / day-done groups must not feed the quadrant matrix — a completed
      // row in it could be dragged or Ctrl+Alt+N moved, rewriting important/urgent/priority and
      // bypassing the "completed tasks are immovable" contract (MatrixGrid's own guards back this up).
      return this.groups.flatMap(g => g.todos).filter(t => !t.complete)
    },
    // Unified planned-load band (owner decision 2026-12-05): ONE number for the whole app.
    // planned = shared engine utils/loadWarn.js dayPlannedLoad — unfinished tasks only, real
    // estimates only (unestimated tasks are counted as tasks) — fed with THIS day's groups only
    // (today-today / today-done / day-sel / day-done; overdue groups are their own problem and
    // stay out of the number, same caliber as the DayRail badge and the project load chip).
    // The denominator is ALWAYS dailyTomatoTarget; dailyLoadWarnThreshold no longer caps the
    // meter — it only turns the band red (and the over-by chip danger) when planned exceeds it.
    // No "remaining" figure anymore: under target shows nothing extra, over target shows Over-by-n.
    workloadSummary () {
      const DAY_KEYS = ['today-today', 'today-done', 'day-sel', 'day-done']
      const todays = this.groups.filter(g => DAY_KEYS.includes(g.key)).flatMap(g => g.todos)
      const selTs = this.$store.state.ui.daySelectedTs
      const todayTs = +window.dayjs().startOf('day')
      const isOtherDay = !!(selTs && selTs !== todayTs)
      const target = Math.max(1, Math.round(Number(this.settings.dailyTomatoTarget) || 8))
      const rawWarn = Number(this.settings.dailyLoadWarnThreshold)
      const warnEnabled = Number.isFinite(rawWarn) ? rawWarn > 0 : true
      const threshold = warnEnabled ? Math.max(1, Math.round(rawWarn || 10)) : 0
      for (const t of todays) ensureEstimate(t.taskId)
      // Owner report 2026-12-05: the numerator is the sum of the estimates the user actually
      // entered; unestimated tasks are counted as tasks, never turned into tomatoes.
      const planned = dayPlannedLoad(todays, t => getEstimate(t.taskId))
      const openCount = todays.reduce((n, t) => n + (t && !t.complete ? 1 : 0), 0)
      const unestimated = unestimatedCount(todays, t => getEstimate(t.taskId))
      const estimated = planned > 0
      const overBy = Math.max(0, planned - target)
      const pct = Math.min(100, Math.round((planned / target) * 100))
      const level = threshold > 0 && planned > threshold ? 'danger' : 'ok'
      return { openCount, planned, estimated, unestimated, target, overBy, pct, level, isOtherDay, allDone: openCount === 0 && todays.length > 0, visible: todays.length > 0 }
    },
    deckTasks () {
      // The card view buckets across its ±30d window (extendable to the selected day), so it needs
      // the full non-deleted list with the project filter applied; DayDeck still applies its own
      // delete/dayStart filters internally
      return this.fitProj(this.$store.state.todo.todoList)
    },
    v () { return this.$store.getters['todo/views'] },
    settings () { return this.$store.state.settings },
    // Unified project list: authoritative projectV2 entities plus any non-migrated legacy project categories
    projects () {
      const v2 = (this.$store.getters['projectV2/all'] || []).map(p => ({
        categoryId: p.projectId,
        categoryName: p.name,
        categoryColor: p.color || '#0f9d8f',
        legacyCategoryId: p.legacyCategoryId || null,
        isV2: true
      }))
      const migratedLegacy = new Set(v2.map(p => p.legacyCategoryId).filter(Boolean))
      const legacy = (this.$store.getters['category/projects'] || []).filter(c => !migratedLegacy.has(c.categoryId))
      return [...v2, ...legacy]
    },
    projFilterLabel () {
      if (!this.projFilter) return this.$t('todayT.filterAll')
      const p = this.projects.find(x => x.categoryId === this.projFilter)
      return p ? p.categoryName : this.$t('todayT.filterAll')
    },
    projFilterDot () {
      const p = this.projects.find(x => x.categoryId === this.projFilter)
      return p ? p.categoryColor : ''
    },
    emptyText () {
      // With a project filter active the generic "nothing scheduled" copy would mislead — use a filter-specific message
      return this.projFilter ? this.$t('todayT.emptyFiltered') : this.$t('statsE.TodayView.emptyDay')
    },
    groups () {
      const g = []
      const dayjs = window.dayjs
      // [w17] consumer-side dayStart() normalization (same as DayDeck's deckCards bucketing):
      // a bare `t.dayStart === sel` silently dropped drifted rows (cross-timezone synced rows with
      // non-midnight ms, or 'YYYY-MM-DD' ISO strings parsed as UTC) that the deck still showed.
      const sel = dayStart(this.$store.state.ui.daySelectedTs || dayjs().startOf('day').valueOf())
      const isToday = sel === dayjs().startOf('day').valueOf()
      if (!isToday) {
        // Project baseline behavior: selecting another date in today view -> show that day's tasks
        const all = this.fitProj(this.$store.getters['todo/activeList'].filter(t => dayStart(t.dayStart) === sel))
        const undone = all.filter(t => !t.complete)
        const done = all.filter(t => t.complete)
        const lbl = sel === +dayjs().add(1, 'day').startOf('day') ? this.$t('statsA.core.tomorrow')
          : (sel === +dayjs().subtract(1, 'day').startOf('day') ? this.$t('statsA.core.yesterday')
             : dayjs(sel).format(FMT.cnDate))
        // Empty days don't render a 0-count empty header (users found it odd): with nothing uncompleted, fall straight to the empty-state copy "nothing scheduled for this day"
        if (undone.length) g.push({ key: 'day-sel', label: lbl, weekOf: sel, brand: true, todos: undone, count: undone.length })
        // Completed group always present (collapsed by default, finalized by user on 2026-08-30: a hide toggle adds mental burden)
        if (done.length) g.push({ key: 'day-done', label: this.$t('statsE.SearchView.statusCompleted'), todos: done, count: done.length })
        return g
      }
      // [UX 2026-10-21] TODAY FIRST: the user's own day must not sink below every overdue
      // group (with uncompleted tasks on many past days it needed bottom-scrolling to reach).
      const done = this.fitProj(this.v.todayDoneList || [])
      const undone = this.fitProj(this.v.todayTodoList.filter(t => !t.complete))
      // Same avoidance as the selected-day branch above: an all-empty today must not render a
      // 0-count "Today" header next to the empty-state illustration
      if (undone.length) {
        g.push({ key: 'today-today', label: this.$t('statsA.core.today'), weekOf: dayjs().valueOf(), brand: true, todos: undone, count: undone.length })
      }
      // Expired uncompleted AFTER today: descending date groups (yesterday/2 days ago/earlier...), default-collapsed via defaultFold (session-local in TodoGroups)
      const expired = this.fitProj((this.v.recent && this.v.recent.expiredUncompleted) || [])
      const byDate = new Map()
      for (const t of expired) {
        // [w18] normalize the group key to local midnight (same caliber as sel above): a raw
        // drifted/string dayStart made dayjs(Number(k)) NaN ("Invalid Date") and split same-day rows
        const k = dayStart(t.dayStart)
        if (!byDate.has(k)) byDate.set(k, [])
        byDate.get(k).push(t)
      }
      // Weekday names via statsA.core.wd0~6 (dayjs.day(): Sunday=0)
      const expiredDays = [...byDate.keys()].sort((a, b) => b - a)
      for (const k of expiredDays) {
        const d = dayjs(k)
        const lbl = +d === +dayjs().subtract(1, 'day').startOf('day')
          ? this.$t('statsE.TodayView.overdueFromYesterday')
          : this.$t('statsA.core.calMd', { m: d.month() + 1, d: d.date(), w: this.$t('statsA.core.weekOf', { w: this.$t('statsA.core.wd' + d.day()) }) })
        const todos = byDate.get(k)
        g.push({ key: 'expired-' + k, label: lbl, todos, count: todos.length, defaultFold: true })
      }

      // Completed group always present (collapsed by default, finalized by user on 2026-08-30: a hide toggle adds mental burden)
      if (done.length) {
        g.push({ key: 'today-done', label: this.$t('statsE.TodayView.completedToday'), todos: done, count: done.length })
      }
      return g
    }
  },

}
</script>
<style>
/* ===== Project filter in the day-strip append slot (today-page project association) =====
   The .dropdown-select / .dd-menu / .dd-pop / .dd-caret pill language is bundled app-wide
   from TodoBoxView (statically imported by the router); only today-specific tweaks live here. */
/* Right-hand tool cluster, after the view switch. Owner report 2026-12-05: the control had no
   flex order, so it sat beside the date label on the left and grew with the selected project's
   name, moving everything on the row. Fixed width now; a long name truncates inside it. */
.pd-proj-filter { flex-shrink: 0; order: 5; }
.pd-proj-filter .dropdown-select__label { width: 120px; box-sizing: border-box; justify-content: flex-end; }
/* Content hugs the right edge like the view switch next to it: owner report 2026-12-05 */
.pd-proj-cur { flex: 0 1 auto; min-width: 0; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Project color dot inside the dropdown options (same dot language as the row badges) */
.pd-proj-opt-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; margin-right: 6px; vertical-align: middle; }
/* Persistent daily workload & capacity band */
.view-head.today-qa { padding: 0 0 6px; }
.today-workload-band {
  display: flex; align-items: center; gap: 10px; flex-wrap: nowrap;
  /* owner report 2026-12-05: same left/right edges as the strip above and the list below (the
     column already has its gutter; the old 16px side margin indented the band a second time) */
  margin: 4px 0 6px; padding: 6px 12px;
  border-radius: var(--radius-md, 8px);
  background: var(--gray-bg, #f5f7f7);
  border: 1px solid var(--line);
  font-size: var(--fs-xs, 12px); color: var(--text-2);
  font-variant-numeric: tabular-nums;
}
/* Warning colour is threshold-driven only (dailyLoadWarnThreshold): ok = default, danger = red.
   The former --warn (amber at 85% of the old threshold cap) tier is gone with the unified model. */
.today-workload-band--danger {
  border-color: color-mix(in srgb, var(--danger, #d94c45) 55%, var(--line));
  background: color-mix(in srgb, var(--danger, #d94c45) 8%, var(--panel, #fff));
}
.twb-label { font-weight: 600; color: var(--text-1); white-space: nowrap; }
.twb-meter { flex: 1 1 90px; max-width: 180px; height: 6px; border-radius: 999px; background: var(--line); overflow: hidden; }
.twb-meter__fill { display: block; height: 100%; border-radius: 999px; background: var(--brand); transition: width .22s ease; }
.today-workload-band--danger .twb-meter__fill { background: var(--danger, #d94c45); }
.twb-nums { font-weight: 600; color: var(--text-1); white-space: nowrap; }
.twb-chip { padding: 1px 7px; border-radius: 999px; font-weight: 600; white-space: nowrap; }
.twb-chip--ok { background: color-mix(in srgb, var(--brand) 14%, transparent); color: var(--brand); }
.twb-chip--danger { background: color-mix(in srgb, var(--danger, #d94c45) 16%, transparent); color: var(--danger, #d94c45); }
.twb-unest { margin-left: auto; color: var(--text-3); white-space: nowrap; }
</style>
