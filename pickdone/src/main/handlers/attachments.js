/** Attachment/file domain IPC handlers (pure relocation from index.js registerIpc). */
const fs = require('fs')
const path = require('path')
const i18nM = require('../i18n')
// electron-log exists only inside the packaged app; the CLI bundle has none. Same fallback shape
// as the db-* modules (only used for the "row scan failed, kept every file" warnings below).
let log
try { log = require('electron-log') } catch { log = { warn () {} } }
const attachments = require('../attachments')
const { saveAttachment, attachmentPath, attachDir } = attachments

module.exports = function attachmentHandlers (ctx) {
  const { isLocked, isSafeExternal, getMainWindow, broadcastWhiteNoiseUpdated, notifySyncChange } = ctx
  const { dialog } = require('electron')
  // D6 P2 (2026-09-21): destructive attachment channels are main-window-only, same capability
  // class as the backup channels hardened for this exact threat (compromised aux window).
  const assertMainWindow = require('./shared').makeAssertMainWindow(getMainWindow)
  // W19: cached realpath of the attachment root for open-file containment (the dir never moves
  // mid-process — same one-syscall amortization as protocol.js's realRoot).
  let realAttachRoot = null

  return {
    // --- Attachments (offline localization) ---
    // C12 (2026-09-25): this channel writes into the attachment store from a renderer-supplied
    // payload — same destructive-capability class as delete-file/delete-todo-files (:86/:98),
    // which already gate on assertMainWindow. An aux window (lock screen / float / quick-add)
    // used to be able to upload silently; aligned here.
    'upload-attachment': (e, payload) => { assertMainWindow(e); if (isLocked()) throw new Error('locked'); return saveAttachment(payload) },
    'open-file': async (e, url) => {
      // P2 2026-09-12 locked-state gate: this channel used to open/download even while locked —
      // asymmetric with upload/delete/notification, so a locked app still exfiltrated attachments
      const { shell } = require('electron')
      // W50 F2 (2026-11-13): main-window sender gate — the only channel in this module without it
      // (upload/delete/delete-todo-files all assert). A trapped float window could hand any
      // local:// attachment to shell.openPath (data exfiltration via an OS handler) or open an
      // arbitrary https URL through the openExternal branch below. Lock-state gate stays.
      assertMainWindow(e)
      if (isLocked()) throw new Error('locked')
      if (typeof url !== 'string') return false // F2 2026-09-15: 非字符串 url 此前在 startsWith 处 TypeError;与 save-upload-file-to-download 守卫同款
      if (url.startsWith('local://')) {
        // W17: resolve the case-insensitive fallback BEFORE the missing guard — Chromium
        // lowercased keys rendered fine via the serve boundary's W16 fallback but this path
        // used the RAW name: every open reported missing (one wasted sync round per click)
        // and every delete ENOENT'd. No match → the raw path keeps the original contracts.
        const p = attachments.resolveAttachmentCase(attachmentPath(url.slice(8)))
        // sec-local-protocol parity (W18 fix): the serve boundary (protocol.js:157) 404s internal
        // bookkeeping files (aliases.json, .att-tmp-* atomic-write temps) — but this handler opened
        // them straight via shell.openPath, leaking the LAN alias map (and stale temp bytes) to
        // whatever OS handler claims .json. Same decision, IPC shape: refuse like an unknown scheme.
        if (require('../protocol').isLocalBookkeepingFile(path.basename(p))) return false
        // Missing-file guard (feature: LAN-synced attachments): the metadata row may arrive
        // before the file is pulled over. Structured result -> renderer toasts "not yet
        // synced" instead of a raw open failure. P1-8 (2026-09-19 UX review): the missing key
        // also kicks a best-effort immediate sync round, so the targeted pull runs now instead
        // of waiting up to ROUND_INTERVAL_MS for the next periodic round.
        if (!fs.existsSync(p)) {
          try { if (notifySyncChange) notifySyncChange('attachment-missing-open') } catch { /* sync lazy-not-init */ }
          return { missing: true, name: path.basename(p) }
        }
        // W19 (2026-10-30) symlink containment, sec-local-protocol parity: the serve boundary
        // (protocol.js:145-156) realpath-compares BOTH sides before serving — but this handler
        // handed the lexically-contained path straight to shell.openPath. A symlink inside the
        // attachment store pointing at e.g. the user's homedir passed the lexical check and opened
        // the TARGET via whatever OS handler claims the extension. Fail-closed like the protocol:
        // an escaped resolution (or an unresolvable race-torn path) refuses the open.
        try {
          const real = await fs.promises.realpath(p)
          realAttachRoot = realAttachRoot || await fs.promises.realpath(attachDir())
          if (!(real === realAttachRoot || real.startsWith(realAttachRoot + path.sep))) return false
        } catch {
          return false // realpath failed (dangling symlink / vanished between existsSync and here): fail-closed
        }
        // Fault-7 (D12 2026-10-01): shell.openPath resolves with an ERROR STRING ('' = success) —
        // the old fire-and-forget `shell.openPath(p); return true` discarded it and claimed
        // success even when the OS refused the open (no association / blocked file / removed
        // drive). Await the resolution: success keeps the boolean `true`, failure returns a
        // structured { ok:false, error } (mirrors the missing-file shape the renderer already
        // branches on); a rejected promise maps to the same shape instead of a raw IPC error.
        try {
          const openErr = await shell.openPath(p)
          if (openErr) return { ok: false, error: String(openErr), name: path.basename(p) }
          return true
        } catch (err) {
          return { ok: false, error: String((err && err.message) || err), name: path.basename(p) }
        }
      }
      // D11 finding 12-windows parity (fix 2026-10-06): this used to fire-and-forget
      // shell.openExternal — a rejected promise was an UNHANDLED REJECTION in the main
      // process and the channel still returned the pending promise (false success). Route
      // through the shared openExternalSafely helper and return its boolean result.
      if (isSafeExternal(url)) return require('./shared').openExternalSafely(shell, url)
      return false
    },
    // r3 dead-channel removal (2026-09-28): 'download-file-and-open' and
    // 'save-upload-file-to-download' deleted — todoAPI.downloadAndOpen/saveToDownloads had
    // zero renderer callers (open-file serves the live attachment path).
    'delete-file': (e, url, opts) => {
      assertMainWindow(e) // D6 P2 (2026-09-21): destructive channel, main-window-only like backup write
      if (isLocked()) throw new Error('locked')
      if (typeof url !== 'string') return false // F2 2026-09-15: 同 open-file/download-file 的 typeof 守卫(此前 startsWith TypeError)
      // C6 (2026-09-25): a non-local:// url used to fall through to `return true` — the caller
      // was told "deleted" while nothing was (and could never be) deleted. open-file /
      // download-file-and-open already answer false for unknown schemes; same honesty here.
      if (!url.startsWith('local://')) return false
      // B5 (2026-10-02): url.slice(8) is still PERCENT-ENCODED, but the device-local alias map
      // is keyed by DECODED names (lan-sync/att-transfer.js decodes before setAlias). Passing
      // the encoded key to deleteAlias meant a conflict-renamed attachment (alias keyed by the
      // decoded name) never had its alias dropped — the stale entry kept resolving the dead key
      // forever and the missing-file guard could never re-pull the original. Decode ONLY for the
      // alias delete (attachmentPath already decodes internally; decoding here too would
      // double-decode names that legitimately contain '%'), with attachmentPath's same fallback
      // (malformed encoding falls back to the raw key).
      const key = url.slice(8)
      // F2 (2026-10-15): shared-reference guard BEFORE any unlink — deleting task A's attachment
      // entry used to unlink the physical file by key alone, but the same `local://` key can be
      // referenced by OTHER todo rows (copy/paste of an entry, repeat templates, a hand-edited
      // row): task B's only copy died silently. Scan every live row's image/files metadata; if
      // another row still references the key, refuse with a structured message (the file stays).
      // `opts.force` bypasses (parity with the CLI's `--force`). The renderer already re-checks
      // its own store row before calling (EditPanel deleteFromDisk), and the row flush lands
      // during the undo-toast window, so by the time this runs a surviving reference is a REAL
      // other-task reference. A db scan failure now REFUSES (fail-closed): it used to be
      // fail-open, i.e. rows=null silently skipped the check and the unlink went ahead on a
      // transient read error. A refusal is retryable (or forceable); an unlinked shared file is
      // gone. The alias map is keyed by the DECODED name (B5), so the reference scan uses the
      // decoded key too.
      let aliasKey = key
      try { aliasKey = decodeURIComponent(key) } catch { /* malformed encoding: use raw (matches attachmentPath) */ }
      // sec-local-protocol parity (W18 fix): same bookkeeping guard as the serve boundary
      // (protocol.js:157) — before this, a local://aliases.json / .att-tmp-* url deleted the
      // internal alias map or an in-flight atomic-write temp straight via unlinkSync. Refuse
      // honestly (false = "nothing deleted", same shape as the unknown-scheme path above).
      if (require('../protocol').isLocalBookkeepingFile(path.basename(aliasKey))) return false
      if (!(opts && opts.force)) {
        let rows
        try { rows = ctx.dbm.call('getAll', { deleted: null }) || [] } catch (err) {
          throw new Error('delete-file refused: could not verify other references to "' + path.basename(aliasKey) + '" (' + String((err && err.message) || err) + '); retry, or pass force')
        }
        const refs = attachments.findKeyRefs(aliasKey, rows)
        if (refs.length) {
          const tasks = [...new Set(refs.map(r => String(r.taskId)))]
          throw new Error('delete-file refused: "' + path.basename(aliasKey) + '" is still referenced by ' + tasks.length + ' other task row(s) (' + tasks.join(', ') + ')')
        }
      }
      // W17: same case-fallback as open-file above — deleting a lowercased-key row must hit the
      // real on-disk name instead of ENOENT (no match → raw path, ENOENT stays idempotent-success).
      try { fs.unlinkSync(attachments.resolveAttachmentCase(attachmentPath(key))) } catch (err) {
        // Already-gone is success (idempotent delete); anything else is a real failure
        if ((err && err.code) !== 'ENOENT') throw new Error('delete-file failed: ' + String((err && err.message) || err))
      }
      // LAN conflict alias cleanup: when the deleted file was the `name-1` conflict-rename
      // target (aliased from the row's original local://key), drop the alias too — otherwise
      // the stale entry keeps resolving the dead key to the now-missing renamed file and the
      // missing-file guard can never re-pull the original key.
      try { require('../attachments').deleteAlias(aliasKey) } catch { /* best-effort */ }
      return true
    },
    'delete-todo-files': (e, taskId) => {
      assertMainWindow(e) // D6 P2 (2026-09-21): destructive channel, main-window-only like backup write
      if (isLocked()) throw new Error('locked')
      const dir = attachDir()
      const { ownsAttachmentFile, filterSharedAttachmentFiles } = require('./shared')
      // W30 (P2, F2 follow-up): shared-reference guard — the single delete-file channel refuses to
      // unlink a key another row still references (F2 2026-10-15), but this bulk path unlinked by
      // ownership alone, so a copy-pasted / repeat-template-shared file died with the first caller.
      // No exclusion here (parity with delete-file: a surviving reference in ANY row — including
      // this task's own, which the renderer splices+flushes before calling — keeps the file).
      // A failed row scan keeps EVERY file (filterSharedAttachmentFiles treats rows=null as
      // "unknown"): the row delete still completes, the files stay as orphans for the orphan
      // audit. Deleting a file another row references is unrecoverable; an orphan is not.
      let rows = null
      try { rows = ctx.dbm.call('getAll', { deleted: null }) || [] } catch (err) { rows = null; log.warn('[attachments] row scan failed; keeping every attachment file of', String(taskId) + ':', err && err.message) }
      const doomed = filterSharedAttachmentFiles(
        fs.readdirSync(dir).filter(f => ownsAttachmentFile(f, String(taskId))),
        { rows }
      )
      const failures = []
      for (const f of doomed) {
        try { fs.unlinkSync(path.join(dir, f)) } catch (err) { if ((err && err.code) !== 'ENOENT') failures.push(f + ': ' + String((err && err.message) || err)) }
      }
      if (failures.length) throw new Error('delete-todo-files failed: ' + failures.join('; '))
      // Lifecycle (2026-10-02): the bulk unlink must also drop alias-map entries whose target
      // file just died (same cleanup the single delete-file path does per key) — a stale entry
      // keeps resolving the dead key to a missing file and blocks the missing-file re-pull.
      try { attachments.pruneMissingAliases() } catch { /* best-effort */ }
      return true
    },
    // Perf (purge batch): ONE IPC for a batch of purging tasks instead of one delete-todo-files
    // IPC per id (each of which did its own readdir). Same ownership rule, same gates, one
    // readdir for the whole batch. Returns the number of files actually unlinked.
    'delete-todo-files-many': (e, taskIds) => {
      assertMainWindow(e) // D6 P2 (2026-09-21): destructive channel, main-window-only like delete-todo-files
      if (isLocked()) throw new Error('locked')
      if (!Array.isArray(taskIds) || !taskIds.length) return 0
      const idStrs = taskIds.map(String)
      const dir = attachDir()
      const { ownsAttachmentFile, filterSharedAttachmentFiles } = require('./shared')
      // W30 (P2, F2 follow-up): shared-reference guard (see delete-todo-files above). The dying
      // ids ARE excluded — these rows are already committed/purging, so their own references do
      // not count; only OTHER surviving rows keep a file alive. A failed row scan keeps every file.
      let rows = null
      try { rows = ctx.dbm.call('getAll', { deleted: null }) || [] } catch (err) { rows = null; log.warn('[attachments] row scan failed; keeping every attachment file of', idStrs.join(','), ':', err && err.message) }
      const failures = []
      let deleted = 0
      const doomed = filterSharedAttachmentFiles(
        fs.readdirSync(dir).filter(f => idStrs.some(taskId => ownsAttachmentFile(f, taskId))),
        { rows, excludeIds: idStrs }
      )
      for (const f of doomed) {
        try { fs.unlinkSync(path.join(dir, f)); deleted++ } catch (err) { if ((err && err.code) !== 'ENOENT') failures.push(f + ': ' + String((err && err.message) || err)) }
      }
      if (failures.length) throw new Error('delete-todo-files-many failed: ' + failures.join('; '))
      // Same alias-map cleanup contract as delete-todo-files (see its comment above).
      try { attachments.pruneMissingAliases() } catch { /* best-effort */ }
      return deleted
    },
    // Custom white noise: copied into userData/files right after picking (reachable via the local:// protocol with Range support, so it can actually play during focus;
    // the old version returned only an absolute path, which the app:// page could not load → picking was equivalent to not picking). Fixed-name overwrite; the directory keeps only the latest file.
    'select-user-white-noise-audio-file': async (e) => {
      // D7 (2026-09-22, main-ipc-6): main-window + locked-state gates — this channel popped a native
      // file dialog and copied the picked file into attachDir with NEITHER gate, asymmetric with
      // upload-attachment/open-file/delete-file in the same module. The dialog needs human
      // interaction, but gating consistency is the point (D6 hardening follow-up).
      assertMainWindow(e)
      if (isLocked()) throw new Error('locked')
      // win 模块级引用在主窗销毁重建后可能是 null/已销毁:dialog 收到死引用会抛,改 getMainWindow 守卫,
      // 无窗时传 undefined(dialog 以无父窗模式打开,2026-09-09 P2)
      const r = await dialog.showOpenDialog(getMainWindow() || undefined, { properties: ['openFile'], filters: [{ name: i18nM.mt('pickAudio'), extensions: ['mp3', 'wav', 'ogg'] }] })
      if (r.canceled || !r.filePaths[0]) return null
      const src = r.filePaths[0]
      // C5 (2026-09-25): this entry used to copy the picked file into the attachment dir with
      // NO size or quota gate (only upload-attachment had them) — a picked 2GB "audio" file
      // landed on disk unchecked and, before C14, also starved every attachment upload. The
      // stat happens BEFORE the copy: an over-size source is refused with nothing on disk.
      // Caps are the shared ones (attachments-guards.assertWriteAllowed, 50MB/file + 64MB
      // quota, single source with saveAttachment).
      require('../attachments-guards').assertWhiteNoiseCopyAllowed(src, attachments.attachDir())
      const ext = path.extname(src).toLowerCase()
      const key = 'noise-custom' + ext
      // C13 (P3 2026-10-02): close the stat→copy TOCTOU and make the overwrite atomic. The
      // pre-copy stat is advisory only (the source can be swapped between stat and copyFile —
      // exactly the pattern csv-import.js guards with its run-time re-check); the copied BYTES
      // are size-checked post-copy, and the final key appears atomically via tmp+rename so a
      // failed/interrupted copy can no longer leave a truncated file where the player expects
      // a complete audio file. (In-repo precedent: handlers/csv-import.js run-time re-checks.)
      // D21 (P3 2026-10-02): the tmp suffix used to be `.tmp-<pid>-<ts>`, which the D19 crash-residue
      // sweep (attachments.js ATT_TMP_RE /\.att-tmp-\d+-\d+$/) never matched — a crash between
      // copyFile and rename left a PERMANENT uncounted orphan in the attachment dir. Use the same
      // `.att-tmp-<ts>-<rand>` convention as the D20 attach save path so the 24h sweep ages it out.
      const tmpPath = path.join(attachments.attachDir(), key + '.att-tmp-' + Date.now() + '-' + Math.floor(Math.random() * 1e6))
      try {
        await fs.promises.copyFile(src, tmpPath)
        const st = await fs.promises.stat(tmpPath)
        require('../attachments-guards').assertCopiedWhiteNoiseSize(st.size)
        await fs.promises.rename(tmpPath, path.join(attachments.attachDir(), key))
      } catch (copyErr) {
        try { await fs.promises.rm(tmpPath, { force: true }) } catch { /* best-effort cleanup */ }
        throw copyErr
      }
      // 2026-09-10 P2:保存自定义白噪音后广播所有存活窗(渲染端另一代理会加监听,通道名固定);
      // 此前只更新发起窗的本地状态,其他窗(如浮窗)的噪音列表不刷新
      broadcastWhiteNoiseUpdated()
      return { name: path.basename(src), key }
    },
    // r3 dead-channel removal (2026-09-28): 'mime-get-type' deleted — todoAPI.mimeByType had
    // zero renderer callers; protocol.attachmentMimeFor stays the single mime table.
  }
}
