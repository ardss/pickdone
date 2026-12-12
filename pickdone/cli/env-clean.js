/** Local environment cleanup — clears test/dev residue left in the system temp directory.
 *  Works both as a standalone CLI (node cli/env-clean.js, see the main branch at the end of the file) and reused by the pickdone CLI `clean` subcommand.
 *  Only touches regenerable test/dev residue; never touches the real user data under %APPDATA%\pickdone. */
const fs = require('fs')
const os = require('os')
const path = require('path')

// env-clean owns the clean surface, so the app-root resolution lives here and every caller
// (the pickdone CLI `clean` subcommand included) shares this one implementation.
function findAppRoot () {
  let probe = __dirname
  let root = path.resolve(__dirname, '..')
  for (let i = 0; i < 6; i++) {
    try {
      if (JSON.parse(fs.readFileSync(path.join(probe, 'package.json'), 'utf8')).name === 'pickdone') { root = probe; break }
    } catch {}
    const up = path.dirname(probe)
    if (up === probe) break
    probe = up
  }
  return root
}

/** Collect cleanable targets: test-isolation userData (todo-test-* and pd-it-*), test logs, the dev
 *  data directory (.dev-data) are default targets. The legacy repo-tree pickdone-backups leak
 *  (auto snapshots the old parent-of-userData derivation wrote next to the source tree) is
 *  OPT-IN via --all: unlike the other targets it is not pure residue — a user may have moved
 *  real backups there, so bulk-deleting it must never happen on a bare clean. */
// TEST_TMP_FAMILY is a hand-synced manifest of tests/support/tmp-dir.mjs's FAMILY_FALLBACK (that
// registry is ESM and extracts prefixes from the tests/ sources; this file is CJS and cannot
// require it — keep the two in step when a prefix family lands there).
// ① It must list every prefix actually produced under os.tmpdir(); a drifted list silently
//    leaves test residue behind.
// ② Destructive surface is kept narrow: os.tmpdir() is a shared surface — a bare `d\d+-` /
//    `r\d+-` family would rmSync recursive a user's own `d1-tools` / `r42-notes` (stale >12h).
//    Only the enumerated real prefixes are listed; under-cleaning is preferred over deleting an
//    unrelated dir (the extraction-based sweeper in tmp-dir.mjs is the backstop).
const TEST_TMP_FAMILY = /^(?:todo-|todo-cov-|jrelay-|cov-ratchet-test-|ratchet-test-|vp-linux-sha-|lan-sync-|pd-|journey-|relay-|pickdone-|\.tmp-|d(?:3|4|6|7|9|1[0-5]|1[789]|2[0-2]|25|26)-|r(?:1|4c?|6|17)-)/
// `.tmp-` is part of the family for the legacy os.tmpdir() root sweep; repo-tree
// `.tmp-<family>-<rand>` fixture orphans are collected by the dedicated repo-tree sweep below
// (git-ignored namespace, no real source file starts with it).
// TESTS_TMP_ROOT mirrors tests/support/tmp-dir.mjs TESTS_TMP_ROOT: suite temp dirs live under
// os.tmpdir()/pickdone-tests/ — everything in there is suite-owned by construction, so the
// family filter does not apply under it (stale + dead-pid guards still do). Legacy root-level
// family dirs keep the prefix filter.
const TESTS_TMP_ROOT = path.join(os.tmpdir(), 'pickdone-tests')
// Same safety doctrine as the tmp-dir.mjs preflight sweeper: a FRESH directory may belong to a
// suite running RIGHT NOW (deleting it mid-run cascades MODULE_NOT_FOUND into unrelated tests),
// and a live `pid<N>` marker means an owning process still exists — never touch either.
const STALE_MS = 12 * 60 * 60 * 1000
// Entries inside tests/.artifacts that must survive a clean — the visual baselines are inputs
// to test verdicts, not regenerable residue.
const ARTIFACTS_PROTECTED = new Set(['visual-web'])

// scanRoots overrides the two machine-global temp roots (tests pass private dirs so a run never
//  reads, or deletes, whatever other suites left in the real temp dir); defaults are production.
function collectTargets ({ all = false, appRoot, scanRoots = {} }) {
  const targets = []
  const tmp = scanRoots.tmp || os.tmpdir()
  const testsTmpRoot = scanRoots.testsTmp || TESTS_TMP_ROOT
  const consider = (dir, entry, scoped, label) => {
    if (!scoped && !TEST_TMP_FAMILY.test(entry)) return
    const pidM = entry.match(/pid(\d+)/)
    // Only ESRCH proves the owner is gone. On Windows process.kill(pid, 0) throws EPERM for a
    // LIVE process owned by someone else — any other error must be treated as "still alive"
    // (same semantics as tmp-dir.mjs pidDead).
    if (pidM) { try { process.kill(Number(pidM[1]), 0); return } catch (e) { if (!e || e.code !== 'ESRCH') return } }
    try { if (Date.now() - fs.statSync(path.join(dir, entry)).mtimeMs < STALE_MS) return } catch { return }
    targets.push({ p: path.join(dir, entry), label })
  }
  // The namespaced pickdone-tests/ base first (scoped: every entry is suite-owned), then the
  // legacy os.tmpdir() root with the prefix-family filter.
  try {
    for (const e of fs.readdirSync(testsTmpRoot, { withFileTypes: true })) {
      if (e.isDirectory()) consider(testsTmpRoot, e.name, true, '测试临时 userData(pickdone-tests)')
    }
  } catch { /* base dir not created yet */ }
  // Only DIRECTORIES are cleanup targets: withFileTypes + the directory filter keeps a stale
  // FILE in the temp root matching the family prefix from being rmSync'd (rmSync recursive on a
  // file path deletes the file) — same as the pickdone-tests/ loop above.
  try {
    for (const e of fs.readdirSync(tmp, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      consider(tmp, e.name, false, '测试临时 userData')
    }
  } catch { /* unreadable tmpdir — nothing to sweep */ }
  // Repo-tree `.tmp-*` fixture orphans (a SIGKILLed test child bypasses the suite's own afterEach
  // debris sweep). Same stale guard as above; only DIRECTORIES under appRoot match, and `.tmp-*`
  // is git-ignored, so real sources can never be caught.
  try {
    for (const entry of fs.readdirSync(appRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('.tmp-')) continue
      // `.tmp-daily-report/` is NOT fixture residue — it holds maintenance-wave report
      // deliverables and must never be swept. Every OTHER stale `.tmp-*` dir is still collected
      // below.
      if (entry.name === '.tmp-daily-report') continue
      const full = path.join(appRoot, entry.name)
      try { if (Date.now() - fs.statSync(full).mtimeMs < STALE_MS) continue } catch { continue }
      targets.push({ p: full, label: '仓库树 .tmp-* fixture 残留' })
    }
  } catch { /* a missing appRoot has nothing to sweep */ }
  // tests/.artifacts is not pure residue — it holds git-ignored long-lived test state
  // (visual-web/*.png screenshot baselines). Never push the
  // whole dir: sweep the dir's ENTRIES instead — the protected names are never touched, and
  // everything else keeps the same STALE_MS guard the other targets apply (a fresh artifact may
  // belong to a suite running right now).
  try {
    const artifactsDir = path.join(appRoot, 'tests', '.artifacts')
    for (const entry of fs.readdirSync(artifactsDir, { withFileTypes: true })) {
      if (ARTIFACTS_PROTECTED.has(entry.name)) continue
      const full = path.join(artifactsDir, entry.name)
      try { if (Date.now() - fs.statSync(full).mtimeMs < STALE_MS) continue } catch { continue }
      targets.push({ p: full, label: '测试日志产物' })
    }
  } catch { /* no artifacts dir — nothing to sweep */ }
  // `.dev-data` gets the same staleness guard as every other family above (cleanEnv rmSync's it
  // recursive, so a LIVE dev App's data dir must not be deleted mid-session): a recently
  // modified (in-use) .dev-data is skipped; only one quiet for longer than STALE_MS is collected.
  try {
    const devData = path.join(appRoot, '.dev-data')
    if (Date.now() - fs.statSync(devData).mtimeMs >= STALE_MS) {
      targets.push({ p: devData, label: '开发数据目录(.dev-data)' })
    }
  } catch { /* no .dev-data — nothing to sweep */ }
  // `--all` means exactly one thing: include the pickdone-backups repo-tree leak in the cleanup
  // pass.
  if (all) targets.push({ p: path.join(appRoot, 'pickdone-backups'), label: '仓库残留备份泄漏(pickdone-backups)' })
  return targets.filter(t => { try { fs.statSync(t.p); return true } catch { return false } })
}

function dirSize (dir) {
  // Targets are not always directories — the tests/.artifacts sweep collects FILE entries (stale
  // logs etc.). A plain file is its own size; walking it with readdirSync would throw ENOTDIR
  // and report 0B.
  try { if (fs.statSync(dir).isFile()) return fs.statSync(dir).size } catch { return 0 }
  let n = 0
  const walk = d => {
    let entries = []
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(d, e.name)
      if (e.isDirectory()) walk(full)
      else { try { n += fs.statSync(full).size } catch {} }
    }
  }
  walk(dir)
  return n
}

function fmt (n) {
  if (n > 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + 'MB'
  if (n > 1024) return (n / 1024).toFixed(0) + 'KB'
  return n + 'B'
}

/** Run the cleanup. Returns {list:[{label,p,size,cleaned}], total, failedCount}
 *  `list` is capped at MAX_LIST entries (totalCount carries the real size) — an unbounded list
 *  from a temp dir holding tens of thousands of stale family dirs would blow up consumers'
 *  stdio buffers (ERR_CHILD_PROCESS_STDIO_MAXBUFFER). */
const MAX_LIST = 500
function cleanEnv ({ all = false, dry = false, appRoot, scanRoots }) {
  const collected = collectTargets({ all, appRoot, scanRoots })
  const list = []
  let failedCount = 0
  let total = 0
  for (const t of collected) {
    const size = dirSize(t.p)
    let cleaned = false
    if (!dry) {
      try { fs.rmSync(t.p, { recursive: true, force: true }); cleaned = true } catch { failedCount++ }
    } else cleaned = true
    if (list.length < MAX_LIST) list.push({ label: t.label, path: t.p, size, sizeText: fmt(size), cleaned })
    total += size
  }
  return { list, totalCount: collected.length, total, totalText: fmt(total), failedCount }
}

module.exports = { cleanEnv, collectTargets, dirSize, fmt, findAppRoot, TEST_TMP_FAMILY }

if (require.main === module) {
  const args = new Set(process.argv.slice(2))
  const appRoot = path.resolve(__dirname, '..')
  const r = cleanEnv({ all: args.has('--all'), dry: args.has('--dry-run'), appRoot })
  for (const it of r.list) {
    console.log(`${args.has('--dry-run') ? '[dry-run] ' : it.cleaned ? 'cleaned  ' : 'skip(占用)  '}${it.label}  ${it.sizeText}  ${it.path}`)
  }
  console.log(args.has('--dry-run')
    ? `dry-run: ${r.list.length} 项可清理, 合计 ${r.totalText}`
    : `done: 清理 ${r.list.filter(i => i.cleaned).length} 项(${r.totalText}), 跳过 ${r.failedCount} 项(被占用)`)
}
