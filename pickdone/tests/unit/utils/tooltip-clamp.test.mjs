/*
 * Unit tests for renderer/js/views/statistics/tooltipClamp.js — the viewport clamping for
 * hover tips (moved verbatim out of StatisticsView.vue). Uses a stub window size and fake
 * measured elements (offsetWidth/offsetHeight) to pin the flip/clamp behaviour: the timeline
 * tip defaults to the mouse's upper right, flips left near the right edge, flips below near
 * the top edge, and is clamped into the viewport at the bottom; the heatmap tip is centered
 * above the cell, clamped horizontally, and flips below near the top edge. A null return is
 * part of the contract: no position change -> no patch (the caller skips the re-render).
 * Run: node --test tests/unit/utils/tooltip-clamp.test.mjs
 */
import '../../support/shims.mjs'
import { test, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import { clampTipPos, clampHmTipPos } from '../../../renderer/js/views/statistics/tooltipClamp.js'

const prevSize = [globalThis.window.innerWidth, globalThis.window.innerHeight]
afterAll(() => {
  globalThis.window.innerWidth = prevSize[0]
  globalThis.window.innerHeight = prevSize[1]
})

function setSize (w, h) {
  globalThis.window.innerWidth = w
  globalThis.window.innerHeight = h
}

const el = { offsetWidth: 120, offsetHeight: 40 }

test('the timeline tip defaults to the upper right of the mouse', () => {
  setSize(800, 600)
  const patch = clampTipPos({ x: 300, y: 300, px: 0, py: 0 }, el, 'tlTip')
  assert.deepEqual(patch, { px: 312, py: 250 }, 'x+12, y-height-10')
})

test('near the right edge the timeline tip flips to the left of the mouse', () => {
  setSize(800, 600)
  // 500 + 12 + 120 + 8 = 640 <= 800: no flip. 700: 700+12+120+8=840 > 800 -> flip.
  const noFlip = clampTipPos({ x: 500, y: 300, px: 0, py: 0 }, el, 'tlTip')
  assert.deepEqual(noFlip, { px: 512, py: 250 })
  const flip = clampTipPos({ x: 700, y: 300, px: 512, py: 250 }, el, 'tlTip')
  assert.deepEqual(flip, { px: 568, py: 250 }, 'flipped: 700-120-12')
})

test('a flipped-left tip is clamped to the pad when the mouse is near the left edge too', () => {
  setSize(200, 600) // narrow viewport: t.x - w - 12 < pad -> px = pad
  const patch = clampTipPos({ x: 90, y: 300, px: 0, py: 0 }, el, 'tlTip')
  assert.deepEqual(patch, { px: 8, py: 250 }, 'px clamped to the 8px pad')
})

test('near the top edge the timeline tip flips below the mouse', () => {
  setSize(800, 600)
  // default py = 30 - 40 - 10 = -20 < pad -> flip below: min(t.y + 16, vh - h - pad)
  const patch = clampTipPos({ x: 300, y: 30, px: 0, py: 0 }, el, 'tlTip')
  assert.deepEqual(patch, { px: 312, py: 46 }, 't.y + 16 wins when it fits')
})

test('a default position that would overflow the bottom is clamped to the viewport', () => {
  setSize(800, 100)
  // default py = 110 - 40 - 10 = 60 (no top flip); 60 + 40 + 8 > 100 -> py = vh - h - pad = 52
  const patch = clampTipPos({ x: 300, y: 110, px: 0, py: 0 }, el, 'tlTip')
  assert.deepEqual(patch, { px: 312, py: 52 })
})

test('an unchanged timeline position returns null (no patch)', () => {
  setSize(800, 600)
  assert.equal(clampTipPos({ x: 300, y: 300, px: 312, py: 250 }, el, 'tlTip'), null)
})

test('the heatmap tip is centered above the cell and clamped horizontally', () => {
  setSize(800, 600)
  const centered = clampHmTipPos({ x: 300, y: 200, py: 0, below: false }, el)
  assert.deepEqual(centered, { px: 300, py: 200, below: false }, 'x stays when it is already centered')
  const clamped = clampHmTipPos({ x: 10, y: 200, px: 10, py: 200, below: false }, el)
  assert.deepEqual(clamped, { px: 68, py: 200, below: false }, 'w/2 + pad floor')
  const right = clampHmTipPos({ x: 795, y: 200, px: 795, py: 200, below: false }, el)
  assert.deepEqual(right, { px: 732, py: 200, below: false }, 'vw - w/2 - pad ceiling')
})

test('a heatmap cell close to the screen top flips below the cell', () => {
  setSize(800, 600)
  // y - h - 10 = 40 - 40 - 10 = -10 < 8 -> below: py = y + ch + 8
  const patch = clampHmTipPos({ x: 300, y: 40, ch: 24, px: 300, py: 40, below: false }, el)
  assert.deepEqual(patch, { px: 300, py: 72, below: true })
})

test('an unchanged heatmap position returns null (no patch)', () => {
  setSize(800, 600)
  assert.equal(clampHmTipPos({ x: 300, y: 300, px: 300, py: 300, below: false }, el), null)
})
