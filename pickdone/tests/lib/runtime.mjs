/**
 * Shared "self-spawned isolated Electron instance + CDP client" library for live tests.
 * One implementation of port probing, main-page filtering, shutdown and attach for every
 * caller — do not fork a private copy.
 * Parameterised: automatic port allocation / isolated userData (empty todos.db seeded to skip
 * legacy migration) / --no-focus / app log written to a file.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
export const ELECTRON = require('electron') // the npm electron module resolves to the binary path (no per-platform dist/electron(.exe) string)

const APP_CWD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const ARTIFACTS = path.join(APP_CWD, 'tests', '.artifacts')
fs.mkdirSync(ARTIFACTS, { recursive: true })

// Temp userData dirs created by spawnApp. They are removed synchronously when the test process
// exits, so an auto-created dir never accumulates in the temp root.
const _tempUserDataDirs = new Set()
export function cleanupTempUserData () {
  for (const d of _tempUserDataDirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* files still in use: leave the dir to the OS */ } }
  _tempUserDataDirs.clear()
}
process.on('exit', cleanupTempUserData)

export const sleep = ms => new Promise(r => setTimeout(r, ms))

/** Race a promise against a timer and always clear the timer on settlement so the event loop
 *  never lingers waiting for an unused 20s-60s timeout after tests finish. */
export function raceTimeout (promise, ms, onTimeout) {
  let timer
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      try { resolve(onTimeout()) } catch (e) { reject(e) }
    }, ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/** Bind-then-release probe for a free debug port.
 *  The candidate pool spans several disjoint ranges: WinNAT reserved ranges shift across
 *  reboots and can swallow a whole contiguous block (every bind refused → 'no free debug port
 *  found'), so a single contiguous pool is not allowed. 40 attempts cover the four ranges. */
export async function pickFreePort () {
  const net = await import('node:net')
  const spans = [9400, 12000, 18000, 21000]
  for (let i = 0; i < 40; i++) {
    const span = spans[i % spans.length]
    const p = span + Math.floor(Math.random() * 400)
    const free = await new Promise(resolve => {
      const srv = net.createServer()
      srv.once('error', () => resolve(false))
      srv.once('listening', () => srv.close(() => resolve(true)))
      srv.listen(p, '127.0.0.1')
    })
    if (free) return p
  }
  throw new Error('no free debug port found')
}

/**
 * Spawn an isolated Electron instance.
 * @param {object} [opts]
 * @param {string} [opts.name='app']        log file name prefix
 * @param {number} [opts.port]              default: a free port is allocated automatically
 * @param {string} [opts.userDataDir]       default: a mkdtemp temp dir (empty todos.db seeded to skip legacy migration)
 * @param {string[]} [opts.appArgs]         extra command-line arguments
 * @returns {Promise<{child, port, cdp, userDataDir, wsUrl:()=>string}>}
 *
 * Attach mode: when TODO_SHARED_CDP points at a live debug endpoint,
 * spawnApp returns an ATTACHED ctx without spawning anything — the shared live-pool runner
 * (tests/run-interactions-shared.mjs) owns the instance lifecycle. stopApp() on an attached
 * ctx only drops the WebSocket; the instance is NOT ours to kill.
 */
export async function spawnApp (opts = {}) {
  const attachCdp = process.env.TODO_SHARED_CDP
  if (attachCdp) {
    let port = 0
    try { port = Number(new URL(attachCdp).port) || 0 } catch { /* let connectCdp name the failure */ }
    return { child: null, port, cdp: attachCdp, userDataDir: null, logFile: null, attached: true }
  }
  const port = opts.port || await pickFreePort()
  const autoDir = !opts.userDataDir
  const userDataDir = opts.userDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'todo-test-'))
  // Seed an empty todos.db ONLY into the auto-created mkdtemp dir — the point of the seed is
  // "fresh dir skips legacy migration". An EXTERNALLY supplied userDataDir is reused as-is:
  // its todos.db, if present, holds the persisted state the reuse callers spawn the instance to
  // read, so it must never be truncated or rewritten here.
  if (autoDir) {
    // Empty todos.db: a new store goes straight to the current SCHEMA and skips the legacy migration branch
    try { fs.writeFileSync(path.join(userDataDir, 'todos.db'), '') } catch {}
    _tempUserDataDirs.add(userDataDir) // auto-created dir is reaped at process exit; an externally supplied dir is not (persistence tests read it after a restart)
  }
  // Isolation assertion: every app spawned through this helper MUST be data-isolated —
  // TODO_USER_DATA_DIR points into a temp dir, never at the real %APPDATA%/pickdone. Failing
  // loudly here keeps tests from attaching the real user data (and, via src/main/log-isolation.js,
  // from leaking log lines into the real main.log).
  // The check is "lives under the test temp root (os.tmpdir())", NOT "does not contain the
  // appdata substring": a substring match rejects legitimate temp dirs whose name merely
  // contains "appdata", while any real-userData path necessarily lies outside os.tmpdir() and
  // is still refused.
  const tmpRoot = path.resolve(os.tmpdir())
  const resolvedDir = userDataDir ? path.resolve(userDataDir) : ''
  assert.ok(resolvedDir && path.isAbsolute(resolvedDir) &&
    resolvedDir.toLowerCase().startsWith(tmpRoot.toLowerCase() + path.sep),
    `spawnApp refuses non-isolated userData dir (must live under the temp root ${tmpRoot}): ${userDataDir}`)
  const logFile = path.join(ARTIFACTS, `${opts.name || 'app'}-app.log`)
  const baseArgs = opts.allowFocus ? [] : ['--no-focus']
  // Per-instance sync port — without an override every spawned app binds the FIXED default
  // 3442 and collides with concurrently-running instances. An ephemeral port is assigned per
  // instance; no gate-spawned instance may touch the production default port.
  const syncPort = await new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)) })
    srv.on('error', reject)
  })
  // strip ELECTRON_RUN_AS_NODE (same as the shared pool's bootInstance): harness/IDE host
  // shells export it → electron.exe boots as plain Node and dies in src/main/index.js.
  const env = { ...process.env, TODO_USER_DATA_DIR: userDataDir, TODO_SYNC_PORT: String(syncPort) }
  delete env.ELECTRON_RUN_AS_NODE
  // Win32 excluded-port ranges / pickFreePort's own TIME_WAIT residue: Chromium may SILENTLY
  // rebind DevTools to an ephemeral port when the requested one is unbindable, and the
  // caller's connect to the requested port gets ECONNREFUSED. Probe the requested port after
  // spawn; if it never answers, ADOPT the port Chromium actually bound — the boot log names it
  // in the 'DevTools listening on ws://127.0.0.1:<port>/' line. Bounded wait, no respawn.
  const child = spawn(ELECTRON, ['.', ...baseArgs, '--remote-debugging-port=' + port, ...(opts.appArgs || []), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
    cwd: APP_CWD,
    env,
    // app output goes to a file: node:test captures console, so the boot log must be on disk to be inspectable
    stdio: ['ignore', fs.openSync(logFile, 'a'), fs.openSync(logFile, 'a')],
    detached: false
  })
  let boundPort = port
  const deadline = Date.now() + 15000
  let named = null
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 400))
    try {
      const res = await fetch(`http://127.0.0.1:${boundPort}/json/version`, { signal: AbortSignal.timeout(1200) })
      if (res.ok) break // requested port answered: done
    } catch { /* not up yet — or silently rebound */ }
    if (child.exitCode !== null) break // died for a real reason: let the caller's flow surface it
    if (named === null) {
      // one-shot: let the boot log name the real DevTools port, then probe THAT
      try {
        const m = fs.readFileSync(logFile, 'utf8').match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)
        if (m && Number(m[1]) !== port) named = Number(m[1])
      } catch { /* log not flushed yet */ }
      if (named !== null) {
        try {
          const res = await fetch(`http://127.0.0.1:${named}/json/version`, { signal: AbortSignal.timeout(1200) })
          if (res.ok) { boundPort = named; break }
        } catch { /* keep waiting */ }
      }
    }
  }
  return { child, port: boundPort, cdp: `http://127.0.0.1:${boundPort}`, userDataDir, logFile }
}

/** Graceful stop (Browser.close triggers before-quit/mirror flush) → on timeout kill the whole
 *  process tree (required on win32 to avoid lock residue).
 *  On an attached ctx (the TODO_SHARED_CDP shared instance) only the WS is dropped, never the
 *  instance — its lifecycle belongs to the shared runner. */
export async function stopApp (ctx) {
  if (ctx.attached) {
    try { ctx._ws && ctx._ws.close() } catch {}
    ctx._ws = null
    return
  }
  let graceful = false
  if (ctx._ws) {
    try {
      // once, not on: stopApp may be called several times on the same ctx and an on('exit')
      // listener would pile up one never-removed listener per call. When the child has already
      // exited (exitCode !== null) the listener would never fire, so resolve immediately.
      const exited = new Promise(r => { if (ctx.child && ctx.child.exitCode === null) ctx.child.once('exit', r); else r() })
      await raceTimeout(ctx._send('Browser.close'), 4000, () => 'timeout')
      graceful = await raceTimeout(exited.then(() => true), 4000, () => false)
    } catch {}
  }
  try { ctx._ws && ctx._ws.close() } catch {}
  ctx._ws = null
  if (!graceful && ctx.child && process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(ctx.child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else if (!graceful && ctx.child) {
    try { ctx.child.kill('SIGKILL') } catch {}
  }
  // Wait for the tree to actually exit rather than a fixed sleep: under load the tree can
  // outlive a fixed pause and the next step (dir deletion / port rebind) trips over a dying
  // process. Poll the OS for pid liveness; the fixed floor below stays as the WAL-flush settle.
  if (ctx.child && ctx.child.pid) {
    const dl = Date.now() + 20000
    while (Date.now() < dl) {
      // Check the child's own exit state first: once the pid is reused by the OS,
      // process.kill(pid, 0) reports an unrelated process as alive and the loop would wait the
      // full 20s. exitCode !== null means the process itself is gone — finish immediately.
      if (ctx.child.exitCode !== null) break
      try { process.kill(ctx.child.pid, 0); await sleep(200) } catch { break }
    }
  }
  await sleep(2500) // SQLite WAL settle floor (fs flush lag, not process lifetime)
}

/** Connect the main window page (float-window targets are filtered out; the index.html
 *  fallback stays because the hash can be empty on a cold boot). */
export async function connectCdp (ctx, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const list = await (await fetch(ctx.cdp + '/json/list', { signal: AbortSignal.timeout(1500) })).json()
      const page = list.find(t => t.type === 'page' && !t.url.includes('__tomato-float') &&
        (/#\/(todo-list|__widget\/list)/.test(t.url) || t.url.includes('index.html')))
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl)
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
        const pending = new Map()
        let id = 0
        const consoleErrors = []
        const sendRaw = (method, params = {}) => new Promise(res => {
          const i2 = ++id; pending.set(i2, res); ws.send(JSON.stringify({ id: i2, method, params }))
        })
        // bounded send: ws.send never rejects and a wedged/dead page never replies, so an
        // unbounded sendRaw parks the boot sequence forever (outside any caller budget).
        // Race each call against a 20s ceiling — a timeout rejects NAMED so the caller's
        // catch (or the probe loop below) degrades to its own wait logic.
        const sendRawT = (method, params = {}) => raceTimeout(
          sendRaw(method, params),
          20000,
          () => { throw new Error('timeout ' + method) }
        )
        ws.onmessage = e => {
          const m = JSON.parse(e.data)
          if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
          if (m.method === 'Runtime.exceptionThrown') {
            consoleErrors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'unknown')
          }
          if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
            consoleErrors.push(m.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 300))
          }
        }
        await sendRawT('Runtime.enable') // bounded like every other call: an unbounded send parks the boot forever on a wedged page
        ctx._ws = ws
        ctx._send = sendRaw
        ctx.consoleErrors = consoleErrors
        // Pin appLocale: the app follows the system language, so on a runner whose system
        // locale differs the selectors/copy assertions no longer match. Pin appLocale='en-US'
        // (product default: en unless the system is zh) + reload + wait for the shell to be ready.
        try {
          await sendRawT('Page.enable')
          await sendRawT('Runtime.evaluate', { expression: "try{localStorage.setItem('appLocale','en-US')}catch(e){}" })
          // plain reload — ignoreCache hangs under the app:// protocol
          await sendRawT('Page.reload')
          for (let i = 0; i < 40; i++) {
            const rr = await sendRawT('Runtime.evaluate', { expression: '!!window.appUI && !!document.querySelector(.app-shell-INIT)'.replace('.app-shell-INIT', String.fromCharCode(39) + '.app-shell' + String.fromCharCode(39)), returnByValue: true }).catch(() => null)
            if (rr && rr.result && rr.result.value === true) break
            await sleep(500)
          }
        } catch { /* reload channel failed: hand back to the caller's own wait logic */ }
        return ctx
      }
    } catch { /* app not ready */ }
    await sleep(500)
  }
  throw new Error('app not ready within retry budget (port ' + ctx.port + ')')
}

export async function send (ctx, method, params = {}) { return ctx._send(method, params) }

/** Evaluate in the page (JSON round-trip).
 *  The 60s budget covers the shared evaluation channel used by every live target: caller-side
 *  seeds chain multiple one-second-class sleeps inside one expression and legitimately need
 *  well over ten seconds under a full gate. A truly wedged page still times out at the budget. */
export async function evalJson (ctx, expression) {
  const r = await raceTimeout(
    ctx._send('Runtime.evaluate', { expression: `(async () => JSON.stringify(await (${expression})))()`, returnByValue: true, awaitPromise: true }),
    60000,
    () => null
  )
  if (r === null) throw new Error('Runtime.evaluate timed out after 60s (page wedged or WS disconnected)')
  const raw = r.result?.result?.value
  if (raw !== undefined && raw !== null && typeof raw !== 'string') {
    throw new Error('evalJson: non-string value | expr: ' + (expression && expression.slice ? expression.slice(0, 140) : String(expression)) + ' | got: ' + String(JSON.stringify(r.result && r.result.result)).slice(0, 80))
  }
  try { return raw == null ? null : JSON.parse(raw) } catch (e) { throw new Error('evalJson parse fail: ' + String(raw).slice(0, 120) + ' | expr: ' + (expression && expression.slice ? expression.slice(0, 160) : String(expression).slice(0, 160))) }
}

/** Wait for the app to finish booting (route navigated = renderer OK; pass {shellOnly:true}
 *  to only confirm that a window exists). */
export async function waitBoot (ctx, { tries = 40, shellOnly = false } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const list = await (await fetch(ctx.cdp + '/json/list', { signal: AbortSignal.timeout(1500) })).json()
      const ok = shellOnly
        ? list.some(t => t.type === 'page')
        : list.some(t => t.type === 'page' && /#\/(todo-list|__widget\/list)/.test(t.url))
      if (ok) {
        // Post-boot settle is conditional: poll for the renderer answering page-list probes
        // instead of a fixed sleep, with a 300ms floor.
        const settleDl = Date.now() + 8000
        while (Date.now() < settleDl) {
          await sleep(300)
          try {
            const probe = await raceTimeout(
              (await fetch(ctx.cdp + '/json/list', { signal: AbortSignal.timeout(1500) })).json(),
              1200,
              () => null
            )
            if (probe && probe.some(t => t.type === 'page')) break
          } catch { /* still settling — keep polling */ }
        }
        return true
      }
    } catch { /* not ready */ }
    await sleep(500)
  }
  throw new Error('app boot timeout')
}
