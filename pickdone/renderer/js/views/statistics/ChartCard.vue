<template>

  <div>
    <!-- modelType 2 -> div.double > chart-b(direction:left) + 25px spacer + chart-b(direction:right) -->
    <div v-if="kind==='double'" class="double">
      <div class="chart-b double__item" :style="{background:model.leftBackColor}">
        <div class="chart-b__title">{{ model.leftTitle }}</div>
        <div class="chart-b__content">
          <div class="chart-b__content__text">{{ model.leftContent }}</div>
          <div class="chart-b__content__subcontent"><div>{{ model.leftDataExplain }}</div><div>{{ model.leftDataRate }}</div></div>
        </div>
      </div>
      <div style="width:25px"></div>
      <div class="chart-b double__item" :style="{background:model.rightBackColor}">
        <div class="chart-b__title">{{ model.rightTitle }}</div>
        <div class="chart-b__content">
          <div class="chart-b__content__text">{{ model.rightContent }}</div>
          <div class="chart-b__content__subcontent"><div>{{ model.rightDataExplain }}</div><div>{{ model.rightDataRate }}</div></div>
        </div>
      </div>
    </div>

    <!-- modelType 1/layoutId 0 -> chart-a (icon + content; without backColor, white background with dark text) -->
    <div v-else-if="kind==='a'" class="chart-a single"
         :style="{background:model.backColor||fallbackBg}">
      <div class="chart-a__content" :style="model.backColor?null:{color:fallbackText}">{{ model.content }}</div>
    </div>

    <!-- modelType 1/layoutId 1 -> chart-d big-number card (without backColor, white background with #333/#979797 text) -->
    <div v-else-if="kind==='d'" class="chart-d single"
         :style="{background:model.backColor||fallbackBg}">
      <div class="chart-d__count" :style="model.backColor?null:{color:fallbackText}">{{ model.title }}</div>
      <div class="chart-d__content" :style="model.backColor?null:{color:fallbackSub}">{{ model.subTitle }}</div>
    </div>

    <!-- modelType 3/4/5/6 -> chart-c/e/f/g: title + subtitle + canvas + summary footer -->
    <div v-else-if="canvasKind" :class="'single chart-'+canvasKind">
      <div v-if="model.title" :class="'chart-'+canvasKind+'__title'">{{ model.title }}</div>
      <div v-if="model.subTitle" :class="'chart-'+canvasKind+'__subtitle'">{{ model.subTitle }}</div>
      <div v-if="!model.chartList || !model.chartList.length || listAllZero || chartFailed" class="chart-empty">{{ $t('statsA.ChartCard.empty') }}</div>
      <div v-else class="chart-box"><canvas ref="canvas" :class="'chart-'+canvasKind+'__chart'"></canvas></div>
      <div v-if="model.summary" :class="'chart-'+canvasKind+'__footer'">{{ model.summary }}</div>
    </div>

    <!-- modelType 88 -> chart-h premium account upgrade card -->
    <div v-else-if="kind==='h'" class="chart-h single">
      <div class="chart-h__pic"></div>
      <div class="chart-h__title">{{ model.content }}</div>
      <div class="chart-h__btn"><button type="button" class="base-button" @click="onUpgrade"> {{ $t('statsA.ChartCard.upgrade') }} </button></div>
    </div>

    <!-- Fallback: mirrors .none "chart not adapted" + a pre showing the raw data -->
    <div v-else class="none single" style="color:var(--text-1,#333);font-size:12px"> {{ $t('statsA.ChartCard.notAdapted') }}<br><pre style="white-space:pre-wrap">{{ JSON.stringify(model) }}</pre></div>
  </div>
</template>

<script lang="ts">
/**
 * Statistics page chart card component (split out from StatisticsView) — dispatches by modelType to
 * chart-a/d (static card) / double (two columns) / c/e/f/g (canvas charts) / h (upgrade prompt) / none (fallback).
 */
import { chartCConfig, chartEConfig, chartFConfig, chartGConfig, isDarkTheme } from './chartConfigs.js'
import { loadScript, VENDOR } from '../../utils/lazy-script.js'

/**
 * [W75-F1] Deep clone for Chart.js configs that keeps callback FUNCTIONS. A JSON round-trip
 * silently dropped them (custom tooltip labels never ran). structuredClone handles function-free
 * configs (chart-g) but THROWS DataCloneError on functions, so configs carrying callbacks
 * (chart-c/e/f) fall through to a manual deep clone that passes functions through by reference —
 * a Chart.js config is plain data + functions, no other exotic types involved.
 */
function deepCloneWithFunctions (value) {
  if (typeof structuredClone === 'function') {
    try { return structuredClone(value) } catch (e) { /* DataCloneError on functions: manual clone */ }
  }
  const clone = v => {
    if (typeof v === 'function') return v
    if (Array.isArray(v)) return v.map(clone)
    if (v && typeof v === 'object') {
      const out = {}
      for (const k of Object.keys(v)) out[k] = clone(v[k])
      return out
    }
    return v
  }
  return clone(value)
}

const ChartCard = {
  name: 'ChartCard',
  props: { model: { type: Object, required: true }, idx: { type: Number, default: 0 } },
  // chartFailed: the Chart.js vendor bundle failed to inject — the canvas branch falls back to the
  // chart-empty state instead of leaving a permanently blank box (R14)
  data () { return { theme: isDarkTheme() ? 'dark' : 'light', chartFailed: false } },
  computed: {
    kind () {
      const m = this.model
      if (m.modelType === 1 && m.layoutId === 0) return 'a'
      if (m.modelType === 1 && m.layoutId === 1) return 'd'
      if (m.modelType === 2) return 'double'
      if ([3, 4, 5, 6].includes(m.modelType)) return String(m.modelType)
      if (m.modelType === 88) return 'h'
      return 'none'
    },
    canvasKind () { return ['3', '4', '5', '6'].includes(this.kind) ? this.kind : null },
    // [w14 P2] modelType 4 is dual-axis: judging emptiness by chartList alone swallowed the card
    // even when overlayList (focus minutes) carried data. Dual-axis hides only when BOTH axes are
    // empty; single-axis models (no overlayList field) keep the exact old behavior.
    listAllZero () {
      const l = this.model.chartList || []
      const mainZero = !l.length || l.every(i => !i.value)
      const ov = this.model.overlayList
      if (!ov) return mainZero
      return mainZero && (!ov.length || ov.every(i => !i.value))
    },
    list () { return this.model.chartList || [] },
    dark () { return this.theme === 'dark' },
    /** Fallback card background when there's no backColor (dark #1c1f26 / light white) */
    fallbackBg () { return this.dark ? '#1c1f26' : '#ffffff' },
    /** Fallback text color (dark #e8eaed / light #333) */
    fallbackText () { return this.dark ? '#e8eaed' : '#333' },
    /** Fallback secondary text color (dark #8b919c / light #979797) */
    fallbackSub () { return this.dark ? '#8b919c' : '#979797' },
    config () {
      switch (this.canvasKind) {
        case '3': return chartCConfig(this.list, this.model.baselineValue, this.model.legendLabel)
        case '4': return chartEConfig(this.list, this.model.overlayList)
        case '5': return chartFConfig(this.list)
        case '6': return chartGConfig(this.list)
        default: return null
      }
    }
  },
  watch: {
    // Legend copy enters the Canvas via chartConfigs' tt(); a locale change requires manual redraw
    '$i18n.locale' () { this.renderChart() },
    // [w14 P1] StatisticsView rebuilds the model objects on every period switch (上周/本月/自定义);
    // only $i18n.locale was watched, so the canvas stayed frozen on the mount-time data while the
    // title (plain text, reactive) already showed the new period. Deep-watch the model and re-render;
    // $nextTick because a listAllZero/empty <-> canvas transition swaps this.$refs.canvas.
    model: { deep: true, handler () { this.$nextTick(() => this.renderChart()) } }
  },
  mounted () {
    this.renderChart()
    // Theme-switch reactivity: observes the data-theme attribute; on change, updates and re-renders the chart
    this._themeMo = new MutationObserver(() => {
      const next = isDarkTheme() ? 'dark' : 'light'
      if (next !== this.theme) { this.theme = next; this.$nextTick(() => this.renderChart()) }
    })
    this._themeMo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  },
  beforeUnmount () {
    this.destroyChart()
    if (this._themeMo) this._themeMo.disconnect()
  },
  methods: {
    destroyChart () {
      if (this._chart) { this._chart.destroy(); this._chart = null }
    },
    /** Upgrade CTA (chart-h): the button was a dead no-op. There is no in-app purchase flow, so —
     *  same pattern as SettingsModal.openOfficialSite — hand off to the official site.
     *  [D17-DOM4] when the IPC bridge is missing (preload not injected / stale window), fall back
     *  to window.open in a new tab instead of silently swallowing the click. */
    onUpgrade () {
      if (window.todoAPI && typeof window.todoAPI.openExternal === 'function') {
        window.todoAPI.openExternal('https://pickdone.app')
        return
      }
      const url = 'https://pickdone.app'
      const win = window.open(url, '_blank', 'noopener')
      if (!win) this.$message.warning(this.$t('statsA.ChartCard.openExternalFallback', { url }))
    },
    renderChart () {
      // [w33 P3] content-fingerprint dedupe: StatisticsView's 30s nowTick rebuilds the model
      // objects with IDENTICAL data, and the deep `model` watcher then destroyed+recreated every
      // live Chart instance each 30s. When the config payload (data points + labels, which also
      // covers the locale-driven tt() copy) and the theme are unchanged and a chart is already
      // live, skip the destroy/new cycle entirely. nowTick semantics themselves are untouched.
      // NOTE: the fingerprint is intentionally SHAPE-ONLY (JSON.stringify drops functions): the
      // callback definitions in chartConfigs are static per chart kind, so two configs differing
      // only in callback bodies never occur in practice. Data/label/locale changes (what tt()
      // emits into strings) all still change the fingerprint. Do not "fix" this to include
      // functions — that would force a chart rebuild on irrelevant callback identity changes.
      const fp = this.config ? JSON.stringify(this.config) + '|' + this.theme : ''
      if (this._chart && fp === this._lastChartFp) return
      this._lastChartFp = fp
      this.destroyChart()
      if (!this.config || this.canvasKind !== String(this.model.modelType)) return
      // Chart.js lazy load (2026-09-02 startup optimization): injected on first draw, re-entering this function after injection
      if (!window.Chart) {
        loadScript(VENDOR.chart).then(() => this.renderChart()).catch(() => {
          // Vendor injection failed (offline/blocked file): fall back to the empty state instead of
          // a blank canvas forever; a later re-render (locale/theme change) retries the load
          this.chartFailed = true
        })
        return
      }
      this.chartFailed = false
      const el = this.$refs.canvas
      if (el) {
        // [W75-F1] deep clone that PRESERVES functions: JSON round-tripping silently stripped
        // tooltip/legend callbacks, so custom label formatting (e.g. chart-f's percentage
        // tooltip) never ran. structuredClone keeps functions by reference in Electron's
        // renderer; the fallback covers non-structured-clone contexts (and clones plain data
        // deeply while passing functions through, which is all Chart.js configs need).
        const cfg = deepCloneWithFunctions(this.config)
        cfg.options = Object.assign({}, cfg.options, { responsive: true, maintainAspectRatio: false })
        // Chart growth animation: unified easing for bars/rings/lines (overriding a possible animation:false in older configs)
        cfg.options.animation = Object.assign({ duration: 700, easing: 'easeOutQuart' }, cfg.options.animation || {})
        // Dark theme: only modify this chart instance (don't pollute global Chart.defaults,
        // which once permanently grayed chart text app-wide after switching back to light — sharp review P0-2)
        if (this.dark && cfg.options) {
          cfg.options.color = '#b8bdc7'
          const darkGrid = 'rgba(255,255,255,.08)'
          const scales = cfg.options.scales
          if (scales) {
            if (scales.y && scales.y.grid) scales.y.grid.color = darkGrid
            if (scales.r && scales.r.grid) scales.r.grid.color = darkGrid
            if (scales.r && scales.r.angleLines) scales.r.angleLines = Object.assign({}, scales.r.angleLines, { color: darkGrid })
          }
        }
        this._chart = new window.Chart(el, cfg)
      }
    }
  },

}

export default ChartCard
</script>
<style>
.chart-h{padding:16px;background:var(--panel, #fff);border-radius:var(--radius-md)}
.chart-h__title{margin-bottom:32px;color:var(--text-1);font-size: var(--fs-base);line-height:2;white-space:pre-line;text-align:center}
.chart-h__btn,.full{display:flex;align-items:center;justify-content:center}
.chart-h__btn .base-button{padding:10px 28px;color:#fff;font-size: var(--fs-base);border:none;border-radius: var(--radius-md);background:var(--brand);cursor:pointer;transition:filter var(--dur-fast)}
.chart-h__btn .base-button:hover{filter:brightness(1.08)}
.chart-h__btn .base-button:active{filter:brightness(.92)}
/* —— 数据复盘补遗（对照 构建产物 A 复核追加；chartA/D 白底模式、兜底 pre）—— */
.chart-h__btn,.full{margin-top:8px}
/* 图表卡 */
html[data-theme="dark"] .chart-h { background: var(--panel); }
html[data-theme="dark"] .chart-h__title { color: var(--text-1); }
/* 图表卡片体系：chart-generic 按 modelType 分发（ChartA~ChartH） */
.single{margin-bottom:25px}
.double{display:flex;justify-content:space-between;margin-bottom:25px}
.double__item{flex:1}
.chart-a{display:flex;align-items:center;padding:16px;border-radius:var(--radius-md)}
.chart-a__icon{display:block;width:30px;height:30px;padding-right:var(--space-4);-o-object-fit:contain;object-fit:contain}
.chart-a__content{color:#fff;font-size: var(--fs-sm);white-space:pre-line}
.chart-b{padding:16px;border-radius:var(--radius-md)}
.chart-b__title{margin-bottom:30px;color:#fff;font-size: var(--fs-base)}
.chart-b__content{display:flex;align-items:center;color:#fff;font-size:26px}
.chart-b__content__text{margin-right:16px}
.chart-b__content__subcontent{color:#fff;font-size: var(--fs-sm)}
.single { min-height: 40px; }
</style>
