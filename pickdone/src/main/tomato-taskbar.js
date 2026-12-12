/**
 * Pomodoro taskbar integration (Windows-native differentiation) — the countdown no longer lives only in the tray tooltip:
 * 1. Taskbar icon progress bar: focus = normal fill, rest/paused = paused yellow state, remaining time visible at a glance (setProgressBar)
 * 2. Live mm:ss in the taskbar/Alt-Tab title: readable seconds on hover, without interrupting current work
 * 3. Thumbnail toolbar (setThumbarButtons): give up directly from the taskbar preview without activating the window (the pomodoro has no pause semantics)
 * Icons are programmatically composed 16×16 native bitmaps (no third-party asset dependency). Non-Windows platforms automatically degrade to progress bar + title only.
 */
const { nativeImage } = require('electron')
const { drawTrayPixels, drawBadgePixels, BRAND_WORK, BRAND_REST } = require('./core/pixel-icons')
const log = require('electron-log')
require('./log-isolation') // test isolation: redirect electron-log file transport into TODO_DB_DIR/TODO_USER_DATA_DIR
const { mt } = require('./i18n')
const { formatMMSS } = require('../../shared/format-mmss.cjs')

const S = 16 // toolbar icon size

let mainWin = null
let baseTitle = '' // original window title captured at init; base name for the countdown suffix
let last = { mode: 'none', title: '' } // debounce: repeated progress/title sets flicker
let buttonsSet = false
let lastBtnSig = '' // W52 F2b: tooltip signature — re-attach the thumbar when btnStopText/phase changes
let tray = null
let trayIconPath = '' // original icon restored when idle
let traySig = '' // tray redraw debounce: setImage only when phase+minutes change
let badgeSig = '' // badge debounce: setOverlayIcon only when today's count changes
let trayFailCount = 0
let badgeFailCount = 0
const MAX_ICON_FAILS = 3

/** Wrap raw BGRA pixel arrays from pixel-icons.js into Electron NativeImage; pass through mocks/null */
function toNativeIcon (px, size) {
  if (px instanceof Uint8Array) {
    return nativeImage.createFromBuffer(Buffer.from(px.buffer, px.byteOffset, px.byteLength), { width: size, height: size })
  }
  return px
}

/** 16×16 BGRA bitmap composition (premultiplied BGRA, white glyph on transparent base) */
function icon (kind) {
  const px = new Uint8Array(S * S * 4)
  const set = (x, y, a = 255) => {
    if (x < 0 || y < 0 || x >= S || y >= S) return
    const i = (y * S + x) * 4
    px[i] = 255; px[i + 1] = 255; px[i + 2] = 255; px[i + 3] = a
  }
  const fill = (x0, y0, x1, y1) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y) }
  if (kind === 'stop') { fill(4, 4, 11, 11) }
  return nativeImage.createFromBuffer(Buffer.from(px.buffer), { width: S, height: S })
}

function clearButtons () {
  // P1 2026-09-12: the dead-window early return used to leave buttonsSet true (and init never reset
  // it either) — after the main window was destroyed and recreated, update() saw buttonsSet=true and
  // never re-attached the thumbnail toolbar; it stayed lost until restart. Every exit path here must
  // converge on buttonsSet=false so the next live window re-arms.
  if (!mainWin || mainWin.isDestroyed() || process.platform !== 'win32') { buttonsSet = false; lastBtnSig = ''; return }
  try { mainWin.setThumbarButtons([]) } catch (e) { /* early windows may not support it */ }
  buttonsSet = false
  lastBtnSig = ''
}


/** Tray progress ring + today's pomodoro badge (must be called before the thumbnail branch's early return) */
function trayAndBadge (p, status, paused, remain, total) {

  // 4) Tray progress ring: redraw only when phase+minutes change (tray setImage has system overhead)
  //    W45-F2 (P2): the renderer pushes one last idle payload (status 'default') with the FULL
  //    remainSec when a pomodoro ends — the old sig `${status}|${paused}|${minutes}` happily drew
  //    a grey full-duration ring + minute text and the brand icon never came back (reset() had no
  //    caller). A terminal idle push must restore trayIconPath instead of drawing; the sig
  //    collapses the whole idle state to one token so repeated idle pushes stay debounced.
  const running = status === 'startTomatoTime' || status === 'startRestTime'
  const idleTerminal = !running && !paused
  const minutes = Math.ceil(remain / 60)
  // The ring advances in 120th turns of its own sweep (a 25-minute focus redraws about every
  // 12 s, a 5-minute rest every 2.5 s). It used to redraw when the MINUTE changed: 26 frames
  // for a whole focus, the arc jumping a segment at a time instead of running down.
  const steps = 120
  const sweepSteps = Math.round(Math.min(1, Math.max(0, 1 - remain / total)) * steps)
  const tSig = idleTerminal ? 'idle' : `${status}|${paused}|${minutes}|${sweepSteps}`
  // W53 F2b: the signature is written ONLY on the success path (same pattern as the progress
  // bar above). Writing it before the try latched it even when setImage threw, so one tray
  // rebuild glitch froze the focus ring on a stale frame and one overlay throw lost the
  // day's badge — the debounce must debounce successes, not failures.
  if (tray && !tray.isDestroyed() && tSig !== traySig && trayFailCount < MAX_ICON_FAILS) {
    try {
      if (idleTerminal && trayIconPath) tray.setImage(trayIconPath)
      else tray.setImage(toNativeIcon(drawTrayPixels(1 - remain / total, minutes, status === 'startRestTime' ? BRAND_REST : BRAND_WORK), 32))
      traySig = tSig
      trayFailCount = 0
    } catch (e) {
      if (++trayFailCount === MAX_ICON_FAILS) log.warn('[tomato-taskbar] tray icon update paused after repeated errors:', e && e.message)
    }
  }

  // 5) Today's pomodoro badge: redraw only when the count changes; no badge at 0
  const count = Math.max(0, Number(p.todayDone) || 0)
  const bSig = String(count)
  if (bSig !== badgeSig && badgeFailCount < MAX_ICON_FAILS) {
    try {
      mainWin.setOverlayIcon(count > 0 ? toNativeIcon(drawBadgePixels(count), 16) : null, p.overlayDesc || mt('appName'))
      badgeSig = bSig
      badgeFailCount = 0
    } catch (e) {
      if (++badgeFailCount === MAX_ICON_FAILS) log.warn('[tomato-taskbar] overlay badge update paused after repeated errors:', e && e.message)
    }
  }
}

/** Renderer's per-second pomodoro state push → the taskbar five-piece set */
function update (p = {}) {
  if (!mainWin || mainWin.isDestroyed()) return
  const status = p.status || 'default'
  const running = status === 'startTomatoTime' || status === 'startRestTime'
  const paused = !!p.paused
  // w16 (2026-10-28): Math.max(1, …) used to paper over a missing/zero totalSec as total=1 while
  // remainSec stayed huge → value = 1 - remain/1 clamped to 0 → the taskbar showed a frozen stub
  // at the origin for the whole focus. A fraction with no sane total is unknowable: mark the
  // progress unknown and SKIP the set (keep last progress) instead of writing a wrong value.
  const rawTotal = Number(p.totalSec)
  const total = Number.isFinite(rawTotal) && rawTotal > 0 ? rawTotal : 0
  const remain = Math.max(0, Number(p.remainSec) || 0)
  const progressKnown = !(running || paused) || total > 0

  // 1) Progress bar: running/paused = elapsed fraction (focus normal, rest/paused paused yellow); idle = clear (-1)
  const mode = !running && !paused ? 'none' : (status === 'startTomatoTime' && !paused ? 'normal' : 'paused')
  const value = running || paused ? Math.min(1, Math.max(0, 1 - remain / (total || remain || 1))) : 0
  if (progressKnown && (mode !== last.mode || (mode !== 'none' && Math.abs(value - (last.value || 0)) > 0.004))) {
    try { mainWin.setProgressBar(mode === 'none' ? -1 : value, { mode }) } catch (e) { /* */ }
    last.mode = mode; last.value = value
  }

  // 2) Title countdown: mm:ss prefix; idle restores the plain app name
  // F-A6 (2026-09-23): the inline copy moved to shared/format-mmss.cjs (same floor+clamp
  // semantics) — handlers/tomato.js's tray tooltip now shares this single source.
  const title = running || paused ? `${formatMMSS(remain)} ${p.phaseText || ''} · ${baseTitle}` : baseTitle
  if (title !== last.title) {
    try { mainWin.setTitle(title) } catch (e) { /* */ }
    last.title = title
  }

  // 4/5) Tray progress ring and today's badge: must be called before the thumbnail branch's early return below; updated in the idle state too
  trayAndBadge(p, status, paused, remain, total || remain || 1) // w16: never divide by 0 → NaN ring

  // 3) Thumbnail toolbar: attach [Give up] while timing (the pomodoro has no pause semantics — final decision: sleep = completes normally when the wall clock runs out)
  if (process.platform !== 'win32') return
  const wantButtons = running || paused
  if (!wantButtons) { if (buttonsSet) clearButtons(); return }
  // W52 F2b: the old `if (buttonsSet) return` captured the tooltip once per run — a language
  // switch or focus→rest phase flip (new fallback label / new btnStopText) never re-attached,
  // so the give-up button showed a stale tooltip for the whole pomodoro. Re-attach when the
  // tooltip signature changes; identical pushes stay debounced.
  const btnSig = `${status}|${paused}|${p.btnStopText || ''}`
  if (buttonsSet && btnSig === lastBtnSig) return
  try {
    // F2 (2026-10-22 review): the tooltip fallback used to borrow the tray menu's QUIT-APP
    // label ('Quit') for a button that gives up the pomodoro — vocabulary drift, the same
    // affordance/behavior class as the float X. Phase-aware fallback; the renderer's
    // per-second btnStopText remains the primary source.
    const fallbackTooltip = mt(status === 'startRestTime' ? 'thumbarGiveUpRest' : 'thumbarGiveUpFocus')
    mainWin.setThumbarButtons([
      { tooltip: p.btnStopText || fallbackTooltip, icon: icon('stop'), click: () => send('giveup') }
    ])
    buttonsSet = true
    lastBtnSig = btnSig
  } catch (e) { log.warn('[TomatoTaskbar] thumbar 设置失败', e) }
}

function send (action) {
  if (mainWin && !mainWin.isDestroyed()) {
    try { mainWin.webContents.send('tomato-taskbar-cmd', { action }) } catch (e) { /* */ }
  }
}

module.exports = {
  /** Inject references and initialize once the main window is ready */
  init (win) {
    mainWin = win
    last = { mode: 'none', title: '' }
    buttonsSet = false // P1 2026-09-12: a new window never has the old toolbar — re-arm for update()
    badgeSig = '' // W52 F2b: a new window has no overlay either — badgeSig must re-arm with buttonsSet, or the rebuilt window stayed badge-less until today's count changed again
    lastBtnSig = '' // W52 F2b: same re-arm for the thumbar tooltip signature
    try { baseTitle = (win.getTitle() || '').trim() } catch (e) { baseTitle = '' }
  },
  /** Base title refreshed on language switch (set-app-locale): without this the countdown kept the old
   *  language's app name as its suffix/base until the next window re-init */
  setBaseTitle (t) {
    baseTitle = String(t == null ? '' : t).trim()
    last.title = '' // force the next update() to re-apply the title with the new base
    // If idle right now, apply the new plain title immediately (no per-second push will come)
    if (mainWin && !mainWin.isDestroyed() && last.mode === 'none') {
      try { mainWin.setTitle(baseTitle) } catch (e) { /* */ }
      last.title = baseTitle
    }
  },
  update,
  /** Tray icon hookup: redraw the progress ring while a pomodoro runs, restore the original icon when idle */
  attachTray (trayRef, iconPath) {
    tray = trayRef
    trayIconPath = iconPath || ''
    traySig = ''
  },
  /** Clean up taskbar traces on window close/minimize-to-tray and similar scenarios */
  reset () {
    last = { mode: 'none', title: '' }
    traySig = ''
    if (tray && !tray.isDestroyed() && trayIconPath) {
      try { tray.setImage(trayIconPath) } catch (e) { /* */ }
    }
    if (mainWin && !mainWin.isDestroyed()) {
      try { mainWin.setProgressBar(-1) } catch (e) { /* */ }
      try { mainWin.setOverlayIcon(null, '') } catch (e) { /* */ }
      // W73-F2 #6: restore the plain base title — a lost final renderer push used to leave a stale
      // mm:ss countdown in the taskbar/Alt-Tab title until restart. Mirrors setBaseTitle's idle
      // path (apply immediately; no further per-second push will arrive after a reset).
      try { mainWin.setTitle(baseTitle); last.title = baseTitle } catch (e) { /* */ }
    }
    // P1 2026-09-12: call unconditionally — clearButtons is dead-window-safe now and must converge
    // buttonsSet=false even when the window is already gone (stale flag = toolbar lost after rebuild)
    clearButtons()
    badgeSig = ''
  },
  /** Test-only state probe (plain-node tests cannot construct a BrowserWindow) */
  __test: {
    get buttonsSet () { return buttonsSet },
    set buttonsSet (v) { buttonsSet = !!v },
    set mainWin (w) { mainWin = w }
  }
}
