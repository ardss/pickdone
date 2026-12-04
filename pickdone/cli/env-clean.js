/** Local environment cleanup (companion to the 2026-09-02 environment-isolation audit) — clears test/dev residue left in the system temp directory.
 *  Works both as a standalone CLI (node cli/env-clean.js, see the main branch at the end of the file) and reused by the pickdone CLI `clean` subcommand.
 *  Only touches regenerable test/dev residue; never touches the real user data under %APPDATA%\pickdone. */
const fs = require('fs')
const os = require('os')
const path = require('path')

// W93 F4: the appRoot walk lived inline in pickdone.js's `clean` case (duplicated discovery
// logic; pushed the entry file over the 800-line gate). env-clean owns the clean surface, so
// the app-root resolution lives here now and both callers share it.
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
// W28 fix(2026-11-01): the old hard-coded pair (todo-test- / pd-it-) had DRIFTED from the real
// mkdtemp prefix family (todo-cli-smoke- / todo-shared- / todo-smoke- / pd-upd- / journey- /
// pickdone-* / jrelay- ... — none of them matched, so the clean tool silently left most test
// residue in %TEMP%). This is a SYNCED MANIFEST of tests/lib/tmp-dir.mjs's FAMILY_FALLBACK
// (that registry is ESM and extracts prefixes from the tests/ sources; cli/env-clean.js is CJS
// and cannot require it — keep the two in step when a new prefix family lands there).
// w29 fixes (2026-11-01), both synced to tmp-dir.mjs FAMILY_FALLBACK:
//  ① 补齐实测在用前缀：cov-ratchet-test- (tests/unit/cli/check-coverage-ratchet.test.mjs:70)、
//     ratchet-test- (tests/unit/cli/d11-cli-tomato-schedule-taxonomy.test.mjs:224)、
//     vp-linux-sha- (tests/verify-packaged-linux-sha.test.mjs:21)。
//  ② 收窄破坏面：旧 `d\d{1,3}-` / `r\d+-` 是裸前缀圈地——os.tmpdir() 是共享面，用户自己的
//     `d1-tools`、`r42-notes` 等（stale>12h）会被 rmSync recursive 误删。逐个 grep tests/|cli/
//     实测后枚举真实产出前缀（mkdtempSync/isolatedTmpDir/withTmpDir/newTmpLib 调用点），宁可
//     少清（漏网的靠 tmp-dir.mjs 抽取式 sweeper 兜）也不误删无关目录。
const TEST_TMP_FAMILY = /^(?:todo-|todo-cov-|jrelay-|cov-ratchet-test-|ratchet-test-|vp-linux-sha-|lan-sync-|pd-|journey-|relay-|pickdone-|\.tmp-|d(?:3|4|6|7|9|1[0-5]|1[789]|2[0-2]|25|26)-|r(?:1|4c?|6|17)-)/
// W77 2026-11-22: `.tmp-` joins the family for the legacy os.tmpdir() root sweep; repo-tree
// `.tmp-<family>-<rand>` fixture orphans are collected by the dedicated repo-tree sweep below
// (git-ignored namespace, no real source file starts with it).
// lane1 M3 (synced with tests/lib/tmp-dir.mjs TESTS_TMP_ROOT): new suite temp dirs live under
// os.tmpdir()/pickdone-tests/ — everything in there is suite-owned by construction, so the
// family filter does not apply under it (stale + dead-pid guards still do). Legacy root-level
// family dirs above keep the prefix filter.
const TESTS_TMP_ROOT = path.join(os.tmpdir(), 'pickdone-tests')
// Same safety doctrine as the tmp-dir.mjs preflight sweeper: a FRESH directory may belong to a
// suite running RIGHT NOW (deleting it mid-run cascades MODULE_NOT_FOUND into unrelated tests),
// and a live `pid<N>` marker means an owning process still exists — never touch either.
const STALE_MS = 12 * 60 * 60 * 1000
// W86 F2: entries inside tests/.artifacts that must survive a clean — visual baselines and the
// flake ledger are inputs to test verdicts, not regenerable residue.
const ARTIFACTS_PROTECTED = new Set(['visual-web', 'flake-files.json'])

function collectTargets ({ all = false, appRoot }) {
  const targets = []
  const tmp = os.tmpdir()
  const consider = (dir, entry, scoped, label) => {
    if (!scoped && !TEST_TMP_FAMILY.test(entry)) return
    const pidM = entry.match(/pid(\d+)/)
    // w29 fix(2026-11-01): only ESRCH proves the owner is gone. On Windows process.kill(pid, 0)
    // throws EPERM for a LIVE process owned by someone else — treating any catch as "dead" used
    // to delete a running suite's temp dir mid-flight (same semantics as tmp-dir.mjs pidDead).
    if (pidM) { try { process.kill(Number(pidM[1]), 0); return } catch (e) { if (!e || e.code !== 'ESRCH') return } }
    try { if (Date.now() - fs.statSync(path.join(dir, entry)).mtimeMs < STALE_MS) return } catch { return }
    targets.push({ p: path.join(dir, entry), label })
  }
  // lane1 M3: the namespaced pickdone-tests/ base first (scoped: every entry is suite-owned),
  // then the legacy os.tmpdir() root with the prefix-family filter.
  try {
    for (const e of fs.readdirSync(TESTS_TMP_ROOT, { withFileTypes: true })) {
      if (e.isDirectory()) consider(TESTS_TMP_ROOT, e.name, true, '测试临时 userData(pickdone-tests)')
    }
  } catch { /* base dir not created yet */ }
  // W87-F2: withFileTypes + directory filter — the legacy root sweep was the only one of the
  // four sweeps without one, so a stale FILES_* / stray file >12h old in %TEMP% matching the
  // family prefix got rmSync'd (rmSync recursive on a file path deletes the file). Only
  // directories are cleanup targets, same as the pickdone-tests/ loop above.
  try {
    for (const e of fs.readdirSync(tmp, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      consider(tmp, e.name, false, '测试临时 userData')
    }
  } catch { /* unreadable tmpdir — nothing to sweep */ }
  // W77 2026-11-22: repo-tree `.tmp-*` fixture orphans (SIGKILLed test children bypass the
  // suite's own afterEach debris sweep). Same stale guard as above; only DIRECTORIES under
  // appRoot match, and `.tmp-*` is git-ignored, so real sources can never be caught.
  try {
    for (const entry of fs.readdirSync(appRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('.tmp-')) continue
      // W78 fix: `.tmp-daily-report/` is NOT fixture residue — it holds the maintenance-wave
      // reports (task-book protocol step-5 deliverables). Sweeping it on the 12h staleness
      // rule scheduled live deliverables for deletion; every OTHER stale `.tmp-*` dir still
      // gets collected below.
      if (entry.name === '.tmp-daily-report') continue
      const full = path.join(appRoot, entry.name)
      try { if (Date.now() - fs.statSync(full).mtimeMs < STALE_MS) continue } catch { continue }
      targets.push({ p: full, label: '仓库树 .tmp-* fixture 残留' })
    }
  } catch { /* a missing appRoot has nothing to sweep */ }
  // W86 F2: tests/.artifacts is not pure residue — it holds git-ignored long-lived test state:
  // visual-web/*.png screenshot baselines and flake-files.json (the flake ledger). The old
  // unconditional whole-dir push rmSync'd those on every clean. Sweep the dir's ENTRIES instead:
  // the protected names are never touched, and everything else keeps the same STALE_MS guard the
  // other targets apply (a fresh artifact may belong to a suite running right now).
  try {
    const artifactsDir = path.join(appRoot, 'tests', '.artifacts')
    for (const entry of fs.readdirSync(artifactsDir, { withFileTypes: true })) {
      if (ARTIFACTS_PROTECTED.has(entry.name)) continue
      const full = path.join(artifactsDir, entry.name)
      try { if (Date.now() - fs.statSync(full).mtimeMs < STALE_MS) continue } catch { continue }
      targets.push({ p: full, label: '测试日志产物' })
    }
  } catch { /* no artifacts dir — nothing to sweep */ }
  // W94 F4: `.dev-data` used to be pushed UNCONDITIONALLY — cleanEnv rmSync's it recursive,
  // so a LIVE dev App's data dir could be deleted mid-session. Same staleness guard as every
  // other family above: a recently modified (in-use) .dev-data is skipped; only one that has
  // been quiet for longer than STALE_MS is collected.
  try {
    const devData = path.join(appRoot, '.dev-data')
    if (Date.now() - fs.statSync(devData).mtimeMs >= STALE_MS) {
      targets.push({ p: devData, label: '开发数据目录(.dev-data)' })
    }
  } catch { /* no .dev-data — nothing to sweep */ }
  // cli-3: `--all` was a dead flag (collected but never consulted). It now means exactly one
  // thing: include the pickdone-backups repo-tree leak in the cleanup pass.
  if (all) targets.push({ p: path.join(appRoot, 'pickdone-backups'), label: '仓库残留备份泄漏(pickdone-backups)' })
  return targets.filter(t => { try { fs.statSync(t.p); return true } catch { return false } })
}

function dirSize (dir) {
  // W93 F4: targets are not always directories — the tests/.artifacts sweep collects FILE
  // entries (stale logs, flake ledgers). readdirSync on a file throws ENOTDIR and the catch
  // returned 0, so every file artifact reported "0B". Stat first: a plain file is its own size.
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
 *  W28: `list` is capped at MAX_LIST entries (totalCount carries the real size) — a %TEMP%
 *  with tens of thousands of stale family dirs used to blow up consumers' stdio buffers
 *  (the CLI --json path failed with ERR_CHILD_PROCESS_STDIO_MAXBUFFER on this exact shape). */
const MAX_LIST = 500
function cleanEnv ({ all = false, dry = false, appRoot }) {
  const collected = collectTargets({ all, appRoot })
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
