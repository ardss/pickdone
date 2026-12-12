import fs from 'node:fs'
import net from 'node:net'
import { BLOCKED_PORTS } from '../../support/safe-ports.mjs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { _electron as electron, expect } from '@playwright/test'

const require = createRequire(import.meta.url)
const HERE = path.dirname(fileURLToPath(import.meta.url))

export const APP_ROOT = path.resolve(HERE, '../../..')
export const ELECTRON_BIN = require('electron')

/** Verify a directory is strictly under os.tmpdir() so E2E never touches a real user profile. */
export function assertIsolatedTempDir (dir) {
  const resolved = path.resolve(dir)
  const tmpRoot = path.resolve(os.tmpdir())
  const norm = p => (process.platform === 'win32' ? p.toLowerCase() : p)
  const prefix = norm(tmpRoot).endsWith(path.sep) ? norm(tmpRoot) : norm(tmpRoot) + path.sep
  if (!norm(resolved).startsWith(prefix)) {
    throw new Error(`Refusing non-temp userDataDir outside os.tmpdir(): ${resolved}`)
  }
}

/** Ask the OS for an ephemeral TCP port on loopback (avoids Windows WinNAT excluded ranges and
 * the ports fetch() refuses). */
export async function pickFreePort () {
  return await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(err => (err ? reject(err) : BLOCKED_PORTS.has(port) ? pickFreePort().then(resolve, reject) : resolve(port)))
    })
  })
}

/** Create a fresh isolated temp directory in os.tmpdir() using the env-clean pd- prefix family. */
export function makeIsolatedDir (name = 'e2e') {
  const safe = String(name).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'e2e'
  return fs.mkdtempSync(path.join(os.tmpdir(), `pd-e2e-pid${process.pid}-${safe}-`))
}

/**
 * Pre-seed an isolated SQLite DB + config.json BEFORE Electron starts so the app boots directly
 * in a deterministic state (locale pinned, onboarding dismissed, optional capture/config flags)
 * without any reload race or debounce sleep.
 */
export function seedIsolatedProfile (userDataDir, { pinLocale = true, seedConfig = null, seedMeta = null, seedDb = null } = {}) {
  assertIsolatedTempDir(userDataDir)
  fs.mkdirSync(userDataDir, { recursive: true })

  const cfg = { ...(pinLocale ? { appLocale: 'en-US' } : {}), ...(seedConfig || {}) }
  if (Object.keys(cfg).length > 0) {
    fs.writeFileSync(path.join(userDataDir, 'config.json'), JSON.stringify(cfg, null, 2) + '\n')
  }

  const db = require(path.join(APP_ROOT, 'src', 'main', 'db.js'))
  db.init(userDataDir)
  try {
    if (pinLocale) {
      db.call('setMeta', ['onboardingDone', '1'])
      db.call('setMeta', ['db.settingsState', JSON.stringify({
        appLocale: 'en-US',
        onboardingToursSeen: { today: 1, editpanel: 1, pips: 1 },
        _savedAt: Date.now(),
        schemaV: 1
      })])
    }
    if (seedMeta && typeof seedMeta === 'object') {
      for (const [k, v] of Object.entries(seedMeta)) {
        db.call('setMeta', [k, String(v)])
      }
    }
    if (typeof seedDb === 'function') {
      seedDb(db)
    }
  } finally {
    db.close()
  }
}

function isMainPageUrl (url) {
  const s = String(url || '')
  return /index\.html/.test(s) && !s.includes('__tomato-float') && !s.includes('__widget')
}

async function waitForMainWindow (app, timeoutMs = 40_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (const w of app.windows()) {
      try {
        if (isMainPageUrl(w.url())) return w
      } catch { /* window closing/navigating */ }
    }
    const remaining = Math.max(500, Math.min(2000, deadline - Date.now()))
    try {
      const next = await app.waitForEvent('window', { timeout: remaining })
      if (isMainPageUrl(next.url())) return next
    } catch { /* re-check open windows on timeout */ }
  }
  const urls = app.windows().map(w => { try { return w.url() } catch { return '<closed>' } })
  throw new Error(`Main PickDone window did not appear within ${timeoutMs}ms (windows: ${urls.join(', ')})`)
}

async function waitForProcessExit (proc, timeoutMs = 5000) {
  if (!proc || proc.exitCode !== null || proc.killed) return true
  return await new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    proc.once('exit', () => { clearTimeout(timer); resolve(true) })
  })
}

async function killProcessTree (proc) {
  if (!proc || !proc.pid || proc.exitCode !== null) return
  if (process.platform === 'win32') {
    await new Promise(resolve => {
      const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
      killer.once('exit', () => resolve())
      killer.once('error', () => resolve())
    })
  } else {
    try { proc.kill('SIGKILL') } catch { /* already gone */ }
  }
  await waitForProcessExit(proc, 4000)
}

export async function removeDirWithRetry (dir) {
  if (!dir) return
  assertIsolatedTempDir(dir)
  for (let i = 0; i < 12; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
      return
    } catch {
      await new Promise(r => setTimeout(r, 150))
    }
  }
}

/**
 * Launch an isolated PickDone Electron instance through Playwright `_electron`.
 * Every instance gets its own temp `TODO_USER_DATA_DIR`, `TODO_DB_DIR`, `TODO_LOG_DIR`,
 * and ephemeral `TODO_SYNC_PORT`.
 */
export async function launchPickDone (options = {}) {
  const {
    name = 'e2e',
    userDataDir: providedDir = null,
    pinLocale = true,
    seedConfig = null,
    seedMeta = null,
    seedDb = null,
    env: extraEnv = {},
    multi = true,
    viewport = { width: 1280, height: 800 },
    collectOutput = false,
    skipWaitShell = false
  } = options

  const ownsDir = !providedDir
  const userDataDir = providedDir || makeIsolatedDir(name)
  assertIsolatedTempDir(userDataDir)

  if (ownsDir) {
    seedIsolatedProfile(userDataDir, { pinLocale, seedConfig, seedMeta, seedDb })
  } else if (seedConfig || seedMeta || seedDb) {
    seedIsolatedProfile(userDataDir, { pinLocale: false, seedConfig, seedMeta, seedDb })
  }

  const syncPort = extraEnv.TODO_SYNC_PORT ? Number(extraEnv.TODO_SYNC_PORT) : await pickFreePort()
  const logDir = path.join(userDataDir, 'logs')
  fs.mkdirSync(logDir, { recursive: true })

  const env = {
    ...process.env,
    TODO_USER_DATA_DIR: userDataDir,
    TODO_DB_DIR: userDataDir,
    TODO_LOG_DIR: logDir,
    TODO_SYNC_PORT: String(syncPort),
    ...(multi ? { PICKDONE_MULTI: '1' } : {}),
    ...extraEnv
  }
  delete env.ELECTRON_RUN_AS_NODE

  const args = [
    '.',
    '--no-focus',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : [])
  ]

  const app = await electron.launch({
    executablePath: ELECTRON_BIN,
    args,
    cwd: APP_ROOT,
    env,
    timeout: 45_000
  })

  const stdout = []
  const stderr = []
  const proc = app.process()
  if (collectOutput && proc) {
    proc.stdout?.on('data', chunk => stdout.push(String(chunk)))
    proc.stderr?.on('data', chunk => stderr.push(String(chunk)))
  }

  const pageErrors = []
  let closed = false

  const close = async ({ keepDir = false, forceKill = false } = {}) => {
    if (closed) return
    closed = true
    if (forceKill) {
      await killProcessTree(proc)
    } else {
      const exited = await Promise.race([
        app.close().then(() => true).catch(() => false),
        waitForProcessExit(proc, 5000)
      ])
      if (!exited || (proc && proc.exitCode === null)) {
        await killProcessTree(proc)
      }
    }
    if (ownsDir && !keepDir) {
      await removeDirWithRetry(userDataDir)
    }
  }

  try {
    const page = await waitForMainWindow(app)
    page.on('pageerror', err => pageErrors.push(String(err?.stack || err)))

    if (viewport) {
      await resizeMainWindow(app, page, viewport.width, viewport.height)
    }

    if (!skipWaitShell) {
      await page.waitForFunction(() => {
        const root = document.querySelector('#app')
        return Boolean(
          window.todoAPI &&
          window.todoAPI.isDataIsolated === true &&
          root && root.__vue_app__ &&
          document.querySelectorAll('.sn-nav-item').length >= 4
        )
      }, { timeout: 40_000 })

      if (pinLocale) {
        await page.evaluate(() => {
          try {
            localStorage.setItem('appLocale', 'en-US')
            localStorage.setItem('onboardingDone', '1')
            localStorage.setItem('onboardingToursSeen', JSON.stringify({ today: 1, editpanel: 1, pips: 1 }))
          } catch { /* ignore */ }
        })
        await expect.poll(() => page.evaluate(() => document.documentElement.lang || ''), { timeout: 10_000 })
          .toMatch(/^en/i)
        await expect(page.locator('.ob-mask')).toHaveCount(0)
      }
    }

    return {
      app,
      page,
      proc,
      userDataDir,
      ownsDir,
      syncPort,
      stdout,
      stderr,
      pageErrors,
      close
    }
  } catch (err) {
    await close().catch(() => {})
    throw err
  }
}

/**
 * Resize Electron's main BrowserWindow to the exact content dimensions so CSS media queries,
 * DayRail fold thresholds (1140px), and narrow-viewport gates (760x480 / 750x520) reflect the
 * real Electron window geometry.
 */
export async function resizeMainWindow (app, page, width, height) {
  await page.setViewportSize({ width, height })
  await expect.poll(() => page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight })), { timeout: 5000 })
    .toEqual({ w: width, h: height })
}

export async function gotoView (page, hash, readySelector = null) {
  await page.evaluate(h => { window.location.hash = h }, hash)
  if (readySelector) {
    await page.locator(readySelector).first().waitFor({ state: 'visible', timeout: 15_000 })
  }
}

export async function dbCall (page, op, payload) {
  return await page.evaluate(({ op: o, payload: p }) => window.todoAPI.dbCall(o, p), { op, payload })
}

export async function commitCommand (page, entity, verb, payload) {
  const res = await page.evaluate(async ({ entity: e, verb: v, payload: p }) => {
    return await window.commands.commit(e, v, p)
  }, { entity, verb, payload })
  if (res && typeof res === 'object' && typeof res.failedIndex === 'number' && res.failedIndex >= 0) {
    throw new Error(`commit(${entity}.${verb}) failed at ${res.failedIndex}: ${res.error || 'unknown'}`)
  }
  return res && Array.isArray(res.results) ? res.results[0] : res
}

export async function dispatchStore (page, action, payload) {
  return await page.evaluate(({ action: a, payload: p }) => {
    const store = (window.appUI && window.appUI.$store) ||
      document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$store
    if (!store) throw new Error('Vuex store not mounted')
    return store.dispatch(a, p)
  }, { action, payload })
}

export async function commitStore (page, mutation, payload) {
  return await page.evaluate(({ mutation: m, payload: p }) => {
    const store = (window.appUI && window.appUI.$store) ||
      document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$store
    if (!store) throw new Error('Vuex store not mounted')
    store.commit(m, p)
  }, { mutation, payload })
}

export async function createTaskViaQuickAdd (page, text) {
  const input = page.locator('.qa-input').first()
  await input.waitFor({ state: 'visible' })
  await input.click()
  await input.fill(text)
  await input.press('Enter')
}

export async function waitForSettingsInDb (page, predicateFn, timeout = 10_000) {
  await expect.poll(async () => {
    const raw = await dbCall(page, 'getMeta', 'db.settingsState')
    if (!raw) return false
    try { return Boolean(predicateFn(JSON.parse(raw))) } catch { return false }
  }, { timeout }).toBe(true)
}
