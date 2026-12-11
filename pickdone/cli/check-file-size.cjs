#!/usr/bin/env node
/* eslint-env node */
/**
 * Structure size gate — structural size is one of the protection dimensions.
 *
 * Ratchet:
 *   - Each class of files has warn/error limits (see LIMITS).
 *   - Over-limit files are recorded in structure-baseline.json (committed) — red condition =
 *     lines > max(hard limit, baseline), i.e. a grandfathered file goes red when it grows by a
 *     single line; it may only shrink, never grow.
 *   - --update-baseline regenerates the baseline but only accepts a new value < the old one
 *     (down-tightening needs an explicit committed diff; raising it must be done by hand in the JSON).
 *
 * Net-code metric (rhetoric compliance):
 *   A second metric, netCodeChars = code characters left after stripping comments/blank lines
 *   (.vue: <script> section only). A line count that drops across or sits near the hard-limit
 *   neighbourhood while the net code does not drop with it is cosmetic compliance — red.
 *   Compared against the same metric of `git show HEAD:<file>`; skipped when there is no git or
 *   the file is not in HEAD (fixture trees). Legacy baseline entries (plain numbers) have no net
 *   field: line-count judgment only, migrated to {lines,net} on --update-baseline.
 *
 *   Threshold: red condition = net-char drop < line drop × old average line width × 0.5.
 *   The 0.5 factor is a deliberately loose grey zone: a real refactor almost always brings the
 *   net chars down (whole code blocks move out), while moving/reformatting comments changes net
 *   chars by ≈ 0. Known false-positive shape: merging short lines into long ones (the reverse of
 *   formatting one long line into several short ones) right at the cap neighbourhood — the line
 *   count drops a lot, the net chars may not meet the bar, and the file goes red; absorb it by
 *   splitting or by --update-baseline. A false red is preferred over letting cosmetic
 *   compliance through. CRLF is normalized before measuring; same rule on both sides.
 *
 * Progressive tightening (strict tier for new files): a file with no baseline entry that does
 * not exist in HEAD (= a new file) is judged at error 600 / warn 400; existing files (tracked in
 * HEAD or registered in the baseline) keep their own caps — existing files are not squeezed all
 * at once. When git cannot be read (fixture without .git) the strict tier is off and the plain
 * caps apply (golden fs fixtures rely on this fallback).
 *
 * commitments section: structure-baseline.json may register time-limited split commitments
 * { "<rel>": { "due": "YYYY-MM-DD", "note": "..." } }; an expired one (due < today) is red.
 * A missing or too-short note is red too (a commitment must state the split plan).
 *
 * Usage:
 *   node cli/check-file-size.cjs                # full scan (ci tier)
 *   node cli/check-file-size.cjs --staged       # only git-staged files (pre-commit tier, seconds)
 *   node cli/check-file-size.cjs --update-baseline
 */
const fs = require('fs')
const path = require('path')

const ROOT = process.env.GATE_ROOT || path.join(__dirname, '..') // GATE_ROOT: golden-fixture self-tests point the gate at a temp tree
const BASELINE = process.env.GATE_BASELINE || path.join(__dirname, 'structure-baseline.json') // GATE_BASELINE: commitments self-tests point the ratchet at a fixture baseline

// Strict tier for new files: a file with no baseline/grandfather entry is judged by this pair;
// existing files use their own tiered limits.
const NEW_FILE_LIMITS = { warn: 400, error: 600 }

// Exempt directories match on segment boundaries. A bare `rel.startsWith('tests')` would exempt
// paths that merely share the prefix (`tests-utils.js`, `teststrap.js`, `scripts-v2/`) — only
// "the directory itself" or "directory/sub-path" is exempt.
const EXEMPT_DIRS = ['tests', 'scripts', 'browser-dev', 'mobile/android/app/build']
function inExemptDir (rel) {
  return EXEMPT_DIRS.some(d => rel === d || rel.startsWith(d + '/'))
}

// Line limits (warn, error), tiered by directory/type. Only error is red; warn prints but does not block.
// server/ needs its own entry — without one it falls into the fallback (1200) blind spot.
const LIMITS = [
  { test: p => /^renderer\/js\/store\//.test(p), warn: 400, error: 700 },
  { test: p => /^renderer\/js\/utils\//.test(p), warn: 300, error: 500 },
  { test: p => /^renderer\/js\/views\//.test(p) && p.endsWith('.vue'), warn: 500, error: 800 },
  { test: p => /^renderer\/js\/components\//.test(p) && p.endsWith('.vue'), warn: 500, error: 800 },
  { test: p => /^renderer\/js\//.test(p), warn: 500, error: 800 },
  { test: p => /^src\/main\//.test(p), warn: 500, error: 800 },
  { test: p => /^shared\//.test(p), warn: 300, error: 500 },
  { test: p => /^cli\//.test(p), warn: 500, error: 800 },
  { test: p => /^server\//.test(p), warn: 500, error: 800 }
]

function limitFor (rel) {
  for (const l of LIMITS) if (l.test(rel)) return l
  return { warn: 800, error: 1200 }
}

// The tier lookup is exported so pin suites derive their caps from THIS one implementation
// instead of hand-copying the numbers (a cap raised here must not desynchronize the pins).
// main() is require.main-guarded at the bottom, so requiring the gate as a module does not run
// the full-tree scan or process.exit() the host.
module.exports = { LIMITS, NEW_FILE_LIMITS, limitFor }

// shared walker (lib-filescan.cjs) — default skips (node_modules/dist/renderer-dist/dot-dirs)
// and default extensions (.js/.vue/.cjs/.mjs, no .d.ts)
const { listFiles } = require('./lib-filescan.cjs')

// ---- net-code metrics ----

/** Heuristic comment stripper (structure measurement, not parsing): block comments and
 *  line comments blanked in place. ONE alternating scan — `/\*...\*\/` and `//...` compete
 *  left-to-right, so a `/*` that only appears inside a line comment ("locales/*.js") is
 *  consumed by the line-comment arm instead of opening a phantom block comment that would
 *  blank real code up to the next star-slash.
 *  Remaining heuristic false-positive surface: `//` or `/*` inside string/template literals is
 *  stripped as a comment — symmetric on both sides of the comparison, so the rhetorical
 *  ratchet tolerates the noise. */
function blankComments (src) {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, m => m.replace(/[^\n]/g, ' '))
}

/** For .vue files only the <script> section counts as code (template/style lines are not
 *  the rhetorical currency a splitter moves around). No <script> → net 0 (skip check). */
function scriptSection (src) {
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/i)
  return m ? m[1] : ''
}

/** Normalize CRLF first so Windows/POSIX checkouts measure identically. */
function measure (src, isVue) {
  const norm = src.replace(/\r\n/g, '\n')
  const body = isVue ? scriptSection(norm) : norm
  const net = blankComments(body)
    .split('\n')
    .filter(l => l.trim())
    .join('').length
  return { lines: norm.split('\n').length, net }
}

function headMetrics (file, isVue, git) {
  try {
    return measure(git(['show', 'HEAD:' + file]), isVue)
  } catch {
    return null // not in HEAD / no repo / transient git error → rhetorical check skipped for this file
  }
}

// ---- baseline (schema v2: { files: { rel: {lines, net} }, commitments: {...} }) ----

function loadBaseline () {
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
  } catch (e) {
    // ENOENT = first run, an empty ratchet is legitimate. Any other failure (corrupt JSON,
    // unreadable) would silently disable every baseline exemption — refuse instead of going green.
    if (e && e.code === 'ENOENT') return { files: {}, commitments: {} }
    console.error('✗ structure-baseline.json exists but cannot be parsed (' + e.message + ') — the size ratchet would silently run with zero exemptions, refusing to fake-green')
    process.exit(1)
  }
  const legacy = !(raw.files || raw.commitments) // old flat { rel: lines } schema
  const filesSrc = legacy ? raw : (raw.files || {})
  const files = {}
  for (const [rel, v] of Object.entries(filesSrc)) {
    // legacy number entries have no net metric — line-count judgment only, migrated on next --update-baseline
    files[rel] = typeof v === 'number' ? { lines: v, net: null } : v
  }
  return { files, commitments: legacy ? {} : (raw.commitments || {}) }
}

// ---- git helpers (env-scrubbed, toplevel-aware; mirrors the --staged block below) ----

function makeGit (root) {
  let cachedTop = null
  let failed = false
  const gitEnv = () => {
    const e = { ...process.env }
    delete e.GIT_DIR; delete e.GIT_WORK_TREE; delete e.GIT_INDEX_FILE
    return e
  }
  const git = args => {
    if (failed) throw new Error('git unavailable')
    const { execFileSync } = require('child_process')
    // stderr is captured, not inherited: `git show HEAD:<new file>` fails by design for a file that
    // is not in HEAD yet, and the caller handles it — git's own "fatal:" line must not print.
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
  }
  return {
    git,
    // Repo-root-relative prefix of ROOT (e.g. "pickdone/"). Derived from `--show-prefix` instead of
    // path.relative(cachedTop, ...) on purpose: on a mapped network drive git canonicalises
    // --show-toplevel to a UNC path (//host/share/...) that is not byte-comparable with the drive-letter
    // ROOT, so path.relative() returns an absolute UNC string and every baseline lookup and every
    // limitFor() tier misses (grandfathering and the rhetorical check silently disabled — false
    // green). --show-prefix is purely textual and therefore root-representation agnostic.
    prefix () {
      if (failed) return null
      try {
        if (cachedTop == null) cachedTop = git(['rev-parse', '--show-prefix']).trim().replace(/\\/g, '/')
        return cachedTop
      } catch { failed = true; return null }
    },
    // repo-root-relative prefix for a ROOT-relative path (ROOT may be a nested pickdone/)
    toRel (rel) {
      const p = this.prefix()
      if (p == null) return null
      return (p + String(rel).replace(/\\/g, '/')).replace(/\/{2,}/g, '/')
    },
    trackedSet () {
      // quotePath=false pin — without it git emits non-ASCII tracked paths as quoted octal
      // escapes, tracked.has(rel) misses every CJK-named file and the full-scan mode classifies
      // existing tracked files as NEW (strict 600 tier, false reds). Same pin as the --staged
      // calls in main() and in lint-staged.mjs.
      try { return new Set(git(['-c', 'core.quotePath=false', 'ls-files']).split('\n').filter(Boolean)) } catch { failed = true; return null }
    }
  }
}

function main () {
  const args = process.argv.slice(2)
  const baseline = loadBaseline()

  if (args.includes('--update-baseline')) {
    const files = {}
    for (const file of listFiles(ROOT)) {
      const rel = path.relative(ROOT, file).replace(/\\/g, '/')
      if (inExemptDir(rel)) continue
      const { error } = limitFor(rel)
      const m = measure(fs.readFileSync(file, 'utf8'), file.endsWith('.vue'))
      if (m.lines <= error) { delete files[rel]; continue } // within the limit: the ratchet entry retires
      const old = baseline.files[rel]
      if (old != null) {
        if (m.lines < old.lines) files[rel] = m
        else {
          // A legacy net:null entry gets its net measured here (a stored null would stay
          // unremovable by --update-baseline); the lines value keeps its ratchet (never rises).
          files[rel] = old.net == null ? { lines: old.lines, net: m.net } : old
          console.log(`  (ratchet) ${rel}: baseline 保持 ${old.lines}（当前 ${m.lines} 涨行——先拆分再降档）`)
        }
      } else {
        files[rel] = m
        console.log(`  (ratchet) ${rel}: 登记棘轮起点 ${m.lines}（net ${m.net}）`)
      }
    }
    // Atomic persist: a bare writeFileSync can tear under crash/power-cut, corrupting the
    // ratchet baseline JSON and reddening every later run (the gate is fail-closed on a corrupt
    // baseline).
    const data = JSON.stringify({ files, commitments: baseline.commitments }, null, 2) + '\n'
    const tmp = `${BASELINE}.tmp-${process.pid}`
    const fd = fs.openSync(tmp, 'w')
    try {
      fs.writeSync(fd, data)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, BASELINE)
    console.log('[file-size] baseline 已按棘轮规则更新（只降不升，条目迁移为 {lines,net}）')
    return
  }

  let files
  let stagedAdded = null // --diff-filter=A names, for the new-file strict tier
  const g = makeGit(ROOT)
  if (args.includes('--staged')) {
    // Git executes hooks with GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE injected; with GIT_DIR set,
    // `rev-parse` resolves against the hook's cwd instead of the real worktree root. Strip the
    // injected git env for BOTH calls: git then discovers the repo upward from cwd and the
    // toplevel stays truthful.
    // Textual prefix of ROOT inside the repo (e.g. "pickdone/"). See makeGit().prefix() for why this
    // cannot be path.relative(ROOT, path.join(toplevel, ...)): on a mapped network drive the
    // toplevel is a UNC path while ROOT is a drive-letter path, and the join/relative round-trip
    // yields an absolute UNC string — every file then misses its baseline entry and its tier
    // limit (silent false green).
    const prefix = (g.prefix() || '')
    const toRootRel = f => {
      const s = String(f).replace(/\\/g, '/')
      if (!prefix) return s
      return s.startsWith(prefix) ? s.slice(prefix.length) : null
    }
    // ACMR: `git mv` yields only an R entry, so ACM would skip renamed files (aligned with
    // lint-staged.mjs). quotePath=false: git prints non-ASCII paths as quoted octal escapes whose
    // trailing quote fails the extension regex, silently collapsing the staged scan surface to 0
    // (false green). pre-commit's `-c` applies to that one call and is not inherited here, so
    // this call must carry its own. `-c` here and `-z` in lint-staged reach the same semantics.
    const out = g.git(['-c', 'core.quotePath=false', 'diff', '--cached', '--name-only', '--diff-filter=ACMR'])
    // Git prints paths relative to the REPO toplevel, which is NOT this dir (pickdone/ nests
    // inside the repo root): resolving them against ROOT matches nothing and the staged gate
    // checks ZERO files. Strip the textual prefix and refuse to fake-green on a mismatch.
    const names = out.split('\n').filter(Boolean)
    stagedAdded = new Set(g.git(['-c', 'core.quotePath=false', 'diff', '--cached', '--name-only', '--diff-filter=A']).split('\n').filter(Boolean))
    // Match the full walker source extensions (exclude generated JSON lockfiles).
    const sourceNames = names.filter(n => /\.(?:js|cjs|mjs|vue)$/.test(n))
    const escaped = sourceNames.filter(f => toRootRel(f) === null)
    if (escaped.length) {
      // Staged source outside this project's ROOT is not this gate's scan surface; say so out loud
      // instead of dropping it silently (the shrink-to-fake-green policy applies to scope too).
      console.error('! [file-size] 以下 staged 源文件不在本项目 ROOT 内，按设计不参与本门禁:\n  ' + escaped.join('\n  '))
    }
    const rootNames = sourceNames.map(toRootRel).filter(v => v !== null)
    // A staged file that vanished from the worktree must NOT be silently dropped from the
    // scan — that shrinks the scan surface to a fake-green. Name and red each one (same policy
    // as check-boot-order.cjs' staged missing-file tripwire).
    const missing = rootNames.filter(f => !fs.existsSync(path.join(ROOT, f)))
    if (missing.length) {
      console.error('✗ [file-size] staged 文件在工作区已不存在——扫描面会静默塌缩，拒绝假绿:\n  ' + missing.join('\n  '))
      process.exit(1)
    }
    files = rootNames.map(f => path.join(ROOT, f))
    // An empty sourceNames is NORMAL (docs-only commit — the extension filter already removed
    // them); red only when source files were staged but none resolved, which the per-file
    // missing tripwire above has by then already named exactly.
    if (!files.length && sourceNames.length && !escaped.length) {
      console.error('✗ [file-size] staged names resolved to zero existing files (toplevel mismatch) — refusing to pass blindly')
      process.exit(1)
    }
  } else {
    files = listFiles(ROOT)
  }

  const tracked = g.trackedSet() // null = no git → strict tier and rhetorical check stay off (fixture trees)
  const topRel = rel => g.toRel(rel)
  const errors = []
  const warns = []
  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/')
    if (inExemptDir(rel)) continue
    const { warn, error } = limitFor(rel)
    const src = fs.readFileSync(file, 'utf8')
    const m = measure(src, file.endsWith('.vue'))
    const grandfather = baseline.files[rel]
    const isNew = stagedAdded
      ? stagedAdded.has(topRel(rel) || rel) && !grandfather
      : (tracked ? !tracked.has(rel) && !grandfather : false) // ls-files ran with cwd=ROOT → paths are ROOT-relative
    // Progressive tightening: only a "new file" (absent from HEAD + no baseline entry) gets the
    // strict tier (the stricter of the tiered limit and the strict pair); existing files keep
    // their old caps and are not retro-fitted.
    const capLine = grandfather
      ? Math.max(error, grandfather.lines)
      : (isNew ? Math.min(error, NEW_FILE_LIMITS.error) : error)
    // Rhetoric-compliance scope: baseline-registered (grandfather) files, or the --staged surface
    // (small set, one `git show` per file is affordable). Full mode does not `git show` every
    // non-baseline file (that would be one subprocess per file); full mode is covered by the
    // baseline set plus the increment of the checked-out tree.
    const rhetoricsOn = grandfather != null || args.includes('--staged')
    let rhetoricRed = null
    if (rhetoricsOn && tracked) {
      const relTop = topRel(rel)
      const old = relTop ? headMetrics(relTop, file.endsWith('.vue'), g.git) : null
      if (old && old.net != null) {
        // A legacy baseline entry carries net:null (loadBaseline mints it for old flat-schema
        // numbers): no net metric → no rhetoric verdict (line-count judgment only). Running the
        // math on a null net would coerce it to 0 and make every line drop near the cap red.
        const lineDrop = old.lines - m.lines
        const crossing = lineDrop > 0 && m.lines <= (isNew ? capLine : error) && old.lines > (isNew ? capLine : error)
        const nearCapShave = lineDrop >= 3 && m.lines > (isNew ? capLine : error) * 0.95
        if (crossing || nearCapShave) {
          const avg = old.lines ? old.net / old.lines : 0
          const required = lineDrop * avg * 0.5 // 0.5 grey-zone factor — see the header (false-positive note)
          if (old.net - m.net < required) {
            rhetoricRed = `行数 ${old.lines}→${m.lines} 但净代码字符 ${old.net}→${m.net}（降幅不足阈值 ${Math.round(required)}）——修辞合规：拆走真实代码，不是压注释/重排`
          }
        }
      }
    }
    if (m.lines > capLine) {
      errors.push(`${rel}: ${m.lines} 行 > 上限 ${isNew ? capLine + '（新文件严档）' : error}${grandfather ? `（棘轮 baseline ${grandfather.lines}——只准拆不准涨）` : ''}`)
    } else if (rhetoricRed) {
      errors.push(`${rel}: ${rhetoricRed}`)
    } else if (m.lines > warn) {
      warns.push(`${rel}: ${m.lines} 行（warn ${warn}，接近 error ${error}）`)
    }
  }

  // commitments: time-limited split commitments — expired or without a note is red (a commitment
  // is a countdown, not a permanent exemption).
  // today is built from the LOCAL date as YYYY-MM-DD — toISOString().slice(0,10) is a UTC day,
  // and in UTC+8 it would read "today" as yesterday between 00:00 and 08:00, delaying an expiry
  // breaker by 8 hours.
  const _now = new Date()
  const today = `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, '0')}-${String(_now.getDate()).padStart(2, '0')}`
  for (const [rel, c] of Object.entries(baseline.commitments)) {
    if (!c || !c.note || String(c.note).trim().length < 4) {
      errors.push(`commitments: ${rel} 的拆分承诺缺 note（须写明拆分方案与去向）`)
      continue
    }
    if (!c.due || String(c.due) < today) {
      errors.push(`commitments: ${rel} 拆分承诺已超期（due=${c.due || '未填'}）——立即拆分或显式改期（改期须手改 structure-baseline.json 并说明理由）`)
    }
  }

  for (const w of warns) console.log('  ⚠ ' + w)
  if (errors.length) {
    console.error('✗ 结构尺寸门禁失败：')
    for (const e of errors) console.error('  ' + e)
    console.error('  修复：拆分文件；或对"拆分中"的超标文件用 --update-baseline 登记棘轮基线（只准降）。')
    process.exit(1)
  }
  console.log(`✓ 结构尺寸门禁通过（扫描 ${files.length} 个文件，warn ${warns.length}，error 0）`)
}

// Only the direct CLI invocation runs the gate — a require() (limitFor export) must not
// re-scan the tree or process.exit() out of the host process.
if (require.main === module) main()
