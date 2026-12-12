/**
 * Shared test-hygiene helper — temp directories and isolated env.
 *
 * Test temp dirs must always be reclaimed: a bare top-level `mkdtempSync` without `rmSync`
 * leaks its directory when the process exits, and a bare `process.env.TODO_DB_DIR=` assignment
 * without save/restore leaks into everything that runs later.
 *
 * Premise: the test model is "one independent node process per test file" (the runner spawns
 * each *.test.mjs once), so a top-level `process.env.TODO_DB_DIR = ...` is safe within a file;
 * withIsolatedEnv is for cases/files that need to switch env temporarily and restores on exit.
 *
 * Usage (recommended: once at top level, shared by the whole file):
 *   const dataDir = isolatedTmpDir('todo-clipre')          // returns the dir; cleaned up by the exit hook
 *   process.env.TODO_DB_DIR = dataDir
 * or when exact cleanup is needed:
 *   await withTmpDir('todo-x-', async dir => { ... })      // rmSync in finally
 * or to switch env temporarily:
 *   withIsolatedEnv({ TODO_DB_DIR: dir }, () => { ... })   // return value passes through; env restored on throw too
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)
// Every temp dir this process created is swept on process exit (also the backstop for top-level
// dirs that never reach a finally).
const created = new Set()
let hooksInstalled = false
// Best-effort cleanup at process exit. Do NOT pass maxRetries here: on win32 any SQLite handle
// still open in this process cannot close while JS is blocked inside the 'exit' hook, so
// retrying with a delay only burns ~5.5 s per file without ever deleting the directory. When run
// under the Vitest forks pool, the parent runner removes this child's directories right after the child
// exits and the OS releases its handles; sweepStaleTmpDirs catches leftovers from standalone runs.
function sweep () {
  for (const d of [...created]) {
    try {
      fs.rmSync(d, { recursive: true, force: true })
      created.delete(d)
    } catch { /* handle still open on win32; the parent runner or next sweep removes it */ }
  }
}
function installExitHooks () {
  if (hooksInstalled) return
  hooksInstalled = true
  for (const evt of ['exit', 'beforeExit']) {
    process.on(evt, sweep)
  }
}

/* ---------------- Preflight sweeper ----------------
 * Exit-only cleanup is bypassed whenever a test child is SIGKILLed / taskkilled (watchdog kill,
 * boot-stall kill, CI job timeout) — orphaned test dirs then accumulate in the temp dir with no
 * exit hook to reclaim them. The sweeper runs ONCE at the top of the test runner, before any
 * child is spawned, and only deletes dirs that are provably orphaned. Double-guard semantics: a
 * FRESH mtime or a LIVE owning pid means the entry is NEVER deleted, no matter what else matches. */

// Age beyond which a test temp dir is considered abandoned (a full suite run is minutes;
// anything older than half a day cannot belong to a run in progress).
const STALE_MS = 12 * 60 * 60 * 1000

// The test suite's temp-dir prefix family (the fallback for the source extraction below). The
// extracted registry comes from the test sources themselves (mkdtempSync/isolatedTmpDir/
// withTmpDir/newTmpLib literals), so a new prefix joins the sweep automatically; prefixes created
// by code OUTSIDE the tests/ source walk must be seeded here by hand. Fail-safe: if extraction
// finds suspiciously few prefixes, fall back to this hard-coded family (never WIDEN the sweep face).
// This manifest is a hand-synced pair with cli/env-clean.js TEST_TMP_FAMILY (that file is CJS and
// cannot import this ESM module) — keep the two in step. Entries:
//  - `todo-cov-`, `jrelay-`: prefixes created under os.tmpdir() by cli-side code the tests/ walk
//    never sees, so extraction can never discover them; they stay listed so legacy orphans keep
//    being sweepable. `todo-cov-` already matches the `todo-`
//    alternation and `jrelay-` matches neither `journey-` nor `relay-`; both are spelled out so
//    the family list stays self-documenting.
//  - cov-ratchet-test- / ratchet-test- / vp-linux-sha-: real mkdtemp prefixes the extraction
//    walk misses.
//  - the `d..`/`r..` alternations are ENUMERATED real prefixes (from the
//    mkdtempSync/isolatedTmpDir/withTmpDir/newTmpLib call sites), never bare `d\d+-` / `r\d+-`:
//    os.tmpdir() is a shared surface, and a bare prefix family would rmSync user dirs such as
//    `d1-tools` / `r42-notes`.
//  - `.tmp-`: fixture-generating tests mkdtemp dot-prefixed `.tmp-<family>-<rand>` dirs. The
//    prefix is deliberately dot-headed: it is a git-ignored fixture namespace (`.tmp-*` at any
//    depth), so no real source file or user-named dir starts with it — safe to sweep.
// FAMILY_FALLBACK is exported so a sync-anchor test can prove this manifest and
// cli/env-clean.js's TEST_TMP_FAMILY stay behaviorally equal.
export const FAMILY_FALLBACK = /^(todo-|todo-cov-|jrelay-|cov-ratchet-test-|ratchet-test-|vp-linux-sha-|lan-sync-|pd-|journey-|relay-|pickdone-|\.tmp-|d(3|4|6|7|9|1[0-5]|1[789]|2[0-2]|25|26)-|r(1|4c?|6|17)-)/

let cachedPrefixes = null
function collectPrefixesFromSources () {
  if (cachedPrefixes) return cachedPrefixes
  // `todo-cov-` and `jrelay-` are seeded: both are mkdtemp'd under os.tmpdir() by code outside
  // the tests/ walk (cli/), so extraction can never discover them.
  const prefixes = new Set(['todo-', 'todo-cov-', 'jrelay-', 'lan-sync-', 'pickdone-']) // historic core, always in
  const testsRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  // static part of the first string literal of a prefix argument (template literals
  // contribute their static head; the trailing '-' is what makes it a directory prefix)
  const res = [
    /mkdtempSync\(\s*(?:path\.join\(\s*[^,)]+,\s*)?['"`]([^'"`$]+?)['"`]/g,
    /(?:isolatedTmpDir|withTmpDir|newTmpLib)\(\s*['"`]([^'"`$]+?)['"`]/g
  ]
  const walk = dir => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (e.name !== '.artifacts' && e.name !== 'node_modules') walk(full)
        continue
      }
      if (!/\.(mjs|js|cjs)$/.test(e.name)) continue
      let src = ''
      try { src = fs.readFileSync(full, 'utf8') } catch { continue }
      for (const re of res) {
        for (const m of src.matchAll(re)) {
          let p = m[1]
          if (!p.includes('-')) continue // not a directory-prefix shape
          if (p.length > 40) continue // not a prefix (a path or a sentence)
          if (!p.endsWith('-')) p = p.slice(0, p.lastIndexOf('-') + 1)
          if (p) prefixes.add(p)
        }
      }
    }
  }
  walk(testsRoot)
  cachedPrefixes = prefixes
  return prefixes
}

/** Prefix-family matcher used by the sweep. Falls back to the hard-coded family when the
 * source extraction looks broken (too few prefixes = we would silently SHRINK the sweep). */
function familyMatcher () {
  const prefixes = collectPrefixesFromSources()
  if (prefixes.size < 12) return name => FAMILY_FALLBACK.test(name)
  return name => { for (const p of prefixes) if (name.startsWith(p)) return true; return false }
}
// Directory names carry the owning pid as `<prefix>...pid<pid>-<mkdtemp-random>` so the
// sweeper can prove the owner is dead before deleting.
const PID_RE = /pid(\d+)-/

/** True when the pid encoded in a dir name is provably not running on this machine. */
function pidDead (name) {
  const m = PID_RE.exec(name)
  if (!m) return true // no pid encoding: only deletable via the 12h age guard below
  try {
    process.kill(Number(m[1]), 0)
    return false // signal 0 = existence probe; success ⇒ alive
  } catch (e) {
    return e.code === 'ESRCH' // ESRCH = no such process; EPERM = alive (owned by someone else)
  }
}

/**
 * Delete orphaned test temp dirs from os.tmpdir(): an entry is removed only when it
 * (a) matches the suite's prefix family, (b) has an mtime older than 12h, AND
 * (c) carries no live owning pid. Fresh mtime OR live pid ⇒ never deleted.
 * @param {string} [rootDir] optional scope root (default os.tmpdir()). Lets the sweeper's own
 *   unit tests sweep a private fixture root so concurrent test processes running this same file
 *   against the shared os.tmpdir() can never delete each other's fixtures.
 * @returns {{ scanned: number, removed: number }} best-effort counts for logging
 */
export function sweepStaleTmpDirs (rootDir = os.tmpdir()) {
  // When invoked on the default os.tmpdir() surface (the runner preflight), the namespaced
  // pickdone-tests/ base is swept too — EVERY entry under it is suite-owned by construction, so
  // no family matcher applies there. Any other root (a caller-provided fixture root, or a legacy
  // root-level scan) keeps the prefix-family filter so user files sitting next to the sweep
  // root can never match.
  const surfaces = [{ dir: rootDir, scoped: false }]
  if (rootDir === os.tmpdir()) surfaces.unshift({ dir: TESTS_TMP_ROOT, scoped: true })
  let scanned = 0
  let removed = 0
  const isFamily = familyMatcher()
  const now = Date.now()
  for (const { dir, scoped } of surfaces) {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      if (!e.isDirectory() || (!scoped && !isFamily(e.name))) continue
      scanned++
      const full = path.join(dir, e.name)
      let st = null
      try { st = fs.statSync(full) } catch { continue }
      if (now - st.mtimeMs < STALE_MS) continue // guard 1: fresh — maybe an in-flight run
      if (!pidDead(e.name)) continue // guard 2: owning pid alive — never delete
      try {
        fs.rmSync(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        removed++
      } catch { /* locked by another process — leave it for the next sweep */ }
    }
  }
  return { scanned, removed }
}

/* ---- Every test temp dir lives under os.tmpdir()/pickdone-tests/ — NEVER inside the
 * repository tree and never directly in the os.tmpdir() root. One namespaced base dir keeps
 * the sweep surface small and self-documenting; sweepStaleTmpDirs scans it WITHOUT the
 * prefix-family filter (everything under pickdone-tests/ is suite-owned by construction) while
 * still sweeping the legacy root-level family for pre-migration orphans. */
export const TESTS_TMP_ROOT = path.join(os.tmpdir(), 'pickdone-tests')

function ensureTestsTmpRoot () {
  try { fs.mkdirSync(TESTS_TMP_ROOT, { recursive: true }) } catch { /* exists / racing suite */ }
  return TESTS_TMP_ROOT
}

/**
 * Create an isolated temp dir and register it for automatic cleanup (backstop rmSync on process
 * exit).
 * The dir name encodes the owning pid (`<prefix>...pid<pid>-<random>`) so sweepStaleTmpDirs can
 * prove the owner is dead.
 * The base dir is fixed at os.tmpdir()/pickdone-tests/ — never create temp dirs inside the repo tree.
 * @param {string} prefix mkdtemp prefix
 * @returns {string} absolute dir path
 */
export function isolatedTmpDir (prefix = 'todo-tmp-') {
  const dir = fs.mkdtempSync(path.join(ensureTestsTmpRoot(), prefix + 'pid' + process.pid + '-'))
  created.add(dir)
  installExitHooks()
  return dir
}

/**
 * withTmpDir: create a temp dir and rmSync it right after the callback ends (also on throw).
 * @template T
 * @param {string} prefix
 * @param {(dir: string) => T} fn
 * @returns {Promise<T>|T}
 */
export async function withTmpDir (prefix, fn) {
  const dir = fs.mkdtempSync(path.join(ensureTestsTmpRoot(), prefix + 'pid' + process.pid + '-'))
  try {
    return await fn(dir)
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
}

/**
 * withIsolatedEnv: temporarily override a slice of process.env; the original values are restored
 * after the callback ends (also on throw).
 * Relies on the one-process-per-file premise; use this instead of bare assignment when a file
 * needs to switch env more than once.
 * @template T
 * @param {Record<string, string|undefined>} patch overrides (undefined deletes the key)
 * @param {() => T} fn
 * @returns {T}
 */
export function withIsolatedEnv (patch, fn) {
  const saved = new Map()
  for (const [k, v] of Object.entries(patch)) {
    saved.set(k, process.env[k])
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try {
    return fn()
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

/**
 * newTmpLib: the standard entry for pointing TODO_DB_DIR at an isolated temp dir and then
 * requiring cli/lib.js.
 * cli/lib.js caches the DB connection in-process, so it can be initialized only once per file;
 * this helper fixes the "set env first, then require" order so the real user data dir
 * (%APPDATA%/pickdone) is never written by accident.
 * @param {string} prefix
 * @returns {{ lib: any, dir: string }}
 */
export function newTmpLib (prefix = 'todo-lib-') {
  const dir = isolatedTmpDir(prefix)
  process.env.TODO_DB_DIR = dir
  return { lib: require_('../../cli/lib.js'), dir }
}
