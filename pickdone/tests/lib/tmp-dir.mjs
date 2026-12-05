/**
 * D4 测试卫生共享 helper — 临时目录与隔离 env。
 *
 * 背景(2026-09 卫生债审计):
 *   ① 84 个测试文件顶层 `mkdtempSync` 后从不 `rmSync`,测试进程退出即泄漏临时目录
 *      (run-all.mjs 每 suite 复用同一进程,长 CI 会积累上千个目录);
 *   ② tests/unit/cli/ 33 个文件裸 `process.env.TODO_DB_DIR=` 赋值不 save/restore。
 *
 * 前提锚定:TodoList 测试模型是「每文件一个独立 node 进程」(run-all.mjs 对每个
 *   *.test.mjs spawn 一次),所以顶层 `process.env.TODO_DB_DIR = ...` 在同文件内
 *   覆盖是安全的;withIsolatedEnv 供需要临时切换 env 的用例/文件使用,退出即恢复。
 *
 * 用法(推荐顶层一次,全文件共享):
 *   const dataDir = isolatedTmpDir('todo-clipre')          // 返回目录,进程退出钩子自动清理
 *   process.env.TODO_DB_DIR = dataDir
 * 或需要精确清理时:
 *   await withTmpDir('todo-x-', async dir => { ... })      // finally rmSync
 * 或需要临时切换 env:
 *   withIsolatedEnv({ TODO_DB_DIR: dir }, () => { ... })   // 返回值透传,异常也恢复
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)
// 进程退出时统一清扫本进程创建的所有临时目录(含未走 finally 的顶层泄漏兜底)
const created = new Set()
let hooksInstalled = false
// maxRetries: win32 上 open 的 SQLite 句柄在 'exit' 钩子时刻尚未释放,unlink 报 EBUSY/EPERM;
// 重试缓解短占用,但 DB 目录在 win32 上可能仍残留(Linux CI 上 unlink-open 语义直接成功)。
function sweep () {
  for (const d of created) {
    try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) } catch { /* best effort */ }
  }
}
function installExitHooks () {
  if (hooksInstalled) return
  hooksInstalled = true
  for (const evt of ['exit', 'beforeExit']) {
    process.on(evt, sweep)
  }
}

/* ---------------- Preflight sweeper (2026-10-09) ----------------
 * Context: exit-only cleanup is bypassed whenever a test child is SIGKILLed / taskkilled
 * (watchdog kill, boot-stall kill, CI job timeout) — %TEMP% accumulated ~14k dirs / ~9.2GB
 * of orphaned test dirs that no exit hook would ever reclaim. The sweeper runs ONCE at the
 * top of tests/run-all.mjs, before any child is spawned, and only deletes dirs that are
 * provably orphaned. Double-guard semantics: a FRESH mtime or a LIVE owning pid means the
 * entry is NEVER deleted, no matter what else matches. */

// Age beyond which a test temp dir is considered abandoned (a full suite run is minutes;
// anything older than half a day cannot belong to a run in progress).
const STALE_MS = 12 * 60 * 60 * 1000

// The test suite's temp-dir prefix family. [determinism 2026-10-25] the hard-coded list
// had silently DRIFTED: 30+ prefix families added since the 2026-10-09 audit (att-, b5-,
// v2s5-, gate-meta-, ...) were never swept, so every SIGKILLed child leaked its dirs into
// %TEMP% forever (self-reinforcing load). The registry is now EXTRACTED from the test
// sources themselves (mkdtempSync/isolatedTmpDir/withTmpDir/newTmpLib literals) — a new
// prefix joins the sweep automatically. Fail-safe: if extraction finds suspiciously few
// prefixes, fall back to the 2026-10-09 hard-coded family (never WIDEN the sweep face).
// W25 2026-11-01: `todo-cov-` joins the family — cli/check-coverage-ratchet.cjs:130 mkdtemps
// `todo-cov-` dirs under os.tmpdir(), and cli/ is OUTSIDE the tests/ source walk below, so
// extraction could never discover it; a coverage-gate process killed mid-run leaked the dir
// forever. (Note `todo-cov-` already matched the `todo-` alternation below — it is spelled
// out anyway so the family list stays self-documenting if `todo-` is ever narrowed.)
// W27 2026-11-01: `jrelay-` joins the family — cli/journey-relay.cjs mkdtemps `jrelay-a-` /
// `jrelay-stage-pidN-` / `jrelay-boot-pidN-` dirs under os.tmpdir(), and cli/ is OUTSIDE the
// tests/ source walk, so extraction could never discover them (same structural blind spot the
// todo-cov- seeding below fixed); a relay run killed mid-flight leaked the dir forever. Note
// neither `journey-` nor `relay-` (both already here) matches the `jrelay-` spelling.
// W29 2026-11-01: keep in step with cli/env-clean.js TEST_TMP_FAMILY (that gate is CJS and
// cannot import this ESM module — the two manifests are a hand-synced pair):
//  ① seeded cov-ratchet-test- / ratchet-test- / vp-linux-sha- (real mkdtemp prefixes the
//     extraction walk misses: check-coverage-ratchet.test.mjs / d11-cli-tomato-schedule-
//     taxonomy.test.mjs / verify-packaged-linux-sha.test.mjs).
//  ② the bare `d\d{1,3}-` / `r\d+-` alternations were narrowed to the ENUMERATED real
//     prefixes (grep over mkdtempSync/isolatedTmpDir/withTmpDir/newTmpLib call sites):
//     d3/d4/d6/d7/d9/d10-d15/d17-d22/d25/d26, r1/r4/r4c/r6/r17. os.tmpdir() is a shared
//     surface — a bare prefix family would rmSync user dirs like `d1-tools` / `r42-notes`.
// W77 2026-11-22: `.tmp-` joins the family — fixture-generating tests (e.g. gate-must-fail-
// golden.test.mjs) mkdtemp dot-prefixed `.tmp-<family>-<rand>` dirs that already leaked two
// repo-tree fossils (.tmp-gate-golden-i18n-nonascii-*, .tmp-w36-i18n-mixed-*). The prefix is
// deliberately dot-headed: it is a git-ignored fixture namespace (pickdone/.gitignore `.tmp-*`
// at any depth), so no real source file or user-named dir starts with it — safe to sweep.
// w29: exported so the w29 sync-anchor test can prove this manifest and cli/env-clean.js's
// TEST_TMP_FAMILY stay behaviorally equal (direct sharing is blocked by the CJS/ESM boundary).
export const FAMILY_FALLBACK = /^(todo-|todo-cov-|jrelay-|cov-ratchet-test-|ratchet-test-|vp-linux-sha-|lan-sync-|pd-|journey-|relay-|pickdone-|\.tmp-|d(3|4|6|7|9|1[0-5]|1[789]|2[0-2]|25|26)-|r(1|4c?|6|17)-)/

let cachedPrefixes = null
function collectPrefixesFromSources () {
  if (cachedPrefixes) return cachedPrefixes
  // W25 2026-11-01: `todo-cov-` seeded (cli/check-coverage-ratchet.cjs mkdtemps it under
  // os.tmpdir(); cli/ is outside the tests/ walk, so extraction can never discover it).
  // W27 2026-11-01: `jrelay-` seeded (cli/journey-relay.cjs mkdtemps `jrelay-a-`/`jrelay-stage-`/
  // `jrelay-boot-` under os.tmpdir(); cli/ is outside the tests/ walk, so extraction can never
  // discover it — same structural blind spot as todo-cov-).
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
 * @param {string} [rootDir] W22: optional scope root (default os.tmpdir(), unchanged).
 *   Lets the sweeper's own unit tests sweep a private fixture root so concurrent test
 *   lanes running this same file against the shared os.tmpdir() can never delete each
 *   other's fixtures.
 * @returns {{ scanned: number, removed: number }} best-effort counts for logging
 */
export function sweepStaleTmpDirs (rootDir = os.tmpdir()) {
  // lane1 M3: when invoked on the default os.tmpdir() surface (run-all.mjs preflight), the
  // namespaced pickdone-tests/ base is swept too — EVERY entry under it is suite-owned by
  // construction, so no family matcher applies there. Any other root (a caller-provided
  // fixture root, or a legacy root-level scan) keeps the prefix-family filter so user files
  // sitting next to the sweep root can never match.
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

/* ---- lane1 M3 (anti-pattern 4): every test temp dir lives under
 * os.tmpdir()/pickdone-tests/ — NEVER inside the repository tree. The old layout dropped
 * mkdtemp dirs straight into os.tmpdir() root (thousands of `todo-*-pid*` siblings next to
 * the user's own files) and some suites hand-rolled `.tmp-*` dirs inside the repo (gitignored,
 * but still SMB-share noise and one .gitignore edit away from pollution). One namespaced base
 * dir keeps the sweep surface small and self-documenting; sweepStaleTmpDirs below scans it
 * WITHOUT the prefix-family filter (everything under pickdone-tests/ is ours by construction)
 * while still sweeping the legacy root-level family for pre-migration orphans. */
export const TESTS_TMP_ROOT = path.join(os.tmpdir(), 'pickdone-tests')

function ensureTestsTmpRoot () {
  try { fs.mkdirSync(TESTS_TMP_ROOT, { recursive: true }) } catch { /* exists / racing suite */ }
  return TESTS_TMP_ROOT
}

/**
 * 创建隔离临时目录并注册自动清理(测试结束/进程退出兜底 rmSync)。
 * 目录名编码 owning pid(`<prefix>...pid<pid>-<随机>`)供 sweepStaleTmpDirs 判活。
 * 基目录固定为 os.tmpdir()/pickdone-tests/ —— 严禁在仓库树内创建临时目录。
 * @param {string} prefix mkdtemp 前缀
 * @returns {string} 目录绝对路径
 */
export function isolatedTmpDir (prefix = 'todo-tmp-') {
  const dir = fs.mkdtempSync(path.join(ensureTestsTmpRoot(), prefix + 'pid' + process.pid + '-'))
  created.add(dir)
  installExitHooks()
  return dir
}

/**
 * withTmpDir:创建临时目录,回调结束后(含异常)立即 rmSync。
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
 * withIsolatedEnv:临时覆盖 process.env 片段,回调结束后(含异常)恢复原值。
 * 依赖每文件独立进程的既有前提;在需要文件内多次切换 env 的场景用这个替代裸赋值。
 * @template T
 * @param {Record<string, string|undefined>} patch 覆盖项(undefined 表示删除该键)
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
 * newTmpLib:TODO_DB_DIR 指向隔离临时目录后 require cli/lib.js 的标准入口。
 * cli/lib.js 进程内缓存 DB 连接,因此每文件只能初始化一次;本 helper 固化
 * 「先设 env 再 require」顺序,防止真实 %APPDATA%/pickdone 被意外写入。
 * @param {string} prefix
 * @returns {{ lib: any, dir: string }}
 */
export function newTmpLib (prefix = 'todo-lib-') {
  const dir = isolatedTmpDir(prefix)
  process.env.TODO_DB_DIR = dir
  return { lib: require_('../../cli/lib.js'), dir }
}
