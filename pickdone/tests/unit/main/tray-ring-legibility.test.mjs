/**
 * Tray countdown ring legibility (owner report 2026-12-06: "the progress in the tray icon does
 * not follow the countdown properly").
 *
 * Two defects pinned here, both reproduced by drawing the frames of a focus:
 *  1. The minute digits were white strokes of 2 px with a 1 px halo stamped around every stroke
 *     pixel — half the stroke width — so on a light taskbar they read as outlined blobs.
 *     The outline is now the glyph mask dilated outwards: as thick as a stroke, and never
 *     written over a stroke.
 *  2. The ring redrew only when the remaining MINUTE changed: 26 frames for a 25-minute focus,
 *     the arc jumping a segment at a time. It now advances in 120th turns.
 *
 * Run: node --test tests/unit/main/tray-ring-legibility.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import Module from 'node:module'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const require_ = createRequire(import.meta.url)
const { drawTrayPixels, BRAND_WORK } = require_(path.join(ROOT, 'src/main/core/pixel-icons.js'))

const TS = 32
const px = (img, x, y) => Array.from(img.subarray((y * TS + x) * 4, (y * TS + x) * 4 + 3))
const is = (c, rgb) => c.every((v, i) => Math.abs(v - rgb[i]) <= 1)
const WHITE = [255, 255, 255]
const INK = [40, 40, 40]

test('tray digits: every stroke keeps its white core and is wrapped by an outline as thick as a stroke', () => {
  const img = drawTrayPixels(0.4, 12, BRAND_WORK)
  const whites = []
  for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) if (is(px(img, x, y), WHITE)) whites.push([x, y])
  // '1' = 8 font dots, '2' = 11 font dots, 4 pixels per dot at scale 2
  assert.equal(whites.length, 76, 'the strokes are exactly the glyph dots — nothing overwrote a stroke')
  // The top row of each stroke has the full outline above it, and the outline never covers a stroke
  for (const [x, y] of whites) {
    if (whites.some(([wx, wy]) => wx === x && wy === y - 1)) continue
    assert.ok(is(px(img, x, y - 1), INK) && is(px(img, x, y - 2), INK), `stroke pixel ${x},${y} has a 2 px outline above it`)
  }
})

test('tray ring: two pushes inside one minute draw two different frames; the idle push restores the base icon', () => {
  const orig = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return { nativeImage: { createFromBuffer: (buf, o) => ({ buf, o }) } }
    if (request === 'electron-log') return { info () {}, warn () {}, error () {} }
    return orig.call(this, request, parent, isMain)
  }
  let tb
  try { tb = require_(path.join(ROOT, 'src/main/tomato-taskbar.js')) } finally { Module._load = orig }
  const images = []
  const win = { isDestroyed: () => false, setProgressBar () {}, setTitle () {}, setOverlayIcon () {}, setThumbarButtons () {}, getTitle: () => 'PickDone' }
  tb.init(win)
  tb.attachTray({ isDestroyed: () => false, setImage: img => images.push(img) }, 'base.ico')
  const push = remainSec => tb.update({ status: 'startTomatoTime', totalSec: 1500, remainSec, todayDone: 0 })
  push(1500); push(1485); push(1470)
  assert.equal(images.length, 3, 'the ring advances inside one minute (was: one frame per minute)')
  assert.ok(images[0].buf && images[1].buf, 'a running phase draws a ring')
  push(0)
  tb.update({ status: 'default', totalSec: 1500, remainSec: 1500, todayDone: 0 })
  assert.equal(images.at(-1), 'base.ico', 'the idle push puts the original icon back')
})
