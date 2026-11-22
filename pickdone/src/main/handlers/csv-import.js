/** CSV import IPC handlers (pure relocation from index.js registerIpc). */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { Worker } = require('worker_threads')
// electron is unavailable when this module is loaded outside Electron (unit tests) — tolerate
let app = null
try { ({ app } = require('electron')) } catch { /* plain node */ }
const i18nM = require('../i18n')
const fixUtil = require('../fix-util')
const scheduler = require('../scheduler')
const appAudit = require('../audit')
const { makeAssertMainWindow } = require('./shared')
// C8 (2026-10-09, W36): log-isolation at MODULE LOAD — the old inline require ran AFTER the warn
// it accompanied, so under TODO_DB_DIR/TODO_USER_DATA_DIR the first warn leaked into the REAL
// user log (exact pattern per tomato-announce.js / backup.js).
require('../log-isolation')
// Injectable-safe logger: electron-log is present in the app and unit-test node_modules; plain
// environments without it degrade to a null logger (same posture as the old inline try/require).
const log = (() => { try { return require('electron-log') } catch { return null } })()

// Parsing (detectFormat + rowsToItems) of a <=20MB CSV can freeze the main thread
// for seconds on six-figure-row exports (all window IPC + reminder scheduling stall).
// The parse runs in a worker thread; importItems (DB writes) stays in the main
// process because it shares the app database via cli/lib.js.
const IMPORT_WORKER_TIMEOUT_MS = 30000
// D10 (2026-09-27): worker-stacking guard. Timeout abandons a parse worker with only a best-effort
// terminate() (which cannot force-reclaim a worker stuck in a structured clone), and nothing
// bounded concurrency — repeated pathological previews accumulated unreclaimable threads + buffers.
// Two caps: at most IMPORT_MAX_OUTSTANDING parses in flight (a new one is refused with a coded BUSY
// error), and a circuit breaker after IMPORT_MAX_LEAKED timed-out workers (terminate() could not
// reclaim them — stop minting new threads for this process lifetime).
const IMPORT_MAX_OUTSTANDING = 2
const IMPORT_MAX_LEAKED = 3
// D17: injectable for unit tests (the leaked-worker cleanup needs a parse that times out fast);
// production behavior is untouched.
let parseTimeoutMs = IMPORT_WORKER_TIMEOUT_MS
function __setParseTimeoutMs (ms) { parseTimeoutMs = Number(ms) > 0 ? Number(ms) : IMPORT_WORKER_TIMEOUT_MS }
const outstandingWorkers = new Set()
const leakedWorkers = new Set()
let _lastWorkerRun = null // D18 test seam: { timedOut, exitCode } of the most recent parse worker
function __lastRunStats () { return _lastWorkerRun }
function __workerRegistry () { return { outstanding: outstandingWorkers.size, leaked: leakedWorkers.size } } // test seam
function __resetWorkerRegistry () { outstandingWorkers.clear(); leakedWorkers.clear() } // test-only

function logTerminationFailure (err) {
  // W36: isolation is installed at module load (top of file) — this warn can never precede it.
  try { log && log.warn && log.warn('[Import] parse worker terminate() failed', err) } catch { /* no logger available */ }
}

function runImportParse (text, format = 'auto') {
  // D10: concurrency + leak caps before minting a new thread (coded error, same '[CODE] msg'
  // convention as the worker failure path so the renderer can show friendly copy).
  if (outstandingWorkers.size >= IMPORT_MAX_OUTSTANDING) {
    const e = new Error('[BUSY] import: another CSV parse is still in flight — wait for it to finish')
    e.code = 'BUSY'
    return Promise.reject(e)
  }
  if (leakedWorkers.size >= IMPORT_MAX_LEAKED) {
    const e = new Error('[BUSY] import: too many unreclaimable parse workers (repeated timeouts) — restart the app to import again')
    e.code = 'BUSY'
    return Promise.reject(e)
  }
  return new Promise((resolve, reject) => {
    let settled = false
    let timedOut = false
    // D18 (2026-10-02): finish() used to terminate() the worker on EVERY path — including the
    // success resolve — so a successful parse still killed its thread mid-teardown (exit code 1,
    // masked by the settled guard). A success now lets the worker exit naturally; only timeouts
    // and error paths terminate.
    const finish = (fn, arg, terminate = true) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      outstandingWorkers.delete(worker)
      if (timedOut) {
        // D10: this worker is (at best) terminating asynchronously and may be clone-stuck — count
        // it against the leak breaker so unbounded thread accumulation is impossible.
        leakedWorkers.add(worker)
      }
      if (terminate) {
        // H7 (2026-09-12): terminate() is async and can reject (e.g. while the worker is stuck in a
        // structured-clone of a huge buffer) — an unhandled rejection here would crash the main process.
        // It still cannot FORCE-reclaim such a worker (structural V8 limitation: a clone in flight is not
        // interruptible; the 30s timeout abandons the thread to the OS at app exit) — logged, not hidden.
        try { Promise.resolve(worker.terminate()).catch(err => logTerminationFailure(err)) } catch (err) { logTerminationFailure(err) }
      }
      fn(arg)
    }
    // Packaged: prefer the extraResources copy (worker bootstrap from inside asar is a historical
    // minefield). Dev: process.resourcesPath points at node_modules/electron/dist/resources which has
    // no src/main — resolve from the source tree instead (2026-09-12 release review P2).
    const workerEntry = process.resourcesPath && app.isPackaged
      ? path.join(process.resourcesPath, 'src', 'main', 'import-worker.js')
      : path.join(__dirname, '..', 'import-worker.js')
    const worker = new Worker(workerEntry, { workerData: { text, format } })
    outstandingWorkers.add(worker) // D10: tracked so concurrent parses are capped
    const timer = setTimeout(() => { timedOut = true; finish(reject, new Error('import: parse worker timed out after ' + parseTimeoutMs + 'ms')) }, parseTimeoutMs)
    worker.on('message', m => {
      if (m && m.ok) finish(resolve, m, false) // D18: success — no terminate, natural exit
      else {
        // H8 (2026-09-12): Electron's invoke() rejection serialization strips custom Error props
        // (only name+message survive the context bridge), so a bare perr.code never reaches the
        // renderer. Encode the code INTO the message ('[CODE] original') — the renderer branches
        // on the prefix to show friendly copy (FORMAT_UNKNOWN / EMPTY_FILE).
        const raw = (m && m.error) || 'import: parse worker failed'
        const perr = (m && m.code) ? new Error('[' + m.code + '] ' + raw) : new Error(raw)
        if (m && m.code) perr.code = m.code // kept for in-process consumers (main-process tests)
        finish(reject, perr)
      }
    })
    worker.on('error', err => finish(reject, err))
    worker.on('exit', code => {
      // D17: a worker that was terminate()d on timeout but DID exit is NOT leaked — terminate()
      // reclaimed it. The old registry never removed it, so 3 slow-but-valid parses (each timing
      // out just past the deadline, then exiting cleanly on terminate) permanently tripped the
      // leak breaker and bricked CSV import with [BUSY]. Only a worker that never exits
      // (clone-stuck) keeps counting against the breaker.
      if (timedOut) leakedWorkers.delete(worker)
      _lastWorkerRun = { timedOut, exitCode: code } // D18 test seam: success exits naturally (code 0, no terminate)
      if (code !== 0) finish(reject, new Error('import: parse worker exited with code ' + code))
      // c-wave fix (2026-10-13): a clean exit (code 0) that settled NOTHING (no message, no error)
      // used to leave the promise hanging until the 30s timeout instead of failing fast — the
      // renderer froze on a spinner for a parse that had already died. Reject immediately with a
      // coded error; finish() clears the timeout timer.
      else if (!timedOut) finish(reject, Object.assign(new Error('[WORKER_EXITED] import: parse worker exited without result'), { code: 'WORKER_EXITED' }))
    })
  })
}
/** sha256 of the exact previewed text (TOCTOU guard, fix 2026-09-19): import:run compares the file's
 *  current content hash against the one approved at preview so the user never executes report B having
 *  approved report A when the file changed between the two IPC calls. */
function textHash (text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex')
}

module.exports = function importHandlers (ctx) {
  const { getMainWindow, dbApi, broadcastTodosChanged, log, resyncDbWatch, isLocked } = ctx
  const assertMainWindow = makeAssertMainWindow(getMainWindow)
  // main-ipc wave (2026-09-25): both import channels write the whole task table — symmetric with
  // backup.js's per-channel `if (isLocked()) throw new Error('app is locked')` gate (C-2 class:
  // a compromised float/lock-screen window must not be able to write while the lock is active).
  // The gate throws before any dialog/parse/write work.
  const assertNotLocked = () => { if (isLocked && isLocked()) throw new Error('app is locked') }

  // W19 (2026-10-30): the grant is ONE object, replaced atomically. It used to be two loose
  // variables (lastPickedImportPath / lastPickedImportHash) that a failed preview could clear
  // one-sided: preview A lands {path:A,hash:A}, preview B lands {path:B,hash:B}, A's failure
  // path cleared only the hash → the surviving grant {path:B, hash:''} passed the path gate in
  // import:run but every run failed the !approvedHash check with HASH_MISMATCH until a fresh
  // preview. Object-swap semantics: every failure path wipes the WHOLE grant, and import:run
  // consumes the whole object in one read — no half-cleared states can ever be observed.
  let lastPickedImportGrant = null // { path, hash } — the only legitimate source for import:run

  return {
    // --- CSV import (migrating from other apps): reuses the CLI's cli/import.js engine; both preview and execution go through the main process ---
    // P3 (2026-09-12): expected failures return { ok:false, code, message } instead of throwing —
    // invoke() rejections lose custom Error props across the context bridge, so a thrown code only
    // survived via the '[CODE] message' text hack. null still means "user canceled".
    'import:pick-preview': async (e) => {
      assertMainWindow(e) // H7→H8 fix: must pass the IPC event, not a string label (the string made the guard always-true-reject, killing all CSV imports)
      assertNotLocked()
      const importer = require('../import') // D3 review fix (2026-09-24): engine's in-tree home (src/main/import) — no main->cli reach-back
      const { dialog } = require('electron')
      const r = await dialog.showOpenDialog(getMainWindow() || undefined, {
        title: i18nM.mt('importPickCsv'), properties: ['openFile'], filters: [{ name: 'CSV', extensions: ['csv'] }]
      })
      if (r.canceled || !r.filePaths[0]) return null
      const file = r.filePaths[0]
      lastPickedImportGrant = { path: file, hash: '' } // hash lands only after the read succeeds (W19: single-object grant)
      // 同步 readFileSync 无上限曾把整个主进程(全部窗口/定时器)卡死在大 CSV 上:先 statSync 限 20MB 超限报错(2026-09-09 P2)
      // M-3 (2026-09-20): the statSync moved INSIDE the try — a file deleted between the dialog and
      // the stat used to throw raw ENOENT out of the IPC handler instead of the structured contract.
      try {
        const tooBig = fixUtil.checkImportFileSize(fs.statSync(file).size)
        if (tooBig) return { ok: false, code: 'USAGE', message: tooBig }
        const text = fs.readFileSync(file, 'utf8')
        lastPickedImportGrant = { path: file, hash: textHash(text) } // remember what the user actually approved (TOCTOU guard below)
        // rowsToItems 在数十万行时同步阻塞主进程数秒:解析移入 worker 线程(2026-09-12 W1)
        const { format, items } = await runImportParse(text)
        return { ok: true, file, report: importer.importItems(items, { format, dryRun: true }) }
      } catch (err) {
        lastPickedImportGrant = null // failed preview granted nothing: run must re-preview before executing (W19: the WHOLE object goes, not just the hash)
        // code (FORMAT_UNKNOWN/EMPTY_FILE) rides along when the worker supplied one; undefined code
        // falls back to the renderer's generic import-failed copy
        return { ok: false, code: err && err.code, message: (err && err.message) || String(err) }
      }
    },
    'import:run': async (e, file) => {
      assertMainWindow(e)
      assertNotLocked()
      const importer = require('../import') // D3 review fix (2026-09-24): engine's in-tree home (src/main/import) — no main->cli reach-back
      const f = String(file || '')
      // Arbitrary-path read primitive sealed off: only the path most recently returned by the main-process dialog is accepted.
      // B15 (2026-09-25): a completed/absent grant is now the structured AUTH_EXPIRED contract (see the
      // success-path wipe below) instead of a bare throw — invoke() rejections strip the code across the
      // context bridge, so the renderer could only ever show generic import-failed copy.
      if (!lastPickedImportGrant || f !== lastPickedImportGrant.path) {
        return { ok: false, code: 'AUTH_EXPIRED', message: 'import: this run was already executed or the app restarted — pick the file again to preview and approve a fresh import' }
      }
      // D15 "exactly once" contract hardening (W18 fix): the grant wipe used to live AFTER all the
      // awaits (stat/read/worker parse/importItems), so two concurrent import:run invocations for
      // the same path could both pass the gate above and double-import the same approved bytes.
      // Consume the grant ATOMICALLY — immediately after the gate, BEFORE entering any async work —
      // keeping the approved hash in a local for the TOCTOU check below. A concurrent second run now
      // deterministically hits the AUTH_EXPIRED path. Note this makes every failure past this point
      // (stat/read/parse) consume the grant too: re-execution always requires a fresh preview, which
      // is the intended single-shot semantics (same as the old partial-import wipe path).
      const approvedHash = lastPickedImportGrant.hash // W19: consumed from the single object — a failed preview can no longer leave path set with hash empty
      lastPickedImportGrant = null
      // H7 2026-09-12 P2: re-stat at run time — the file could have been swapped for a bigger one
      // between import:pick-preview and import:run (TOCTOU on the 20MB cap)
      // M-3 (2026-09-20): a vanished file used to throw raw ENOENT here; return the structured
      // {ok:false, code} contract so the renderer surfaces a proper message instead of a throw.
      let stat
      try { stat = fs.statSync(f) } catch (err) {
        return { ok: false, code: 'FILE_MISSING', message: 'import: file no longer readable: ' + ((err && err.message) || String(err)) }
      }
      const tooBig = fixUtil.checkImportFileSize(stat.size)
      // Contract fix (2026-09-25): expected failures return the declared { ok:false, code, message }
      // shape (see the P3 2026-09-12 comment above; FILE_MISSING is the reference) instead of a bare
      // throw — invoke() rejections strip the Error's custom props across the context bridge, so a
      // thrown failure degraded to generic import-failed copy in the renderer.
      if (tooBig) return { ok: false, code: 'USAGE', message: tooBig }
      // TOCTOU content guard (fix 2026-09-19): the file must still be byte-identical to what the user
      // previewed and approved. A changed file previously re-parsed silently — report A approved, report
      // B executed. Abort with a clear error (plus an audit line) and force a fresh preview.
      // R3-stability (2026-09-26): the read itself is also inside the TOCTOU window — a file deleted
      // between the :135 stat and this read (AV scanner / another process) used to throw raw ENOENT
      // out of the IPC handler. Same shape as the M-3 stat guard: a failed read grants nothing.
      let text
      try { text = fs.readFileSync(f, 'utf8') } catch (err) {
        return { ok: false, code: 'FILE_MISSING', message: 'import: file no longer readable: ' + ((err && err.message) || String(err)) }
      }
      if (!approvedHash || textHash(text) !== approvedHash) {
        try { appAudit.recordCustom('import', ['import:run', f], [], [], 'aborted: file changed since preview (hash mismatch), re-preview required') } catch { /* best-effort */ }
        return { ok: false, code: 'HASH_MISMATCH', message: 'import: file changed since preview — re-run preview to approve the current content' }
      }
      // same pipeline as importer.importFile, but the text->items parse runs in the worker thread.
      // C9 (2026-09-25): the parse can still fail here at run time (30s worker timeout, worker thread
      // crash mid-clone of a huge buffer) — wrap it into the SAME {ok:false, code, message} contract
      // as every other failure above (:135-139); a bare throw degraded to generic copy in the renderer.
      // C11 (2026-09-25, same PR as C9 by design): the remaining main-thread cost of an import is
      // importItems' own two queryTodos full scans (fingerprint pool + day-sort pool) — the 20MB file
      // cap above bounds them; moving the pool build into the worker / paged reads is the tracked
      // legacy item and must not be "fixed" here by re-reading the file (would race the B7 meta reads
      // of the export path's sibling work).
      let parsed
      try { parsed = await runImportParse(text) } catch (err) {
        return { ok: false, code: err && err.code, message: (err && err.message) || String(err) }
      }
      const { format, items } = parsed
      if (!['ticktick', 'dida365', 'todoist'].includes(format)) {
        return { ok: false, code: 'FORMAT_UNKNOWN', message: `unknown format "${format}" (valid: auto|ticktick|dida365|todoist)` }
      }
      // D13 C7 (2026-10-01): the post-write settlement (db-watch re-baseline x2, scheduler reload,
      // broadcast, sync kick) and the single-shot grant wipe are shared by the success AND the
      // importItems-throw path. Previously a throw from importItems (a partial import CAN throw
      // mid-write) skipped all of it: the watch baseline stayed stale (our own partial write would
      // be misread as an external write), the UI/scheduler/sync never converged, and the grant
      // stayed armed so the same approved bytes were replayable after a partial import.
      const settleAfterImport = () => {
        try { const rw = resyncDbWatch && resyncDbWatch(); if (rw) rw() } catch (err) { log.warn('[Import] resyncDbWatch failed', err) }
        // 与 todo-db:call 写路径对齐(2026-09-09 P2):导入落库后必须刷新调度器并广播,否则应用内导入后
        // 主窗口列表陈旧、已导入的提醒全部静默丢失
        try { scheduler.reloadAll(dbApi()) } catch (err) { log.warn('[Import] reloadAll failed', err) }
        // R4 P2 (2026-09-21): reloadAll itself writes reminderLastSeenAt (touching -wal) AFTER the
        // re-baseline above — the next watch poll would misread that self-write as another EXTERNAL
        // write (full reload + undo wipe). Re-baseline again once the scheduler's own write has
        // landed, same as index.js does at the end of its external-write path.
        try { const rw2 = resyncDbWatch && resyncDbWatch(); if (rw2) rw2() } catch (err) { log.warn('[Import] post-reloadAll resyncDbWatch failed', err) }
        // 2026-09-10 P2:传 e.sender(IpcMainInvokeEvent 本身不是 webContents,exclude 永不命中,
        // 发起导入的窗会被自己的广播打断撤销栈);其余窗照常刷新
        broadcastTodosChanged('import', e.sender)
        // GAP-C fix (2026-09-19): the import writes through dbm.call directly, so the oplog captured
        // the new rows but NO sync round was kicked (resyncDbWatch only re-baselines the db watcher)
        // — imported tasks waited for the whole 5-minute periodic round. Kick a debounced immediate
        // round, same style as the external-db-write path in index.js. Fire-and-forget + guarded:
        // kickSyncRound no-ops safely before sync init.
        try { require('../lan-sync-bootstrap').kickSyncRound('csv-import') } catch { /* sync lazy-not-init */ }
      }
      const wipeGrant = () => { lastPickedImportGrant = null } // W19: single-object grant, whole wipe
      let r
      try {
        r = importer.importItems(items, { dryRun: false, format })
      } catch (err) {
        // C7: a partial import already touched the DB — settle exactly like the success path so
        // watchers/UI/sync converge on what actually landed, consume the grant (a replay of the
        // same bytes after a partial import needs a fresh preview), and return the SAME
        // {ok:false, code, message} contract as every failure above.
        settleAfterImport()
        wipeGrant()
        return { ok: false, code: err && err.code, message: (err && err.message) || String(err) }
      }
      // B13 (2026-09-25): audit single-lining. importItems already lands ONE explicit audit line for
      // every import (both this App path and the CLI path — 'cli/audit' and 'src/main/audit' append to
      // the SAME cli-audit.jsonl), so the extra recordCustom here made App-side imports write TWO
      // lines for one import while CLI imports wrote one. The duplicated block is deleted; the
      // engine's line (with format/duplicates/categories detail) is the single record of truth.
      // H7 (2026-09-12 P1): bulk writes through dbm bypass the todo-db:call write path, so the db-watch
      // baseline was never re-synced — the next watch poll saw the mtime jump, misread OUR OWN import as
      // an EXTERNAL write and triggered a full reload + undo-stack clear (user lost undo history after
      // every import). Re-baseline exactly like handlers/todo.js does after its write ops.
      settleAfterImport()
      // B15 (2026-09-25): single-shot execution grant. The preview-approved hash authorized exactly
      // ONE import of these bytes — leaving the grant armed let a double-invoke / re-fired IPC replay
      // the import (harmless-ish only because dedup catches identical rows, but a re-picked DIFFERENT
      // preview on the same path would still run on a stale approval). Clear both; the next import
      // must go through a fresh preview, or import:run returns the structured AUTH_EXPIRED above.
      wipeGrant()
      return r
    }
  }
}
// D10: exported for unit tests (real worker_threads — no electron dependency); attached AFTER the
// factory assignment so they survive the module.exports replacement.
module.exports.runImportParse = runImportParse
module.exports.__workerRegistry = __workerRegistry
module.exports.__resetWorkerRegistry = __resetWorkerRegistry
module.exports.__setParseTimeoutMs = __setParseTimeoutMs // D17: unit-test seam
module.exports.__lastRunStats = __lastRunStats // D18: unit-test seam (success = natural exit code 0)
// r4 (2026-09-28): IMPORT_MAX_OUTSTANDING / IMPORT_MAX_LEAKED are back to file-private consts —
// they were exported "for future tests" but had zero references repo-wide (incl. tests), a fake
// public-contract surface. The caps stay behaviorally anchored by the BUSY / breaker paths.
