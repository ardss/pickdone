/** StatisticsView interaction actions — extracted from StatisticsView.vue methods
 *  (structure-size ratchet). Pure `ctx`-taking functions (repo convention): route sync,
 *  custom-range draft handling, tab roving-tabindex, hover-grid persistence. */
import { dayjs } from '../../utils/core.js'
import { CUSTOM_MAX_DAYS } from './metrics.js'

/** [W8] tablist: ArrowLeft/Right switch + wrap; focus follows the selected tab */
export function onStatTabKey (ctx, e) {
  const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  if (!dir) return
  e.preventDefault()
  const keys = ctx.views.map(v => v.key)
  const i = keys.indexOf(ctx.view)
  if (i < 0) return
  ctx.view = keys[(i + dir + keys.length) % keys.length]
  ctx.$nextTick(() => { const el = ctx.$el && ctx.$el.querySelector('.stat-view-tab.on'); if (el) el.focus() })
}

/** Route-query sync (calendar page convention): refresh/back keeps the selection.
 *  Also clears the [w7] cardError latch — period/view switches both funnel through here. */
export function syncQuery (ctx) {
  ctx.cardError = false
  const q = { ...ctx.$route.query }
  if (ctx.view === 'stat') delete q.view; else q.view = ctx.view
  delete q.period; delete q.from; delete q.to
  if (ctx.period === 'custom' && ctx.customRange) {
    q.from = ctx.customRange[0]; q.to = ctx.customRange[1]
  } else if (ctx.period !== 'thisWeek') q.period = ctx.period
  ctx.$router.replace({ query: q }).catch(() => {})
}

/** Open the custom range picker: draft defaults to the effective range, else the last 7 days */
export function initCustomDraft (ctx) {
  const now = dayjs()
  ctx.customDraft = ctx.customRange ? [...ctx.customRange] : [now.subtract(6, 'day').format('YYYY-MM-DD'), now.format('YYYY-MM-DD')]
}

/** Apply the custom range: D6-F10 inverted pick swaps in place; >CUSTOM_MAX_DAYS warns */
export function applyCustomRange (ctx) {
  if (!ctx.customDraft || !ctx.customDraft[0] || !ctx.customDraft[1]) return
  if (dayjs(ctx.customDraft[1]).isBefore(dayjs(ctx.customDraft[0]))) ctx.customDraft = [ctx.customDraft[1], ctx.customDraft[0]]
  if (ctx.customDraftDays > CUSTOM_MAX_DAYS) { ctx.$message.warning(ctx.$t('statsA.StatisticsView.customTooLong', { n: CUSTOM_MAX_DAYS })); return }
  ctx.customRange = [...ctx.customDraft]
  ctx.period = 'custom'
  ctx.$refs.rangePop && ctx.$refs.rangePop.hide()
}
