/** T7 win-bind IPC handler domain — the five dedicated win-bind:* channels (frozen contract).
 *  Shape: (ctx) => ({ channel: fn }), merged by src/main/index.js registerIpc Object.assign
 *  (handlers/tomato.js:10 form). ctx from registerIpc hctx: { log, isLocked, getMainWindow }.
 *
 *  Workspace (owner decision 2026-12-06: one task binds several windows, and a browser window
 *  binds the page it shows):
 *    bind(taskId, ref)            adds an entry to the task's workspace. The entry is written at
 *                                 once as a plain window; when the window is a browser, its page
 *                                 URL is read afterwards and patched onto the entry (a
 *                                 'win-bind-changed' {reason:'update'} follows), because the first
 *                                 read of a browser can take seconds (it turns its accessibility
 *                                 tree on lazily) and a drag-release must not wait for it.
 *    activate(taskId, entryId?)   one entry (brings its window forward; a page entry also puts its
 *                                 tab in front, or opens the URL again when the page is gone), or —
 *                                 without an entryId — the whole workspace, one entry after another.
 *    unbind(taskId, entryId?)     one entry, or the task's whole workspace.
 *    list()                       every entry; the renderer drops the ones whose task it no longer knows.
 *
 *  Every channel is main-window-gated AND lock-gated (tomato.js:192-197 form): while the
 *  security lock is active no probe and no activation runs.
 *  Dedicated channels (NOT dbCall) — the renderer's whole win-bind surface is these five
 *  invoke channels + one 'win-bind-changed' subscription event, so the dbCall three-way
 *  whitelist stays untouched (purgeRecycleBin dedicated-channel precedent, preload:38-39).
 *
 *  Lazy adapter: nothing spawns until the first win-bind:* call (then the resident PS child
 *  boots behind the ping handshake — see adapter.js). ctx.__winBindDeps injects fakes for
 *  unit tests; ctx.broadcastWinBindChanged overrides the default all-windows broadcast. */
'use strict'
const { makeAssertMainWindow } = require('../handlers/shared')
const { createWinAdapter } = require('./adapter')
const createWinBindStore = require('./store')
const { decideIdentify, resolveBinding, makeRef, canonicalUrl, samePage, decidePage, isBrowserProc } = require('./pure/match')

/** The one adapter instance shared by all channels (created lazily). Module-level so the
 *  quit chain can dispose it without reaching into a handler closure. */
let liveAdapter = null
let adapterFactory = createWinAdapter

function ensureAdapter () {
  if (!liveAdapter) liveAdapter = adapterFactory()
  return liveAdapter
}

/** Default broadcast: push 'win-bind-changed' {reason:'bind'|'update'|'unbind', taskId} to every
 *  live window so every window's badge state stays in sync (onMigrateProgress-style
 *  subscription, preload side; no handler channel involved). */
function defaultBroadcast (payload) {
  try {
    const { BrowserWindow } = require('electron') // lazy: tests never hit this branch
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) w.webContents.send('win-bind-changed', payload)
      } catch { /* window dying mid-send */ }
    }
  } catch { /* no electron in this process */ }
}

/** Open a bound page again. In the browser it was bound in when that browser is still installed
 *  where it was (argv = the URL, like a shortcut); otherwise in the system default browser. */
function defaultOpenUrl (ref) {
  const url = String(ref && ref.url || '')
  const exe = String(ref && ref.execPath || '')
  if (exe && isBrowserProc(ref.processName)) {
    const { spawn } = require('child_process')
    const child = spawn(exe, [url], { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => { /* the path is gone: the default browser is the fallback below */ try { require('electron').shell.openExternal(url) } catch { /* no electron */ } })
    child.unref()
    return
  }
  require('electron').shell.openExternal(url)
}

function isValidRef (ref) {
  return !!ref && typeof ref === 'object' &&
    typeof ref.processName === 'string' && typeof ref.execPath === 'string' && typeof ref.title === 'string' &&
    Number.isFinite(ref.pidHint) && Number.isFinite(ref.hwnd)
}

module.exports = function winBindHandlers (ctx) {
  const log = ctx.log || console
  const assertMainWindow = makeAssertMainWindow(ctx.getMainWindow)
  const injected = ctx.__winBindDeps || {}
  const adapter = injected.adapter || null
  const store = injected.store || createWinBindStore({ log })
  const broadcast = ctx.broadcastWinBindChanged || defaultBroadcast
  const openUrl = injected.openUrl || defaultOpenUrl
  const getAdapter = () => adapter || ensureAdapter()
  const enriching = new Map() // entry id → { started, done, job }: the in-flight page read of that entry
  let enrichSeq = 0 // read order; Date.now() cannot order two drops that share a millisecond

  const assertUnlocked = () => {
    if (ctx.isLocked && ctx.isLocked()) throw new Error('forbidden: app is locked')
  }
  const warn = (what, err) => { try { log.warn('[win-bind] ' + what + ':', err && err.message) } catch { /* best-effort */ } }
  /** An entry's page read is settled when none is in flight for it. */
  const settled = entry => { const x = enriching.get(entry.id); return !x || x.done }

  async function snapshot () {
    try { return await getAdapter().enumerate() } catch (err) { warn('enumerate failed', err); return null }
  }

  /** Read what a browser window shows — the page address and the tab in front — and patch it
   *  onto the entry. Runs after bind answered; never throws, never reports to the renderer except
   *  through the change broadcast. An address the omnibox is still editing (a half-typed search)
   *  yields no URL; the tab title is kept all the same, it is what puts the tab back in front. */
  async function enrichEntry (taskId, entry, started) {
    const ref = entry.ref
    if (!ref.hwnd || ref.url || !isBrowserProc(ref.processName)) return
    let page
    try { page = await getAdapter().readPage(ref.hwnd) } catch (err) { warn('page read failed', err); return }
    if (!page) return
    const url = canonicalUrl(page.urlText)
    const front = Array.isArray(page.tabs) ? page.tabs.find(t => t && t.selected) : null
    const patch = {}
    if (url) patch.url = url
    if (front && front.name && !ref.tabTitle) patch.tabTitle = front.name
    // Another entry of this task on the same browser window that shows the same page — or whose
    // page was never read — is the same workspace item (the task was dropped on it twice): fold
    // this one into it. Only entries whose own page read has SETTLED are candidates, and a read
    // waits for the reads that started EARLIER (never the other way round, so two of them cannot
    // wait on each other): two pages of one window dropped in quick succession are then judged
    // on both addresses, and the first drop never folds itself into the second one's blank entry.
    const onWindow = o => o && o.id !== entry.id && o.ref && ref.hwnd && o.ref.hwnd === ref.hwnd && o.ref.pidHint === ref.pidHint
    await Promise.all(store.forTask(taskId).filter(onWindow).map(o => enriching.get(o.id)).filter(x => x && x.started < started).map(x => x.job))
    const twin = store.forTask(taskId).find(o => onWindow(o) && settled(o) && (!o.ref.url || !url || samePage(o.ref.url, url)))
    if (twin) {
      if (Object.keys(patch).length) store.put({ id: twin.id, taskId, ref: Object.assign({}, twin.ref, patch) })
      store.remove(taskId, entry.id)
      try { broadcast({ reason: 'unbind', taskId, entryId: entry.id }); broadcast({ reason: 'update', taskId, entryId: twin.id }) } catch { /* best-effort */ }
      return
    }
    if (!Object.keys(patch).length) return
    const next = store.put({ id: entry.id, taskId, ref: Object.assign({}, ref, patch) })
    if (!next.ok) return
    try { broadcast({ reason: 'update', taskId, entryId: entry.id }) } catch { /* best-effort */ }
  }

  /** Bring one entry back. Page entry: the window is raised first (a tab can only be selected in
   *  a foreground window), then the bound page is put in front — the tab that holds it, or the
   *  URL opened again when the tab is gone. */
  async function activateEntry (entry) {
    const ref = entry.ref || {}
    const wins = await snapshot()
    if (!wins) return { ok: false, reason: 'ADAPTER_ERROR' }
    const res = resolveBinding(entry, wins, process.pid)
    if (res.status === 'AMBIGUOUS') return { ok: false, reason: 'AMBIGUOUS', candidates: res.candidates }
    if (res.status === 'NOT_FOUND') {
      if (!ref.url) return { ok: false, reason: 'NOT_FOUND' }
      try { openUrl(ref) } catch (err) { warn('open url failed', err); return { ok: false, reason: 'OPEN_FAILED' } }
      return { ok: true, via: 'URL_OPENED' }
    }
    let act
    try { act = await getAdapter().activateHwnd(res.hwnd) } catch (err) { warn('activate failed', err); return { ok: false, reason: 'ACTIVATE_FAILED', flashed: false } }
    const raised = !!(act && act.foregroundNow)
    if (!raised && !(act && act.flashed)) return { ok: false, reason: 'ACTIVATE_FAILED', flashed: false }
    if (!ref.url || !isBrowserProc(ref.processName)) {
      return raised ? { ok: true, via: res.via } : { ok: false, reason: 'ACTIVATE_FAILED', flashed: true }
    }
    let page = null
    try { page = await getAdapter().readPage(res.hwnd) } catch (err) { warn('page read failed', err) }
    const d = decidePage(ref, page)
    if (d.status === 'SHOWING') return { ok: true, via: 'PAGE_SHOWING' }
    if (d.status === 'TAB_FOUND') {
      let picked = false
      try { picked = await getAdapter().selectTab(res.hwnd, d.index, ref.tabTitle || ref.title) } catch (err) { warn('select tab failed', err) }
      if (picked) return { ok: true, via: 'TAB_SELECTED' }
    }
    try { openUrl(ref) } catch (err) { warn('open url failed', err); return { ok: raised, reason: 'OPEN_FAILED' } }
    return { ok: true, via: 'URL_OPENED' }
  }

  return {
    // F1 identify: zero args from the renderer — PS owns the cursor. Adapter failure of any
    // kind (spawn, protocol, timeout) collapses to ADAPTER_ERROR; identify never throws.
    'win-bind:identify': async (e) => {
      assertMainWindow(e)
      assertUnlocked()
      let probe
      try {
        probe = await getAdapter().probeUnderCursor()
      } catch (err) {
        warn('identify probe failed', err)
        return { window: null, reason: 'ADAPTER_ERROR' }
      }
      return decideIdentify({ raw: probe && probe.raw, buttonDown: probe ? probe.buttonDown : null, ownPid: process.pid })
    },

    // Bind: validate → re-verify against a FRESH snapshot (hwnd+pid must both match and the
    // window must not be ours — a forged or closed window is STALE_REF, double protection) →
    // add an entry with the fresh normalized ref (makeRef caps + normProcName, renderer strings
    // are not trusted verbatim) and the bind-time stamp → broadcast → read the page in the
    // background when the window is a browser.
    'win-bind:bind': async (e, taskId, ref) => {
      assertMainWindow(e)
      assertUnlocked()
      if (typeof taskId !== 'string' || taskId.length < 1 || taskId.length > 128 || !isValidRef(ref)) {
        return { ok: false, reason: 'BAD_ARGS' }
      }
      const wins = await snapshot()
      if (!wins) return { ok: false, reason: 'STALE_REF' } // BindResult has no ADAPTER_ERROR member; unverifiable = stale
      const hit = wins.find(w => w && w.hwnd === ref.hwnd && w.pid === ref.pidHint && w.pid !== process.pid)
      if (!hit) return { ok: false, reason: 'STALE_REF' }
      const put = store.put({ taskId, ref: Object.assign(makeRef(hit), { boundAt: Date.now() }), dedupeWindow: !isBrowserProc(hit.processName) })
      if (!put.ok) return { ok: false, reason: put.reason === 'BAD_ARGS' ? 'BAD_ARGS' : 'STORE_ERROR' }
      try { broadcast({ reason: 'bind', taskId, entryId: put.entry.id }) } catch { /* broadcast is best-effort */ }
      const entry = put.entry
      if (isBrowserProc(hit.processName) && !enriching.has(entry.id)) {
        const started = ++enrichSeq
        const rec = { started, done: false, job: null }
        rec.job = enrichEntry(taskId, entry, started).catch(err => warn('page enrich failed', err)).then(() => { rec.done = true; enriching.delete(entry.id) })
        enriching.set(entry.id, rec)
      }
      return { ok: true, binding: entry }
    },

    // Activate: store → fresh snapshot → pure ladder → activate hwnd (+ page logic); foreground
    // check runs inside PS (SetForegroundWindow + GetForegroundWindow re-verify; FlashWindow
    // degrade). Without an entryId the whole workspace opens, one entry after another.
    'win-bind:activate': async (e, taskId, entryId) => {
      assertMainWindow(e)
      assertUnlocked()
      const tid = typeof taskId === 'string' ? taskId : ''
      if (typeof entryId === 'string' && entryId) {
        const entry = store.get(tid, entryId)
        if (!entry) return { ok: false, reason: 'NO_BINDING' }
        return activateEntry(entry)
      }
      const entries = store.forTask(tid)
      if (entries.length === 0) return { ok: false, reason: 'NO_BINDING' }
      const results = []
      for (const entry of entries) {
        let r
        try { r = await activateEntry(entry) } catch (err) { warn('activate entry failed', err); r = { ok: false, reason: 'ACTIVATE_FAILED' } }
        results.push({ id: entry.id, ok: !!r.ok, reason: r.ok ? undefined : r.reason, via: r.via })
      }
      const failed = results.filter(r => !r.ok).length
      return { ok: failed === 0, entries: results.length, failed, results, reason: failed === 0 ? undefined : 'SOME_FAILED' }
    },

    // Unbind: one entry or the whole workspace; idempotent by construction (store.remove is), never throws.
    'win-bind:unbind': async (e, taskId, entryId) => {
      assertMainWindow(e)
      assertUnlocked()
      const tid = typeof taskId === 'string' ? taskId : ''
      const one = typeof entryId === 'string' && entryId ? entryId : undefined
      const removed = store.remove(tid, one)
      try { broadcast({ reason: 'unbind', taskId: tid, entryId: one }) } catch { /* broadcast is best-effort */ }
      return { ok: true, removed }
    },

    // List: hydration pull; the renderer filters orphan bindings by its known taskIds
    // (frozen contract: main does NOT GC orphans).
    'win-bind:list': async (e) => {
      assertMainWindow(e)
      assertUnlocked()
      return { bindings: store.list() }
    },

    // Preview: a thumbnail of the bound window, for the entry list on hover. Captured on
    // request only and never stored. null image = the window is gone or shows nothing
    // (minimized, another desktop).
    'win-bind:preview': async (e, taskId, entryId) => {
      assertMainWindow(e)
      assertUnlocked()
      const entry = store.get(typeof taskId === 'string' ? taskId : '', entryId)
      if (!entry || !entry.ref || !entry.ref.hwnd) return { ok: false, reason: 'NO_BINDING' }
      let image = null
      try { image = await (injected.capture || defaultCapture)(entry.ref.hwnd, entry.ref.processName) } catch (err) { warn('preview capture failed', err) }
      return image ? { ok: true, image } : { ok: false, reason: 'NO_IMAGE' }
    }
  }
}

/** Window thumbnail through Electron's own window capture (no shell, no native module).
 *  The source id on Windows is "window:<hwnd>:…". One capture per window per two seconds:
 *  hovering along the list must not capture the same window for every row. */
const previewCache = new Map() // hwnd → { at, image }
const PREVIEW_TTL_MS = 2000
async function defaultCapture (hwnd, processName) {
  const { desktopCapturer } = require('electron') // lazy: tests inject ctx.__winBindDeps.capture
  const hit = previewCache.get(hwnd)
  if (hit && Date.now() - hit.at < PREVIEW_TTL_MS) return hit.image
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 640, height: 400 } })
  const prefix = 'window:' + hwnd + ':'
  const src = sources.find(s => typeof s.id === 'string' && s.id.startsWith(prefix))
  let image = null
  if (src && src.thumbnail && !src.thumbnail.isEmpty()) {
    try { image = src.thumbnail.toDataURL() } catch { image = null }
  }
  previewCache.set(hwnd, { at: Date.now(), image })
  return image
}
module.exports.__resetPreviewCacheForTests = () => previewCache.clear()

/** Kill the resident PS child on app quit — wired into the will-quit flushNow chain by
 *  src/main/index.js (try/catch there). Safe to call any number of times. */
module.exports.disposeForQuit = function disposeForQuit () {
  try { if (liveAdapter) liveAdapter.dispose() } catch { /* best-effort */ }
  liveAdapter = null
}

/** Boot-side prewarm entry (P1-1): pay the PS cold start (~2.5s spawn + Add-Type compile) once
 *  at app boot so the FIRST drag-release identify probes a hot adapter. Without this the only
 *  binding entry point spawned PS on the user's first release, and GetCursorPos ran ~1-1.7s
 *  AFTER the hand let go — sampling the wrong window (or the desktop) and missing the bind.
 *  Failures stay silent (adapter.prewarm already swallows rejects; this wrapper also guards
 *  sync throws) — never rejects, never surfaces UI. Called ONCE per app boot, never per-IPC. */
module.exports.prewarm = function prewarm () {
  try {
    return Promise.resolve(ensureAdapter().prewarm()).catch(() => undefined)
  } catch {
    return Promise.resolve(undefined)
  }
}

/** Test-only seam for the module-level prewarm entry (it has no ctx injection): swap the
 *  adapter factory and drop any live adapter; null/falsy restores production behavior. */
module.exports.__setAdapterFactoryForTests = function __setAdapterFactoryForTests (fn) {
  adapterFactory = fn || createWinAdapter
  liveAdapter = null
}
