/*
 * Unit tests for renderer/js/components/dep-view/layout.js — the dependency-canvas layout
 * pipeline (pure functions split out of DepView.vue): topological-depth bucketing with the
 * cycle-safe visiting guard, the two-pass barycenter ordering that untangles wires (forward
 * by predecessors, backward by successors, stable for neighbour-less cards), the grid
 * placement with per-lane vertical centering, and the cubic-bezier wire geometry between a
 * prerequisite's right edge and its dependent's left edge.
 * Run: node --test tests/unit/utils/dep-layout.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDepthBuckets, barycenterOrder, placeLanes, buildWirePaths } from '../../../renderer/js/components/dep-view/layout.js'

const task = id => ({ taskId: id })

test('buildDepthBuckets buckets tasks by longest prerequisite chain', () => {
  // a <- b <- c; d standalone. Bucket membership keeps the input list order.
  const predsOf = t => ({ a: [], b: ['a'], c: ['b'], d: [] }[t.taskId] || [])
  const buckets = buildDepthBuckets([task('d'), task('c'), task('b'), task('a')], predsOf)
  assert.deepEqual(buckets.map(l => l.map(t => t.taskId)), [['d', 'a'], ['b'], ['c']],
    'column i holds tasks whose longest in-scope chain has length i')
})

test('buildDepthBuckets is cycle-safe: a malformed chain degrades instead of hanging', () => {
  const predsOf = t => ({ a: ['b'], b: ['a'] }[t.taskId] || [])
  const buckets = buildDepthBuckets([task('a'), task('b')], predsOf)
  assert.equal(buckets.length >= 1, true, 'both tasks land somewhere finite')
  assert.ok(buckets.flat().length === 2)
})

test('barycenterOrder pulls a card toward the average row of its placed neighbours', () => {
  // Lane 0: a on row 0, b on row 1. Lane 1: x, y (both depend on b only).
  // Forward pass: y has no placed preds -> stays; x avg(b)=1 ... both have no preds except:
  const predsOf = { a: [], b: [], x: ['a'], y: ['a', 'b'] }
  const order = barycenterOrder([['a', 'b'], ['y', 'x']], predsOf)
  assert.deepEqual(order[1], ['x', 'y'], 'x (avg pred row 0) sorts before y (avg 0.5)')
})

test('barycenterOrder keeps neighbour-less cards stable and puts them last within a lane', () => {
  const predsOf = { a: [], b: [], x: ['a'], free: [] }
  const order = barycenterOrder([['a', 'b'], ['free', 'x']], predsOf)
  assert.deepEqual(order[1], ['x', 'free'], 'the card with no placed neighbours keeps its index but sorts after placed-neighbour cards')
})

test('placeLanes stacks by measured height and centers shorter lanes vertically', () => {
  // Lane 0: two cards of 100px -> lane height 100+20+100 = 220
  // Lane 1: one card of 100px -> lane height 100; offset = (220-100)/2 = 60
  const map = placeLanes([['t0', 't1'], ['t2']], { t0: 100, t1: 100, t2: 100 })
  assert.deepEqual(map.t0, { x: 24, y: 20 })
  assert.equal(map.t1.y, 140, 'stack = previous y + h + gap(20)')
  assert.equal(map.t2.x, 24 + 236 + 24, 'lane column x')
  assert.equal(map.t2.y, 20 + 60, 'the shorter lane is centered against the tallest lane')
  assert.ok(!('h' in map.t0), 'the internal height field is stripped from the result')
})

test('placeLanes falls back to 84px for an unmeasured card', () => {
  const map = placeLanes([['a', 'b']], {})
  assert.equal(map.a.y, 20)
  assert.equal(map.b.y, 20 + 84 + 20, 'the default card height stacks the second card')
})

test('buildWirePaths draws one bezier per in-scope prerequisite, from right edge to left edge', () => {
  const wrect = { left: 100, top: 50 }
  const posByTid = {
    a: { left: 10, top: 20, right: 110, height: 40 }, // wire start: (110-100, 20-50+40/2) = (10, -10)
    c: { left: 300, top: 100, right: 400, height: 60 }, // wire start: (300, 80); end at t's left midpoint (400, 170)
    t: { left: 500, top: 200, right: 600, height: 40 } // end: (400, 170)
  }
  const wires = buildWirePaths(posByTid, wrect, [{ taskId: 't', predecessors: 'a,c' }, { taskId: 'ghost', predecessors: 'a' }], p => p.split(','))
  assert.equal(wires.length, 2, 'a task without a placed endpoint contributes nothing')
  // wire a->t: dx = max(24, |400-10|/2) = 195 -> control points collapse to x=205
  assert.equal(wires[0].d, 'M10,-10 C205,-10 205,170 400,170')
  // wire c->t: dx = max(24, |400-300|/2) = 50; c's midpoint y = 100-50+60/2 = 80
  assert.equal(wires[1].d, 'M300,80 C350,80 350,170 400,170')
})

test('buildWirePaths skips prerequisites that are out of scope', () => {
  const posByTid = { t: { left: 500, top: 200, right: 600, height: 40 } }
  const wires = buildWirePaths(posByTid, { left: 0, top: 0 }, [{ taskId: 't', predecessors: 'gone' }], p => p.split(','))
  assert.deepEqual(wires, [])
})
