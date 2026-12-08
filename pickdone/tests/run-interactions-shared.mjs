/**
 * Shared-instance live pool runner.
 *
 * The full check runs several live gates, and booting one Electron per target costs one boot
 * and one concurrent instance each. This runner boots ONE isolated instance (fresh mkdtemp
 * userData, bind-then-release random CDP port, anti-throttle flags — same boot contract as
 * run-interactions-gated) and runs the targets SEQUENTIALLY against it. Per-target isolation
 * is a page-level reset (emulation-clear + reload), NOT an app restart; the SQLite/LS state
 * each target leaves behind is tolerated by design — every target in the pool must self-seed
 * and assert relatively so that it survives leftover state.
 *
 * Failure isolation (non-negotiable):
 *   - every target gets its own verdict; a red target never reds its siblings
 *   - a target that KILLS the shared instance reds only itself; the instance is respawned
 *     EXACTLY ONCE for the remaining targets; a second death fails the rest with a named cause
 *
 * Handover to targets: group-A targets (ui-smoke/e2e/keyboard-e2e) attach via TODO_CDP;
 * self-spawning targets (cssom-integrity/ui-coverage/overlay-visibility via tests/lib/runtime.mjs)
 * attach via TODO_SHARED_CDP (spawnApp returns an attached ctx; its stopApp drops the WS without
 * killing the shared instance). Both env vars are exported to every target so a target's attach
 * door is its own choice.
 *
 * Usage: node tests/run-interactions-shared.mjs [script.mjs ...]   (defaults to the gates below)
 */
import { spawn, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerChild, unregisterChild } from './lib/child-registry.mjs'
import { pickFreePort, raceTimeout } from './lib/runtime.mjs' // the one multi-range bind-then-release implementation
import { fileURLToPath } from 'node:url'

// fileURLToPath (not `new URL().pathname`): pathname is percent-encoded — a checkout path with
// spaces/non-ASCII makes ELECTRON resolve to a %20-laden path and spawn throws ENOENT.
const appCwd = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const ELECTRON = process.platform === 'win32'
  ? path.join(appCwd, 'node_modules', 'electron', 'dist', 'electron.exe')
  : path.join(appCwd, 'node_modules', 'electron', 'dist', 'electron')

const DEFAULT_TARGETS = [
  'tests/ui-smoke.mjs',
  'tests/e2e-journeys/e2e.test.mjs',
  // core user-journey regressions (live)
  'tests/e2e-journeys/j-todo-core.test.mjs',
  'tests/e2e-journeys/j-habit-moment.test.mjs',
  'tests/e2e-journeys/j-rail-stats-settings.test.mjs',
  // the paste-image live journey fails loud on a failed precondition (skip=green is not
  // acceptable evidence), so it belongs in the mandatory pool.
  'tests/e2e-journeys/j-attachment-image.test.mjs',
  // the work-episode vertical-slice journey (switch gate → episode put → sourceRef link →
  // Copy-Handoff clipboard → reload persistence) — same fail-loud live-pool class as its j-* siblings.
  'tests/e2e-journeys/j-pd20-episode.test.mjs',
  // the MV3 capture live journey — real Chrome with the unpacked extension talking to a real
  // isolated app instance (self-spawning like its siblings).
  'tests/e2e-journeys/j-pd20-extension.test.mjs',
  'tests/keyboard-e2e.mjs',
  'tests/cssom-integrity.mjs',
  'tests/ui-coverage.mjs',
  'tests/e2e-journeys/overlay-visibility.test.mjs',
]
// argv entries are target script paths. A stray flag, a path typo or a relative path that does
// not exist must not become a spawn target (it would die obscurely or burn a budget as a red).
// Targets must be EXISTING .mjs paths; anything else is a fail-loud listing, not a silent spawn.
const requested = process.argv.slice(2)
if (requested.length) {
  const bad = requested.filter(p => !(p.endsWith('.mjs') && fs.existsSync(path.resolve(appCwd, p))))
  if (bad.length) {
    console.error(`[shared-pool] ✗ invalid target(s): must be an existing .mjs path (relative to ${appCwd}):\n  ` + bad.join('\n  '))
    process.exit(2)
  }
}
const TARGETS = requested.length ? requested : DEFAULT_TARGETS

const PER_TARGET_BUDGET_MS = 8 * 60 * 1000 // same ceiling class as the gated wrapper's 10min watchdog
const MAX_INSTANCE_RESPAWNS = 1

async function cdpAlive (url) {
  try { await fetch(url + '/json/list', { signal: AbortSignal.timeout(800) }); return true } catch { return false }
}

// A local listen(0) port picker is deliberately not used: the OS dynamic range is exactly
// where WinNAT reserved ranges bite (a whole contiguous block can be refused, so a single-range
// strategy will collide again). pickFreePort from runtime.mjs is bind-then-release across the
// 9400/12000/18000/21000 ranges — one implementation, no drift.
let CDP = null
let child = null
let tmpDir = null
// bootInstance opens two log fds per boot (stdout+stderr into the shared-pool log). They are
// saved here and closed in reapIsolated — the one place every boot/respawn/exit path funnels
// through — so this long-lived runner process never leaks handles.
let logFds = []

function reapIsolated () {
  if (child && process.platform === 'win32') { try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' }) } catch {} }
  else if (child) { try { child.kill('SIGKILL') } catch {} }
  if (child) unregisterChild(child.pid)
  for (const fd of logFds) { try { fs.closeSync(fd) } catch {} }
  logFds = []
  if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 }) } catch {} }
  child = null; tmpDir = null
}
process.on('exit', reapIsolated)

async function bootInstance () {
  const port = await pickFreePort()
  // Per-instance sync port — without an override the shared instance binds the FIXED default
  // 3442 and collides with any other concurrently-running instance (the second one then hits
  // EADDRINUSE, sync stays OFF and pairing polls red). No gate-spawned instance may ever touch
  // the production default port.
  const syncPort = await pickFreePort()
  CDP = `http://127.0.0.1:${port}`
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-shared-'))
  fs.mkdirSync(path.join(appCwd, 'tests', '.artifacts'), { recursive: true })
  // Single reused log file, opened 'a': bounded to one file in tests/.artifacts (no per-run
  // file left behind), and each run appends below the previous run's bytes for forensics.
  const logFile = path.join(appCwd, 'tests', '.artifacts', 'smoke-shared-pool.log')
  // The two fds are kept in logFds and closed by reapIsolated.
  const logFdOut = fs.openSync(logFile, 'a')
  const logFdErr = fs.openSync(logFile, 'a')
  logFds = [logFdOut, logFdErr]
  const env = { ...process.env, TODO_USER_DATA_DIR: tmpDir, TODO_CDP: CDP, TODO_SYNC_PORT: String(syncPort) }
  delete env.ELECTRON_RUN_AS_NODE // harness/IDE hosts export it → electron boots as plain Node
  child = spawn(ELECTRON, ['.', '--no-focus', '--remote-debugging-port=' + port,
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
    cwd: appCwd,
    env,
    stdio: ['ignore', logFdOut, logFdErr]
  })
  // the shared instance is exactly the kind of child a hard-killed runner would orphan — register it
  registerChild(child.pid, { match: ['--remote-debugging-port=' + port], purpose: 'shared live-pool electron' })
  child.once('exit', () => { /* aliveness is polled; reap stays with the exit handler */ })
  let up = false
  for (let i = 0; i < 60; i++) { if (await cdpAlive(CDP)) { up = true; break } await new Promise(r => setTimeout(r, 1000)) }
  if (!up) { reapIsolated(); throw new Error('shared instance not ready within 60s') }
  await new Promise(r => setTimeout(r, 2000)) // renderer boot settle (same as the gated wrapper)
  return CDP
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

// Aliveness needs a CONFIRMED death: a single /json fetch can time out under pool load while
// the instance is perfectly healthy — one blip must not respawn the instance (boot churn) nor
// false-red a just-finished target. Two probes, 1.5s apart, both dead = dead.
async function instanceDead () {
  if (!(await cdpAlive(CDP))) {
    await sleep(1500)
    return !(await cdpAlive(CDP))
  }
  return false
}

/** Page-level reset between targets: clear leaked emulation, reload, wait for the interactive probe. */
// The WHOLE reset is bounded by one 60s deadline: every CDP call races against the REMAINING
// deadline, so a wedged page throws a NAMED SharedPageResetTimeout fast — the target gets its
// own named red and the pool moves on. The reset must never run an unbounded wait outside
// runTarget's per-target budget.
const RESET_DEADLINE_MS = 60000
async function resetSharedPage () {
  const deadline = Date.now() + RESET_DEADLINE_MS
  const budgetLeft = () => Math.max(1000, Math.min(20000, deadline - Date.now()))
  const list = await (await fetch(CDP + '/json', { signal: AbortSignal.timeout(2000) })).json()
  const page = list.find(t => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('__tomato-float'))
  if (!page) throw new Error('no main page target on the shared instance')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  const pending = new Map()
  let id = 0
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
  const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
  // bounded send: the minimal CDP client above has no socket-level timeout, and a wedged page
  // must fail THIS reset (named) instead of hanging the whole pool outside any per-target budget.
  // The per-call timeout is clamped to the remaining reset deadline (≤20s, ≥1s floor). The 20s
  // per-call ceiling is required: under burst load a CDP round-trip to a LIVE page can stall
  // past 8s, and a shorter ceiling reds a healthy page as "timeout Runtime.enable".
  const sendT = (method, params = {}) => raceTimeout(
    send(method, params),
    budgetLeft(),
    () => { throw new Error('timeout ' + method) }
  )
  try {
    await sendT('Runtime.enable'); await sendT('Page.enable')
    await sendT('Emulation.clearDeviceMetricsOverride').catch(() => {}) // a prior target's viewport override must not leak in
    // Canonical view chrome: a fresh instance always boots Today in LIST view, but a previous
    // target may have persisted todayViewMode='matrix' (TodayView watches it into localStorage,
    // and matrix renders no task rows for .td-title asserts). Restore the fresh-boot baseline —
    // targets are all designed against a fresh instance's chrome.
    await sendT('Runtime.evaluate', { expression: `try{localStorage.setItem('todayViewMode','list')}catch(e){}`, returnByValue: true })
    // The journey files pin localStorage.appLocale='en-US' and onboardingToursSeen for their
    // en-US surface assertions — without this sweep those keys persist into every LATE pool
    // target, which then runs against a journey-pinned locale/overlay state instead of the
    // fresh-instance surface.
    await sendT('Runtime.evaluate', { expression: `try{localStorage.removeItem('appLocale');localStorage.removeItem('onboardingToursSeen')}catch(e){}`, returnByValue: true })
    await sendT('Page.reload') // plain reload: ignoreCache hangs under the app:// protocol
    const probe = `JSON.stringify({ api: !!(window.todoAPI && window.todoAPI.closeRequest), iso: !!(window.todoAPI && window.todoAPI.isDataIsolated) })`
    for (let i = 0; i < 40 && deadline - Date.now() > 0; i++) {
      await sleep(500)
      try {
        const r = await sendT('Runtime.evaluate', { expression: probe, returnByValue: true })
        const parsed = JSON.parse(r.result?.result?.value || '{}')
        if (parsed.api && parsed.iso) return true
      } catch { /* document tearing down during reload */ }
    }
    const err = new Error(`shared page did not come back interactive within the ${RESET_DEADLINE_MS / 1000}s reset deadline`)
    err.name = 'SharedPageResetTimeout'
    throw err
  } finally {
    try { ws.close() } catch {}
  }
}

// Pool targets that use node:test can t.skip() internally. The verdict must see those skips,
// otherwise the live pool can be eroded by unlimited skips while the gate stays green. Each
// target's skip count is extracted from its own stdout: from the TAP summary anchored after the
// LAST plan line; when no TAP summary exists (custom non-node:test targets) by counting
// `ok ... # SKIP` test-point lines.
function extractSkipCount (out) {
  const lines = String(out).split(/\r?\n/)
  let planIdx = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^1\.\.\d+\s*$/.test(lines[i])) { planIdx = i; break }
  }
  if (planIdx !== -1) {
    for (const line of lines.slice(planIdx + 1)) {
      const m = /^# skip(?:ped)?\s+(\d+)\s*$/.exec(line)
      if (m) return Number(m[1])
    }
  }
  // no TAP summary line: count skip test points (only `ok`/`not ok` directive lines, so a
  // diagnostic text mentioning "# SKIP" cannot inflate the count)
  return lines.reduce((n, l) => n + (/^\s*(?:not )?ok\b.*#\s*(?:SKIP|skip)\b/.test(l) ? 1 : 0), 0)
}

function runTarget (script) {
  return new Promise(resolve => {
    const t0 = Date.now()
    // strip ELECTRON_RUN_AS_NODE like bootInstance: harness/IDE hosts export it, and the child
    // target's own spawnApp would otherwise boot electron as plain Node.
    const env = { ...process.env, TODO_CDP: CDP, TODO_SHARED_CDP: CDP }
    delete env.ELECTRON_RUN_AS_NODE
    // stdout is piped: the pool needs the target's TAP summary for skip extraction, and the
    // output is still echoed line-by-line for the live gate log. stderr stays 'inherit'.
    const child2 = spawn(process.execPath, [script], {
      cwd: appCwd,
      env,
      stdio: ['ignore', 'pipe', 'inherit']
    })
    let out = ''
    let lineBuf = ''
    child2.stdout.setEncoding('utf8')
    child2.stdout.on('data', d => {
      out += d
      lineBuf += d
      const lines = lineBuf.split('\n')
      lineBuf = lines.pop()
      for (const l of lines) console.log(l.replace(/\r$/, ''))
    })
    const killer = setTimeout(() => {
      console.error(`[shared-pool] ${script} exceeded ${PER_TARGET_BUDGET_MS / 60000}min — tree-killing`)
      if (process.platform === 'win32') { try { execSync(`taskkill /PID ${child2.pid} /T /F`, { stdio: 'ignore' }) } catch {} }
      else { try { child2.kill('SIGKILL') } catch {} }
    }, PER_TARGET_BUDGET_MS)
    child2.on('exit', code => {
      if (lineBuf) console.log(lineBuf.replace(/\r$/, ''))
      clearTimeout(killer)
      resolve({ code: code ?? 1, ms: Date.now() - t0, skips: extractSkipCount(out) })
    })
    // A spawn 'error' (EMFILE/EBUSY under a pool storm) fires WITHOUT an exit event, so it
    // must resolve the SAME verdict shape with a named spawnError: the failure is attributed,
    // not silently swallowed, and 'exit' firing afterwards is a no-op (resolve is idempotent).
    // Without this runTarget hangs and the killer runs against an undefined pid.
    child2.on('error', e => { clearTimeout(killer); resolve({ code: 1, ms: Date.now() - t0, skips: 0, spawnError: e.message }) })
  })
}

const results = []
let respawns = 0
// Pool-wide skip total: each target's internal t.skip() count rides the verdict into this
// accumulator and is emitted as a `# skip N` line in the summary, so a consumer can fold it
// into the same skip ratchet as unit skips instead of letting the pool be eroded by skips.
let poolSkips = 0
// Respawn helper: returns false when the instance is dead AND the respawn budget is spent —
// every not-yet-run target then gets its own named red (never a silent green).
async function ensureAlive () {
  if (!(await instanceDead())) return true
  if (respawns >= MAX_INSTANCE_RESPAWNS) return false
  respawns++
  console.error(`[shared-pool] shared instance died — respawning (${respawns}/${MAX_INSTANCE_RESPAWNS})`)
  reapIsolated()
  try { await bootInstance(); return !(await instanceDead()) } catch (e) { console.error('[shared-pool] respawn failed: ' + e.message); return false }
}
try {
  console.log(`[shared-pool] targets: ${TARGETS.join(', ')}`)
  let booted = false
  try { await bootInstance(); booted = true; console.log('[shared-pool] shared instance up at ' + CDP) }
  catch (e) { console.error('[shared-pool] initial boot failed: ' + e.message) }
  for (const script of TARGETS) {
    const alive = booted ? await ensureAlive() : false
    if (!alive) {
      results.push({ script, ok: false, ms: 0, note: booted ? 'shared instance unavailable (respawn budget exhausted)' : 'shared instance boot failed' })
      console.error(`[shared-pool] ✗ ${script} — ${results[results.length - 1].note}`)
      continue
    }
    const name = path.basename(script)
    try { await resetSharedPage() } catch (e) {
      console.error(`[shared-pool] page reset failed before ${name}: ${e.message}`)
      results.push({ script, ok: false, ms: 0, note: 'page reset failed: ' + e.message })
      continue
    }
    console.log(`[shared-pool] ▶ ${name}`)
    const r = await runTarget(script)
    const stillAlive = !(await instanceDead())
    poolSkips += r.skips || 0
    // surface a spawn error (see runTarget) as a named note on the verdict.
    const note = (r.spawnError ? ` [spawn error: ${r.spawnError}]` : '') + (!stillAlive ? ' [instance died during/after this target]' : '')
    results.push({ script, ok: r.code === 0 && stillAlive, ms: r.ms, note })
    console.log(`[shared-pool] ${r.code === 0 && stillAlive ? '✓' : '✗'} ${name} — ${(r.ms / 1000).toFixed(0)}s${note}`)
  }
} finally {
  reapIsolated()
}

console.log('\n[shared-pool] summary:')
for (const r of results) console.log(` ${r.ok ? '✓' : '✗'} ${(r.ms / 1000).toFixed(0).padStart(4)}s  ${r.script}${r.note ? '  ' + r.note : ''}`)
const failed = results.filter(r => !r.ok)
console.log(failed.length ? `[shared-pool] ✗ ${failed.length}/${results.length} target(s) failed` : `[shared-pool] ✓ all ${results.length} target(s) passed`)
// Pool-total skip count in TAP summary-line form. The pool is not itself a TAP stream, so this
// line stands alone in the summary tail; a consumer reading this runner's output folds it into
// the skip ratchet.
console.log(`# skip ${poolSkips}`)
process.exit(failed.length ? 1 : 0)
