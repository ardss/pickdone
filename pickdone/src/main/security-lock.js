/** Security lock (main process holds the locked state; the plaintext password never leaves the main process) — moved from index.js with dependency injection
 *  While locked, any path that would show the main window (tray/shortcut/second-instance/IPC) is redirected to focus the lock screen. */
const path = require('path')
const fs = require('fs')
const { timingSafeEqual } = require('node:crypto')
const { BrowserWindow } = require('electron')

/** Pure decision for the lock window's render-process-gone self-heal (unit-testable, mirrors the
 *  main-window/tomato-float/quick-add crash self-heal family):
 *  - 'ignore'   : clean-exit / unknown reason (also fires on quit tearing renderers down) — do nothing
 *  - 'rebuild'  : rebuild the lock window (crash must not leave a white-screen lockWin while isLocked() stays true)
 *  - 'fallback' : rebuild cap exhausted → same disable-lock fallback as a failed load (availability beats lock) */
function crashSelfHealAction ({ reason, rebuilds, maxRebuilds = 3 } = {}) {
  if (!reason || reason === 'clean-exit') return 'ignore'
  if (rebuilds < maxRebuilds) return 'rebuild'
  return 'fallback'
}

/** Sliding-window rate limiter (pure, unit-testable). Guards the renderer-supplied 'notification'
 *  channel: a compromised/forked renderer could otherwise spam system notifications without bound.
 *  Mutates `timestamps` in place (oldest first). Returns true when the send is allowed. */
function allowWithinRate (timestamps, now, { limit = 10, windowMs = 10000 } = {}) {
  while (timestamps.length && now - timestamps[0] > windowMs) timestamps.shift()
  if (timestamps.length >= limit) return false
  timestamps.push(now)
  return true
}

const LOCK_RESET_MARKER_NAME = 'lockResetPending.json'

/** W32-F3 (2026-11-03): full path of the disable-lock recovery marker under `dir` (userData in
 *  production; a temp dir in unit tests). */
function lockResetMarkerPath (dir) {
  return path.join(dir, LOCK_RESET_MARKER_NAME)
}

/** Durable marker write (tmp file → fsync data → rename): the marker is the ONLY record that a
 *  disable-lock fallback could not reach config.json — a power cut after a torn rename must not
 *  lose it, or the poisoned password survives the restart (see recoverPendingLockReset). */
function writeLockResetMarker (dir, why) {
  if (!dir) throw new Error('no marker dir available (userData unresolved)')
  const final = lockResetMarkerPath(dir)
  const tmp = final + '.tmp'
  const payload = JSON.stringify({ why: String(why || 'lock disable fallback'), at: Date.now() }, null, 2)
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeSync(fd, payload)
    fs.fsyncSync(fd)
  } finally { fs.closeSync(fd) }
  fs.renameSync(tmp, final)
}

/** Read-and-clear the marker. Returns the parsed payload, or null when absent/unreadable.
 *  The marker is only cleared by the CALLER after the recovery writeConfig succeeds — a
 *  still-gated config store must keep the marker for the next boot. */
function readLockResetMarker (dir) {
  try { return JSON.parse(fs.readFileSync(lockResetMarkerPath(dir), 'utf8')) } catch (e) { return null }
}

function clearLockResetMarker (dir) {
  if (!dir) return
  try { fs.rmSync(lockResetMarkerPath(dir), { force: true }) } catch (e) { /* best-effort */ }
}

/** W32-F3 startup recovery: when the marker exists, a previous disable-lock fallback ran while
 *  config.json was unreadable (writeConfig returned null) — enableSecurityLock and the (possibly
 *  undecryptable) password are STILL true/set on disk. Re-issue the disable write now that the
 *  store is readable; only clear the marker on a CONFIRMED write (writeConfig returns the merged
 *  object; null / a Promise = gated or async-degraded → keep the marker for the next boot). */
function recoverPendingLockReset ({ markerDir, writeConfig, log }) {
  const lg = log || console
  const payload = readLockResetMarker(markerDir)
  if (!payload) return { recovered: false, pending: false }
  let result = null
  try {
    result = writeConfig({ enableSecurityLock: false, securityLockPassword: '', securityLockQuestion: '' })
  } catch (e) {
    lg.error('[SecurityLock] lock-reset recovery write threw — marker kept for next boot:', e && (e.message || e))
    return { recovered: false, pending: true, why: payload.why }
  }
  const confirmed = result != null && typeof result.then !== 'function'
  if (confirmed) {
    clearLockResetMarker(markerDir)
    lg.warn('[SecurityLock] pending lock reset applied at startup (previous fallback hit an unreadable config.json):', payload.why)
  } else {
    lg.warn('[SecurityLock] lock-reset recovery write still gated (config.json unreadable) — marker kept for next boot')
  }
  return { recovered: confirmed, pending: !confirmed, why: payload.why }
}

function createSecurityLock ({ getMainWindow, showMainOrLock, readConfig, writeConfig, i18n, log, isQuitting = null, getMarkerDir = null, configVersion = () => { try { return require('./config-store').configWriteVersion() } catch { return null } } }) {
  let lockWin = null
  let lockCrashRebuilds = 0 // rebuild counter since the last successful load; caps the crash→rebuild loop
  // P2 2026-09-19: locking intent is held INDEPENDENTLY of the lock window's liveness. The crash
  // self-heal destroys the window and rebuilds it 300ms later — during that gap lockWin is null and
  // the old isLocked() returned false, briefly opening every shortcut/IPC gate while the app was
  // still logically locked. Intent is set when the lock engages and only cleared on unlock or the
  // disable-lock fallback.
  let lockingIntent = false
  // W72-F2: whether lockAppNow hid the tomato-float (and it had been visible) — unlockAppNow
  // re-shows it only when true, so a lock that hid nothing restores nothing.
  let tomatoFloatHiddenByLock = false

  // D18 (2026-10-02): isLocked() sits on EVERY gated IPC call (todo-db:call, the fix-util poll
  // every 500ms) and used to readConfig() — a full config.json read with up to ~1.5s of
  // synchronous AV-lock backoff — on each one, freezing the main thread per DB op under file
  // contention. Cache the enableSecurityLock flag with a short TTL, invalidated IMMEDIATELY by
  // config-store's write-version counter (any writeConfig — settings toggle, lock fallback —
  // bumps it), so enabling/disabling the lock takes effect without losing correctness.
  const LOCK_FLAG_TTL_MS = 2000
  let lockFlagCache = { value: false, version: -1, at: 0 }
  function cachedLockFlag () {
    let version = null
    try { version = configVersion() } catch { /* no version source (isolated unit tests): TTL-only caching */ }
    const now = Date.now()
    if (now - lockFlagCache.at < LOCK_FLAG_TTL_MS && (version === null || version === lockFlagCache.version)) return lockFlagCache.value
    const v = readConfig().enableSecurityLock === true
    lockFlagCache = { value: v, version, at: now }
    return v
  }

  function isLocked () {
    try {
      if (lockingIntent) return true
      return cachedLockFlag() && !!lockWin && !lockWin.isDestroyed()
    } catch { return false }
  }

  /** 锁屏窗加载失败回退(2026-09-09 P2):data: URL 加载失败此前被静默吞掉,lockWin 残留(空窗)而
   *  readConfig().enableSecurityLock 仍为 true → isLocked() 恒真,主窗永久隐藏、托盘只弹空锁窗,用户被锁死。
   *  回退:销毁锁窗 + 禁用锁 + 清空密码(下次启用必须重设),并把主窗放回来 —— 可用性优先于锁。 */
  function lockLoadFailedFallback (why) {
    log.error('[SecurityLock] 锁屏窗加载失败,回退到禁用锁+强制重设密码:', why)
    lockingIntent = false // availability beats the lock: the app is genuinely unlocked from here on
    try { if (lockWin && !lockWin.isDestroyed()) lockWin.destroy() } catch { /* already gone */ }
    lockWin = null
    try {
      // 禁用锁并清掉口令/问题(原子写),verifyLockPassword 对空口令恒真,不会再锁死
      // W32-F3: writeConfig returns null when config.json is unreadable and could not be
      // quarantined (_readFailed write gate) — the old code ignored that and logged success while
      // the poisoned password stayed on disk, re-locking on every restart. When the write is not
      // CONFIRMED (null, or the degenerate async Promise path), drop a durable recovery marker so
      // the next readable boot re-issues the disable write (recoverPendingLockReset).
      const wrote = writeConfig({ enableSecurityLock: false, securityLockPassword: '', securityLockQuestion: '' })
      const confirmed = wrote != null && typeof wrote.then !== 'function'
      if (confirmed) {
        // stale marker from a previous failed attempt must not outlive a confirmed write
        clearLockResetMarker(getMarkerDir ? getMarkerDir() : null)
      } else {
        const dir = getMarkerDir ? getMarkerDir() : null
        if (dir) {
          try { writeLockResetMarker(dir, why) } catch (e) { log.error('[SecurityLock] 恢复标记写入失败(口令清除可能丢失):', e) }
        }
        log.error('[SecurityLock] 回退写配置被门禁跳过(config.json 不可读)——已落恢复标记,下次启动补写')
      }
    } catch (e) { log.error('[SecurityLock] 回退写配置失败', e) }
    try { showMainOrLock() } catch (e) { log.error('[SecurityLock] 回退显示主窗失败', e) }
  }

  function lockAppNow () {
    // c-wave fix (2026-10-13): the intent set + main-window hide + lock-window build now share
    // one try. Previously a throw between `lockingIntent = true` and the lockWin build (e.g.
    // hide() on a main window that a racing quit had already destroyed) left the intent latched
    // with NO lock window — isLocked() stuck true, main window hidden, no unlock surface: the
    // whole app was wedged. Any throw on this path now takes the same availability-beats-the-lock
    // fallback as a failed load (rolls the intent back, restores the main window).
    try {
      lockingIntent = true // engaged BEFORE the window exists: no unlock gate opens during the build/rebuild gap
      const win = getMainWindow()
      // a dying/destroyed main window must not abort the lock build — skip hide/send, keep going
      if (win && !win.isDestroyed()) win.hide()
      // Broadcast the locked state to the renderer (ui.isLocked) — this was never sent before; the renderer's subscription was a dead channel
      if (win && !win.isDestroyed()) win.webContents.send('security-lock-on')
      // d-wave fix (2026-10-14): hide the quick-add window too — it stayed visible while locked,
      // so typed input kept flowing into it and the submit path was silently rejected by the
      // lock gate (input loss with zero feedback). Same precedence index.js:88 already applies
      // to summoning: the quick-add surface must not exist while locked.
      try { require('./quick-add').hide() } catch { /* best-effort: lock must not depend on quick-add */ }
      // W72-F2 (2026-11-21, LOW): the tomato-float window is always-on-top and keeps rendering
      // task content ABOVE the lock screen. Hide it too, mirroring the quick-add best-effort
      // pattern. Restore-on-unlock is visibility-aware: only a float that was visible before the
      // lock is re-shown (a deliberately closed float must not pop open on unlock). Note
      // tomato-float.hide() persists the user-closed marker across restarts — acceptable: a quit
      // while locked leaves the float closed, and any explicit user open (show()) clears it.
      try {
        const tomatoFloat = require('./tomato-float')
        tomatoFloatHiddenByLock = !!tomatoFloat.isVisible() && (() => { try { tomatoFloat.hide() } catch { return false } return true })()
      } catch { tomatoFloatHiddenByLock = false /* lock must not depend on the float */ }
      if (lockWin && !lockWin.isDestroyed()) { lockWin.focus(); return }
      lockWin = new BrowserWindow({
      width: 400, height: 260, frame: false, resizable: false, closable: false,
      alwaysOnTop: true, skipTaskbar: false,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true, nodeIntegration: false
      }
    })
    // i18n values are HTML-escaped before interpolation + the data: URL carries a CSP: although the lock screen only interpolates static copy,
    // the data: origin becomes an injection point the moment dynamic content sneaks in — escaping is the last line of defense
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
    const html = `<!doctype html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
    <style>
    body{margin:0;height:100vh;display:flex;flex-direction:column;justify-content:center;align-items:center;
      font-family:"Microsoft YaHei",system-ui,sans-serif;background:#1c2531;color:#e8eaed;gap:12px}
    .t{font-size:15px;letter-spacing:2px}
    input{width:220px;padding:8px 10px;border-radius:6px;border:1px solid #3a4150;background:#232b38;
      color:#e8eaed;font-size:14px;outline:none;text-align:center}
    input:focus{border-color:#0f9d8f}
    button{margin-top:4px;padding:7px 26px;border:0;border-radius:6px;background:#0f9d8f;color:#fff;
      font-size:14px;cursor:pointer}
    button:hover{filter:brightness(1.1)}
    .err{color:#f56c6c;font-size:12px;height:16px}
  </style></head><body>
    <div class="t">${esc(i18n.mt('lockTitle'))}</div>
    <input id="pw" type="password" placeholder="${esc(i18n.mt('lockPlaceholder'))}" autofocus>
    <div class="err" id="err"></div>
    <button id="go">${esc(i18n.mt('lockUnlock'))}</button>
    <script>
      const pw = document.getElementById('pw'), err = document.getElementById('err')
      async function tryUnlock () {
        err.textContent = ''
        const ok = await window.todoAPI.verifyLockPassword(pw.value)
        if (ok) { await window.todoAPI.unlockApp() } else { err.textContent = ${jsStr(i18n.mt('lockWrongPassword'))} }
      }
      document.getElementById('go').onclick = tryUnlock
      pw.addEventListener('keydown', e => { if (e.key === 'Enter') tryUnlock() })
      pw.focus()
    </script>
  </body></html>`
    // 加载失败双保险:loadURL promise reject + did-fail-load 事件,任一触发都走禁用锁回退(幂等)
    let lockLoadFailed = false
    const onLockLoadFail = (why) => { if (lockLoadFailed) return; lockLoadFailed = true; lockLoadFailedFallback(why) }
    // Navigation lockdown (depth defense, 2026-09-11 security review): the lock page is a one-shot
    // data: URL — no navigation or popup may ever originate from it. The other three windows all have
    // guards; this one was the gap.
    lockWin.webContents.on('will-navigate', e => e.preventDefault())
    lockWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    lockWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(e => {
      const msg = (e && e.message) || ''
      if (/(-3|ERR_ABORTED|aborted)/i.test(msg)) return // benign interruption, see did-fail-load filter
      onLockLoadFail('loadURL: ' + msg)
    })
    // Only real main-frame failures may disable the lock: ERR_ABORTED (-3) is a benign interruption
    // (window destroyed / superseded mid-load, e.g. quit race) and must not wipe the user's password.
    // Signature: (event, errorCode, errorDescription, validatedURL, isMainFrame) — isMainFrame is the 5th.
    lockWin.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return
      onLockLoadFail('did-fail-load: ' + code + ' ' + desc)
    })
    lockWin.webContents.on('did-finish-load', () => { lockCrashRebuilds = 0 })
    // Renderer-crash self-heal (2026-09-11 P1): the main window (index.js:319), float (tomato-float.js:158)
    // and quick-add (quick-add.js:61) all self-heal a crashed renderer — the lock window was the only one
    // without it. A crashed lock renderer used to leave a white-screen lockWin with isLocked() stuck true
    // and the main window hidden forever. Rebuild the lock window (up to 3×); beyond the cap, take the same
    // disable-lock fallback as a failed load — availability beats the lock.
    lockWin.webContents.on('render-process-gone', (_e, details) => {
      const act = crashSelfHealAction({ reason: details && details.reason, rebuilds: lockCrashRebuilds })
      if (act === 'ignore') return
      // P1 2026-10-09: during app quit the teardown kills renderers as a side effect — a 'rebuild'
      // armed here fires 300ms later into a dead app; the data: URL load then fails and
      // lockLoadFailedFallback PERMANENTLY wiped the user's lock password (availability fallback
      // firing on a non-failure). Same guard as windows.js:189's `if (isQuitting()) return`.
      if (typeof isQuitting === 'function' && isQuitting()) {
        log.warn('[SecurityLock] 锁屏窗渲染进程退出期销毁,跳过自愈:', details && details.reason)
        return
      }
      log.error('[SecurityLock] 锁屏窗渲染进程崩溃:', details && details.reason, '→', act)
      try { if (lockWin && !lockWin.isDestroyed()) lockWin.destroy() } catch { /* already gone */ }
      lockWin = null
      if (act === 'rebuild') {
        lockCrashRebuilds++
        setTimeout(() => {
          // double-check: the quit may have started during the 300ms arm window
          if (typeof isQuitting === 'function' && isQuitting()) { log.warn('[SecurityLock] 重建定时器命中退出期,放弃重建'); return }
          try { lockAppNow() } catch (e) { log.error('[SecurityLock] 锁窗重建失败', e) }
        }, 300)
      } else {
        lockCrashRebuilds = 0
        lockLoadFailedFallback('lock window renderer crashed beyond rebuild cap')
      }
    })
    lockWin.on('closed', () => { lockWin = null })
    } catch (e) {
      // A throw between the intent latch and a usable lockWin must never wedge the app: roll the
      // intent back and restore the main window via the existing availability fallback.
      lockLoadFailedFallback('lockAppNow build threw: ' + (e && (e.message || e)))
    }
  }

  function unlockAppNow () {
    lockingIntent = false
    if (lockWin && !lockWin.isDestroyed()) { try { lockWin.destroy() } catch {} }
    lockWin = null
    // Symmetric unlock broadcast: locking sends security-lock-on; unlocking also notifies the renderer to clear ui.isLocked (previously a one-way dead state)
    try {
      const w = getMainWindow()
      if (w && !w.isDestroyed()) w.webContents.send('security-lock-off')
    } catch (e) { /* main window gone */ }
    // W72-F2: restore the tomato-float only if the lock hid it (same restore-on-unlock shape as
    // showMainOrLock restoring the main window below).
    if (tomatoFloatHiddenByLock) {
      tomatoFloatHiddenByLock = false
      try { require('./tomato-float').show() } catch { /* best-effort */ }
    }
    getMainWindow() // Ensure the main window exists (creation/focus side effects inside); showMainOrLock handles visibility
    showMainOrLock()
  }

  // W19 (2026-10-30): verifyLockPassword used to readConfig() on EVERY unlock attempt — same
  // ~1.5s synchronous AV-lock backoff D18 already removed from isLocked(). Cache the raw
  // `securityLockPassword` STORED STRING (not the decrypted secret) with the same TTL + write-version
  // invalidation as cachedLockFlag: config-store bumps _writeVersion on every successful writeConfig,
  // so a password change / the disable-lock fallback wipe (both writeConfig) invalidates IMMEDIATELY.
  // Only the opaque stored string is cached — decryption and comparison still run per attempt, and
  // nothing plaintext ever sits in memory longer than the compare needs.
  function cachedStoredPassword () {
    let version = null
    try { version = configVersion() } catch { /* no version source: TTL-only */ }
    const now = Date.now()
    if (now - pwCache.at < LOCK_FLAG_TTL_MS && (version === null || version === pwCache.version)) return pwCache.value
    const v = String(readConfig().securityLockPassword || '')
    pwCache = { value: v, version, at: now }
    return v
  }
  let pwCache = { value: '', version: -1, at: 0 }

  function verifyLockPassword (plain) {
    const stored = cachedStoredPassword()
    let expected = stored
    try {
      if (stored.startsWith('enc1:')) {
        const { safeStorage } = require('electron')
        expected = safeStorage.decryptString(Buffer.from(stored.slice(5), 'base64'))
        // W72-F2 (2026-11-21, LOW-M): an enc1: value that decrypts to the EMPTY string used to
        // fall through to the `!expected` no-password branch below and verify TRUE for any input
        // — a silent fail-open (e.g. a DPAPI reset producing garbage that happens to decrypt to
        // '', or an empty-plaintext secret ever stored). Treat it exactly like the decrypt-throw
        // failure path already made fail-closed in R3/U-12: log + disable-lock fallback.
        if (expected === '') {
          throw new Error('enc1: stored password decrypted to empty string')
        }
      } else if (stored.startsWith('plain:')) {
        expected = stored.slice(6) // plaintext fallback when safeStorage is unavailable: unlocking must symmetrically strip the prefix (P0-3 fix)
      }
    // R3-stability / U-12 (2026-09-26, SEMANTIC CHANGE — was intentional fail-open 2026-09-10 P1):
    // a decrypt failure used to set expected='' so ANY input unlocked while enableSecurityLock stayed
    // true — a silent fail-open after a DPAPI reset / profile migration / config copy. Now: verify
    // FAILS (no arbitrary input unlocks a nominally locked app) and the same disable-lock fallback as
    // a failed load runs — lock disabled, password cleared (atomic write), main window restored. The
    // user must re-set a password; the decrypt failure is unrecoverable by design, so the availability
    // philosophy is preserved via an explicit, logged one-time reset instead of a silent bypass.
    } catch (e) {
      log.error('[SecurityLock] safeStorage 解密失败 — 回退到禁用锁+强制重设密码:', e)
      lockLoadFailedFallback('stored password undecryptable (safeStorage failure)')
      return false
    }
    // When no password has ever been set, any input unlocks (avoid a permanent lockout)
    if (!expected) return true
    // C8 (P3 2026-10-02): length short-circuit BEFORE any buffer allocation — an attacker-supplied
    // megabyte-length `plain` used to allocate attacker-sized Buffers on every verify attempt
    // (memory-pressure DoS per IPC call). No real password exceeds 1024 chars; the lock screen
    // input is a short password field.
    const plainStr = String(plain)
    if (plainStr.length > 1024 || expected.length > 1024) return false
    // M-9 (2026-09-20): the plain === compare leaked the password length/prefix byte-by-byte
    // through timing. Same constant-time pattern as lan-sync-bootstrap's pairing-code check:
    // length equality first (not secret), then timingSafeEqual over equal-length buffers.
    const a = Buffer.from(plainStr)
    const b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  /** Verify the sender comes from the lock-screen window (anti-spoofing for the unlock-app IPC) */
  function isLockWindow (sender) {
    return !!(lockWin && !lockWin.isDestroyed() && sender === lockWin.webContents)
  }

  /** Bring the lock-screen window to the front while locked (used by the lock branch of showMainOrLock) */
  function focusLock () {
    if (lockWin && !lockWin.isDestroyed()) lockWin.focus()
  }

  return { isLocked, lockAppNow, unlockAppNow, verifyLockPassword, isLockWindow, focusLock }
}

// M8B fix 7 (P3): JSON.stringify alone is NOT safe inside an inline <script> — a copy string
// containing `</script>` closes the script block mid-literal (and `<!--` opens an HTML comment
// trick). Escape `<`, `>`, `/`, `&` and line separators as \uXXXX AFTER stringify: the JSON
// literal survives intact while the raw sequence never appears in the document. Module-level
// so the escaping contract is directly unit-testable (lockWin build needs Electron).
const jsStr = s => JSON.stringify(String(s)).replace(/[<>/&\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))

module.exports = { createSecurityLock, crashSelfHealAction, allowWithinRate, jsStr, lockResetMarkerPath, writeLockResetMarker, readLockResetMarker, clearLockResetMarker, recoverPendingLockReset, LOCK_RESET_MARKER_NAME }
