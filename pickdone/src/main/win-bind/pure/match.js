/** T7 win-bind pure matching engine — the ONLY cross-layer data shape is the six-field
 *  WindowRef (frozen contract, see the task ask):
 *    { processName, execPath, title, pidHint, hwnd, boundAt }
 *
 *  Types (JSDoc):
 *    WindowInfo = { hwnd:number, pid:number, processName:string, execPath:string, title:string }
 *      — an EnumWindows/product snapshot row (or a test fixture); processName may arrive raw
 *      (with .exe / mixed case) — every consumer normalizes through normProcName.
 *    IdentifyResult = { window: WindowRef|null, reason: 'NO_WINDOW'|'OWN_WINDOW'|'DESKTOP'|
 *      'BUTTON_DOWN'|'ADAPTER_ERROR'|'TIMEOUT'|null } — window non-null ⟹ reason null.
 *    ResolveResult = { status:'FOUND', hwnd:number, via:string } |
 *      { status:'NOT_FOUND' } | { status:'AMBIGUOUS', candidates:WindowInfo[] }
 *
 *  Pure functions, zero deps, CommonJS — requireable from node --test. */
'use strict'

/** Storage caps (frozen contract): title 512 / execPath 1024 / processName 256. */
const CAP_TITLE = 512
const CAP_EXEC = 1024
const CAP_PROC = 256
const CAP_URL = 2048

/** Process-name normalization: lowercase + strip ONE trailing '.exe'. Get-Process names arrive
 *  without .exe while MainModule.ModuleName arrives with — both sides land on the same form,
 *  so this is the #1 matching key. Idempotent-ish: already-normalized names pass through. */
function normProcName (s) {
  let v = String(s == null ? '' : s).toLowerCase()
  if (v.endsWith('.exe')) v = v.slice(0, -4)
  return v
}

/** Desktop detection: the Progman/WorkerW desktop root. Field probing (task ask) proved
 *  WindowFromPoint over the bare desktop returns exactly this shape. */
function isDesktopWindow (info) {
  if (!info || typeof info !== 'object') return false
  return normProcName(info.processName) === 'explorer' && (info.title === 'Program Manager' || info.title === '')
}

/** Bindable check: real root window (hwnd+pid), not our own process, not the desktop. */
function isBindableWindow (info, ownPid) {
  if (!info || typeof info !== 'object') return false
  if (!info.hwnd || !info.pid || info.pid === ownPid) return false
  return !isDesktopWindow(info)
}

/** WindowInfo → WindowRef. boundAt stays 0 here (identify result); the main process stamps
 *  Date.now() at bind() time. Caps are applied at the single shape-construction point so every
 *  persisted ref is born within the caps (task ask: title 512 / execPath 1024 / processName 256). */
function makeRef (raw) {
  return {
    processName: normProcName(raw && raw.processName).slice(0, CAP_PROC),
    execPath: String(raw && raw.execPath != null ? raw.execPath : '').slice(0, CAP_EXEC),
    title: String(raw && raw.title != null ? raw.title : '').slice(0, CAP_TITLE),
    pidHint: Number(raw && raw.pid) || 0,
    hwnd: Number(raw && raw.hwnd) || 0,
    url: String(raw && raw.url != null ? raw.url : '').slice(0, CAP_URL),
    // The browser tab that was in front at bind time. The window title is NOT the tab's name
    // (Edge writes "<tab> 和另外 16 个页面 - 个人 - Microsoft Edge Beta"), so page relocation
    // matches the strip against this, not against `title`.
    tabTitle: String(raw && raw.tabTitle != null ? raw.tabTitle : '').slice(0, CAP_TITLE),
    boundAt: 0
  }
}

/* ---------- Page level (workspace, owner decision 2026-12-06: a task binds several windows and a
   browser window binds the page it shows, "不是粗略的") ---------- */

/** Browser process names whose address bar the adapter can read (Chromium omnibox + Firefox). */
const BROWSER_PROC_NAMES = new Set(['chrome', 'msedge', 'brave', 'opera', 'vivaldi', 'chromium', 'firefox', 'thorium', 'yandexbrowser', 'edge', 'arc'])

function isBrowserProc (name) { return BROWSER_PROC_NAMES.has(normProcName(name)) }

/** Local/dev hosts: the omnibox drops the scheme of http and https alike, so for these the only
 *  sensible reconstruction is http; everything else gets https. */
function isLocalHost (host) {
  return host === 'localhost' || /^127\./.test(host) || /^0\.0\.0\.0$/.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^\[::1\]$/.test(host) || host.endsWith('.local') || host.endsWith('.localhost')
}

/** Omnibox display text → a URL that can be opened later. The omnibox shows "example.com/path"
 *  for https pages (scheme elided), the full "edge://settings" for internal pages, and plain
 *  words while the user is typing a search. Anything that is not a URL or a bare host → ''. */
function canonicalUrl (text) {
  const s = String(text == null ? '' : text).trim()
  if (!s || /\s/.test(s)) return ''
  const m = /^([\w+.-]+):\/\/(.+)$/i.exec(s)
  if (m) return s.slice(0, CAP_URL)
  if (/^(edge|chrome|brave|vivaldi|opera|about|file|view-source):/.test(s)) return s.slice(0, CAP_URL)
  const hm = /^([\w.-]+(?::\d+)?)([/?#].*)?$/i.exec(s)
  if (!hm) return ''
  const host = hm[1].replace(/:\d+$/, '').toLowerCase()
  if (!(host.includes('.') || isLocalHost(host))) return ''
  return ((isLocalHost(host) ? 'http://' : 'https://') + s).slice(0, CAP_URL)
}

/** Two URLs are the same page: scheme-insensitive for http(s), trailing slash and fragment ignored. */
function samePage (a, b) {
  const norm = u => String(u == null ? '' : u).trim().replace(/^https?:\/\//i, '').replace(/#.*$/, '').replace(/\/$/, '').toLowerCase()
  const na = norm(a); const nb = norm(b)
  return !!na && na === nb
}

/** Tab-strip item names carry what the browser appends after the page title: Edge writes
 *  "Title - 选项卡组 … - zcode 的一部分" / "Title - 内存使用量 - 120 MB" / "Title - 网络错误", Chrome
 *  "Title - 属于“…”群组". The bound title and the strip name are the same tab when one starts
 *  with the other. Very short titles are not trusted as a prefix (a page called "文档" would
 *  match every tab whose title starts with it). */
function tabMatches (boundTitle, stripName) {
  const a = String(boundTitle == null ? '' : boundTitle).trim()
  const b = String(stripName == null ? '' : stripName).trim()
  if (!a || !b) return false
  const shorter = Math.min(a.length, b.length)
  return shorter >= 4 && (b.startsWith(a) || a.startsWith(b))
}

/** Where a page entry stands in a live browser window. page = the adapter's readPage result
 *  { urlText, tabs:[{ name, selected }] }.
 *    SHOWING      the window is on the bound page → just bring the window forward
 *    TAB_FOUND    another tab of this window is the page → select it, then bring the window forward
 *    OPEN_URL     the page is not open in that window any more → open the URL again */
function decidePage (ref, page) {
  const url = ref && ref.url
  if (page && page.urlText && url && samePage(canonicalUrl(page.urlText), url)) return { status: 'SHOWING' }
  const tabs = (page && Array.isArray(page.tabs)) ? page.tabs : []
  const title = (ref && (ref.tabTitle || ref.title)) || ''
  for (let i = 0; i < tabs.length; i++) {
    if (tabMatches(title, tabs[i].name)) return { status: 'TAB_FOUND', index: i }
  }
  return { status: 'OPEN_URL' }
}

/** F1 identify pipeline. Order (frozen contract):
 *  1) buttonDown===true → BUTTON_DOWN (the drag is still holding the mouse — the cursor is
 *     ours, not the target's); null/undefined = adapter could not read it → do NOT block.
 *  2) raw==null → NO_WINDOW; 3) pid===ownPid → OWN_WINDOW; 4) desktop → DESKTOP;
 *  5) otherwise makeRef(raw) with reason null. */
function decideIdentify (input) {
  const { raw, buttonDown, ownPid } = input || {}
  if (buttonDown === true) return { window: null, reason: 'BUTTON_DOWN' }
  if (raw == null) return { window: null, reason: 'NO_WINDOW' }
  if (raw.pid === ownPid) return { window: null, reason: 'OWN_WINDOW' }
  if (isDesktopWindow(raw)) return { window: null, reason: 'DESKTOP' }
  return { window: makeRef(raw), reason: null }
}

/** Narrow a candidate list by exact title equality. */
function byExactTitle (cands, title) {
  return cands.filter(c => c.title === title)
}

/** [QA r1 P3·observation] Host-process names: every UWP app's windows are owned by
 *  ApplicationFrameHost, so the process side of the snapshot reports 'applicationframehost'
 *  for Calculator AND Settings AND every other UWP — processName is NOT an app identity for
 *  this class (enumerated live: two different UWP apps visible as two applicationframehost
 *  windows). Worse, measured live on the bind→close→reopen-other-UWP chain: all UWP views in
 *  the pool share the SAME host pid, so even the "same instance" pid rung mis-fires (bound
 *  Calculator pid X, closed it, opened Settings — Settings rides the same pid X and got
 *  ACTIVATED). For these names BOTH pid-trust rungs are suppressed and the exact-title rung
 *  decides (a UWP window's title is its app's own name — measured live: distinct per app),
 *  with the AMBIGUOUS-never-guessed guard as the fail-closed exit. The HWND fastpath stays
 *  trusted — it pins the window handle itself, not a process identity. */
const HOST_PROC_NAMES = new Set(['applicationframehost'])

/** F3/F4 relocation ladder (frozen contract). Never trusts an old HWND across pids — HWND is a
 *  handle-table slot value and gets REUSED after app restart, so hwnd equality with a different
 *  pid is treated as coincidence and falls through to the processName ladder.
 *    0) snapshot rows with pid===ownPid are dropped first;
 *    1) HWND same-session fastpath: hwnd match AND pid===ref.pidHint → HWND_FASTPATH (title
 *       drift tolerated — browser tab switch);
 *    2) same instance: processName match && pid===pidHint; exactly 1 → PID; >1 narrowed by
 *       exact title → PID_TITLE; still >1 or 0 → AMBIGUOUS (stops here — no restart ladder);
 *    3) app restarted (pid gone): processName matches; exactly 1 → PROCESS_UNIQUE (title drift
 *       tolerated); >1 narrowed by exact title → PROCESS_TITLE; still >1 or 0 title hits →
 *       AMBIGUOUS with candidates;
 *    4) zero processName hits → NOT_FOUND. Ambiguity is never guessed away.
 *  [QA r1 P3] HOST-PROC EXCEPTION (applicationframehost): processName AND pid belong to the
 *  host, not the app — every UWP view shares both. Rungs 2 (bare pid) and 3 (unique process)
 *  are suppressed for host names; the exact-title rungs decide, AMBIGUOUS is the fail-closed
 *  exit. Rung 1 (HWND) stays trusted — it pins the window handle, not a process identity. */
function resolveBinding (binding, windows, ownPid) {
  const ref = binding && binding.ref ? binding.ref : {}
  const refProc = normProcName(ref.processName)
  const snap = (windows || []).filter(w => w && w.pid !== ownPid)

  // 1) HWND same-session fastpath (pid must still hold the handle)
  for (const w of snap) {
    if (w.hwnd === ref.hwnd && w.pid === ref.pidHint) {
      return { status: 'FOUND', hwnd: w.hwnd, via: 'HWND_FASTPATH' }
    }
  }

  // 2) same instance: processName + pid. [QA r1 P3 live] a host name's pid is the HOST's —
  //    shared by every UWP view in the pool — so the bare-pid rung is suppressed there and
  //    the exact-title rung decides (title match = PID_TITLE; miss = AMBIGUOUS, never guess).
  const hostProc = HOST_PROC_NAMES.has(refProc)
  const samePid = snap.filter(w => normProcName(w.processName) === refProc && w.pid === ref.pidHint)
  if (!hostProc && samePid.length === 1) return { status: 'FOUND', hwnd: samePid[0].hwnd, via: 'PID' }
  if (samePid.length > 1 || (hostProc && samePid.length > 0)) {
    const hits = byExactTitle(samePid, ref.title)
    if (hits.length === 1) return { status: 'FOUND', hwnd: hits[0].hwnd, via: 'PID_TITLE' }
    return { status: 'AMBIGUOUS', candidates: hits.length > 0 ? hits : samePid }
  }

  // 3) app restarted: pid gone/dead, processName only. [QA r1 P3] a host process name
  //    (applicationframehost) is not an app identity — its "unique" window is just "the only
  //    UWP open", so the uniqueness rung is suppressed there and the exact title decides.
  const sameProc = snap.filter(w => normProcName(w.processName) === refProc)
  if (sameProc.length === 0) return { status: 'NOT_FOUND' }
  if (sameProc.length === 1 && !hostProc) return { status: 'FOUND', hwnd: sameProc[0].hwnd, via: 'PROCESS_UNIQUE' }
  const procHits = byExactTitle(sameProc, ref.title)
  if (procHits.length === 1) return { status: 'FOUND', hwnd: procHits[0].hwnd, via: 'PROCESS_TITLE' }
  return { status: 'AMBIGUOUS', candidates: procHits.length > 0 ? procHits : sameProc }
}

module.exports = { normProcName, isDesktopWindow, isBindableWindow, makeRef, decideIdentify, resolveBinding, canonicalUrl, samePage, tabMatches, decidePage, isBrowserProc, isLocalHost, CAP_TITLE, CAP_EXEC, CAP_PROC, CAP_URL }
