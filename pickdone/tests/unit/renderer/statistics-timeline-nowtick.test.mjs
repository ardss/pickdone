/**
 * StatisticsView.timelineRows built its last-7-day window without injecting the reactive
 * nowTick — the bare Date.now() default inside chartModels.buildTimelineRows had no reactive
 * dependency, so the 24h timeline froze across midnight while heatmap/giveUps7 refreshed.
 * The computed must pass `now: this.nowTick` like every other KPI card.
 * Run: node --test tests/unit/renderer/statistics-timeline-nowtick.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const src = fs.readFileSync(path.join(ROOT, 'renderer/js/views/StatisticsView.vue'), 'utf8')

function extractBlock (anchor) {
  const open = src.indexOf('{', src.indexOf(anchor))
  assert.ok(open > -1, 'anchor found: ' + anchor)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open + 1, i) }
  }
  assert.ok(false, 'block closed: ' + anchor)
}

test('timelineRows forwards the reactive nowTick as buildTimelineRows now', () => {
  const body = extractBlock('timelineRows ()')
  let seen = null
  const buildTimelineRows = (opts) => { seen = opts; return [] }
  const fn = new Function('buildTimelineRows', 'return function timelineRows () {' + body + '}')
  const ctx = {
    tomatoRecordList: [{ id: 'r1' }],
    todoList: [],
    nowTick: 1774656000000,
    $t: (k, p) => k
  }
  fn(buildTimelineRows).call(ctx)
  assert.ok(seen, 'buildTimelineRows invoked')
  assert.equal(seen.now, ctx.nowTick,
    'the shipped computed must inject this.nowTick (reactive midnight dep), not leave the wall-clock default')
  assert.equal(seen.records, ctx.tomatoRecordList)
  assert.equal(seen.todos, ctx.todoList)
})

test('timelineRows never calls the wall clock itself (no bare Date.now in the computed body)', () => {
  const body = extractBlock('timelineRows ()')
  assert.equal(body.includes('Date.now'), false,
    'computed body must not read the wall clock; the only time source is injected nowTick')
})
