/**
 * StatisticsView interaction actions (views/statistics/uiActions.js) — the ctx-taking extracted
 * methods, driven directly on fake view instances (extracted-function style, no Vue mount):
 *  - onStatTabKey: roving-tabindex ArrowLeft/Right with wrap-around, dead keys ignored, focus
 *    follows the selected tab on $nextTick;
 *  - syncQuery: route-query mirror (view/period/custom from+to), stale keys dropped, the [w7]
 *    cardError latch cleared, router rejection swallowed;
 *  - initCustomDraft: draft defaults to the effective range, else the last 7 days;
 *  - applyCustomRange: D6-F10 inverted pick swaps in place, >CUSTOM_MAX_DAYS warns and refuses.
 *
 * Run: node --test tests/unit/renderer/statistics-uiactions-context-actions.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import dayjs from 'dayjs'

globalThis.window = globalThis
globalThis.dayjs = dayjs

const { onStatTabKey, syncQuery, initCustomDraft, applyCustomRange } =
  await import('../../../renderer/js/views/statistics/uiActions.js')
const { customDraftDays: draftDaysOf } = await import('../../../renderer/js/views/statistics/customRange.js')
const { CUSTOM_MAX_DAYS } = await import('../../../renderer/js/views/statistics/metrics.js')

const VIEWS = [{ key: 'overview' }, { key: 'trends' }, { key: 'review' }]

function tabCtx (view) {
  const focused = []
  return {
    views: VIEWS,
    view,
    $nextTick: fn => fn(),
    $el: { querySelector: sel => (sel === '.stat-view-tab.on' ? { focus: () => focused.push(sel) } : null) },
    focused
  }
}

/* ---------------- onStatTabKey ---------------- */

test('ArrowRight moves to the next tab; from the last tab it wraps to the first', () => {
  const ctx = tabCtx('trends')
  const prevented = []
  onStatTabKey(ctx, { key: 'ArrowRight', preventDefault: () => prevented.push('r') })
  assert.equal(ctx.view, 'review')
  onStatTabKey(ctx, { key: 'ArrowRight', preventDefault: () => {} })
  assert.equal(ctx.view, 'overview', 'wrap-around past the last tab')
  assert.deepEqual(prevented, ['r'], 'the handled key prevents the default scroll')
})

test('ArrowLeft moves back and wraps past the first tab; non-arrow keys are ignored', () => {
  const ctx = tabCtx('overview')
  onStatTabKey(ctx, { key: 'ArrowLeft', preventDefault: () => {} })
  assert.equal(ctx.view, 'review', 'backward wrap from the first tab')
  const dead = tabCtx('trends')
  let preventedDead = false
  onStatTabKey(dead, { key: 'Enter', preventDefault: () => { preventedDead = true } })
  assert.equal(dead.view, 'trends', 'unhandled key leaves the tab alone')
  assert.equal(preventedDead, false, 'unhandled key does not preventDefault')
})

test('focus follows the selected tab on the next tick; a view outside the tablist does nothing', () => {
  const ctx = tabCtx('overview')
  onStatTabKey(ctx, { key: 'ArrowRight', preventDefault: () => {} })
  assert.deepEqual(ctx.focused, ['.stat-view-tab.on'], 'the .stat-view-tab.on element is focused')
  const orphan = tabCtx('bogus')
  orphan.view = 'bogus'
  onStatTabKey(orphan, { key: 'ArrowRight', preventDefault: () => {} })
  assert.equal(orphan.view, 'bogus', 'i<0 guard: an unknown view cannot be roved')
  assert.deepEqual(orphan.focused, [])
})

/* ---------------- syncQuery ---------------- */

function routeCtx ({ view, period, customRange = null, query = {} } = {}) {
  const replaces = []
  return {
    view, period, customRange,
    cardError: true, // the [w7] latch starts set; syncQuery must clear it
    $route: { query },
    $router: { replace: q => { replaces.push(q); return Promise.resolve() } },
    replaces
  }
}

test('syncQuery mirrors view + period into the query and drops stale route keys', () => {
  const ctx = routeCtx({ view: 'trends', period: 'thisMonth', query: { view: 'stat', period: 'thisWeek', from: 'x', to: 'y', keep: '1' } })
  syncQuery(ctx)
  assert.equal(ctx.cardError, false, 'the cardError latch clears on every route sync')
  assert.deepEqual(ctx.replaces, [{ query: { view: 'trends', period: 'thisMonth', keep: '1' } }],
    'stale period/from/to replaced; unrelated keys preserved')
})

test('syncQuery: the stat view omits view=, thisWeek omits period= (the defaults), custom carries from+to', () => {
  const stat = routeCtx({ view: 'stat', period: 'custom', customRange: ['2026-01-01', '2026-01-31'] })
  syncQuery(stat)
  assert.deepEqual(stat.replaces[0].query, { from: '2026-01-01', to: '2026-01-31' },
    'view=stat is the default (no key); custom range rides from/to, not period')
  const week = routeCtx({ view: 'trends', period: 'thisWeek' })
  syncQuery(week)
  assert.deepEqual(week.replaces[0].query, { view: 'trends' }, 'thisWeek is the default period: no key')
  const month = routeCtx({ view: 'trends', period: 'thisMonth' })
  syncQuery(month)
  assert.deepEqual(month.replaces[0].query, { view: 'trends', period: 'thisMonth' })
})

test('syncQuery swallows a router.replace rejection (back/forward navigation race)', async () => {
  const ctx = routeCtx({ view: 'stat', period: 'thisWeek' })
  ctx.$router.replace = () => Promise.reject(new Error('redundant navigation'))
  assert.doesNotThrow(() => syncQuery(ctx), 'the synchronous call never throws')
  syncQuery(ctx) // second call: the .catch attached to the rejecting promise must own the rejection
  await new Promise(r => setTimeout(r, 10)) // let the rejection settle; vitest fails the run on an unhandled one
  assert.equal(ctx.cardError, false, 'the latch still cleared before the rejected replace')
})

/* ---------------- initCustomDraft ---------------- */

test('initCustomDraft copies the effective custom range (draft mutations stay local)', () => {
  const ctx = { customRange: ['2026-02-01', '2026-02-20'], customDraft: null }
  initCustomDraft(ctx)
  assert.deepEqual(ctx.customDraft, ['2026-02-01', '2026-02-20'])
  ctx.customDraft[0] = 'MUTATED'
  assert.equal(ctx.customRange[0], '2026-02-01', 'the draft is a copy, not the live range')
})

test('initCustomDraft without a range defaults to the last 7 days', () => {
  const ctx = { customRange: null, customDraft: null }
  initCustomDraft(ctx)
  const today = dayjs().format('YYYY-MM-DD')
  const sixDaysAgo = dayjs().subtract(6, 'day').format('YYYY-MM-DD')
  assert.deepEqual(ctx.customDraft, [sixDaysAgo, today])
})

/* ---------------- applyCustomRange ---------------- */

function draftCtx (draft) {
  const warnings = []
  const hides = []
  const ctx = {
    customDraft: draft,
    customRange: null,
    period: 'thisMonth',
    // the view exposes the real customRange.js helper as a computed — mirror that wiring
    get customDraftDays () { return draftDaysOf(this.customDraft) },
    $t: (k, p) => k + JSON.stringify(p || {}),
    $message: { warning: m => warnings.push(m) },
    $refs: { rangePop: { hide: () => hides.push('hide') } }
  }
  return { ctx, warnings, hides }
}

test('applyCustomRange ignores an empty or partial draft', () => {
  for (const draft of [null, [], ['2026-01-01'], [null, '2026-01-02'], ['', '2026-01-02']]) {
    const { ctx, warnings, hides } = draftCtx(draft)
    applyCustomRange(ctx)
    assert.equal(ctx.customRange, null, `draft ${JSON.stringify(draft)} must not apply`)
    assert.equal(ctx.period, 'thisMonth')
    assert.deepEqual(warnings, [])
    assert.deepEqual(hides, [])
  }
})

test('applyCustomRange swaps an inverted pick in place before applying (D6-F10)', () => {
  const { ctx, warnings, hides } = draftCtx(['2026-03-10', '2026-03-01'])
  applyCustomRange(ctx)
  assert.deepEqual(ctx.customRange, ['2026-03-01', '2026-03-10'], 'from>to is swapped, not rejected')
  assert.equal(ctx.period, 'custom')
  assert.deepEqual(hides, ['hide'], 'the picker popover closes on success')
  assert.deepEqual(warnings, [])
})

test('applyCustomRange refuses a span beyond CUSTOM_MAX_DAYS with a warning', () => {
  const { ctx, warnings, hides } = draftCtx(['2025-01-01', '2026-12-31']) // 730 days
  applyCustomRange(ctx)
  assert.equal(ctx.customRange, null, 'an over-long span must not apply')
  assert.equal(ctx.period, 'thisMonth', 'period stays untouched')
  assert.deepEqual(hides, [], 'the popover stays open')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /customTooLong/)
  assert.match(warnings[0], new RegExp(`"n":${CUSTOM_MAX_DAYS}`))
})

test('applyCustomRange accepts exactly CUSTOM_MAX_DAYS days (boundary)', () => {
  // 2026-01-01..2027-01-01 spans 365 day-steps = 366 inclusive days = the limit, not over it
  const { ctx, warnings, hides } = draftCtx(['2026-01-01', '2027-01-01'])
  applyCustomRange(ctx)
  assert.deepEqual(ctx.customRange, ['2026-01-01', '2027-01-01'])
  assert.equal(ctx.period, 'custom')
  assert.deepEqual(warnings, [])
  assert.deepEqual(hides, ['hide'])
})

test('applyCustomRange survives an absent rangePop ref', () => {
  const { ctx } = draftCtx(['2026-03-01', '2026-03-05'])
  ctx.$refs = {}
  assert.doesNotThrow(() => applyCustomRange(ctx))
  assert.deepEqual(ctx.customRange, ['2026-03-01', '2026-03-05'])
})
