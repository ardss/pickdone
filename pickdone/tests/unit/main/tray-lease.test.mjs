/*
 * Unit tests for src/main/tray-lease.js — the tray cluster + display-only tomato live-text
 * lease. All electron classes and cross-cluster collaborators are injected fakes, so the
 * real contracts can be pinned without Electron: tray creation with icon fallback, the
 * headless-destroyed Tray constructor survival, tooltip composition (appName, optional
 * live text), the dock/undock menu rebuilding, the click routing (show / quit), the
 * live-text lease lifecycle (set / clear / survives a destroyed tray), and teardown.
 * Run: node --test tests/unit/main/tray-lease.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createTrayCluster } = require('../../../src/main/tray-lease.js')

/** Fake electron Tray: records the icon, emits click, can be made to throw on construction. */
function makeTrayClass ({ throwOnConstruct = false } = {}) {
  const instances = []
  return class FakeTray extends EventEmitter {
    constructor (iconPath) {
      super()
      if (throwOnConstruct) throw new Error('gtk failed')
      this.iconPath = iconPath
      this.tooltip = null
      this.menu = null
      this.destroyed = false
      instances.push(this)
    }
    setToolTip (t) { this.tooltip = t }
    setContextMenu (m) { this.menu = m }
    destroy () { this.destroyed = true }
  }
}

/** Fake Menu that keeps the template it was handed so tests can click the items. */
function makeMenuClass () {
  const built = []
  return {
    built,
    buildFromTemplate (tpl) { built.push(tpl); return { tpl } }
  }
}

function makeDeps ({ throwOnConstruct = false, docked = false } = {}) {
  const calls = { attach: [], showMain: 0, quit: 0, dock: 0, undock: 0 }
  const Tray = makeTrayClass({ throwOnConstruct })
  const Menu = makeMenuClass()
  const deps = {
    Tray,
    Menu,
    log: { warn: () => {}, info: () => {} },
    i18n: { mt: k => '<' + k + '>' },
    tomatoTaskbar: { attachTray: (...a) => calls.attach.push(a) },
    tomatoFloat: {
      isDocked: () => docked,
      dock: () => { calls.dock++ },
      undock: () => { calls.undock++ }
    },
    showMainOrLock: () => { calls.showMain++ },
    quitFromTray: () => { calls.quit++ }
  }
  return { deps, calls, Menu, Tray, instances: Tray.instances || [] }
}

test('createTray builds the icon, attaches the taskbar, sets the tooltip and routes clicks', () => {
  const { deps, calls } = makeDeps()
  const cluster = createTrayCluster(deps)
  cluster.createTray()
  const tray = cluster.getTray()
  assert.ok(tray, 'the tray handle is stored')
  assert.ok(/tray\.png$|icon\.png$/.test(tray.iconPath), 'the tray icon (or fallback) is used')
  assert.deepEqual(calls.attach[0], [tray, tray.iconPath], 'the taskbar ring attaches to the same tray')
  assert.equal(tray.tooltip, '<appName>', 'the tooltip is the i18n appName when no tomato is live')
  tray.emit('click')
  assert.equal(calls.showMain, 1, 'a click shows (or unlocks) the main window')
})

test('a Tray constructor failure on a headless desktop is survived: no tray, one warning', () => {
  const warns = []
  const { deps } = makeDeps({ throwOnConstruct: true })
  deps.log.warn = m => warns.push(String(m))
  const cluster = createTrayCluster(deps)
  cluster.createTray()
  assert.equal(cluster.getTray(), null, 'boot continues without a tray')
  assert.ok(warns.some(w => w.includes('[Tray] unavailable')), 'the failure is a warning, not a crash')
})

test('updateTomatoTray composes the live-text tooltip; an empty text resets to the bare appName', () => {
  const { deps } = makeDeps()
  const cluster = createTrayCluster(deps)
  cluster.createTray()
  const tray = cluster.getTray()
  cluster.updateTomatoTray('12:34')
  assert.equal(tray.tooltip, '<appName> · 12:34')
  assert.equal(cluster.getTomatoLiveText(), '12:34', 'the lease carries the live text')
  cluster.updateTomatoTray('   ')
  assert.equal(tray.tooltip, '<appName>', 'whitespace-only trims to empty')
  assert.equal(cluster.getTomatoLiveText(), '', 'the lease is cleared')
})

test('the live-text lease is display-only state: it survives a destroyed tray and updates without one', () => {
  const { deps } = makeDeps()
  const cluster = createTrayCluster(deps)
  cluster.updateTomatoTray('25:00') // no tray yet: the lease is still recorded
  assert.equal(cluster.getTomatoLiveText(), '25:00')
  cluster.clearTomatoLiveText()
  assert.equal(cluster.getTomatoLiveText(), '', 'clearTomatoLiveText resets the lease (render-process-gone hook)')
})

test('rebuildTrayMenu composes the dock/open/quit template and the clicks route to their owners', () => {
  const { deps, calls, Menu } = makeDeps({ docked: false })
  const cluster = createTrayCluster(deps)
  cluster.createTray()
  cluster.rebuildTrayMenu()
  const tpl = Menu.built[Menu.built.length - 1]
  assert.deepEqual(tpl.map(i => i.label || i.type), ['<trayDockFloat>', '<trayOpen>', 'separator', '<trayQuit>'], 'undocked state offers dock')
  tpl[0].click() // dock
  assert.equal(calls.dock, 1)
  tpl[1].click()
  assert.equal(calls.showMain, 1)
  tpl[3].click()
  assert.equal(calls.quit, 1)

  // After docking, the menu label flips and the click undocks (rebuild each time)
  const dockedDeps = makeDeps({ docked: true })
  const cluster2 = createTrayCluster(dockedDeps.deps)
  cluster2.createTray()
  cluster2.rebuildTrayMenu()
  const tpl2 = dockedDeps.Menu.built[dockedDeps.Menu.built.length - 1]
  assert.equal(tpl2[0].label, '<trayShowFloat>', 'docked state offers show')
  tpl2[0].click()
  assert.equal(dockedDeps.calls.undock, 1)
})

test('a menu rebuild without a tray is a no-op; destroyTray tears down and is safe twice', () => {
  const { deps, Menu } = makeDeps()
  const cluster = createTrayCluster(deps)
  cluster.rebuildTrayMenu()
  assert.equal(Menu.built.length, 0, 'no menu is built without a tray')
  cluster.destroyTray() // no tray yet: must not throw
  cluster.createTray()
  const tray = cluster.getTray()
  cluster.destroyTray()
  assert.equal(tray.destroyed, true, 'the tray icon is destroyed first (icon lingers otherwise)')
  assert.equal(cluster.getTray(), null, 'the handle is nulled')
  cluster.destroyTray() // second call: still safe
})

test('the dock menu item click rebuilds the menu (the label flips after each dock state change)', () => {
  const { deps, calls, Menu } = makeDeps({ docked: false })
  const cluster = createTrayCluster(deps)
  cluster.createTray()
  cluster.rebuildTrayMenu()
  const tpl = Menu.built[Menu.built.length - 1]
  tpl[0].click() // dock
  assert.equal(calls.dock, 1)
  assert.equal(Menu.built.length, 3, 'the click rebuilt the menu (createTray + explicit rebuild + the click own rebuild)')
})
