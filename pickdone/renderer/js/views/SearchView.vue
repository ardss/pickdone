<template>

  <div class="view-page search-page">
    <div class="title">
      <div class="title__prepend">
        <!-- reference: MainNavSearch-isomorphic keyword input -->
        <div class="main-nav-search">
          <div class="main-nav-search__icon"></div>
          <input ref="inp" v-model="qText" spellcheck="false" autocomplete="off" :aria-label="$t('statsC.Search.searchAria')"
                 class="main-nav-search__input" type="text" :placeholder="$t('statsC.Search.searchPlaceholder')"/>
          <div v-if="qText.trim()!==''" class="main-nav-search__clear close-x close-x--sm" role="button" tabindex="0" :aria-label="$t('statsC.Search.clearAria')" @click="clearQ" @keydown="onClearKey"></div>
        </div>
        <!-- filters (correspond to the project baseline's three dropdown-selects) -->
        <el-select size="small" class="search-filter-el" style="width:110px"
                   :model-value="settings.searchDateRange" :placeholder="$t('statsC.Search.dateRangeLabel')"
                   @change="v=>patch('searchDateRange',v||'')">
          <el-option v-for="o in dateRangeOptions" :key="o.value||'all-date'" :label="o.label" :value="o.value"/>
        </el-select>
        <el-select size="small" class="search-filter-el" style="width:120px"
                   :model-value="settings.searchCategory" :placeholder="$t('statsC.Search.allCats')"
                   @change="v=>patch('searchCategory',String(v||''))">
          <el-option v-for="o in cats" :key="o.value||'all-cat'" :label="o.label" :value="o.value"/>
        </el-select>
        <el-select size="small" class="search-filter-el" style="width:100px"
                   :model-value="settings.searchComplete" :placeholder="$t('statsC.Search.statusLabel')"
                   @change="v=>patch('searchComplete',v||'')">
          <el-option v-for="o in completeOptions" :key="o.value||'all-done'" :label="o.label" :value="o.value"/>
        </el-select>
        <el-button type="text" size="small" @click="resetFilter">{{ $t('statsC.Search.resetFilter') }}</el-button>
      </div>
      <span class="result-count">{{ $t('statsC.Search.resultCount', { n: matched.length }) }}</span>
    </div>

    <div class="result-list" :class="{empty:!results.length&&!q}">
      <transition-group name="listfade" tag="div">
        <todo-item v-for="t in results" :key="t.taskId" :todo="t" :query="q" show-date-badge/>
      </transition-group>

      <!-- Render cap is 200 for DOM cost; the count chip above shows the total, this row makes the truncation explicit -->
      <div v-if="matched.length > results.length" class="search-truncated" role="note">
        {{ $t('statsE.SearchView.truncatedNotice', { shown: results.length, n: matched.length }) }}
      </div>

      <!-- Undated rows can never satisfy an explicit date range; say so instead of silently dropping them -->
      <div v-if="undatedHidden" class="search-undated" role="note">
        {{ $t('statsC.Search.undatedHidden', { n: undatedHidden }) }}
        <el-button type="text" size="small" @click="patch('searchDateRange','')">{{ $t('statsC.Search.clearDateRange') }}</el-button>
      </div>

      <!-- reference: todo-list-empty structure -->
      <!-- D6 (P3 2026-10-22): the empty state gains a one-tap exit — clear filters + keyword, then refocus -->
      <empty-state v-if="!results.length" inline>
        <template #text>{{ q ? $t('statsC.Search.notFound', { q }) : $t('statsC.Search.empty') }}</template>
        <template #action><button type="button" class="mini primary" @click="clearAndRescan">{{ $t('statsC.Search.clearAndRescan') }}</button></template>
      </empty-state>
    </div>
  </div>
</template>

<script lang="ts">
/**
 * Global search —— aligned with the project baseline search results page (todo-list-search):
 *   todo-page-layout top slot: div.title > div.title__prepend
 *     |- keyword input (isomorphic to the project baseline sidebar MainNavSearch: .main-nav-search/__icon/__input/__clear)
 *     |- filter dropdowns x3 (date range / all categories / completion status, written into settings.searchDateRange etc.)
 *     `- reset filters (el-button text mini)
 *   default slot: todo-list > transition-group(todo-swap) > todo-list-item(show-todo-date)
 *             empty -> todo-list-empty (.empty/.empty__icon/.empty__text)
 * Search logic keeps this implementation's matchTodo (pinyin/fuzzy) and sorts by todoTime descending per the project baseline.
 */
import { matchTodo, highlightHTML, escapeHtml } from '../utils/search.js'
import { dayjs } from '../utils/core.js'
import TodoItem from '../components/TodoItem.vue'
import EmptyState from '../components/EmptyState.vue'
import { roleButtonActivate } from '../utils/roleButtonKey.js' // [A9] Space+Enter button activation

// Option value is the persisted stable key (previously persisted Chinese words were used as enum values, which mismatched every logic branch under an English UI — audit S1 fix);
// label stores an i18n key resolved via $t at render time
const DATE_RANGE_OPTIONS = [
  { value: '', labelKey: 'statsC.Search.dateRangeLabel' },
  { value: 'last7', labelKey: 'statsC.Search.last7' },
  { value: 'last30', labelKey: 'statsC.Search.last30' },
  { value: 'halfYear', labelKey: 'statsC.Search.halfYear' },
  { value: 'year', labelKey: 'statsC.Search.year' }
]
const COMPLETE_OPTIONS = [
  { value: '', labelKey: 'statsC.Search.statusLabel' },
  { value: 'done', labelKey: 'statsC.Search.done' },
  { value: 'undone', labelKey: 'statsC.Search.undone' }
]
// One-time normalization map: legacy persisted values (Chinese words) → stable keys
const LEGACY_VALUE_MAP = {
  '最近7天': 'last7', '最近30天': 'last30', '最近半年': 'halfYear', '最近一年': 'year',
  '已完成': 'done', '未完成': 'undone'
}

// F-C6 (maint/dw wave3): per-keystroke debounce before the keyword lands in the store — the old
// v-model="q" committed on every input event and re-ran the full-table matchTodo (filter + sort)
// per keystroke. 180ms sits between typing cadence and perceived immediacy (same debounce family
// as todo.js VIEWS_DEBOUNCE_MS).
const SEARCH_DEBOUNCE_MS = 180

export default {
  name: 'SearchView',
  components: { TodoItem, EmptyState },
  data () {
    // F-C6: local input buffer — the input binds to this; the debounced watcher lands it in the
    // store. (Binding straight to the store getter made every keystroke a full-table re-match.)
    // w19-family (P3): wall-clock reactivity — matchTasks cuts its date windows with an inline
    // start-of-day constant that has no reactive dependency, so a page left mounted across
    // midnight kept serving yesterday's frozen last7/last30 slices. `tick` bumps when the day
    // flips and matchTasks reads it (a read of the tick keeps the slice reactive to the day flip).
    return { qText: '', tick: 0 } // day-flip watcher fields (_dayCheckTimer/_lastSeenDay) are non-reactive instance fields, like _qTimer
  },
  created () {
    // [w33 P3] echo assignment: seeding the buffer from the store must not schedule a redundant
    // same-value setSearch 180ms later (the qText watcher has no way to know this write was an
    // echo). _qEcho (non-reactive, like _qTimer) makes the watcher skip exactly one scheduling —
    // so the flag is raised ONLY when the write actually happens; a seed equal to the current
    // buffer never triggers the watcher, and a stale flag would swallow the next REAL commit
    // (ui-coverage search regression, 2026-11-03).
    const seed = this.$store.state.todo.search || ''
    if (this.qText !== seed) { this._qEcho = true; this.qText = seed }
    // Normalize legacy persisted Chinese values into stable keys (Chinese enums once mismatched every filter branch under an English UI)
    const st = this.settings
    const patch = {}
    for (const [key, legacy] of [['searchDateRange', st.searchDateRange], ['searchComplete', st.searchComplete]]) {
      if (legacy && LEGACY_VALUE_MAP[legacy]) patch[key] = LEGACY_VALUE_MAP[legacy]
    }
    if (Object.keys(patch).length) this.$store.commit('settings/updateSettings', patch)
  },
  beforeUnmount () {
    // [w29 P3] unmount race: the pending debounce timer holds a HALF-TYPED keyword the user never
    // confirmed. Flushing it here (the old behavior) baked the fragment into the global search state —
    // every other view inherited a stale filter on arrival. Teardown now only cancels the pending
    // keystroke and drops the un-executed tail: the store keeps whatever the debounced watcher
    // already confirmed during this visit (that IS an executed search), and an external/entering
    // value is restored when the pending input was never committed. (No commit on this path —
    // `todo/store/todo.js` itself is untouched.)
    if (this._qTimer) {
      clearTimeout(this._qTimer)
      this._qTimer = null
      // the timer was pending → the latest keystrokes never reached the store: revert the input
      // buffer to the last CONFIRMED store value instead of flushing the fragment
      // ([w33 P3] echo flag — the revert must not re-schedule a same-value setSearch mid-teardown)
      this._qEcho = true
      this.qText = this.$store.state.todo.search || ''
    }
    // W25 day-flip watcher teardown (merged with the duplicate hook vue-tsc flagged)
    if (this._dayCheckTimer) { clearInterval(this._dayCheckTimer); this._dayCheckTimer = null }
  },
  watch: {
    // F-C6 review: the store is written by other windows/CLI too — an EXTERNAL search change must
    // still echo into the input (the old v-model getter followed it). Clearing the pending debounce
    // here makes the store win over a half-typed local buffer AND avoids the redundant same-value
    // setSearch mutation the echo would otherwise re-schedule 180ms later (setSearch has no
    // equality guard).
    q (v) {
      clearTimeout(this._qTimer); this._qTimer = null
      if (v !== this.qText) { this._qEcho = true; this.qText = v } // [w33 P3] echo write — see qText watcher
    },
    qText (v) {
      // [w33 P3] an echo assignment (created seed / external store change above) already agrees
      // with the store — skip the redundant same-value setSearch commit that the watcher would
      // otherwise re-schedule 180ms later (setSearch has no equality guard).
      if (this._qEcho) { this._qEcho = false; return }
      clearTimeout(this._qTimer)
      this._qTimer = setTimeout(() => { this._qTimer = null; this.$store.commit('todo/setSearch', v) }, SEARCH_DEBOUNCE_MS)
    }
  },
  computed: {
    dateRangeOptions () { return DATE_RANGE_OPTIONS.map(o => ({ ...o, label: this.$t(o.labelKey) })) },
    completeOptions () { return COMPLETE_OPTIONS.map(o => ({ ...o, label: this.$t(o.labelKey) })) },
    q () { return this.$store.state.todo.search || '' },
    settings () { return this.$store.state.settings },
    cats () {
      return [{ value: '', label: this.$t('statsC.Search.allCats') }]
        .concat(this.$store.state.category.list.filter(c => !c.delete)
          .map(c => ({ value: String(c.categoryId), label: c.categoryName })))
    },
    matched () { return this.matchTasks().list },
    // Undated tasks excluded by the active date range (they can never satisfy it: both dayStart
    // and todoTime are absent). Surfaced as a hint instead of a silent drop; 0 when no range is set.
    undatedHidden () {
      return this.settings.searchDateRange ? this.matchTasks().undatedHidden : 0
    },
    // Render list is capped at 200 for DOM cost, but the count reflects the real total
    results () { return this.matched.slice(0, 200) }
  },
  mounted () {
    this.$refs.inp && this.$refs.inp.focus()
    // Midnight watch: cheap day-flip check instead of a 1s tick (SearchView has no clock display;
    // only the day cut needs to invalidate, and only when the day actually changes).
    // Day-key STRING compare (not another inline start-of-day site): the day-caliber ratchet
    // counts those and this watcher is a pure flip detector, not a window cut.
    this._dayCheckTimer = null
    this._lastSeenDay = dayjs().format('YYYY-MM-DD')
    this._dayCheckTimer = setInterval(() => {
      const d = dayjs().format('YYYY-MM-DD')
      if (d !== this._lastSeenDay) { this._lastSeenDay = d; this.tick++ }
    }, 30000)
  },
  methods: {
    /* [A9] clear chip: Space joins Enter as activation keys (same .prevent, no .stop, as before) */
    onClearKey: roleButtonActivate(function () { this.clearQ() }),
    // Shared match pipeline for matched/undatedHidden so the exclusion count and the result list
    // can never disagree (computed twice per render at most; the pool is small and matchTodo is cheap)
    matchTasks () {
      void this.tick // wall-clock reactivity: re-cut the date windows when the day flips
      const pool = [...this.$store.state.todo.todoList]
      const st = this.settings
      const range = st.searchDateRange
      let fromTs = null; let toTs = null
      const today = +dayjs().startOf('day')
      switch (range) {
        // W80-F2 P2: "last N days including today" = subtract(N-1) — the old subtract(N) with
        // toTs = end-of-today spanned N+1 calendar days (last7 covered 8), dishonest vs the UI
        // label (statsC.Search.last7 = "最近7天" etc.). Labels stay; windows are now exact.
        case 'last7': fromTs = +dayjs(today).subtract(6, 'days').startOf('day'); toTs = +dayjs(today).endOf('day'); break
        case 'last30': fromTs = +dayjs(today).subtract(29, 'days').startOf('day'); toTs = +dayjs(today).endOf('day'); break
        case 'halfYear': fromTs = +dayjs(today).subtract(179, 'days').startOf('day'); toTs = +dayjs(today).endOf('day'); break
        case 'year': fromTs = +dayjs(today).subtract(364, 'days').startOf('day'); toTs = +dayjs(today).endOf('day'); break
        default: break
      }
      let undated = 0
      const list = pool.filter(t => {
        if (!matchTodo(t, this.q)) return false
        if (st.searchComplete === 'undone' && t.complete) return false
        if (st.searchComplete === 'done' && !t.complete) return false
        if (st.searchCategory && String(st.searchCategory) !== '' && String(t.categoryId) !== String(st.searchCategory)) return false
        if (fromTs !== null) {
          const ds = t.dayStart || t.todoTime || 0
          if (!ds) { undated++; return false }
          if (ds < fromTs || ds > toTs) return false
        }
        return true
      })
      // Sort unconditionally: empty-keyword browse (filters only) must keep the same newest-first
      // order as keyword search, otherwise ticking a filter reorders the whole list unexpectedly
      // [W51-F1] numOr guard + createTime tiebreaker (FilterView.vue:114 shape): a row without
      // todoTime made the bare subtraction NaN and Array.sort then shuffled the row order.
      const numOr = (v, fb) => (typeof v === 'number' && Number.isFinite(v)) ? v : fb
      list.sort((a, b) => (numOr(b.todoTime, 0) - numOr(a.todoTime, 0)) || (numOr(a.createTime, 0) - numOr(b.createTime, 0)))
      return { list, undatedHidden: undated }
    },
    hl (t) { return highlightHTML(t, this.q) },
    esc (s) { return escapeHtml(s) },
    resetFilter () { // reference resetFilter: zero out the three options then re-search
      this.$store.commit('settings/updateSettings', { searchCategory: '', searchComplete: '', searchDateRange: '' })
    },
    // D6 (P3 2026-10-22): empty-state exit — restore the default query (filters + keyword) and refocus the input
    clearAndRescan () {
      this.resetFilter()
      this.clearQ()
      this.$nextTick(() => { this.$refs.inp && this.$refs.inp.focus() })
    },
    patch (k, v) { this.$store.commit('settings/updateSettings', { [k]: v }) },
    // F-C6 clear button: bypass the debounce — clearing must take effect immediately
    clearQ () {
      clearTimeout(this._qTimer); this._qTimer = null
      // [w33] echo write: the store is committed to '' right below, so the qText assignment that
      // follows must mark the echo flag — otherwise the watcher schedules a redundant 180ms
      // same-value setSearch (the exact redundant commit the echo guard exists to prevent).
      this._qEcho = true
      this.qText = ''
      this.$store.commit('todo/setSearch', '')
    }
  },

}
</script>
<style>.result-count{color:var(--text-3);font-size: var(--fs-sm);line-height:28px;white-space:nowrap}
.search-truncated{color:var(--text-3);font-size: var(--fs-sm);line-height:32px;text-align:center;padding:6px 0}
.search-undated{color:var(--text-3);font-size: var(--fs-sm);line-height:32px;text-align:center;padding:0 0 6px}
</style>
