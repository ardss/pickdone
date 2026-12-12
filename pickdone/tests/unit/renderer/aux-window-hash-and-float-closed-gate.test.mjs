/**
 * Aux / float window rules:
 *  - TomatoFloatPage fallback-menu "today" uses the dayStart timestamp caliber
 *    (+dayjs().startOf('day')), never an 8-digit YYYYMMDD value
 *  - "user explicitly closed" persists (DB meta marker owned by main-process tomato-float): the
 *    main.js auto-show gate must not resurrect a closed float after restart; TomatoBar.toggleFloat
 *    is the writer
 *  - aux-window hash checks single-source through utils/auxWindow.js (isAuxWindow /
 *    isFloatWindow); renderer main.js keeps no hand-copied hash regex
 * Run: node --test tests/unit/renderer/aux-window-hash-and-float-closed-gate.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
const { dayjs } = await import('../../../renderer/js/utils/core.js')
const todayBounds = await import('../../../renderer/js/utils/todayBounds.js')
const auxWindow = await import('../../../renderer/js/utils/auxWindow.js')

/* ---------- [F4] day caliber ---------- */

test('fallback today uses the dayStart timestamp caliber, never an 8-digit YYYYMMDD', () => {
  const asDate = +dayjs().format('YYYYMMDD') // the old expression
  const asTs = +dayjs().startOf('day') // the fixed expression
  assert.notEqual(asTs, asDate, 'precondition: the two calibers are different quantities (~10^5 apart)')
  assert.equal(asTs, todayBounds.dayStart(Date.now()), "startOf('day') matches the repo-wide t.dayStart caliber")
  // computeds extracted to views/tomatoFloatComputed.js (size ratchet)
  const src = read('renderer/js/views/TomatoFloatPage.vue') + read('renderer/js/views/tomatoFloatComputed.js')
  assert.ok(src.includes("+window.dayjs().startOf('day') : 0"), 'tasks fallback resolves today as a midnight timestamp')
  assert.ok(!src.includes("+window.dayjs().format('YYYYMMDD')"), 'the never-matching 8-digit date caliber is gone from the float page')
})

/* ---------- [F12] closed-float persistence ---------- */

test('auto-show gate reads the DB meta marker owned by main-process tomato-float', () => {
  const mainSrc = read('renderer/js/main.js')
  // The chain lives in its own module now (main.js hit the 800-line gate); main.js only injects
  // isMainShell + store into it.
  const autoShow = read('renderer/js/utils/floatAutoShow.js')
  assert.ok(autoShow.includes("dbCall('getMeta', FLOAT_CLOSED_MARKER_KEY)"), 'auto-show reads the marker via todo-db:call getMeta')
  assert.ok(autoShow.includes("FLOAT_CLOSED_MARKER_KEY = 'tomatoFloatClosedByUser'"), 'the marker key is the main-process one')
  assert.ok(autoShow.includes("if (v === '1') return"), 'a user-closed float is not auto-resurrected 6s after start')
  assert.ok(autoShow.includes('enableTomatoFloating === false'), 'the settings switch remains an independent condition')
  // adversarial-review round 2: a contextBridge object (window.todoAPI) is READ-ONLY — assigning
  // showTomatoFloat on it throws in strict-mode ESM and the wrapper never installs. Guarded so the
  // broken approach cannot come back.
  assert.ok(!mainSrc.includes('window.todoAPI.showTomatoFloat ='), 'no read-only contextBridge property assignment (throws in strict ESM)')
  // marker ownership lives in the main process where every open/close path converges
  const floatSrc = read('src/main/tomato-float.js')
  const hideIdx = floatSrc.indexOf('hide () {')
  assert.ok(floatSrc.includes('setUserClosed(false)') && floatSrc.indexOf('setUserClosed(false)', floatSrc.indexOf('undock ()')) > -1,
    'show() AND undock() clear the marker (SettingsModal/TomatoPanel IPC + tray undock covered)')
  assert.ok(floatSrc.indexOf('setUserClosed(true)', hideIdx) > hideIdx && hideIdx > -1, 'hide() marks "user closed"')
  // renderer side writes nothing anymore (the localStorage pair was bypass-prone and is gone)
  const barSrc = read('renderer/js/components/TomatoBar.vue')
  assert.ok(!barSrc.includes('tomatoFloatClosedByUser'), 'TomatoBar no longer writes/clears the marker (single owner in main process)')
  // dead field cleanup: no consumer left anywhere
  assert.ok(!read('renderer/js/store/tomato.js').includes('isEnabledFloatingWindow'), 'store/tomato.js: dead default field removed')
})

test('behavior: the gate flips exactly on the persisted marker value', () => {
  // mirrors the main.js gate (dbCall promise → suppress on '1') so the semantics are pinned;
  // the marker's real write/clear lifecycle is behavior-tested against a real DB in
  // tests/integration/main/aux-window-lifecycle.test.mjs ([F12] marker lifecycle).
  const gate = (settingsOn, markerPromise, show) => {
    if (settingsOn === false) return
    Promise.resolve(markerPromise).then(v => {
      if (v === '1') return
      show()
    }).catch(() => { /* err on the visible side */ })
  }
  const calls = []
  gate(true, Promise.resolve(null), () => calls.push('shown'))
  gate(true, Promise.resolve('1'), () => calls.push('shown'))
  gate(false, Promise.resolve(null), () => calls.push('shown'))
  return Promise.all([new Promise(r => setTimeout(r, 0))]).then(() => {
    assert.deepEqual(calls, ['shown'], "only the unset-marker case shows; '1' and switch-off suppress")
  })
})

/* ---------- [F18] aux-window single source ---------- */

test('isFloatWindow matches only the float route; isAuxWindow covers both aux routes', () => {
  const withHash = (hash, fn) => {
    const g = globalThis
    const old = g.window
    g.window = { location: { hash } }
    try { return fn() } finally { if (old === undefined) delete g.window; else g.window = old }
  }
  assert.equal(withHash('#/__tomato-float', () => auxWindow.isFloatWindow()), true, 'float route detected')
  assert.equal(withHash('#/__quick-add', () => auxWindow.isFloatWindow()), false, 'quick-add is NOT the float')
  assert.equal(withHash('#/__quick-add', () => auxWindow.isAuxWindow()), true, 'quick-add is an aux window')
  assert.equal(withHash('#/', () => auxWindow.isFloatWindow()), false, 'main shell is not the float')
  assert.equal(withHash('#/', () => auxWindow.isAuxWindow()), false)
  assert.equal(auxWindow.isFloatWindow(), false, 'non-browser env: false')
})

test('renderer main.js has no hand-copied hash regex left', () => {
  const mainSrc = read('renderer/js/main.js')
  assert.ok(mainSrc.includes("from './utils/auxWindow.js'"), 'imports the helper')
  assert.ok(mainSrc.includes('isFloatWindow()') && mainSrc.includes('!isAuxWindow()'), 'both role checks go through the helper')
  assert.ok(!mainSrc.includes('.test(window.location.hash)'), 'no inline hash regex test remains in main.js')
})
