/*
 * Unit tests for src/main/tomato-float-geometry.js — the pure hit-test and drag-clamp
 * helpers for the pomodoro floating window, plus the multi-display work-area union.
 * The electron import is intercepted with a fake `screen` (Module._load, installed once
 * before the module is required) so the pure functions run under plain node.
 * Run: node --test tests/unit/main/tomato-float-geometry.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Module, createRequire } from 'node:module'

const fakeScreen = {
  displays: [
    { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
    { workArea: { x: 1920, y: 100, width: 1920, height: 940 } }
  ],
  primary: { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
  getAllDisplays () { return this.displays },
  getPrimaryDisplay () { return this.primary }
}

const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return { screen: fakeScreen }
  return origLoad.call(this, request, parent, isMain)
}
process.on('exit', () => { Module._load = origLoad })

const require = createRequire(import.meta.url)
const { isInsideHit, clampDrag, workAreaUnion } = require('../../../src/main/tomato-float-geometry.js')

const AREA = { x: 100, y: 50, width: 800, height: 600 }
const BOUNDS = { x: 300, y: 200, width: 240, height: 400 } // window with an 86px card strip

test('isInsideHit: outside the horizontal band is always a miss', () => {
  assert.equal(isInsideHit({ x: 100, y: 500 }, BOUNDS, false, 86), false, 'left of the window')
  assert.equal(isInsideHit({ x: 541, y: 500 }, BOUNDS, false, 86), false, 'right of the window')
  assert.equal(isInsideHit({ x: 300, y: 500 }, { ...BOUNDS, width: 0 }, false, 86), false, 'degenerate width')
})

test('isInsideHit collapsed: only the bottom card strip answers', () => {
  // strip spans y = bounds.y + bounds.height - cardH .. bounds.height = 514..600
  assert.equal(isInsideHit({ x: 400, y: 513 }, BOUNDS, false, 86), false, 'just above the strip')
  assert.equal(isInsideHit({ x: 400, y: 514 }, BOUNDS, false, 86), true, 'first strip row')
  assert.equal(isInsideHit({ x: 400, y: 600 }, BOUNDS, false, 86), true, 'bottom edge')
  assert.equal(isInsideHit({ x: 400, y: 300 }, BOUNDS, false, 86), false, 'the collapsed body is a miss')
})

test('isInsideHit expanded: the whole window answers', () => {
  assert.equal(isInsideHit({ x: 400, y: 200 }, BOUNDS, true, 86), true, 'top edge')
  assert.equal(isInsideHit({ x: 400, y: 350 }, BOUNDS, true, 86), true, 'middle body')
  assert.equal(isInsideHit({ x: 400, y: 601 }, BOUNDS, true, 86), false, 'below the bottom edge')
})

test('clampDrag collapsed: the visible card strip is clamped inside the work area', () => {
  // window height 400, card 86 -> y range is [area.y - (h-cardH), area.y + area.height - h]
  // = [-264, 250]; x range is [area.x, area.x + area.width - min(winW, 100)] = [100, 800]
  const p = clampDrag(50, -80, 400, false, AREA)
  assert.equal(p.x, 100, 'x floors at area.x')
  assert.equal(p.y, -80, 'an in-range y passes through unchanged')
  const top = clampDrag(400, -2000, 400, false, AREA)
  assert.equal(top.y, -264, 'y floors at area.y - topPad so the strip bottom stays at area bottom')
  const bottom = clampDrag(400, 2000, 400, false, AREA)
  assert.equal(bottom.y, 250, 'y caps at area.y + area.height - h')
  const q = clampDrag(2000, 300, 400, false, AREA)
  assert.equal(q.x, 800, 'x caps at area right minus the min(winW,100)=100 visible margin')
})

test('clampDrag expanded: at least 50px of window stays visible at the bottom', () => {
  const p = clampDrag(300, 2000, 400, true, AREA)
  assert.equal(p.y, 600, 'yMax = area.y + area.height - min(h, 50) = 600')
  const q = clampDrag(300, 2000, 30, true, AREA)
  assert.equal(q.y, 620, 'a window shorter than 50 keeps min(h,50)=30 visible')
  // top clamping: expanded has no top pad, so y >= area.y
  const r = clampDrag(300, -10, 400, true, AREA)
  assert.equal(r.y, 50)
})

test('clampDrag collapsed keeps the top pad: the body may hang above the work area', () => {
  // topPad = h - cardH = 314; y floors at area.y - topPad = -264 so the STRIP stays visible
  const p = clampDrag(300, -2000, 400, false, AREA)
  assert.equal(p.y, -264)
})

test('workAreaUnion spans every display', () => {
  assert.deepEqual(workAreaUnion(), { x: 0, y: 0, width: 3840, height: 1040 },
    'the second display extends x by 1920 and its higher y does not shrink the union')
})

test('workAreaUnion falls back to the primary display when enumeration throws', () => {
  const prev = fakeScreen.getAllDisplays
  fakeScreen.getAllDisplays = () => { throw new Error('screen gone') }
  try {
    assert.deepEqual(workAreaUnion(), { x: 0, y: 0, width: 1920, height: 1040 })
  } finally {
    fakeScreen.getAllDisplays = prev
  }
})
