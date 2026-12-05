/** Simple KV config store (config.json) inside userData — moved verbatim from index.js (content unchanged) */
const path = require('path')
const fs = require('fs')
// Resolved at module load (test harnesses stub electron via require interception at load time);
// try/catch keeps the module requireable from plain Node unit tests (they point configFile at a
// temp dir via __setConfigDir and never touch userData).
let _app = null
try { _app = require('electron').app } catch { /* plain node */ }

// P2-3 (maint/dw 2026-09-23): the factory shortcut table moved to shared/shortcut-defaults.mjs —
// single source with the renderer's restore-defaults button (which used to carry a drifted
// hand-copied literal that re-enabled 1 global hotkey + 4 in-app shortcuts on reset+save).
const { DEFAULT_SHORTCUTS } = require('../../shared/shortcut-defaults.mjs')
// electron is resolved at module load (see top); __setConfigDir lets plain-Node unit tests point
// configFile at a temp dir without any electron dependency.
let _configDirOverride = null
function __setConfigDir (dir) { _configDirOverride = dir } // test-only
function configFile () { return path.join(_configDirOverride || _app.getPath('userData'), 'config.json') }
// P2 2026-09-20: when the unreadable config could NOT be quarantined (rename to .bad failed —
// AV/lock/permission), a subsequent writeConfig() would merge defaults over the still-in-place
// file and clobber whatever readable state it held. `_readFailed` gates writes off until the next
// SUCCESSFUL read path clears it (the file became readable/quarantined again).
let _readFailed = false
function isReadFailed () { return _readFailed }
// Round-3 stability (2026-09-26): a successful quarantine (rename to .bad) used to be fully
// silent — the security lock stayed off and user settings reset for the session with no
// user-visible notice anywhere. Record the event and let the app consume it (read-and-clear)
// at startup to surface one notice. Notice-only: the fail-open semantics are unchanged.
let _quarantineNotice = false
function consumeQuarantineNotice () {
  const had = _quarantineNotice
  _quarantineNotice = false
  return had
}
// D10 (2026-09-27): transient IO codes get a short backoff retry BEFORE quarantining — an AV
// scan / EBUSY lock on a perfectly good config.json used to rename it to .bad immediately, and the
// next writeConfig persisted an amputated defaults object while the real config sat orphaned.
// Only JSON parse errors (definitively corrupt content) quarantine immediately.
// D14 C3 (2026-10-02): the D10 budget (~150ms) is far below real AV on-access lock durations
// (100ms-2s+ on Windows), so a HEALTHY config.json under a sustained scan was still renamed to
// .bad — a lock TIMEOUT is not corruption. Two changes:
//   - the retry budget scales to realistic AV locks: 100/200/400/800ms ≈ 1.5s across 5 reads;
//   - exhausting that budget on transient IO sets the read-failed WRITE gate (no clobber of the
//     still-locked file) but does NOT quarantine — the next successful read resumes normally.
const TRANSIENT_READ_CODES = new Set(['EACCES', 'EBUSY', 'EIO', 'EPERM'])
const TRANSIENT_ATTEMPTS = 5
function readBackoffMs (attempt) { return Math.min(100 * Math.pow(2, attempt - 1), 800) } // 100, 200, 400, 800 (≈1.5s total)
// D19-DOM1 (2026-10-02): cap the TOTAL busy spin per fallback wait at 50ms. The old fallback
// spun the FULL backoff slice (up to 800ms, ~1.5s across a read's 4 backoffs) on the main
// thread per read — full-core burn. Honest degrade (D15-C14 contract, restated): without
// Atomics.wait the wait is no longer fully real — each slice spins at most 50ms, so the
// effective retry budget shrinks (worst case ~200ms of the ~1.5s budget) and a read may reach
// the transient-exhausted path sooner. That path is already non-destructive (no quarantine,
// writes gated off, next read resumes) — the degradation is throughput, not honesty.
const FALLBACK_SPIN_CAP_MS = 50
function sleepBackoff (ms, { forceSpin = false, spinCapMs = FALLBACK_SPIN_CAP_MS } = {}) {
  if (!forceSpin) {
    try {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
      return 0
    } catch { /* no SAB/Atomics.wait here: capped busy spin below keeps SOME real delay */ }
  }
  const end = Date.now() + Math.max(0, Math.min(Number(ms) || 0, Number(spinCapMs) || FALLBACK_SPIN_CAP_MS))
  const t0 = Date.now()
  while (Date.now() < end) { /* spin (capped) */ }
  return Date.now() - t0 // elapsed ms, for tests of the cap
}
// W15 (2026-10-25): quarantine decision is DECOUPLED from the read-failure gate. The old
// `if (_readFailed) return` made the gate sticky across failure KINDS: one transient lock
// timeout set _readFailed, and every later parse-error read (definitive corruption, D10's
// own quarantine trigger) then skipped quarantine forever — no .bad, no notice, writes
// permanently gated. A lock timeout must only suppress quarantining AT THE MOMENT of the
// read failure (D14 C3, handled in readConfig); once the file is READABLE again but parses
// as garbage, it must be quarantined like any corrupt file. The skip now keys on the last
// quarantine RENAME failing (file still in place + locked — retrying would fail again over
// live state), which a successful read clears alongside _readFailed.
let _quarantineRenameFailed = false
// W52 F2b: the flag above was cleared only by a SUCCESSFUL read/ENOENT — but it exists precisely
// because no successful read is possible (the file is corrupt/locked), so one transient AV/EBUSY
// lock on the rename silenced every config write for the whole session. A failed rename now arms
// a bounded exponential retry window; past the window the next read retries the quarantine, and
// a successful rename (or read/ENOENT) clears the gate. Past the attempt cap it stays sticky —
// a live lock means retrying forever is churn.
const QUARANTINE_RETRY_BASE_MS = 500
const QUARANTINE_RETRY_MAX_ATTEMPTS = 4
let _quarantineRetryAt = 0
let _quarantineRetryAttempts = 0
function quarantineConfig () {
  // P2 2026-09-20: the rename itself used to be swallowed silently; when it FAILS the unreadable
  // file is still in place, so writes must be gated off (no clobber) instead of proceeding.
  if (_quarantineRenameFailed) {
    // W52 F2b: hold the gate only INSIDE the retry window / under the attempt cap.
    if (_quarantineRetryAttempts >= QUARANTINE_RETRY_MAX_ATTEMPTS) return
    if (Date.now() < _quarantineRetryAt) return
    _quarantineRetryAttempts++
  }
  try {
    fs.renameSync(configFile(), configFile() + '.bad')
    _readFailed = false
    _quarantineRenameFailed = false
    _quarantineRetryAt = 0
    _quarantineRetryAttempts = 0
    // Round-3 stability (2026-09-26): a SUCCESSFUL quarantine was the one fully silent path —
    // only the failed rename logged. Warn here too and raise the user-visible notice flag.
    _quarantineNotice = true
    console.warn('[config-store] unreadable config.json quarantined as config.json.bad — previous settings preserved there; security lock disabled until re-enabled')
  } catch (renameErr) {
    console.warn('[config-store] quarantine of unreadable config.json failed:', renameErr && renameErr.message, '- writes are gated off until a read succeeds (bounded retry armed)')
    _readFailed = true
    _quarantineRenameFailed = true
    _quarantineRetryAttempts = Math.max(1, _quarantineRetryAttempts) // the pre-gate already counted this consumed retry
    _quarantineRetryAt = Date.now() + QUARANTINE_RETRY_BASE_MS * Math.pow(2, _quarantineRetryAttempts - 1)
  }
}
function readConfig () {
  let transientExhausted = false
  for (let attempt = 0; attempt < TRANSIENT_ATTEMPTS; attempt++) {
    if (attempt > 0) sleepBackoff(readBackoffMs(attempt))
    let raw = null
    let readErr = null
    try { raw = fs.readFileSync(configFile(), 'utf8') } catch (e) { readErr = e }
    if (readErr) {
      // Only a genuinely missing file is a first install — return defaults silently.
      if (readErr.code === 'ENOENT') { _readFailed = false; _quarantineRenameFailed = false; _quarantineRetryAt = 0; _quarantineRetryAttempts = 0; return { shortcutKeySettings: { ...DEFAULT_SHORTCUTS } } }
      // D10: transient IO (AV scan / EBUSY lock) — retry before giving up; the file may be fine.
      if (TRANSIENT_READ_CODES.has(readErr.code)) { transientExhausted = attempt === TRANSIENT_ATTEMPTS - 1; continue }
      break // non-transient IO (e.g. EISDIR): quarantining is the only path forward
    }
    try {
      const c = JSON.parse(raw)
      // Fill in defaults key by key: replacing only when the whole object is missing would make old configs miss later-added keys (settings page shows "not set")
      c.shortcutKeySettings = { ...DEFAULT_SHORTCUTS, ...(c.shortcutKeySettings || {}) }
      // 旧默认值一次性迁移:存量化配置里还钉着冲突键 ctrl+shift+a 的搬到新默认
      if (c.shortcutKeySettings.quickAddGlobal === 'ctrl+shift+a') c.shortcutKeySettings.quickAddGlobal = DEFAULT_SHORTCUTS.quickAddGlobal
      _readFailed = false
      _quarantineRenameFailed = false
      _quarantineRetryAt = 0
      _quarantineRetryAttempts = 0
      return c
    } catch (e) {
      // D10: JSON parse error = the content is definitively corrupt — quarantine immediately
      // (no retry; a re-read will not heal it).
      break
    }
  }
// 2026-09-10 P2: other failures used to fall through to fresh-install defaults — and the next
// writeConfig() persisted that amputated object, permanently resetting winBounds/locale/lock.
// Keep the evidence instead. D14 C3: transient IO exhausted = file likely HEALTHY but locked —
// do NOT rename it aside; set the read-failed gate and return defaults for this session.
// JSON parse error / non-transient IO: quarantine to .bad (genuine corruption or unopenable path).
  if (transientExhausted) {
    _readFailed = true
    console.warn(`[config-store] config.json stayed locked (${TRANSIENT_ATTEMPTS} attempts, ~1.5s backoff) — treating as AV/lock contention, NOT quarantining; writes gated off until a read succeeds`)
    return { shortcutKeySettings: { ...DEFAULT_SHORTCUTS } }
  }
  quarantineConfig()
  return { shortcutKeySettings: { ...DEFAULT_SHORTCUTS } }
}
// P2 2026-09-19 single-flight write queue: writes go through one serialization gate so read-modify-
// write cycles can never interleave or reorder. Today the write body is fully synchronous, which
// already serializes on Node's single thread — the inline fast path preserves that (the file is on
// disk before writeConfig returns, and sync try/catch callers keep working) while the `_pending`
// guard + promise chain make the single-flight guarantee explicit and hold if the write ever gains
// an await. Additionally, a failed write no longer leaves config.json.tmp residue.
let _pending = 0
let _writeChain = Promise.resolve()
// D6 P2 (2026-09-21): prototype-pollution-safe merge. Object.assign SETS properties — an own
// '__proto__' key on the patch (arriving via JSON.parse from a hostile config/renderer channel)
// rewrites the target's prototype instead of landing as data. Spread + hasOwn copy loop DEFINE
// properties instead: '__proto__' stays an inert own key (and is dropped outright below).
function mergeConfig (base, patch) {
  // Spread = DefineOwnProperty: even if base somehow carries an own '__proto__' key it lands as
  // inert data, never as a prototype write.
  const c = { ...base }
  if (patch && typeof patch === 'object') {
    for (const k of Object.keys(patch)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue // own-key filter
      // W26 fix (2026-11-01): readConfig() back-fills DEFAULT_SHORTCUTS into shortcutKeySettings
      // key-by-key (line ~113), so the post-read base always carries the FULL shortcut table —
      // a partial writeConfig({shortcutKeySettings:{oneKey}}) then wholesale-replaced that object
      // here, silently resetting every omitted custom shortcut to its factory default on the next
      // read (and re-registering it via applyShortcuts). shortcutKeySettings is the ONLY nested key
      // readConfig back-fills (winBounds/locale/lock are flat), so merge ONE level deep for it:
      // a plain-object patch over a plain-object base merges per key; anything else keeps the
      // replace semantics. The same own-key filter applies inside the nested merge.
      if (k === 'shortcutKeySettings' &&
          c[k] && typeof c[k] === 'object' && !Array.isArray(c[k]) &&
          patch[k] && typeof patch[k] === 'object' && !Array.isArray(patch[k])) {
        const merged = { ...c[k] }
        for (const sk of Object.keys(patch[k])) {
          if (sk === '__proto__' || sk === 'constructor' || sk === 'prototype') continue
          merged[sk] = patch[k][sk]
        }
        c[k] = merged
        continue
      }
      c[k] = patch[k]
    }
  }
  return c
}
function writeConfig (patch) {
  // P2 2026-09-20: read-failure gate — the unreadable config is still on disk (quarantine rename
  // failed); merging defaults into a write would destroy the last readable state. Skip the write;
  // the next successful readConfig() clears the gate and normal writes resume.
  if (_readFailed) {
    console.warn('[config-store] writeConfig skipped: config.json is unreadable and could not be quarantined (preserving on-disk state)')
    return null
  }
  const exec = () => {
    // D6 P2 (2026-09-21): mergeConfig replaces Object.assign — prototype-pollution-safe (see above).
    const base = readConfig()
    // C3 (2026-10-02): the read-failure gate was consulted at writeConfig ENTRY only — the inner
    // readConfig() can itself discover corruption mid-write (transient-IO budget exhausted, or a
    // quarantine rename that fails) and set _readFailed, yet the old code persisted
    // defaults+patch anyway, clobbering the very on-disk state the gate exists to protect.
    // Re-consult the flag AFTER the inner read: bail with the same degrade contract as the
    // entry gate (return null, write nothing, wait for a successful read to clear the gate).
    if (_readFailed) {
      console.warn('[config-store] writeConfig skipped: the pre-write readConfig failed (corruption/lock) — preserving on-disk state')
      return null
    }
    const c = mergeConfig(base, patch)
    fs.mkdirSync(path.dirname(configFile()), { recursive: true })
    // Atomic write (tmp+rename) — main-ipc-2 fsync fix (2026-09-22): writeFileDurable adds an
    // fsync of the file data before the rename (and a best-effort dir fsync), so a power cut can
    // no longer persist the rename while the new content is still OS-cached-only (a truncated/
    // stale config.json = lost winBounds/locale/security-lock state). The helper owns the tmp
    // lifecycle and guarantees no residue on failure.
    require('./durable-fs').writeFileDurable(configFile(), JSON.stringify(c, null, '\t'))
    _writeVersion++ // D18: bumped on every successful write — security-lock's isLocked cache invalidates against it
    return c
  }
  if (_pending === 0) {
    _pending++
    try { return exec() } finally { _pending-- }
  }
  // Only reachable if exec ever becomes async (it is synchronous today): serialize behind the
  // chain (single-flight). SYNC CONTRACT (D20-C9, do not change the return shape): callers use
  // try/catch around the RETURNED MERGED OBJECT — if this branch is ever taken it returns a
  // Promise instead, breaking that contract, so it is surfaced LOUDLY.
  console.error('[config-store] D20-C9 writeConfig async path taken (_pending > 0) — returning a Promise violates the documented synchronous try/catch contract; investigate the reentrancy')
  const result = _writeChain.then(exec, exec)
  _writeChain = result.then(() => {}, () => {})
  return result
}

// D18 (2026-10-02): monotonic counter bumped on every successful writeConfig. Consumers that
// cache config-derived state (security-lock.js isLocked) compare it to invalidate immediately
// on ANY write path (settings toggle, lock fallback write) instead of re-reading config.json —
// with its up-to-~1.5s AV-lock backoff — on every gated IPC call.
let _writeVersion = 0
module.exports = { readConfig, writeConfig, isReadFailed, consumeQuarantineNotice, DEFAULT_SHORTCUTS, __setConfigDir, sleepBackoff, configWriteVersion: () => _writeVersion }
