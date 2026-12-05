<template>

  <div class="view-page stat-page">
    <div class="page">
      <div class="page__header">
        <div class="title">
          <div class="title__prepend">
            <!-- [unify-2026-12-05] the empty i.icon-prepend placeholder became the nav's own
                 app-icon (registry.js: statistics -> app-icon:chart), same as CompletedView -->
            <app-icon name="chart" :size="20"/>
            <div class="title__text"> {{ $t('statsA.StatisticsView.pageTitle') }} </div>
          </div>
          <div class="title__append">
            <!-- [W8] tablist arrow gesture: Left/Right switch views -->
            <div class="stat-view-tabs" role="tablist" :aria-label="$t('statsA.StatisticsView.ariaReviewViews')" @keydown="onStatTabKey">
              <button v-for="v in views" :key="v.key" class="stat-view-tab"
                      :id="'stat-tab-' + v.key"
                      :class="{on: view===v.key}" role="tab" :aria-selected="view===v.key"
                      :aria-controls="'stat-tab-panel'" :tabindex="view===v.key ? 0 : -1"
                      @click="view=v.key" @keydown.enter.prevent="view=v.key"><app-icon :name="v.icon" :size="13"/>{{ v.text }}</button>
            </div>
            <button class="mini" @click="openShare"><app-icon name="pic" :size="13"/> {{ $t('statsA.StatisticsView.shareCreate') }}</button>
            <button class="mini" @click="exportTable"><app-icon name="file" :size="13"/> {{ $t('statsA.StatisticsView.exportTable') }}</button>
          </div>
        </div>
      </div>

      <!-- Share card dialog: three styles (extracted to statistics/StatsShareCard.vue, markup verbatim) -->
      <stats-share-card :open="shareOpen" @close="shareOpen=false"
                        :period-label="metrics.label" :period-range="periodRangeLabel"
                        :review-headline="reviewHeadline" :insights="shareTopInsights"
                        :kpis="kpis" :heatmap-streak="heatmap.streak"
                        :share-date="shareDate" :period="period"/>

      <div class="page__main">
        <div class="container">
          <empty-state v-if="!hasAnyData"><template #text>{{ $t('statsA.StatisticsView.emptyState') }}</template></empty-state>

          <!-- [W63-F1] tabpanel semantics: the tablist above now declares aria-controls, the panel is
               labelled by the active tab and carries roving tabindex (active tab 0, others -1) -->
          <div v-else id="stat-tab-panel" class="stat-subpage" role="tabpanel" :aria-labelledby="'stat-tab-' + view">
            <!-- [A12 fix] one visible line when errorCaptured swallowed a broken card (was console-only) -->
            <div v-if="cardError" class="stat-card-error" role="alert">{{ $t('statsA.StatisticsView.cardError') }}</div>
            <!-- Period switcher: segmented pills (shared by review and charts) -->
            <!-- [A6] roving-tabindex radiogroup: the checked pill is the single Tab stop, Arrow keys move (and select) within the group, Space/Enter select --> <div v-if="view!=='ach'" class="stat-period-pills" role="radiogroup" :aria-label="$t('statsA.StatisticsView.ariaPeriod')">
              <button v-for="p in periodOptions" :key="p.key" class="stat-period-pill"
                      :class="{on: period===p.key}" role="radio" :aria-checked="period===p.key"
                      :tabindex="period===p.key ? 0 : -1" :data-period-key="p.key"
                      @click="period=p.key" @keydown="onPeriodRadioKey">{{ p.label }}</button>
              <el-popover ref="rangePop" placement="bottom-end" :width="360" trigger="click" @show="initCustomDraft">
                <template #reference>
                  <span class="stat-period-range" :class="{custom: period==='custom'}" role="button" tabindex="0"
                        :title="$t('statsA.StatisticsView.customTitle')" aria-haspopup="dialog"
                        @keydown="onRangeActivateKey">{{ periodRangeLabel }}</span>
                </template>
                <!-- Custom range popover (finalized by user 2026-08-31: pops up directly, does not expand into a row): after applying, the whole page recomputes for the chosen range -->
                <div class="stat-custom-range" @keydown.enter.prevent="applyCustomRange">
                  <el-date-picker v-model="customDraft" type="daterange" value-format="YYYY-MM-DD" :clearable="false" unlink-panels teleported
                                  :start-placeholder="$t('statsA.StatisticsView.customStart')" :end-placeholder="$t('statsA.StatisticsView.customEnd')"/>
                  <div class="stat-custom-range__actions">
                    <button class="mini" @click="applyCustomRange">{{ $t('statsA.StatisticsView.customApply') }}</button>
                    <span v-if="!customDraft || !customDraft[0] || !customDraft[1]" class="stat-custom-warn">{{ $t('statsA.StatisticsView.customEmpty') }}</span>
                    <span v-else-if="customDraftDays > 366" class="stat-custom-warn">{{ $t('statsA.StatisticsView.customTooLong', { n: 366 }) }}</span>
                  </div>
                </div>
              </el-popover>
            </div>

            <template v-if="view!=='ach'">
            <!-- 2. KPI comparison bars -->
            <div class="kpi-row">
              <div v-for="k in kpis" :key="k.key" class="kpi-tile">
                <div class="kpi-tile__title">{{ k.title }}</div>
                <div class="kpi-tile__value">{{ k.value }}</div>
                <div class="kpi-tile__sub">
                  {{ k.sub }}
                  <span v-if="k.delta" class="kpi-delta" :class="deltaClass(k, k.delta)">{{ k.delta.pct }}</span>
                </div>
              </div>
            </div>

            <!-- Baseline comparison (factual insights, no suggestions) -->
            <div v-if="review.insights.length" class="tl-card">
            <div class="stat-hero__headline" v-if="reviewHeadline">{{ reviewHeadline }}</div>
              <div class="tl-head"><b>{{ $t('statsA.StatisticsView.reviewTag') }}</b></div>
              <ul class="review-card__list">
                <li v-for="i in review.insights" :key="i.id">
                  <span class="review-dot" aria-hidden="true"></span>
                  <span>{{ insightText(i) }}</span>
                </li>
              </ul>
            </div>

            <!-- Period bests -->
            <div class="tl-card best-card">
              <div class="tl-head"><b>{{ $t('statsA.StatisticsView.bestsTitle') }}</b><span class="tl-sub">{{ $t('statsA.StatisticsView.bestsSub') }}</span></div>
              <div class="best-row">
                <div v-for="b in periodBests" :key="String(b.titleKey || b.title)" class="best-item">
                  <div class="best-item__title">{{ $t(b.titleKey || b.title) }}</div>
                  <div class="best-item__value">{{ b.value }}</div>
                  <div class="best-item__sub">{{ b.sub }}</div>
                </div>
              </div>
            </div>

            <!-- 3. Activity heatmap -->
            <div class="tl-card hm-card">
              <div class="tl-head"><b>{{ $t('statsA.StatisticsView.heatTitle') }}</b>
                <!-- [A2] roving-tabindex radiogroup (same pattern as the period pills): was unreachable by keyboard entirely (no tabindex, no keys) -->
                <span class="hm-range-toggle" role="radiogroup" :aria-label="$t('statsA.StatisticsView.ariaHeatRange')">
                  <button v-for="r in heatRangeOptions" :key="r.key" class="hm-range-btn"
                          :class="{on: heatRange===r.key}" role="radio" :aria-checked="heatRange===r.key"
                          :tabindex="heatRange===r.key ? 0 : -1" :data-heat-key="r.key"
                          @click="heatRange=r.key" @keydown="onHeatRadioKey">{{ r.label }}</button>
                </span>
                <span class="tl-sub">{{ $t('statsA.StatisticsView.hmStats', { n: heatmap.streak, m: heatmap.totalDone, g: giveUps7 }) }}</span></div>
              <div class="hm-scroll" @scroll="hmTipHide">
                <div class="hm-grid" :class="heatRange==='year' ? 'hm-grid--year' : 'hm-grid--half'"
                     :style="{gridTemplateColumns:'repeat('+heatmap.weeks+', 1fr)'}"
                     @mouseleave="hmTipHide">
                  <div v-for="c in heatmap.cells" :key="c.key" class="hm-cell"
                       :class="'hm-l'+c.level" :style="{gridColumn:c.col+1, gridRow:c.dow+1}"
                       role="img" :aria-label="heatCellTitle(c)"
                       @mouseenter="hmTipShow(c, $event)" @mouseleave="hmTipHide"></div>
                </div>
              </div>
              <div class="hm-legend"><span>{{ $t('statsA.StatisticsView.hmLess') }}</span>
                <span class="hm-cell hm-l0"></span><span class="hm-cell hm-l1"></span><span class="hm-cell hm-l2"></span><span class="hm-cell hm-l3"></span><span class="hm-cell hm-l4"></span>
                <span>{{ $t('statsA.StatisticsView.hmMore') }}</span></div>
            </div>

            <!-- 4. Attention allocation -->
            <div v-if="attentionRows.length" class="tl-card">
              <div class="tl-head"><b>{{ $t('statsA.StatisticsView.attTitle') }}</b><span class="tl-sub">{{ attentionUnitLabel }}</span></div>
              <div class="att-rows">
                <div v-for="r in attentionRows" :key="r.label" class="att-row">
                  <span class="att-label">{{ r.label }}</span>
                  <div class="att-track"><div class="att-bar" :style="{width:r.pct+'%'}"></div></div>
                  <span class="att-value">{{ r.valueText }}</span>
                </div>
              </div>
            </div>

            <!-- 4.1 Where focus went: task-level focus duration ranking -->
            <div v-if="taskFocusRows.length" class="tl-card">
              <div class="tl-head"><b>{{ $t('statsA.StatisticsView.taskFocusTitle') }}</b><span class="tl-sub">{{ $t('statsA.StatisticsView.taskFocusSub') }}</span></div>
              <div class="att-rows">
                <div v-for="r in taskFocusRows" :key="r.label" class="att-row" :title="r.label">
                  <span class="att-label">{{ r.label }}</span>
                  <div class="att-track"><div class="att-bar" :style="{width:r.pct+'%'}"></div></div>
                  <span class="att-value">{{ r.valueText }}</span>
                </div>
              </div>
            </div>

            <!-- 5. Weekday distribution -->
            <chart-card :model="weekdayModel"/>

            <!-- 6. Completion trend -->
            <chart-card :model="trendModel"/>

            <!-- 6.1 Focus trend (minutes, same baseline semantics as the completion trend) -->
            <chart-card :model="focusTrendModel"/>

            <!-- 6.2 Give-up notes: free-text reasons from the abandon modal (shown only when reasons were recorded) -->
            <div v-if="metrics.giveupNotes.length" class="tl-card">
              <div class="tl-head"><b>{{ $t('statsA.StatisticsView.giveupCardTitle') }}</b><span class="tl-sub">{{ $t('statsA.StatisticsView.giveupCardSub') }}</span></div>
              <ul class="review-card__list">
                <li v-for="n in metrics.giveupNotes" :key="n.key">
                  <span class="review-dot" aria-hidden="true"></span>
                  <span>{{ n.label }} · {{ n.text }}</span>
                </li>
              </ul>
            </div>

            <!-- 6. 24-hour timeline -->
            <div class="tl-card" @mouseleave="tlTip=null">
              <div class="tl-head"><b>{{ $t('statsA.StatisticsView.tlTitle') }}</b>
                <span class="tl-chips" aria-hidden="true">
                  <i class="tl-chip tl-chip--focus"></i>{{ $t('statsA.StatisticsView.tlFocusLg') }}
                  <i class="tl-chip tl-chip--rest"></i>{{ $t('statsA.StatisticsView.tlRestLg') }}
                  <i class="tl-chip tl-chip--idle"></i>{{ $t('statsA.StatisticsView.tlIdleLg') }}
                </span>
                <span class="tl-sub">{{ $t('statsA.StatisticsView.tlActiveDays', { a: tlActiveCount, b: 7 }) }}</span>
                <button type="button" class="tl-grid-toggle" :class="{ on: tlGrid }" role="switch" :aria-checked="tlGrid ? 'true' : 'false'"
                        :title="$t('statsA.StatisticsView.tlGridToggle')" :aria-label="$t('statsA.StatisticsView.tlGridToggle')"
                        @click="toggleTlGrid">{{
                  $t('statsA.StatisticsView.tlGridToggle') }}</button>
              </div>
              <!-- Hour scale placed above the rows (finalized by user): the current time span can be aligned at a glance -->
              <div class="tl-hours">
                <span v-for="h in [0,3,6,9,12,15,18,21,24]" :key="h" class="tl-hour" :style="{left:(h/24*100)+'%'}">{{h}}</span>
              </div>
              <div class="tl-rows" :class="{ 'tl-rows--nogrid': !tlGrid }">
                <div v-for="row in timelineRows" :key="row.dateKey" class="tl-row" :class="{'tl-row--empty': row.empty}">
                  <span class="tl-date">{{row.dateKey.slice(5)}}</span>
                  <div class="tl-track">
                    <!-- [W8] bands/segments: role="img" + hover-title as aria-label (pointer-free reading) -->
                    <template v-for="(b, bi) in (row.bands || [])" :key="row.dateKey + '_' + bi">
                      <div class="tl-band" role="img" :aria-label="b.title" :style="{left:b.left+'%', width:b.width+'%'}"
                           @mouseenter="e => tlTip = { text: b.title, x: e.clientX, y: e.clientY }"
                           @mousemove="e => { if (tlTip) { tlTip.x = e.clientX; tlTip.y = e.clientY } }"
                           @mouseleave="tlTip=null">
                        <div v-for="seg in b.segs" :key="seg.key" class="tl-seg unit" role="img" :aria-label="seg.title"
                             :style="{ left: ((seg.left-b.left)/b.width*100)+'%', width: (seg.width/b.width*100)+'%', '--ff': seg.ff+'%' }"
                             @mouseenter.stop="e => tlTip = { text: seg.title, x: e.clientX, y: e.clientY }"
                             @mousemove="e => { if (tlTip) { tlTip.x = e.clientX; tlTip.y = e.clientY } }"
                             @mouseleave="tlTip=null"></div>
                      </div>
                    </template>
                    <div v-for="seg in row.segments.filter(x => x.kind==='rest')" :key="seg.key" class="tl-seg rest" role="img" :aria-label="seg.title"
                         :style="{left:seg.left+'%', width:seg.width+'%'}"
                         @mouseenter="e => tlTip = { text: seg.title, x: e.clientX, y: e.clientY }"
                         @mousemove="e => { if (tlTip) { tlTip.x = e.clientX; tlTip.y = e.clientY } }"
                         @mouseleave="tlTip=null"></div>
                  </div>
                  <!-- Row-end metric: pomodoro count (hand-drawn tomato icon) + hover shows focus duration (set by user) -->
                  <span v-if="row.empty" class="tl-min tl-min--ghost" aria-hidden="true"></span>
                  <span v-if="!row.empty" class="tl-min"
                        @mouseenter="e => tlTip = { text: $t('statsA.StatisticsView.tlRowMetricTip', { d: row.done, c: row.count, m: row.minutes }), x: e.clientX, y: e.clientY }"
                        @mousemove="e => { if (tlTip) { tlTip.x = e.clientX; tlTip.y = e.clientY } }"
                        @mouseleave="tlTip=null">
                    <span class="tl-min__n">{{ row.count }}</span><app-icon name="timer" :size="13" class="tl-min__ico"/>
                  </span>
                </div>
              </div>
              <!-- Segment hover tip: native title has high latency and uncontrolled styling; replaced with a following custom tooltip -->
              <!-- The tip popover moved up to the page root: a .page container with transform hijacks the fixed coordinate system, mounting inside the card would render offscreen --> </div>
            </template>
            
            <template v-else>
              <!-- 7. Achievements wall (extracted to statistics/StatsAchievements.vue, markup verbatim) -->
              <stats-achievements :achievements="achievements"/>
            </template>
          </div>
        </div>
      </div>
    </div>
    <!-- Heatmap/timeline hover tips: mounted at the page root to avoid the .page transform hijacking fixed positioning and hm-card overflow clipping -->
    <div v-show="hmTip.show" ref="hmTip" class="hm-tip" :class="{ 'hm-tip--below': hmTip.below }" :style="{ left: (hmTip.px != null ? hmTip.px : hmTip.x) + 'px', top: (hmTip.py != null ? hmTip.py : hmTip.y) + 'px' }">{{ hmTip.text }}</div>
    <div v-if="tlTip" ref="tlTip" class="tl-tip" :style="{ left: (tlTip.px != null ? tlTip.px : tlTip.x) + 'px', top: (tlTip.py != null ? tlTip.py : tlTip.y) + 'px' }">{{ tlTip.text }}</div>
  </div>
</template>

<script lang="ts">
/** Insights —— a review-narrative-first weekly review page (systematically rebuilt in 2026-08, moving away from the stats-page form):   1. Review narrative card (local rule engine insights.js: headline + insights + suggestions)
 *   2. KPI comparison bars (done/focus/completion rate/give-ups, all from a "vs personal baseline" perspective, no absolute-count bragging) *   3. Activity heatmap (half-year/full-year toggle) 4. 24-hour focus timeline *   5. Attention allocation (per-category focus bars) 6. Completion trend line (with baseline reference band) *   7. Export long image / CSV
 * Engine and metrics live in statistics/metrics.js + insights.js (pure functions, covered by unit tests).
 * All copy goes through vue-i18n (statsA.* namespace); internal state like period/heatmap range uses stable keys, * display text is resolved via $t (the insights/achievements pure-function layer returns key+params, resolved in computeds/methods). */
import { dayjs, FMT } from '../utils/core.js'
import ChartCard from './statistics/ChartCard.vue'
import EmptyState from '../components/EmptyState.vue'
import { roleButtonActivate, roleRadioActivate } from '../utils/roleButtonKey.js' // [A2/A6/A9] radiogroup + button activation
import StatsShareCard from './statistics/StatsShareCard.vue'
import StatsAchievements from './statistics/StatsAchievements.vue'

import { buildReviewMetrics, PERIODS } from './statistics/metrics.js'
import { composeReview } from './statistics/insights.js'
import { csvField } from './statistics/csv.js'
import { buildExportRows } from './statistics/csv.js'
import { buildAchievements } from './statistics/achievements.js'
import { periodBounds, buildHeatmap, countGiveUps7, buildWeekdayModel, buildTrendModel, buildFocusTrendModel, buildTimelineRows } from './statistics/chartModels.js'
import { buildKpis, buildPeriodBests, buildAttentionRows, buildTaskFocusRows } from './statistics/reviewRows.js'
import { clampTipPos, clampHmTipPos } from './statistics/tooltipClamp.js'
import { normalizeCustomQuery, customDraftDays, formatPeriodRangeLabel, focusDurationText, exportReviewCsv } from './statistics/customRange.js'
import { onStatTabKey, syncQuery, initCustomDraft, applyCustomRange } from './statistics/uiActions.js'

const T = 'statsA.StatisticsView.'

export default {
  errorCaptured (err, vm, info) {
    console.error('[Stats-ErrorBoundary]', info, err && (err as any).stack || err)
    // [A12 fix] broken cards were console-only: flip a reactive flag so the page renders a small visible "a card failed" note instead of a silently blank region
    this.cardError = true
    return false
  },
  name: 'StatisticsView',
  components: { ChartCard, EmptyState, StatsShareCard, StatsAchievements },
  data () {
    return { view: 'stat', period: 'thisWeek', heatRange: 'halfYear', shareOpen: false, tlTip: null, customRange: null, customDraft: null, cardError: false, /* [A12 fix] flipped by errorCaptured so a swallowed card failure renders one visible note */ tlGrid: (() => { try { return localStorage.getItem('tlHoverGrid') !== '0' } catch { return true } })(), hmTip: { show: false, text: '', x: 0, y: 0 } as any, nowTick: Date.now() }
  },
  /* Period/view state goes to the route query (calendar page convention): refresh/back keeps the selection */
  watch: {
    /* [W8] heatmap rebuilds on view/period/range switch — a stale hover tip used to stay pinned */
    view (v) { this.syncQuery(); this.hmTipHide() },
    period (v) { this.syncQuery(); this.hmTipHide() },
    heatRange () { this.hmTipHide() },
    /* After tooltip text/position changes, clamp into the viewport by measured size: near the right edge flip to the mouse's left, past the bottom edge flip back above */
    tlTip () { this.$nextTick(() => this.clampTip('tlTip', 'tlTip')) },
    hmTip () { this.$nextTick(() => this.clampHmTip()) }
  },
  created () {
    const q = this.$route.query || {}
    if (['stat', 'ach'].includes(q.view)) this.view = q.view
    // Hand-edited URLs can bypass applyCustomRange's 366-day cap — normalizeCustomQuery clamps
    // and swaps inverted ranges (statistics/customRange.js, structure-size ratchet)
    const custom = normalizeCustomQuery(q)
    if (custom) { this.customRange = custom.range; this.period = custom.period }
    else if (PERIODS.includes(q.period)) this.period = q.period
    // Low-frequency clock: periodBounds depends on the wall clock with no reactive dep — cached after first eval, so period endpoints went stale across days (audit 2026-09-01). 30s suffices.
    this._nowTimer = setInterval(() => { this.nowTick = Date.now() }, 30000)
  },
  beforeUnmount () {
    clearInterval(this._nowTimer)
  },
  /* [w7] keep-alive re-entry also clears the error latch (same doctrine as the watchers above) */
  activated () {
    this.cardError = false
  },
  computed: {
    todoList () { return this.$store.state.todo.todoList },
    tomatoRecordList () { return (this.$store.state.tomato && this.$store.state.tomato.tomatoRecordList) || [] },
    periodOptions () { return PERIODS.map(p => ({ key: p, label: this.$t(T + 'period_' + p) })) },
    heatRangeOptions () {
      return [
        { key: 'halfYear', label: this.$t(T + 'heatHalfYear') },
        { key: 'year', label: this.$t(T + 'heatYear') }
      ]
    },
    views () {
      return [
        { key: 'stat', icon: 'chart', text: this.$t(T + 'viewStat') },
        { key: 'ach', icon: 'flag', text: this.$t(T + 'viewAch') }
      ]
    },
    /** Current period bounds (end is an exclusive upper bound; "this week" runs up to now) — shaping in statistics/chartModels.js */
    periodBounds () {
      return periodBounds(this.period, this.customRange, this.nowTick, (k, p) => this.$t(k, p))
    },
    periodRangeLabel () { return formatPeriodRangeLabel(this.period, this.periodBounds) },
    customDraftDays () { return customDraftDays(this.customDraft) },
    metrics () {
      return buildReviewMetrics({
        todos: this.todoList,
        records: this.tomatoRecordList,
        catNameOf: id => {
          const c = this.$store.getters['category/byId'](id)
          return c ? c.categoryName : this.$t(T + 'uncategorized')
        }
      }, this.periodBounds, this.nowTick) // [w30 P3] inject the reactive clock — streak caliber follows the KPI window across midnight
    },
    review () { return composeReview(this.metrics) },
    achievements () {
      void this.nowTick; return buildAchievements({ todos: this.todoList, records: this.tomatoRecordList, today: this.nowTick }) // [w27+w96] midnight dep — bare dayjs() froze past midnight, splitting from the KPI (nowTick) caliber
    },
    shareDate () { return dayjs().format(FMT.cnFull) },
    /** Compact data shared by share cards */
    shareTopInsights () { return this.review.insights.slice(0, 3) },
    hasAnyData () { return this.todoList.length > 0 || this.tomatoRecordList.length > 0 },
    /* Four KPI tiles: the main number is the period total, delta vs baseline daily average x days — built in statistics/reviewRows.js */
    kpis () { return buildKpis(this.metrics, (k, p) => this.$t(k, p)) },
    /** Attention allocation: per-category focus minute bars — built in statistics/reviewRows.js */
    attentionRows () { return buildAttentionRows(this.metrics, (k, p) => this.$t(k, p)) },
    attentionUnitLabel () { return this.metrics.focusMins >= 15 ? this.$t(T + 'attByFocus') : this.$t(T + 'attByCount') },
    /** Period bests: three highlights of the review page — built in statistics/reviewRows.js */
    periodBests () { return buildPeriodBests(this.metrics, (k, p) => this.$t(k, p)) },
    /** Weekday distribution (Monday-Sunday, dual axis) — shaping in statistics/chartModels.js */
    weekdayModel () { return buildWeekdayModel(this.metrics, (k, p) => this.$t(k, p)) },
    /* Completion trend + baseline reference band — shaping in statistics/chartModels.js */
    trendModel () { return buildTrendModel(this.metrics, (k, p) => this.$t(k, p), this.periodRangeLabel) },
    /* Focus trend (minutes) — shaping in statistics/chartModels.js */
    focusTrendModel () { return buildFocusTrendModel(this.metrics, (k, p) => this.$t(k, p), this.periodRangeLabel) },
    /* Where focus went: task-level focus duration ranking — built in statistics/reviewRows.js */
    taskFocusRows () { return buildTaskFocusRows(this.metrics, this.todoList, (k, p) => this.$t(k, p)) },
    /* ---------- Heatmap (half year 26 weeks / full year 52 weeks) — shaping in statistics/chartModels.js ---------- */
    heatWeeks () { return this.heatRange === 'year' ? 52 : 26 },
    heatmap () {
      return buildHeatmap({ todos: this.todoList, records: this.tomatoRecordList, weeks: this.heatWeeks, nowTick: this.nowTick })
    },
    giveUps7 () { void this.nowTick; return countGiveUps7(this.tomatoRecordList, this.nowTick) }, // [W43-F1 fix2] nowTick dep: bare Date.now() default had no reactive dependency, so the trailing-7-day window froze across midnight (achievements/KPI nowTick paradigm)
    /** Review headline: insights.js returns key+params, resolved here via $t (including localized focus duration format) */
    reviewHeadline () {
      const h = this.review.headline
      const focus = focusDurationText(h.focusMins, (k, p) => this.$t(k, p))
      const tail = h.toneKey ? this.$t(h.toneKey) : ''
      return this.$t(h.key, Object.assign({}, h.params, { focus })) + tail
    },
    /* 24-hour timeline: last 7 days — shaping in statistics/chartModels.js (translation injected, keys stay in the statsA shard) */
    timelineRows () {
      return buildTimelineRows({
        records: this.tomatoRecordList,
        todos: this.todoList,
        now: this.nowTick, // W83-F1: the chartModels wall-clock default had no reactive dep — 7-day window froze across midnight
        t: (k, p) => this.$t(k, p)
      })
    },
    tlActiveCount () {
      return this.timelineRows.filter(r => !r.empty).length
    }
  },
  methods: {
    /* [A6] period pills radiogroup: roving tabindex (checked pill = the Tab stop) + arrows that
       move and select + Space/Enter select. The radio element carries its option key in
       data-period-key, so one shared handler maps element -> state. */
    onPeriodRadioKey: roleRadioActivate(function (el) {
      const key = el.getAttribute && el.getAttribute('data-period-key')
      if (key) this.period = key
    }),
    /* [A2] heatmap range radiogroup: same roving-tabindex pattern as the period pills */
    onHeatRadioKey: roleRadioActivate(function (el) {
      const key = el.getAttribute && el.getAttribute('data-heat-key')
      if (key) this.heatRange = key
    }),
    /* [W8] tablist: ArrowLeft/Right switch + wrap; focus follows the selected tab */
    /* [W8] tablist roving tabindex - statistics/uiActions.js (structure-size ratchet) */
    onStatTabKey (e) { return onStatTabKey(this, e) },
    /* [A9] custom-range trigger: Space joins Enter; the popover opens on click, so synthesize one */
    onRangeActivateKey: roleButtonActivate(function (e) { (e.currentTarget).click() }),
    /** Hover 3-hour dashed-grid toggle: state persisted to localStorage('tlHoverGrid'), on by default */
    toggleTlGrid () {
      this.tlGrid = !this.tlGrid
      try { localStorage.setItem('tlHoverGrid', this.tlGrid ? '1' : '0') } catch {}
    },
    /* route sync + custom-range draft handling - statistics/uiActions.js (structure-size ratchet) */
    syncQuery () { return syncQuery(this) },
    initCustomDraft () { return initCustomDraft(this) },
    applyCustomRange () { return applyCustomRange(this) },
    deltaClass (kpi, delta) {
      if (!delta) return 'flat'
      return delta.dir === kpi.goodDir ? 'good' : 'warn'
    },
    /** Insight/suggestion item copy: insights.js returns key+params, resolved here */
    insightText (i) { return this.$t(i.mainKey, i.mainParams) },
    heatCellTitle (c) {
      let s = this.$t(T + 'heatCellTitle', { date: c.date, done: c.done })
      if (c.focus) s += this.$t(T + 'heatCellFocus', { focus: c.focus })
      return s
    },
    /* Heatmap hover tip: native title styling doesn't match the project, so a project-style dark popover is used instead (one shared instance, no extra DOM for 365 cells) */
    hmTipShow (c, ev) {
      const r = ev.target.getBoundingClientRect()
      this.hmTip = { show: true, text: this.heatCellTitle(c), x: r.left + r.width / 2, y: r.top, ch: r.height, px: null, below: false }
    },
    hmTipHide () { this.hmTip.show = false },
    /* Tooltip clamping: pure geometry in statistics/tooltipClamp.js, patch applied here */
    clampTip (stateKey, refName) {
      const t = this[stateKey]
      const el = this.$refs[refName]
      if (!t || !el || t.show === false) return
      const pos = clampTipPos(t, el, stateKey)
      if (pos) this[stateKey] = { ...t, ...pos }
    },
    clampHmTip () {
      const t = this.hmTip
      const el = this.$refs.hmTip
      if (!t || !t.show || !el) return
      const pos = clampHmTipPos(t, el)
      if (pos) this.hmTip = { ...t, ...pos }
    },
    /* Share card dialog (statistics/StatsShareCard.vue): open state stays here, export moved into the child */
    openShare () { this.shareOpen = true },
    exportTable () {
      // rows/CSV assembly + download in statistics/customRange.js (structure-size ratchet)
      exportReviewCsv(this, buildExportRows, csvField, (i) => this.insightText(i))
      // [w7] honest success copy: the export always lands in the browser's download location
      this.$message.success(this.$t('statsE.w7.csvExportedSaved'))
    }
  }
}
</script>
<style>
/* Global (unscoped) styles extracted verbatim to statistics/statisticsView.css (structure-size ratchet) */
@import "./statistics/statisticsView.css";
</style>
