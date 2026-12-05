/* Onboarding tours (Driver.js spotlight-style micro-guidance)
   Principle = contextual teaching: appears only the moment the need arises, each shown only once (ledgered in localStorage), re-viewable from the settings page.
   No full nanny tour — day one doesn't need the ledger taught; when users hit it on day three, someone will teach it (product positioning) */
import { tt } from './core.js'

const LS_KEY = 'onboardingToursSeen'
/* v0.1 release decision: auto micro-tours fully off (manual re-view entry kept). Restore = flip back to true */
const AUTO_TOURS_ENABLED = false
const T = (k) => `statsH.Onboarding.${k}`

function seenMap () {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}') } catch (e) { return {} }
}
/* Y6 (sync-coverage-2): the ledger also rides the synced settings blob field `onboardingToursSeen`
 * (merged per-key max on inbound apply, see store/settings.js updateExternal). LS stays the
 * synchronous cache; the blob mirror is debounced (runTour writes right after startup bursts). */
let blobTimer = null
function syncBlob () {
  clearTimeout(blobTimer)
  blobTimer = setTimeout(() => {
    try {
      const st = window.appUI && window.appUI.$store
      if (st) st.commit('settings/updateSettings', { onboardingToursSeen: { ...seenMap() } })
    } catch (e) { /* store not mounted / stub host */ }
  }, 400)
}
function markSeen (key) {
  const m = seenMap()
  m[key] = Date.now()
  try { localStorage.setItem(LS_KEY, JSON.stringify(m)) } catch (e) { /* ignore */ }
  syncBlob()
}
export function resetToursSeen () {
  try { localStorage.removeItem(LS_KEY) } catch (e) { /* ignore */ }
  try {
    const st = window.appUI && window.appUI.$store
    if (st) st.commit('settings/updateSettings', { onboardingToursSeen: {} }) // local clear replaces wholesale (merge-max only guards INBOUND patches)
  } catch (e) { /* store not mounted */ }
}

function driverFactory () {
  // IIFE mounts as window.driver = { js: { driver, ... } } (nested namespace)
  const ns = (window.driver && window.driver.js) || window['driver.js']
  if (!ns || !ns.driver) return null
  return ns.driver
}

/* Step definitions for each tour: steps whose element is missing are auto-skipped (doesn't blow up under differing view states) */
const TOURS = {
  /* Today page: two steps of the core loop — start focus + see your day */
  today: () => ({
    steps: [
      { element: '.tomato-timer__play', popover: { title: tt(T('focusTitle')), description: tt(T('focusDesc')), side: 'top', align: 'center' } },
      { element: '.day-rail', popover: { title: tt(T('railTitle')), description: tt(T('railDesc')), side: 'left', align: 'start' } }
    ]
  }),
  /* Task-row tomato pips: first lesson of the ledger concept after the first tomato is recorded */
  pips: () => ({
    steps: [
      /* 2026-09-03 一体胶囊重构: td-tomcount 已被 .td-tom 取代(TodoItem.vue)——旧选择器是死链,
         runTour 对空 steps 静默 return false,pips tour(含设置页重看)因此从未弹出过 */
      { element: '.td-tom', popover: { title: tt(T('pipsTitle')), description: tt(T('pipsDesc')), side: 'top', align: 'center' } }
    ]
  }),
  /* Edit panel: the description area's image/attachment toolbar (tour of Plan B's unified entry) */
  editpanel: () => ({
    steps: [
      { element: '.ep-attach-bar', popover: { title: tt(T('attachTitle')), description: tt(T('attachDesc')), side: 'left', align: 'start' } }
    ]
  }),
}
/* Run a given tour; force=true ignores the "seen" ledger (settings-page re-view). Steps with missing elements are removed automatically */
export function runTour (key, force = false) {
  if (!TOURS[key]) return false
  if (!force && seenMap()[key]) return false
  const factory = driverFactory()
  if (!factory) return false
  const def = TOURS[key]()
  // Missing element = auto-skip under differing view states; steps without an element = centered notice, always kept (the journey completion page depends on it)
  const steps = (def.steps || []).filter(st => !st.element || document.querySelector(st.element))
  if (!steps.length) return false
  // driver.js@1.0.3: steps go through config, setSteps no longer exists
  // The spotlight blocks sight but not Tab: during a tour the main app shell goes inert (Tab/clicks can't get in); popups mounted on body are unaffected; restored on finish/close
  const appRoot = document.getElementById('app')
  if (appRoot) appRoot.setAttribute('inert', '')
  const releaseInert = () => { if (appRoot) appRoot.removeAttribute('inert') }
  // [w30 P2] the synchronous section (driver construction + drive) can throw (bad step config,
  // driver.js internal error) — without this guard the freshly-set inert attribute is never
  // released and the WHOLE app shell stays unclickable until reload. On failure: release inert,
  // log, leave the tour unseen so a later entry can retry. The normal path still releases via
  // onDestroy (async, fires when the user finishes/closes the tour).
  let drv = null
  try {
    drv = factory({
      animate: true,
      allowClose: true,
      overlayOpacity: 0.6,
      showProgress: false,
      nextBtnText: tt(T('next')),
      prevBtnText: tt(T('prev')),
      doneBtnText: tt(T('done')),
      steps,
      onDestroy: () => releaseInert()
    })
    drv.drive()
  } catch (e) {
    releaseInert()
    console.error('[tours] driver failed to start, inert released:', e)
    return false
  }
  markSeen(key)
  return true
}

/* Trigger rule: pop only if unseen. Called by the view itself after mount; the delay belongs to the caller.
   On first launch there may be higher-priority popups (welcome wizard/yesterday's leftovers etc.) — the tour must wait until they've all exited before appearing,
   otherwise the spotlight mask blocks the wizard buttons, forming a three-layer popup storm (hit in dual-Persona testing) */
const BLOCKING_SELECTORS = '.ob-mask, .el-overlay-message-box, .modal-container, .driver-overlay'
/* Retry cap: infinitely re-queuing itself while the user keeps a modal open is pointless; give up after ~90 seconds (tried again next time the view is entered) */
const MAX_RETRIES = 30

export function maybeRunTour (key, delayMs = 1200, retries = 0) {
  if (!AUTO_TOURS_ENABLED) return
  if (seenMap()[key]) return
  setTimeout(() => {
    // Double-check: may have been manually seen from the settings page while waiting
    if (seenMap()[key]) return
    if (document.querySelector(BLOCKING_SELECTORS)) {
      if (retries < MAX_RETRIES) maybeRunTour(key, 3000, retries + 1)
      return
    }
    runTour(key, true)
  }, delayMs)
}

export function tourSeenState () { return seenMap() }


/* ============ First-run full journey (hands-on version) ============
   Not "read the instructions" but let the user actually do it once: preset sample task → create their own → click tomato to select → drag onto the timeline → start focus.
   Each completed action auto-advances to the next step; skip and next are always available, never trapping the user.
   No mask during the drag stage (the driver spotlight only lets through the highlighted element; dragging needs both ends interactive) — replaced by a persistent banner. */
const J_SEED_TEXT = () => tt(T('jSeedTask'))
/* ============ 引导示例任务的清理账本 ============
 * 种子经真实输入链落库(拿不到同步返回值),落库后按内容回查 taskId 记入 localStorage;
 * 旅程任何出口(finishAll 覆盖 ✕/跳过/超时安全出口/完成页)回收:任务仍是种子原文且未完成
 * 才静默软删——用户改过内容或已勾选的,视为已"收养",绝不动。 */
const J_SEED_LS = 'onboardingJourneySeedTaskId'
function rememberSeed () {
  try {
    const st = window.appUI && window.appUI.$store
    if (!st) return
    const row = st.state.todo.todoList.find(t => t.taskContent === J_SEED_TEXT() && !t.delete)
    if (row) localStorage.setItem(J_SEED_LS, String(row.taskId))
  } catch (e) { /* store not mounted / stub host */ }
}
/* Exported for the regression suite; production calls it only from finishAll. */
export function cleanupJourneySeed () {
  let id = null
  try { id = localStorage.getItem(J_SEED_LS) } catch (e) { return false }
  try { localStorage.removeItem(J_SEED_LS) } catch (e) { /* ignore */ }
  if (!id) return false
  try {
    const st = window.appUI && window.appUI.$store
    if (!st) return false
    const row = st.state.todo.todoList.find(t => String(t.taskId) === String(id))
    // 守卫三连:仍是种子原文、未完成、不在回收站,三者都成立才回收
    if (!row || row.complete || row.delete || row.taskContent !== J_SEED_TEXT()) return false
    Promise.resolve(st.dispatch('todo/deleteTodo', row)).catch(() => {}) // 静默:旅程收场不追加撤销 toast
    return true
  } catch (e) { return false }
}
/** Poll until test() passes. With maxMs > 0 the poll self-terminates once the budget is spent
 *  and calls onTimeout (safe exit) instead of ticking forever when the awaited element never renders. */
const poll = (test, cb, interval = 400, maxMs = 0, onTimeout = null) => {
  const started = Date.now()
  const iv = setInterval(() => {
    let ok = false; try { ok = test() } catch (e) { /* empty */ }
    if (ok) { clearInterval(iv); cb(); return }
    if (maxMs > 0 && Date.now() - started >= maxMs) { clearInterval(iv); if (onTimeout) onTimeout() }
  }, interval)
  return iv
}
function journeyBanner (text, skipLabel, onSkip) {
  const el = document.createElement('div')
  el.className = 'tour-journey-banner'
  el.innerHTML = '<span>' + text + '</span><button type="button" class="tour-journey-skip">' + skipLabel + '</button>'
  document.body.appendChild(el)
  return el
}
// Remove EVERY journey banner: a stale banner from a re-fired stage must never survive a
// stage transition or teardown (querySelector alone left duplicates behind).
function removeJourneyBanners () {
  document.querySelectorAll('.tour-journey-banner').forEach(el => { try { el.remove() } catch (e) { /* empty */ } })
}
export function runJourney (force = false) {
  if (!force && seenMap().journey) return false
  const factory = driverFactory()
  if (!factory) return false
  const inp = document.querySelector('.qa-input')
  if (!inp) return false // The journey can only run on the Today page (where the quick-add box exists)
  markSeen('journey')
  let drv = null
  let watch = null
  const clearWatch = () => { if (watch) { clearInterval(watch); watch = null } }
  // Preset sample task (default schedule): created via the real input chain so the drag/tomato steps in focus have a real target; auto-retried once if it doesn't land
  // Dedup guard: if a task with the seed text already exists (an earlier seed landed late, or the
  // user already created one), seedOnce is a no-op — the old blind 2.4s retry used to create a
  // duplicate sample task when the first seed rendered between the poll check and the timer.
  const seedTaskExists = () => [...document.querySelectorAll('.td-item')].some(el => (el.textContent || '').includes(J_SEED_TEXT()))
  const seedOnce = () => {
    if (seedTaskExists()) return
    inp.value = J_SEED_TEXT()
    inp.dispatchEvent(new Event('input', { bubbles: true }))
    // QuickAdd listens for keyup.enter (with isComposing/229 guards); sending keydown would never create
    inp.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
  }
  // Every journey watch is capped: a stage element that never renders (view switched, store error)
  // must end the journey through the safe exit (finishAll tears the driver/banner down) instead of
  // polling forever. finishAll is declared below; the closures only run after runJourney returns.
  const JOURNEY_POLL_CAP_MS = 30000
  const pollCapped = (test, cb) => poll(test, cb, 300, JOURNEY_POLL_CAP_MS, () => finishAll())
  // Every journey watch rides the capped wrapper whose timeout exits through finishAll.
  // pollCappedTour (J-audit P3 fix, 2026-10-22) additionally refuses the timeout exit while a
  // driver popover is on screen: an open popover means the user is mid-tour, not stuck — the old
  // unconditional 30s exit tore the journey down (and silently soft-deleted the seed) while the
  // instruction card was still up. It re-arms the same watch instead; with no popover open the
  // safe exit applies as before.
  const pollCappedTour = (test, cb, rearm) => poll(test, cb, 300, JOURNEY_POLL_CAP_MS, () => {
    if (document.querySelector('.driver-popover')) rearm()
    else finishAll()
  })
  let ending = false // × close = exit the whole journey (no relaying to the next stage); next-step/auto-advance is the only way forward
  let advancing = false // guards driver.js onDestroy firing synchronously during a poll-driven stage switch: without it, destroy() → onDestroy → onDone re-enters the next stage, double-advancing and leaking a duplicate driver
  const singleStep = (step, onDone, { doneLabel = false } = {}) => {
    clearWatch()
    if (drv) { const d = drv; drv = null; advancing = true; try { d.destroy() } catch (e) { /* empty */ } advancing = false }
    // Mid-journey stages always show "Next" as the advance button: showing "Done" once made users think the journey had ended
    drv = factory({
      steps: [step],
      allowClose: true,
      overlayOpacity: 0.4,
      nextBtnText: doneLabel ? tt(T('done')) : tt(T('next')),
      doneBtnText: doneLabel ? tt(T('done')) : tt(T('next')),
      // [J-audit P4] runTour passes prevBtnText; singleStep forgot it, so the (disabled) first-step
      // back button rendered driver.js's English default "← Previous" in the zh UI.
      prevBtnText: tt(T('prev')),
      onDestroy: () => {
        clearWatch()
        if (!ending && !advancing && onDone) onDone()
      },
      onNextClick: () => { drv.moveNext() },
      onCloseClick: () => finishAll()
    })
    drv.drive()
    return drv
  }
  const finishAll = () => {
    ending = true
    clearWatch()
    if (drv) { try { drv.destroy() } catch (e) { /* empty */ } drv = null }
    removeJourneyBanners()
    // ✕/跳过/超时安全出口/完成页全部汇聚于此:回收用户没收养的示例任务
    cleanupJourneySeed()
  }
  // Stage E: completion page (re-view entry)
  const stageDone = () => {
    singleStep({ popover: { title: tt(T('jDoneTitle')), description: tt(T('jDoneDesc')) } }, finishAll, { doneLabel: true })
  }
  // Stage D: start focus (click play; auto-advances once --work appears)
  const stageFocus = () => {
    const d = singleStep({ element: '.tomato-timer__play', popover: { title: tt(T('jFocusTitle')), description: tt(T('jFocusDesc')), side: 'top', align: 'center' } }, stageDone)
    watch = pollCapped(() => !!document.querySelector('.tomato-timer__play--work'), () => { clearWatch(); stageDone() })
    void d
  }
  // Stage C: drag to schedule (no-mask banner; auto-advances when the task lands on the rail; "skip this step" also works)
  const stageDrag = () => {
    // Same reentry guard as singleStep/stagePick: this stage is reached both via the
    // singleStep advancing relay (driver already destroyed by onDestroy) and directly from
    // the stagePick active-listener (stagePick's popover driver still alive). Destroy any
    // surviving driver here — without it the stale popover+overlay stay on screen during the
    // no-mask drag stage, intercept pointers, and a stale "Next" click re-fires stageDrag
    // (duplicate banner + a second poll race).
    if (drv) { const d = drv; drv = null; advancing = true; try { d.destroy() } catch (e) { /* empty */ } advancing = false }
    const b = journeyBanner(tt(T('jDragBanner')), tt(T('jSkipStep')), () => { removeJourneyBanners(); stageFocus() })
    watch = pollCapped(() => !!document.querySelector('.day-rail .pd-task-item'), () => { removeJourneyBanners(); stageFocus() })
  }
  // Stage B: select the sample task (wait for the row-end tomato to render first, then attach the active listener)
  const stagePick = () => {
    clearWatch()
    watch = pollCapped(() => !!document.querySelector('.td-tom'), () => {
      clearWatch()
      // Same reentry guard as singleStep: destroying here must not relay onDestroy → onDone
      if (drv) { const d = drv; drv = null; advancing = true; try { d.destroy() } catch (e) { /* empty */ } advancing = false }
      singleStep({ element: '.td-tom', popover: { title: tt(T('jPickTitle')), description: tt(T('jPickDesc')), side: 'top', align: 'center' } }, stageDrag)
      watch = pollCapped(() => !!document.querySelector('.td-tom.active'), () => { clearWatch(); stageDrag() })
    })
  }
  // Stage A: create your own task. [J-audit P3 fix, 2026-10-22] The instruction popover must
  // ALWAYS arm: stageCreate is reached only after the seed has rendered (or the user's own rows
  // are on screen), so the old `if (document.querySelector('.td-item')) { armGrowth(); return }`
  // shortcut matched the SEED itself and the jCreate popover never fired — the user saw a silent
  // sample task appear with zero guidance and, after the 30s cap, silently vanish (finishAll
  // soft-deletes the unadopted seed). The growth baseline counts rows MINUS the seed row, so
  // creating your own task still auto-advances exactly as before.
  const stageCreate = () => {
    const seedText = J_SEED_TEXT()
    const userItemCount = () => [...document.querySelectorAll('.td-item')].filter(el => !(el.textContent || '').includes(seedText)).length
    // singleStep FIRST, growth watch SECOND: singleStep's clearWatch() would kill a watch armed
    // before it (J-audit round 2 ordering fix — auto-advance-on-create must survive the popover).
    singleStep({ element: '.qa-input', popover: { title: tt(T('jCreateTitle')), description: tt(T('jCreateDesc')), side: 'bottom', align: 'start' } }, stagePick)
    const armGrowth = () => {
      const baseCount = userItemCount()
      watch = pollCappedTour(() => userItemCount() > baseCount, () => { clearWatch(); stagePick() }, armGrowth)
    }
    armGrowth()
  }
  // Seed presetting (fresh install only). [J-audit round 2, 2026-10-22] This block MUST stay
  // BELOW every stage closure: it early-returns, and before today it sat above `let ending` /
  // `const singleStep` / `const stageCreate` — its async relay then called stageCreate() with
  // those consts still in TDZ, throwing a ReferenceError INSIDE the poll interval (swallowed,
  // unlogged): the journey died silently on every version — no popover, no advance, no cleanup.
  if (!document.querySelector('.td-item')) {
    seedOnce()
    watch = pollCapped(() => !!document.querySelector('.td-item'), () => {
      clearWatch()
      rememberSeed() // 种子已渲染:按内容回查 taskId 记入清理账本(finishAll 据此回收)
      stageCreate()
    })
    // Sample task not landed within 2.4s = creation failed (input chain busy/view abnormal); retry once
    setTimeout(() => {
      if (!document.querySelector('.td-item') && !document.querySelector('.tour-journey-banner')) seedOnce()
    }, 2400)
    return true // stageCreate is relayed by the poll above
  }
  // Start once the quick-add box is ready
  watch = pollCapped(() => !!document.querySelector('.qa-input'), () => { clearWatch(); stageCreate() })
  return true
}
