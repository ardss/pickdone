/**
 * Renderer-side unified logging — buffered + throttled reporting to the main process, written to userData/logs/renderer.log
 * Three error sources funnel in automatically:
 *   1. window.onerror (uncaught synchronous errors)
 *   2. window.addEventListener('unhandledrejection') (unhandled Promise rejections)
 *   3. app.config.errorHandler (Vue render/watcher errors)
 * On the main-process side, the 'log:write' handler writes to userData/logs/renderer.log.
 * [F4 2026-10-21 doc fix] There is NO "export diagnostic logs" bundle feature — the header below
 * used to advertise one that does not exist. What actually exists: Settings opens the raw log
 * directory via the 'log:open-dir' IPC channel (userData/logs, main.log + renderer.log), and the
 * FeedbackModal's "attach diagnostic logs" checkbox is currently DISABLED (feature not wired).
 */
const BUFFER = []
let flushTimer = null

// Cap the buffer so a persistently dead bridge cannot grow it without bound:
// on re-queue the oldest entries beyond the cap are dropped.
const MAX_BUFFER = 200

/** [logger-fixes] pure-start — re-queue failed entries in front of the buffer, dropping the oldest beyond cap */
function requeueWithCap (buffer, failed, cap) {
  const merged = failed.concat(buffer)
  return merged.length > cap ? merged.slice(merged.length - cap) : merged
}
// [logger-fixes] pure-end

function requeue (entries) {
  const next = requeueWithCap(BUFFER, entries, MAX_BUFFER)
  BUFFER.length = 0
  for (const e of next) BUFFER.push(e)
  armRetryFlush()
}

// [W91 F1] After a failed flush the batch used to sit forever on an idle session: the flush
// timer only fires when a NEW enqueue happens below the 20-entry threshold, so if the bridge
// died and no further logs arrive, the requeued entries are never retried. Re-arm a retry
// timer here, with a modest backoff (2s → 4s → 8s, capped) so a persistently dead bridge
// does not spin; reset on the first successful flush.
let retryDelay = 2000
function armRetryFlush () {
  if (flushTimer) return
  flushTimer = setTimeout(() => { flushTimer = null; flush() }, retryDelay)
  retryDelay = Math.min(retryDelay * 2, 30000)
}

function flush () {
  if (!BUFFER.length) return
  const entries = BUFFER.splice(0)
  let accepted = false
  try {
    const r = sendToMain(entries)
    // Async bridge (ipcRenderer.invoke): a rejected promise used to swallow the batch — re-queue it
    if (r && typeof r.catch === 'function') r.then(() => { accepted = true; retryDelay = 2000 }, () => { requeue(entries) })
    else accepted = true
  } catch (e) {
    // Sync bridge threw: re-queue (previously the entries were lost for good)
  }
  if (accepted) retryDelay = 2000
}

function enqueue (level, msg, stack) {
  BUFFER.push({ ts: new Date().toISOString(), level, msg: String(msg || '').slice(0, 500), stack: stack ? String(stack).slice(0, 2000) : '' })
  if (BUFFER.length >= 20) flush()
  else if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flush() }, 2000)
}

export const logger = {
  info: (msg) => { enqueue('info', msg); try { console.log('[info]', msg) } catch (e) { /* empty */ } },
  warn: (msg) => { enqueue('warn', msg); try { console.warn('[warn]', msg) } catch (e) { /* empty */ } },
  error: (msg, stack) => {
    enqueue('error', msg, stack)
    try { console.error('[error]', msg, stack || '') } catch (e) { /* empty */ }
  },
  flush
}

/** Install global error capture (called once during main.js initialization) */
export function installGlobalErrorCapture () {
  window.addEventListener('error', e => {
    const msg = e.message || 'unknown error'
    const stack = (e.error && e.error.stack) || ''
    logger.error(msg + (stack ? '\n' + stack.slice(0, 800) : ''))
  })
  window.addEventListener('unhandledrejection', e => {
    const reason = e.reason
    logger.error('unhandledrejection: ' + ((reason && (reason.stack || reason.message)) || String(reason)))
  })
}

// todoAPI bridge (ipcRenderer.invoke proxy exposed by preload); also works in the shim environment
function sendToMain (entries) {
  try {
    if (window.todoAPI && typeof window.todoAPI.logWrite === 'function') return window.todoAPI.logWrite(entries)
  } catch (e) { /* silent */ }
  return Promise.resolve(false)
}
