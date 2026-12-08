/**
 * UX source pins:
 *  - QuickAdd: the Esc handler carries the same IME guard the Enter handler has — Esc dismissing
 *    an IME candidate window never wipes the draft mid-composition.
 *  - RecycleBinView.restore: a per-row re-entrancy guard prevents a double-click from firing
 *    restoreFromRecycle twice.
 *  - DayDeck: the overdue list items are draggable="true" like the normal list — overdue tasks
 *    are exactly the ones users drag to today.
 * Run: node --test tests/unit/renderer/quickadd-esc-ime-recyclebin-restore-daydeck-drag.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

test('QuickAdd Esc carries the IME composition guard', () => {
  const src = read('renderer/js/components/QuickAdd.vue')
  // Vue passes the keydown event implicitly to the named handler ([w16 fix 2026-10-28] the
  // binding moved from keyup to keydown — after compositionend Chromium's keyup fires with
  // isComposing=false, so the flag is invisible there; shape still pinned by
  // tests/unit/renderer/uiux-1001-quickadd-esc.test.mjs); the guard lives in onCancel.
  assert.match(src, /@keydown\.esc="onCancel"/, 'Esc binding on the qa input (implicit event arg)')
  assert.match(src, /onCancel \(e\) \{[\s\S]*?if \(e && \(e\.isComposing \|\| e\.keyCode === 229\)\) return/,
    'onCancel early-returns on IME composition, same guard as the Enter handler')
})

test('RecycleBinView restore has a per-row re-entrancy guard', () => {
  const src = read('renderer/js/views/RecycleBinView.vue')
  const i = src.indexOf('async restore (t, patchToToday) {')
  assert.ok(i > -1)
  const body = src.slice(i, i + 2800) // W94: the today-anchor lines + the parallel lane's key-text comments pushed the finally past the old 2400 window — the guard contract itself is unchanged
  assert.match(body, /_restoringId === t\.taskId/, 're-entry for the same row is skipped')
  assert.match(body, /this\._restoringId = t\.taskId/, 'the busy marker is set before the dispatch')
  assert.match(body, /finally \{ this\._restoringId = null \}/,
    'the marker is always cleared (success or failure)')
})

test('DayDeck overdue items are draggable', () => {
  const src = read('renderer/js/components/DayDeck.vue')
  const i = src.indexOf('pd-day-deck__list--overdue')
  assert.ok(i > -1, 'the overdue list exists')
  const li = src.slice(i, src.indexOf('</ul>', i))
  // later hardening refined the literal draggable="true" into the bound :draggable="!t.complete"
  // (a completed overdue row is not draggable); the drag affordance + handler are unchanged.
  assert.match(li, /:draggable="!t\.complete"[^>]*@dragstart="onDragStart\(t, \$event\)"/,
    'the overdue <li> is draggable while incomplete, wired to the shared dragstart (parity with the normal list)')
})
