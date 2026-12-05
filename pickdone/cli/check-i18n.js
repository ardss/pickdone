#!/usr/bin/env node
/**
 * i18n hardcoded-string scan (SOP-05 automation) — scans user-visible APIs for Chinese constants that bypass the $t language pack
 * Usage: node cli/check-i18n.js [--all]
 * By default scans only uncommitted git changes (incremental mode, fast); --all scans the whole repo
 * Whitelist: comment lines, the i18n language-pack files themselves
 */
const { execFileSync } = require('child_process')
const path = require('path')

const ROOT = process.env.GATE_ROOT || path.join(__dirname, '..') // GATE_ROOT: golden-fixture self-tests point the gate at a temp tree
const CN_RE = /[\u4e00-\u9fff]/
// User-visible API surface (extend on false negatives): messages/popups/placeholders/label/title/aria
// Known debt: list of legacy hardcoded copy, to be moved out one by one once absorbed by an i18n migration batch.
// 2026-09-23: TomatoAbandonModal.vue removed — the file is fully $t-ized (0 raw CN hits), the exemption
// had started rotting (new hardcoded copy there would have been permanently waved through).
const KNOWN_DEBT = []
// W84 fix (2026-11-25): add the element-plus OPTIONS-OBJECT key form — `ElNotification({ title:
// '中文', message: … })` carries the copy in `title:` / `message:` (colon, not `=`), and
// "Notification(" is none of the call-word alternatives, so hardcoded CN notifications passed
// green forever. The (title|label|placeholder|message): alternatives are START-line detection
// only; the continuation-block logic below is untouched.
const VISIBLE_RE = /\$?(message|msgbox|confirm|alert|success|error|warning|info)\s*\(|placeholder=|aria-label=|\btitle=|\blabel=|\b(?:title|label|placeholder|message)\s*:/i
// 2026-09-23 (domain-5): shared/*.mjs date/repeat PARSING rules legitimately contain Chinese
// string literals (nl-date-core's 今天/明天 rule set, repeat-core's '天'/'周'/'月'/'年' legacy
// enum map) — they are parser inputs, not user-visible copy. Whitelisted here with a trace;
// per gate policy, if a whitelisted file still produces a VISIBLE_RE hit it must be reviewed
// line-by-line and confirmed to be a parsing rule before extending this list.
// r3 2026-09-28: src/main/db.js + src/main/scheduler.js are main-process modules with NO
// renderer UI — their Chinese is developer-facing log.error/log.warn text (log files, never
// $t copy), which only entered the incremental scan once those files went dirty (the scan
// reads WHOLE dirty files, not hunks). browser-dev/todo-browser-shim.js is the 5175 DEBUG
// host: its Chinese strings are developer throw messages, never shipped UI copy.
const IGNORE_FILES = new RegExp([
  // 2026-10-28 W18: the i18n exemption was an UNANCHORED substring (`i18n[/\\]`) — any path
  // CONTAINING it was skipped, so a legit `renderer/js/vue-i18n-ext/` or `my-i18n/` subtree
  // silently left the scan surface (same rot the walk-side filter at line ~75 had already
  // fixed). Anchor to a whole path segment: `(^|[/\\])i18n[/\\]`.
  // 2026-10-31 W23: same rot class for `check-i18n` — the bare substring exempted any path
  // CONTAINING it (e.g. `renderer/js/check-i18n-helpers/` would silently leave the scan).
  // Anchor to the gate script itself, js or mjs: `(^|[\\/])check-i18n\.m?js$`.
  '(^|[/\\\\])i18n[/\\\\]|(^|[/\\\\])check-i18n\\.m?js$|shared[/\\\\](nl-date-core|parse-date|repeat-core)\\.mjs$',
  'src[/\\\\]main[/\\\\]db\\.js$',
  'src[/\\\\]main[/\\\\]scheduler\\.js$',
  'browser-dev[/\\\\]todo-browser-shim\\.js$',
  // 2026-10-26: gate-must-fail-golden.test.mjs deliberately carries hardcoded Chinese fixtures —
  // they are the RED INPUTS proving detection works ("who checks the checks"), never shipped UI
  // copy. Editing that file makes it dirty → incremental scan → self-inflicted red otherwise.
  'tests[/\\\\]unit[/\\\\]cli[/\\\\]gate-must-fail-golden\\.test\\.mjs$',
  // 2026-11-01 W27: same shape — w27-gates-fixes.test.mjs carries the red i18n fixture inputs
  // (showError('真实泄漏中文') etc.) proving the bracket-window fix works; editing the file makes
  // it dirty → incremental scan → self-inflicted red otherwise.
  'tests[/\\\\]unit[/\\\\]cli[/\\\\]w27-gates-fixes\\.test\\.mjs$',
  // 2026-11-01 W29: same shape — w29-maintenance-fixes.test.mjs carries the T_HELPER escape
  // fixtures (t(中文参数) etc.) proving the whitelist-tightening fix works; without this entry
  // editing the file makes it dirty → incremental scan → self-inflicted red.
  'tests[/\\\\]unit[/\\\\]cli[/\\\\]w29-maintenance-fixes\\.test\\.mjs$',
  ].join('|'))

// 2026-10-30 (W19) multi-line call escape: `ElMessage.error(\n  '中文'\n)` puts the Chinese on a
// line of its own that never matched VISIBLE_RE, so the hardcoded copy escaped the scan forever.
// Fix: each VISIBLE_RE statement-start line grows a BLOCK — lines are appended (bounded window,
// bracket-balanced) until the parens opened on the start line close — and the CN scan then runs on
// the merged block, so Chinese on a continuation line is seen. Per-line filters keep their old
// semantics: comment lines are dropped from the block, console.*/$t filters are applied to the
// CN-bearing line itself (so `$t('a')` on one line of a block never launders a raw-CN line on
// another), and the start line still short-circuits on console.*.
const BLOCK_MAX_LINES = 5
// W27 fix (2026-11-01): bracketDelta used to count brackets inside string literals and comments.
// A `)` in a string ('文案 x)') truncated the block window early (a real CN continuation line
// escaped the scan — miss), while a `(` in a comment/string over-extended it (an unrelated raw-CN
// line below got swallowed — false red). Strip literals + comments first (quote state machine,
// same family as check-file-size.cjs blankComments): // ... to EOL and /* ... */ blanked, with
// an unterminated /* or quote swallowing to EOL — symmetric noise, both directions.
function stripLiteralsAndComments (s) {
  let out = ''
  let i = 0
  let state = 'code' // code | squote | dquote | tick | linec | blockc
  while (i < s.length) {
    const ch = s[i]
    const two = s.slice(i, i + 2)
    if (state === 'code') {
      if (two === '//') { state = 'linec'; i += 2; continue }
      if (two === '/*') { state = 'blockc'; out += '  '; i += 2; continue }
      if (ch === "'") state = 'squote'
      else if (ch === '"') state = 'dquote'
      else if (ch === '`') state = 'tick'
      out += ch; i++; continue
    }
    if (state === 'linec') break // rest of the line is comment — drop it
    if (state === 'blockc') {
      if (two === '*/') { state = 'code'; i += 2; continue }
      out += ch === '\n' ? '\n' : ' '; i++; continue
    }
    // inside a literal: keep newlines (per-line filters run on the stripped line), blank the rest
    const q = state === 'squote' ? "'" : state === 'dquote' ? '"' : '`'
    if (ch === '\\') { out += '  '; i += 2; continue }
    if (ch === '\n') { out += '\n'; i++; continue } // template literals may span lines
    if (ch === q) { state = 'code'; out += q; i++; continue }
    out += ' '; i++
  }
  return out
}
function bracketDelta (s) {
  let d = 0
  for (const ch of stripLiteralsAndComments(s)) { if ('([{'.includes(ch)) d++; else if (')]}'.includes(ch)) d-- }
  return d
}
const COMMENT_LINE = /^\s*(\/\/|\*|\/\*)/
// w29 fix(2026-11-01): the old `\bt\(` alternative whitelisted a WHOLE CN line whenever any
// bare `t(` appeared anywhere in it — arrow params like `items.forEach(t => t(中文))` or
// `fn(t(中文))` let hardcoded CN escape the gate. Tightened to the i18n-helper call shape:
// `t(` preceded by line start / non-identifier-non-dot char AND followed by a string literal
// (`$t(` / `i18n.t(` keep their own alternations).
const T_HELPER = /\$t\(|i18n\.t\(|(^|[^\w.$])t\(\s*['"`]/
const CONSOLE_RE = /(?:console|log)\.(log|error|warn|info)\(/

function scanFile (p, text, ignoreDebt) {
  const hits = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i]
    if (!VISIBLE_RE.test(start)) continue
    if (COMMENT_LINE.test(start)) continue
    if (CONSOLE_RE.test(start)) continue // console.*/electron-log is developer logging, not user-visible (r3 surface, see below)
    // grow the block while the start line's brackets are still open (bounded window)
    let end = i
    let depth = bracketDelta(start)
    // w83 fix(2026-11-25): the window used to grow without an end-of-file guard — an unbalanced
    // bracket on the LAST line pushed `end` past `lines.length`, `bracketDelta(undefined)` threw
    // a bare TypeError and crashed the whole gate instead of failing with a verdict.
    while (depth > 0 && end + 1 < lines.length && end - i + 1 < BLOCK_MAX_LINES) {
      end++
      depth += bracketDelta(lines[end])
    }
    const rel = path.relative(ROOT, p)
    let flagged = false
    for (let j = i; j <= end && !flagged; j++) {
      const ln = lines[j]
      if (!CN_RE.test(ln)) continue
      if (COMMENT_LINE.test(ln)) continue
      if (CONSOLE_RE.test(ln)) continue
      if (T_HELPER.test(ln)) continue // line already routed through an i18n t() helper
      if (!ignoreDebt && KNOWN_DEBT.some(f => rel.replace(/\\/g, '/').endsWith(f))) continue // legacy utils copy, pending an i18n migration batch
      hits.push(`${rel}:${j + 1}: ${ln.trim().slice(0, 100)}`)
      flagged = true // one hit per VISIBLE_RE statement — report the first offending line
    }
  }
  return hits
}

// 2026-09-23 (domain-5): both modes used to accept only .js/.vue, structurally excluding the
// shipped shared/*.mjs surface; --all also walked ONLY renderer/js while claiming whole-repo
// coverage. Now .mjs is accepted everywhere and --all walks shared/ too (incremental picks it
// up via the same extension filter below), so a worktree with ONLY shared/ dirty files can no
// longer green-exit through the self-check (which counts the same extensions).
const SCAN_EXT = f => /\.(m?js|vue)$/.test(f)
let files = []
if (process.argv.includes('--all')) {
  const walk = d => {
    for (const f of require('fs').readdirSync(d)) {
      const p = path.join(d, f)
      // 2026-10-28 anchor fix (W17): the old unanchored /node_modules|vendor|i18n/ substring
      // pruned ANY directory whose NAME contained those substrings (e.g. i18n-helpers/, my-vendor-bridge/)
      // — whole legit subtrees silently left the scan surface. Anchor to whole path segments.
      // W88 F2 (TOCTOU, W21 precedent in check-op-feedback): a bare statSync can throw ENOENT
      // when the entry vanishes between readdir and stat (concurrent build/clean) — skip instead of crashing.
      let isDir = false
      try { isDir = require('fs').statSync(p).isDirectory() } catch { continue }
      if (isDir) { if (!/^(node_modules|vendor|i18n)$/.test(f)) walk(p); continue }
      if (SCAN_EXT(f) && !IGNORE_FILES.test(p)) files.push(p)
    }
  }
  walk(path.join(ROOT, 'renderer', 'js'))
  walk(path.join(ROOT, 'shared'))
  // 2026-10-30 (W19): --all claimed whole-repo coverage but never walked src/ — hardcoded CN in
  // main-process/other src files only surfaced when a file went dirty (incremental mode), so a
  // committed file could green-exit --all forever. Same IGNORE_FILES exemptions apply (log text
  // in src/main/db.js, src/main/scheduler.js etc. stay whitelisted). existsSync guard: trees
  // without a src/ subtree (fixture trees, non-Electron consumers) simply have nothing to walk.
  if (require('fs').existsSync(path.join(ROOT, 'src'))) walk(path.join(ROOT, 'src'))
} else {
  const gitOpts = { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  // 2026-10-28 quotePath fix (W17): git quotes non-ASCII paths as octal escapes by default; the
  // SCAN_EXT regex (no trailing quote) then silently dropped e.g. renderer/js/界面.vue from BOTH
  // the diff list and the dirtyJs self-check — the two fake-green guards shared the same broken
  // regex, so the scan collapsed to 0 files and exited green. Pin quotePath=false so raw UTF-8
  // names flow through (same pin the pre-commit hook applies to ITS OWN calls — the `-c` flag is
  // per-invocation and does NOT propagate into child gates, hence the pin here too).
  const QUOTE_PATH_OFF = ['-c', 'core.quotePath=false']
  // 2026-09-23 P2 fix: the previous bare `git diff --name-only HEAD` printed REPO-ROOT-relative paths
  // (pickdone/...) while `git ls-files --others` printed pickdone-RELATIVE ones — the f.startsWith('pickdone')
  // filter then dropped tracked changes via the path.join(ROOT, f) double-prefix and untracked ones via the
  // prefix miss, so incremental mode scanned 0 files and always exited green. --relative=. pins both outputs
  // to pickdone-relative paths unambiguously.
  // 2026-09-23 P2 fix + 2026-09-28 correction: bare `git diff --name-only HEAD` printed REPO-ROOT-relative
  // paths (pickdone/...) while `git ls-files --others` printed pickdone-RELATIVE ones. `--relative=.`
  // was tried as the pin, but on git 2.53 it returns an EMPTY diff from a subdirectory (the scan
  // surface silently collapsed to zero). Bare `--relative` yields pickdone-relative paths correctly.
  // 2026-10-26 P3 fix: `git diff --name-only HEAD` DOES list deleted paths (the old comment
  // claimed otherwise — it was wrong); a deletion reached statSync, tripped the fail-closed
  // guard below and made any file deletion a false red. --diff-filter=d (lowercase = exclude
  // deletions) keeps deleted paths out of the scan list while added/copied/modified/renamed
  // ones (which all exist on disk) still get scanned.
  const diff = execFileSync('git', [...QUOTE_PATH_OFF, 'diff', '--name-only', '--relative', '--diff-filter=d', 'HEAD'], gitOpts)
    + '\n' + execFileSync('git', [...QUOTE_PATH_OFF, 'ls-files', '--others', '--exclude-standard'], gitOpts) // 未跟踪新文件一并查,否则新建文件绕过检查(2026-09-05 复核 P2)
  files = diff.split('\n').map(f => f.trim().replace(/\\/g, '/'))
    .filter(f => SCAN_EXT(f) && !f.startsWith('../'))
  // 假绿防线: stat 失败的文件被静默剔除 = 扫描面静默缩水。diff 里的 js/vue 路径必然在盘上
  // (--diff-filter=d 已剔除删除路径,剩余 A/C/M/R 均存在),stat 失败只可能是环境/路径归一化问题 → 红。
  const statFailed = files.filter(f => { try { return !require('fs').statSync(path.join(ROOT, f)).isFile() } catch { return true } })
  if (statFailed.length) {
    console.error('✗ 增量扫描面塌缩:' + statFailed.length + ' 个 diff 中的 js/vue 文件 stat 失败,拒绝静默剔除:\n  ' + statFailed.join('\n  '))
    process.exit(1)
  }
  files = files.map(f => path.join(ROOT, f))
  if (!files.length) {
    // Self-check (假绿防线): the worktree DOES hold dirty js/vue files but none were scanned — that is
    // scan-surface collapse (filter/normalization rot), not a clean pass. Fail red instead.
    // Same extension set as the scan filter, so dirty shared/*.mjs files count here too.
    const dirtyJs = execFileSync('git', [...QUOTE_PATH_OFF, 'status', '--porcelain'], gitOpts).split('\n').filter(l => {
      const f = l.slice(3).trim().replace(/\\/g, '/')
      // Deletions (status X/Y = D) are legitimately unscannable — --diff-filter=d already
      // dropped them above; counting them here would false-red a deletion-only worktree.
      // 2026-10-28 W18: also drop `../` (out-of-repo) paths, same as the scan filter above —
      // `git status --porcelain` prints REPO-ROOT-relative paths, so a dirty js file outside
      // pickdone/ shows up as `../foo.js`; counting it here made the dirtyJs self-check fire
      // whenever any sibling-repo js file was dirty → whole-gate fake red.
      return SCAN_EXT(f) && !f.startsWith('../') && !f.endsWith('/') && !l.slice(0, 2).includes('D')
    })
    if (dirtyJs.length) {
      console.error('✗ 增量扫描面塌缩：工作树有 ' + dirtyJs.length + ' 个 js/vue 脏文件却一个都没进扫描（路径归一化失效），拒绝假绿')
      process.exit(1)
    }
    console.log('无未提交 js/vue 改动，退出（--all 可全仓扫）'); process.exit(0)
  }
}

const hits = []
for (const p of files) {
  if (IGNORE_FILES.test(p)) continue
  // W96 F3 TOCTOU: the statSync guard above (:211) closed the stat→scan window, but the bare
  // readFileSync still crashed with a raw ENOENT when the file vanished between that stat and
  // this read (parallel-lane deletes). Tolerant-read pattern: skip with a note, keep scanning.
  let text
  try { text = require('fs').readFileSync(p, 'utf8') } catch (e) {
    if (e && e.code === 'ENOENT') { console.error('[i18n 扫描] 文件在读入前消失，跳过: ' + p); continue }
    throw e
  }
  hits.push(...scanFile(p, text))
}

if (hits.length) {
  console.error(`✗ 检出 ${hits.length} 行硬编码中文文案（应走 $t 语言包）：`)
  hits.slice(0, 20).forEach(h => console.error('  - ' + h))
  console.error('提示: 仅注释/非用户可见面误报可直接在 VISIBLE_RE/白名单调整')
  process.exit(1)
}
// KNOWN_DEBT staleness self-check: a whitelist entry whose file is gone or no longer produces hits has
// lost its reason to exist — the list must not grow one-way (rotted TomatoAbandonModal entry removed 2026-09-23).
for (const debt of KNOWN_DEBT) {
  const p = path.join(ROOT, debt)
  let stale = true
  try { stale = scanFile(p, require('fs').readFileSync(p, 'utf8'), true).length === 0 } catch (e) { stale = true }
  if (stale) console.error('提示: KNOWN_DEBT 条目已失效（文件缺失或已无硬编码命中），应从白名单移除: ' + debt)
}
console.log('✓ i18n 硬编码扫描通过（扫了 ' + files.length + ' 个文件）')
