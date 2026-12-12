/*
 * Unit tests for renderer/js/utils/onboardingTours.js — the Driver.js-style onboarding tours:
 * the seen ledger in localStorage (run only once, re-viewable with force), the auto-skip of
 * steps whose element is missing, the inert shell guard that must release even when the
 * driver throws at start, the auto-tour kill switch (v0.1: AUTO_TOURS_ENABLED=false), and the
 * first-run journey's seed-task cleanup contract (an unadopted seed is soft-deleted at any
 * journey exit; an adopted or completed one is never touched). The full journey is walked by
 * adding the stage elements to a jsdom document, the way the real views render them.
 * Run: node --test tests/unit/utils/onboarding-tours.test.mjs
 */
import '../../support/shims.mjs'
import { test, beforeAll, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

const LS_KEY = 'onboardingToursSeen'
const SEED_LS = 'onboardingJourneySeedTaskId'
const tick = (ms = 25) => new Promise(r => setTimeout(r, ms))

let cleanupGlobals = () => {}
let mod = null

beforeAll(async () => {
  const { JSDOM } = require('jsdom')
  const g = globalThis
  const prev = { localStorage: g.localStorage, dayjs: g.window && g.window.dayjs, pinyinPro: g.window && g.window.pinyinPro, VueI18n: g.window && g.window.VueI18n }
  const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/' })
  const w = dom.window
  for (const [k, v] of Object.entries(prev)) { if (v != null) { try { w[k] = v } catch { /* read-only */ } } }
  const setGlobal = (k, v) => {
    try { g[k] = v } catch { Object.defineProperty(g, k, { value: v, configurable: true, writable: true }) }
  }
  for (const [k, v] of Object.entries({
    window: w, document: w.document, navigator: w.navigator,
    HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node,
    Event: w.Event, KeyboardEvent: w.KeyboardEvent, CustomEvent: w.CustomEvent
  })) setGlobal(k, v)
  cleanupGlobals = () => {
    for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'CustomEvent']) {
      try { delete g[k] } catch { /* keep */ }
    }
  }
  mod = await import('../../../renderer/js/utils/onboardingTours.js')
})

afterAll(() => { cleanupGlobals() })

function clearTourLs () {
  globalThis.localStorage.removeItem(LS_KEY)
  globalThis.localStorage.removeItem(SEED_LS)
}

/** A recording driver factory mounted as window.driver.js.driver (the driver.js@1.0.3 UMD shape). */
function installDriver (impl = {}) {
  const created = []
  const driver = cfg => {
    const drv = {
      cfg,
      driveCount: 0,
      destroyed: false,
      drive () { this.driveCount++; if (impl.drive) impl.drive(this) },
      destroy () { if (this.destroyed) return; this.destroyed = true; if (cfg.onDestroy) cfg.onDestroy() },
      moveNext () { if (impl.moveNext) impl.moveNext(this) },
      ...impl.extra
    }
    created.push(drv)
    return drv
  }
  globalThis.window.driver = { js: { driver } }
  return { created, driver, last: () => created[created.length - 1] }
}

function app (html) {
  globalThis.document.getElementById('app').innerHTML = html
}

test('runTour refuses unknown keys, already-seen tours, and a missing driver library', async () => {
  clearTourLs()
  delete globalThis.window.driver
  assert.equal(mod.runTour('no-such-tour'), false, 'unknown tour key')
  app('<div class="tomato-timer__play"></div><div class="day-rail"></div>')
  assert.equal(mod.runTour('today'), false, 'no driver factory mounted -> false')
  const d = installDriver()
  assert.equal(mod.runTour('today'), true, 'first run with the library present runs')
  assert.equal(d.created.length, 1)
  assert.equal(mod.runTour('today'), false, 'the seen ledger blocks the second run')
  assert.equal(mod.runTour('today', true), true, 'force (settings re-view) ignores the ledger')
  assert.equal(d.created.length, 2)
})

test('runTour configures the driver from the zh lexicon and marks the tour seen with a timestamp', async () => {
  clearTourLs()
  app('<div class="td-tom"></div>')
  const d = installDriver()
  assert.equal(mod.runTour('pips'), true)
  const cfg = d.created[0].cfg
  assert.equal(cfg.steps.length, 1)
  assert.equal(cfg.steps[0].element, '.td-tom')
  assert.ok(cfg.steps[0].popover.title && cfg.steps[0].popover.title !== 'statsH.Onboarding.pipsTitle', 'titles resolve through the i18n lexicon, not raw keys')
  assert.equal(cfg.allowClose, true)
  assert.ok(cfg.nextBtnText.length > 0 && cfg.prevBtnText.length > 0 && cfg.doneBtnText.length > 0)
  const seen = mod.tourSeenState()
  assert.ok(seen.pips > 0, 'the seen ledger holds a timestamp for the tour')
  assert.deepEqual(Object.keys(globalThis.localStorage.getItem(LS_KEY) ? JSON.parse(globalThis.localStorage.getItem(LS_KEY)) : {}), ['pips'])
})

test('steps whose element is missing are auto-skipped; an all-steps-missing tour is not marked seen', async () => {
  clearTourLs()
  app('<div class="tomato-timer__play"></div>') // .day-rail absent
  const d = installDriver()
  assert.equal(mod.runTour('today'), true)
  assert.deepEqual(d.created[0].cfg.steps.map(s => s.element), ['.tomato-timer__play'], 'the missing rail step was dropped')

  clearTourLs()
  app('<div></div>') // neither element exists
  assert.equal(mod.runTour('today'), false, 'no surviving steps -> no tour')
  assert.equal(mod.tourSeenState().today, undefined, 'the failed tour stays unseen so a later entry can retry')
})

test('the app shell goes inert during a tour and is released on finish AND on a driver start failure', async () => {
  clearTourLs()
  app('<div class="ep-attach-bar"></div>')
  const shell = globalThis.document.getElementById('app')
  const d = installDriver()
  const drv = mod.runTour('editpanel') && d.last()
  assert.equal(shell.getAttribute('inert'), '', 'the shell is inert while the spotlight is up')
  drv.destroy() // user finishes/closes -> onDestroy
  assert.equal(shell.hasAttribute('inert'), false, 'onDestroy releases the shell')

  // A synchronous factory throw must not leave the shell unclickable (w30 P2), and the tour stays unseen.
  clearTourLs()
  globalThis.window.driver = { js: { driver: () => { throw new Error('bad step config') } } }
  const errors = []
  const origError = console.error
  console.error = (...a) => { errors.push(a.join(' ')) }
  try {
    assert.equal(mod.runTour('editpanel', true), false)
    assert.equal(shell.hasAttribute('inert'), false, 'inert released on the failure path')
    assert.ok(errors.some(e => e.includes('driver failed to start')))
    assert.equal(mod.tourSeenState().editpanel, undefined, 'the failed start stays unseen (retry possible)')
  } finally {
    console.error = origError
    installDriver()
  }
})

test('maybeRunTour is a no-op while auto tours are disabled (v0.1 release decision)', async () => {
  clearTourLs()
  app('<div class="tomato-timer__play"></div><div class="day-rail"></div>')
  installDriver()
  mod.maybeRunTour('today', 10)
  await tick(60)
  assert.equal(mod.tourSeenState().today, undefined, 'no tour ran and no timers were armed')
})

test('resetToursSeen clears the ledger and mirrors the empty map into the settings store', async () => {
  clearTourLs()
  globalThis.localStorage.setItem(LS_KEY, JSON.stringify({ today: 1, pips: 2 }))
  const commits = []
  globalThis.window.appUI = { $store: { commit (m, p) { commits.push([m, p]) } } }
  mod.resetToursSeen()
  assert.deepEqual(mod.tourSeenState(), {})
  assert.deepEqual(commits, [['settings/updateSettings', { onboardingToursSeen: {} }]], 'the local clear replaces the synced blob wholesale')
  delete globalThis.window.appUI
})

test('cleanupJourneySeed recycles only the untouched seed task; adopted or completed seeds survive', async () => {
  clearTourLs()
  // No seed id in LS: nothing to do.
  assert.equal(mod.cleanupJourneySeed(), false)
  globalThis.localStorage.setItem(SEED_LS, '55')
  assert.equal(mod.cleanupJourneySeed(), false, 'no store mounted -> nothing recycled (id cleared)')
  const makeStore = rows => {
    const dispatched = []
    globalThis.window.appUI = { $store: {
      state: { todo: { todoList: rows } },
      dispatch: (m, p) => { dispatched.push([m, p]); return Promise.resolve() }
    } }
    return dispatched
  }
  // Reset: cleanup cleared the id above; re-arm and mount a store holding the seed row.
  const seedText = '拾事引导示例任务 placeholder'
  globalThis.window.appUI = { $store: { state: { todo: { todoList: [{ taskId: 55, taskContent: seedText, delete: false }] } }, dispatch: () => {} } }
  // Remember the seed the way runJourney does: the row matching the seed text gets its id banked.
  // (rememberSeed is module-private; we simulate its outcome by running cleanup's own lookup path.)
  globalThis.localStorage.setItem(SEED_LS, '55')
  const dispatched = makeStore([{ taskId: 55, taskContent: seedText, delete: false }])
  // The module's seed text comes from the live lexicon; adopt-guard uses the same string,
  // so a row with a DIFFERENT content is "adopted" and must survive.
  const rows = globalThis.window.appUI.$store.state.todo.todoList
  rows[0].taskContent = 'user renamed it'
  assert.equal(mod.cleanupJourneySeed(), false, 'a renamed (adopted) seed is never deleted')
  assert.equal(dispatched.length, 0)
  assert.equal(globalThis.localStorage.getItem(SEED_LS), null, 'the bank id is consumed either way')

  // A completed seed is left alone too.
  globalThis.localStorage.setItem(SEED_LS, '55')
  makeStore([{ taskId: 55, taskContent: seedText, complete: true, delete: false }])
  assert.equal(mod.cleanupJourneySeed(), false, 'a completed seed was adopted by finishing it')
  assert.equal(globalThis.localStorage.getItem(SEED_LS), null)

  // An untouched seed in the recycle bin is left alone.
  globalThis.localStorage.setItem(SEED_LS, '55')
  makeStore([{ taskId: 55, taskContent: seedText, delete: true }])
  assert.equal(mod.cleanupJourneySeed(), false)
})

test('the full journey walks every stage via the rendered elements and recycles the unadopted seed at the exit', { timeout: 60000 }, async () => {
  clearTourLs()
  app('<input class="qa-input" />')
  const d = installDriver()
  // Store stub: rememberSeed banks the seed row by matching the seed text after it is created.
  let seedText = null
  const dispatched = []
  globalThis.window.appUI = { $store: {
    state: { todo: { todoList: [] } },
    dispatch (m, p) { dispatched.push([m, p]); return Promise.resolve() }
  } }
  // Capture the seed text the journey types into the quick-add box.
  const inpListener = e => { seedText = e.target.value }
  globalThis.document.addEventListener('input', inpListener)
  try {
    assert.equal(mod.runJourney(false), true, 'the journey starts on the Today page')
    assert.ok(mod.tourSeenState().journey > 0, 'the journey marks itself seen at start')
    assert.equal(mod.runJourney(false), false, 'a second entry is refused by the seen ledger')

    const doc = globalThis.document
    const add = html => { doc.getElementById('app').insertAdjacentHTML('beforeend', html) }
    // Stage seed -> seed lands in the DOM (the real input chain renders it as a .td-item).
    await tick(400)
    assert.ok(seedText && seedText.length > 0, 'the journey typed the seed into the quick-add box')
    // The store now "holds" the seeded row (as the real store would after creation).
    globalThis.window.appUI.$store.state.todo.todoList.push({ taskId: 55, taskContent: seedText, delete: false })
    add('<div class="td-item">' + seedText + '</div>')
    await tick(500) // seed poll -> rememberSeed + stageCreate (singleStep + growth watch)
    assert.ok(d.created.some(c => c.cfg.steps[0] && c.cfg.steps[0].element === '.qa-input'), 'stage A instructs on the quick-add box')
    add('<div class="td-item">my own task</div>')
    await tick(500) // growth poll -> stagePick
    add('<span class="td-tom"></span>')
    await tick(500) // .td-tom poll -> stage B singleStep + active watch
    assert.ok(d.created.some(c => c.cfg.steps[0] && c.cfg.steps[0].element === '.td-tom'), 'stage B highlights the tomato pips')
    doc.querySelector('.td-tom').classList.add('active')
    await tick(500) // active poll -> stageDrag
    assert.ok(doc.querySelector('.tour-journey-banner'), 'the no-mask drag stage shows the persistent banner')
    add('<div class="day-rail"><div class="pd-task-item"></div></div>')
    await tick(500) // rail poll -> banner removed + stageFocus
    assert.equal(doc.querySelector('.tour-journey-banner'), null, 'the banner does not survive the stage transition')
    add('<div class="tomato-timer__play tomato-timer__play--work"></div>')
    await tick(500) // work poll -> stageDone (final popover, done label)
    const lastCfg = d.last().cfg
    assert.ok(lastCfg.doneBtnText === lastCfg.nextBtnText, 'the final stage shows the done label on both buttons')
    // Exit through the driver close button -> finishAll -> cleanupJourneySeed.
    lastCfg.onCloseClick()
    await tick(50)
    assert.ok(dispatched.some(([m, p]) => m === 'todo/deleteTodo' && String(p.taskId) === '55'), 'the unadopted seed is soft-deleted at the journey exit')
    assert.equal(globalThis.localStorage.getItem(SEED_LS), null, 'the cleanup ledger is consumed')
    assert.equal(doc.querySelectorAll('.tour-journey-banner').length, 0, 'teardown removes every banner')
  } finally {
    globalThis.document.removeEventListener('input', inpListener)
    delete globalThis.window.appUI
    clearTourLs()
  }
})

test('runJourney refuses to start without the driver library or the quick-add box', async () => {
  clearTourLs()
  delete globalThis.window.driver
  app('<div class="qa-input"></div>')
  assert.equal(mod.runJourney(true), false, 'no driver library')
  installDriver()
  app('<div class="td-item">rows but no quick-add</div>')
  assert.equal(mod.runJourney(true), false, 'not on the Today page (no .qa-input)')
  assert.equal(mod.tourSeenState().journey, undefined, 'refused entries stay unseen')
})
