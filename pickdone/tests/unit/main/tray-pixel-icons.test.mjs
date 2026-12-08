/*
 * Unit tests for src/main/core/pixel-icons.js — the Electron-free BGRA pixel drawing for the
 * pomodoro tray progress ring / taskbar badge. Pins the canvas contract (BGRA byte order,
 * alpha channel, out-of-bounds writes are dropped), the progress-ring sweep geometry
 * (0 progress draws no colored arc, full progress covers the whole circle, rest uses the
 * brand orange), the minute digits rendered through the 3x5 pixel font, and the
 * count badge's round base + white digits.
 * Run: node --test tests/unit/main/tray-pixel-icons.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { drawTrayPixels, drawBadgePixels, BRAND_WORK, BRAND_REST } = require('../../../src/main/core/pixel-icons.js')

const TS = 32
const pxAt = (px, x, y) => {
  const i = (y * TS + x) * 4
  return [px[i], px[i + 1], px[i + 2], px[i + 3]] // B, G, R, A
}

test('exports the brand colors used by the ring and badge', () => {
  assert.deepEqual(BRAND_WORK, [15, 157, 143], 'brand teal for focus')
  assert.deepEqual(BRAND_REST, [254, 153, 51], 'brand orange for rest')
})

test('drawTrayPixels returns a 32x32 BGRA buffer; brand colors are stored as BGR with full alpha', () => {
  const px = drawTrayPixels(0.5, 25, BRAND_WORK)
  assert.ok(px instanceof Uint8Array)
  assert.equal(px.length, TS * TS * 4)
  // Brand teal RGB(15,157,143) is stored BGRA: B=143, G=157, R=15.
  // The 12 o'clock position (top of the ring) is on every sweep >= its midpoint, so the
  // colored arc always covers (16, 3)-ish; scan the top center column for the brand color.
  let found = false
  for (let y = 0; y < TS && !found; y++) {
    for (let x = 12; x < 20; x++) {
      const [b, g, r, a] = pxAt(px, x, y)
      if (b === 143 && g === 157 && r === 15 && a === 255) { found = true; break }
    }
  }
  assert.ok(found, 'the progress arc is drawn in BGRA brand color with full alpha')
})

test('zero progress draws the grey base ring only, no colored arc', () => {
  const zero = drawTrayPixels(0, 25, BRAND_WORK)
  const some = drawTrayPixels(0.5, 25, BRAND_WORK)
  let colored0 = 0
  let colored1 = 0
  for (let i = 0; i < zero.length; i += 4) {
    if (zero[i] === 143 && zero[i + 1] === 157 && zero[i + 2] === 15) colored0++
    if (some[i] === 143 && some[i + 1] === 157 && some[i + 2] === 15) colored1++
  }
  assert.equal(colored0, 0, 'frac=0 draws no arc')
  assert.ok(colored1 > 0, 'frac=0.5 draws an arc')
  assert.ok(colored1 < TS * TS / 4, 'the arc covers a ring band, not the whole icon')
})

test('full progress covers the entire ring band; frac above 1 is clamped', () => {
  const full = drawTrayPixels(1, 25, BRAND_WORK)
  const over = drawTrayPixels(7, 25, BRAND_WORK)
  assert.deepEqual(Array.from(full), Array.from(over), 'frac > 1 clamps to the full sweep')
  // Every angle of the base ring band must carry the brand color (base ring pixels are
  // at r-1..r+1; the sweep band is r-1.5..r+1.5, so each base pixel is overdrawn).
  let missing = 0
  const cx = TS / 2
  const cy = TS / 2
  const r = TS / 2 - 3
  for (let a = 0; a < 360; a += 3) {
    const rad = (a - 90) * Math.PI / 180
    const x = Math.round(cx + r * Math.cos(rad))
    const y = Math.round(cy + r * Math.sin(rad))
    const [b, g, rr] = pxAt(full, x, y)
    if (!(b === 143 && g === 157 && rr === 15)) missing++
  }
  assert.equal(missing, 0, 'no grey base pixel survives a full sweep')
})

test('rest mode draws the orange brand color', () => {
  const px = drawTrayPixels(1, 5, BRAND_REST)
  let orange = 0
  for (let i = 0; i < px.length; i += 4) {
    if (px[i] === 51 && px[i + 1] === 153 && px[i + 2] === 254) orange++
  }
  assert.ok(orange > 0, 'rest color RGB(254,153,51) appears BGRA')
})

test('the remaining minutes are rendered as white pixels at the icon center', () => {
  const px = drawTrayPixels(0.5, 25, BRAND_WORK)
  let white = 0
  for (let y = 10; y < 22; y++) {
    for (let x = 10; x < 22; x++) {
      const [b, g, r, a] = pxAt(px, x, y)
      if (r === 255 && g === 255 && b === 255 && a === 255) white++
    }
  }
  assert.ok(white > 20, 'two digits of white pixels sit at the center (with dark outline around)')
  let darkOutline = 0
  for (let y = 8; y < 24; y++) {
    for (let x = 8; x < 24; x++) {
      const [b, g, r] = pxAt(px, x, y)
      if (r === 40 && g === 40 && b === 40) darkOutline++
    }
  }
  assert.ok(darkOutline > 0, 'the dark halo around the digits exists (readable on dark taskbars)')
})

test('large minute values are clamped to two digits (99)', () => {
  const px99 = drawTrayPixels(0.5, 99, BRAND_WORK)
  const pxOver = drawTrayPixels(0.5, 480, BRAND_WORK)
  assert.deepEqual(Array.from(px99), Array.from(pxOver), 'minutes above 99 render identically to 99')
})

test('drawBadgePixels renders a 16x16 round base in the brand color with white digits', () => {
  const px = drawBadgePixels(3)
  assert.ok(px instanceof Uint8Array)
  assert.equal(px.length, 16 * 16 * 4)
  const at = (x, y) => {
    const i = (y * 16 + x) * 4
    return [px[i], px[i + 1], px[i + 2], px[i + 3]]
  }
  // Center of the disc is brand teal (under or around the white digits' halo the base
  // still shows), corners outside the r=7 circle stay transparent (alpha 0).
  const [bc, gc, rc, ac] = at(2, 8)
  assert.equal(rc, 15, 'badge base uses the brand teal (R channel)')
  assert.equal(gc, 157)
  assert.equal(bc, 143)
  assert.equal(ac, 255)
  const corner = at(0, 0)
  assert.equal(corner[3], 0, 'the corner outside the disc is transparent')
  let white = 0
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const [b, g, r, a] = at(x, y)
      if (r === 255 && g === 255 && b === 255 && a === 255) white++
    }
  }
  assert.ok(white > 0, 'the count digits are white')
})

test('badge count above 99 clamps to two digits', () => {
  const px99 = drawBadgePixels(99)
  const pxOver = drawBadgePixels(1234)
  assert.deepEqual(Array.from(px99), Array.from(pxOver))
})
