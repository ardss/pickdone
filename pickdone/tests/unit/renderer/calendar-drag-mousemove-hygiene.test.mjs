/**
 * [W86 F1] calendarOptions eventDragStart must not leak / stack document mousemove listeners.
 *
 * A drag aborted by a background re-render never fires eventDragStop, so its mousemove listener
 * (edge auto-flip driver) stays on document; the next eventDragStart used to install another one
 * on top (edge-flip timers multiply, listeners accumulate per aborted drag). eventDragStart now
 * removes any stale handler before installing the new one. CalendarView's beforeUnmount already
 * removes the residual listener at destroy time (unchanged there).
 * Run: node --test tests/unit/renderer/calendar-drag-mousemove-hygiene.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

globalThis.localStorage = globalThis.localStorage || {
  _m: {},
  getItem (k) { return this._m[k] ?? null },
  setItem (k, v) { this._m[k] = String(v) },
  removeItem (k) { delete this._m[k] },
  clear () { this._m = {} },
  key (i) { return Object.keys(this._m)[i] ?? null },
  get length () { return Object.keys(this._m).length }
}
globalThis.window.localStorage = globalThis.localStorage
globalThis.localStorage.setItem('appLocale', 'zh-CN')

const { buildCalendarOptions } = await import('../../../renderer/js/views/calendarOptions.js')

/** document double that records listener add/remove per function identity */
function trackDocument () {
  const added = new Map() // fn -> count
  const doc = {
    addEventListener (t, fn) { if (t === 'mousemove') added.set(fn, (added.get(fn) || 0) + 1) },
    removeEventListener (t, fn) { if (t === 'mousemove') added.set(fn, (added.get(fn) || 0) - 1) },
    liveCount () { let n = 0; for (const c of added.values()) n += Math.max(0, c); return n }
  }
  return doc
}

const mkSelf = () => ({ _dragInfo: null, _autoNav: 0, _edgeDir: 0, _edgeTimer: null })

function dragStart (self, doc, id) {
  const opts = buildCalendarOptions(self, 0)
  opts.eventDragStart({ event: { id, start: new Date(2026, 10, 2, 9, 30).getTime() } })
}

test('an aborted drag (no eventDragStop) followed by a new drag keeps exactly one mousemove listener', () => {
  const doc = trackDocument()
  const orig = globalThis.document
  globalThis.document = doc
  try {
    const self = mkSelf()
    dragStart(self, doc, 't1') // first drag
    assert.equal(doc.liveCount(), 1)
    // background re-render aborts it: eventDragStop never fires; user starts another drag
    dragStart(self, doc, 't1')
    assert.equal(doc.liveCount(), 1, 'stale handler removed before installing the new one')
    dragStart(self, doc, 't2') // third start still exactly one
    assert.equal(doc.liveCount(), 1)
    // the eventual eventDragStop removes the last handler
    buildCalendarOptions(self, 0).eventDragStop()
    assert.equal(doc.liveCount(), 0, 'eventDragStop removes the current handler')
  } finally {
    globalThis.document = orig
  }
})

test('a clean drag/stop cycle behaves as before (one add, one remove)', () => {
  const doc = trackDocument()
  const orig = globalThis.document
  globalThis.document = doc
  try {
    const self = mkSelf()
    const opts = buildCalendarOptions(self, 0)
    opts.eventDragStart({ event: { id: 't1', start: new Date(2026, 10, 2, 9, 30).getTime() } })
    assert.equal(doc.liveCount(), 1)
    opts.eventDragStop()
    assert.equal(doc.liveCount(), 0)
    // a second full cycle re-adds cleanly (no double-remove of the new handler at next start)
    opts.eventDragStart({ event: { id: 't1', start: new Date(2026, 10, 2, 9, 30).getTime() } })
    assert.equal(doc.liveCount(), 1)
  } finally {
    globalThis.document = orig
  }
})
