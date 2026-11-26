/* W86-F3 regression — AltGr in-app shortcuts. Windows delivers AltGr as control+alt, and the
 * before-input-event builder could only emit ctrl/alt/shift/meta, so a saved 'altgr+x' entry
 * NEVER matched its keystroke. The builder now emits the altgr token for control+alt, and
 * canonCombo collapses the saved 'ctrl+alt+x' spelling to the same canonical form.
 * Run: node --test tests/unit/main/shortcut-altgr-combo.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const Module = require_('module')
const ROOT = path.resolve(import.meta.dirname, '../../..')

/** Same dw4-style harness as d14-c11-shortcut-meta-combo: stub electron, capture the
 * before-input-event handler. */
function setupShortcuts (savedTable) {
  const sent = []
  const electronStub = {
    globalShortcut: { register: () => true, unregisterAll: () => {} },
    ipcMain: { on: () => {} },
  }
  const origLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub
    return origLoad.call(this, request, parent, isMain)
  }
  const resolved = require_.resolve(path.join(ROOT, 'src/main/shortcuts.js'))
  delete require_.cache[resolved]
  let mod
  try { mod = require_(resolved) } finally { Module._load = origLoad }
  let beforeInput = null
  const webContents = {
    isDestroyed: () => false,
    on (ev, h) { if (ev === 'before-input-event') beforeInput = h },
    removeListener () {},
    send: (ch, payload) => sent.push([ch, payload]),
  }
  const win = { isDestroyed: () => false, webContents }
  const api = mod.createShortcuts({
    getMainWindow: () => win,
    showMainOrLock: () => {},
    quickAdd: { toggle: () => {} },
    i18n: { mt: k => k },
    log: { warn: () => {} },
  })
  api.applyShortcuts(savedTable)
  return { mod, sent, fire: input => beforeInput({ preventDefault: () => {} }, input) }
}

test('a saved altgr+x entry fires from a control+alt keystroke (AltGr)', () => {
  const h = setupShortcuts({ sync: 'ctrl+s', deleteEvent: 'altgr+d', addEvent: 'ctrl+n', toggleMainWindow: '', quickAddGlobal: '' })
  // red before the fix: the builder emitted 'ctrl+alt+d', canonCombo never produced 'altgr+d'
  h.fire({ type: 'keyDown', control: true, alt: true, key: 'd', code: 'KeyD' })
  assert.deepEqual(h.sent, [['shortcut-action', 'deleteEvent']], 'AltGr keystroke matches the saved altgr+ combo')
})

test('a saved ctrl+alt+x spelling still matches (canonCombo collapses to altgr)', () => {
  const h = setupShortcuts({ sync: 'ctrl+s', deleteEvent: 'ctrl+alt+d', addEvent: 'ctrl+n', toggleMainWindow: '', quickAddGlobal: '' })
  h.fire({ type: 'keyDown', control: true, alt: true, key: 'd', code: 'KeyD' })
  assert.deepEqual(h.sent, [['shortcut-action', 'deleteEvent']], 'saved ctrl+alt spelling canonicalizes to the same combo')
})

test('plain ctrl and plain alt combos are untouched (no collapse regression)', () => {
  const { canonCombo } = setupShortcuts({ sync: 'ctrl+s', deleteEvent: '', addEvent: '', toggleMainWindow: '', quickAddGlobal: '' }).mod
  assert.notEqual(canonCombo('ctrl+d'), canonCombo('altgr+d'), 'ctrl alone is not altgr')
  assert.notEqual(canonCombo('alt+d'), canonCombo('altgr+d'), 'alt alone is not altgr')
  assert.equal(canonCombo('control+alt+d'), canonCombo('altgr+d'), 'control synonym collapses identically')
})

test('plain ctrl/alt keystrokes do not fire an altgr binding', () => {
  const h = setupShortcuts({ sync: 'ctrl+s', deleteEvent: 'altgr+d', addEvent: 'ctrl+n', toggleMainWindow: '', quickAddGlobal: '' })
  h.fire({ type: 'keyDown', control: true, key: 'd', code: 'KeyD' })
  h.fire({ type: 'keyDown', alt: true, key: 'd', code: 'KeyD' })
  assert.deepEqual(h.sent, [], 'ctrl-only or alt-only must not trigger the altgr binding')
})
