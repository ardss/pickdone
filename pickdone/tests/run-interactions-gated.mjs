/**
 * smoke:interact gate wrapper. Running ui-interactions.mjs directly SKIPs with exit 0 when no
 * debug-port instance exists, which reads as a false green. This wrapper always produces a real
 * verdict: it spawns its own isolated instance (separate userData + a random free port), kills
 * it when done, and passes the exit code through.
 */
import { spawn, execSync } from 'node:child_process'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// URL#pathname is percent-encoded — a repo path with spaces / non-ASCII chars yields a
// decoded-nowhere cwd (spawn ENOENT). fileURLToPath decodes properly.
const appCwd = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const ELECTRON = process.platform === 'win32'
  ? path.join(appCwd, 'node_modules', 'electron', 'dist', 'electron.exe')
  : path.join(appCwd, 'node_modules', 'electron', 'dist', 'electron')

async function cdpAlive (url) {
  try { await fetch(url + '/json/list', { signal: AbortSignal.timeout(800) }); return true } catch { return false }
}

async function pickFreePort () {
  // Bind-then-release: probe-then-bind races between the probe and Electron's actual listen,
  // so two parallel instances could pick the same port and both "succeed"
  for (let i = 0; i < 12; i++) {
    const p = await new Promise((res, rej) => {
      const srv = net.createServer()
      srv.listen(0, '127.0.0.1', () => { const port = srv.address().port; srv.close(() => res(port)) })
      srv.on('error', rej)
    })
    if (!(await cdpAlive(`http://127.0.0.1:${p}`))) return p
  }
  throw new Error('no free debug port found')
}

// Usage: node tests/run-interactions-gated.mjs [script path] (defaults to tests/ui-interactions.mjs)
const SCRIPT = process.argv[2] || 'tests/ui-interactions.mjs'
const run = () => new Promise(res => {
  const child = spawn(process.execPath, [SCRIPT], {
    cwd: appCwd,
    env: { ...process.env, TODO_CDP: CDP },
    stdio: 'inherit'
  })
  child.on('exit', code => res(code ?? 1))
  // ENOENT etc. must settle the promise — without a listener node THROWS on 'error'
  // (unhandled) and the 10min watchdog is the only thing that ever ends the gate.
  child.on('error', () => res(1))
})

let CDP = process.env.TODO_CDP || 'http://127.0.0.1:9333'
let child = null
let tmpDir = null
// exit-hook backstop: every early-exit path (instance not ready in 60s / case timeout / throw)
// must kill the isolated instance and remove the temp dir, otherwise an orphan Electron holds
// CPU/DB locks and pollutes the next gate run.
function reapIsolated () {
  if (child && process.platform === 'win32') { try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' }) } catch {} }
  if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 }) } catch {} }
}
process.on('exit', reapIsolated)
// Isolated instance by default: reusing a live 9333 instance reads/writes the developer's REAL
// database and inherits arbitrary UI state (open panels swallow real clicks; scripts may persist
// sample data into the dev DB). Reuse is opt-in via TODO_ALLOW_REUSE=1 only.
const ALLOW_REUSE = process.env.TODO_ALLOW_REUSE === '1'
if (ALLOW_REUSE && await cdpAlive(CDP)) {
  console.log('[gate] reusing the existing debug instance ' + CDP + ' (TODO_ALLOW_REUSE=1; writes may land in the real DB)')
} else {
  if (!ALLOW_REUSE && await cdpAlive(CDP)) console.log('[gate] a live instance exists on ' + CDP + ' but reuse is opt-in (TODO_ALLOW_REUSE=1); spawning an isolated instance instead')
  const port = await pickFreePort()
  CDP = `http://127.0.0.1:${port}`
  console.log('[gate] spawning an isolated instance ' + CDP)
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-smoke-'))
  // One log file per script name + pid: the full check runs several live gates in parallel and
  // a shared single log would interleave them
  fs.mkdirSync(appCwd + '/tests/.artifacts', { recursive: true })
  const logFile = appCwd + '/tests/.artifacts/smoke-' + path.basename(SCRIPT).replace(/\W+/g, '-') + '-' + process.pid + '.log'
  // Anti-throttle flags: the shared tomato tick (1s setInterval) drives the pomodoro smoke
  // assertions. A test window that loses focus or gets fully covered by a parallel gate stage
  // is throttled by Chromium (hidden pages: 1Hz -> 1 wake/minute under intensive throttling),
  // turning a 1s contract into a multi-minute latency lottery under pool saturation. These flags
  // apply ONLY to this spawned, disposable test instance - the packaged app keeps default
  // (power-friendly) throttling for real users; test caps then measure app latency, not
  // scheduler visibility.
  child = spawn(ELECTRON, ['.', '--no-focus', '--remote-debugging-port=' + port,
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
    cwd: appCwd,
    // TODO_CDP must ride along: the spawned instance listens on the RANDOM debug port picked
    // above, but the gate script (cssom-integrity / ui-coverage) resolves its CDP target from
    // TODO_CDP with its own fixed default — without this it waits on the default port forever
    // and fails as "app not ready within retry budget" even though the app booted fine.
    env: { ...process.env, TODO_USER_DATA_DIR: tmpDir, TODO_CDP: CDP },
    stdio: ['ignore', fs.openSync(logFile, 'a'), fs.openSync(logFile, 'a')]
  })
  let childExit = null
  child.once('exit', (code, signal) => { childExit = { code, signal } })
  // A spawn failure (bad ELECTRON path / ENOENT) emits 'error', not 'exit' — record it for the
  // readiness diagnostics below instead of crashing with an unhandled 'error' event.
  child.once('error', err => { childExit = { code: null, signal: null, error: err.message } })
  // Wait for the instance to be ready (up to 60s: a cold Electron boot on a CI runner can exceed 25s)
  let up = false
  for (let i = 0; i < 60; i++) { if (await cdpAlive(CDP)) { up = true; break } await new Promise(r => setTimeout(r, 1000)) }
  if (!up) {
    console.error('FAIL: isolated instance not ready within 60s')
    if (childExit) console.error(`[diag] electron process already exited: ${JSON.stringify(childExit)}`)
    try { console.error('[diag] app log tail:\n' + fs.readFileSync(logFile, 'utf8').split('\n').slice(-40).join('\n')) } catch {}
    process.exit(1)
  }
  await new Promise(r => setTimeout(r, 2000)) // wait for the renderer to boot
}

// run()'s own watchdog: the full check's stage timeout only kills the intermediate shell, not
// the Electron this script spawned — the wrapper must time itself out (10 minutes = ample
// margin over the longest case chain).
const code = await Promise.race([
  run(),
  new Promise(res => setTimeout(() => { console.error('FAIL: gate exceeded 10min watchdog — reaping isolated instance'); res(1) }, 10 * 60 * 1000))
])
reapIsolated()
child = null; tmpDir = null
process.exit(code)
