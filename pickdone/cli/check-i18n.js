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
// A KNOWN_DEBT entry whose file is gone or fully $t-ized must be removed (new hardcoded copy
// there would otherwise be permanently waved through).
const KNOWN_DEBT = []
// VISIBLE_RE also covers the element-plus OPTIONS-OBJECT key form — `ElNotification({ title:
// '中文', message: … })` carries the copy in `title:` / `message:` (colon, not `=`), and
// "Notification(" is none of the call-word alternatives. The (title|label|placeholder|message):
// alternatives are START-line detection only; the continuation-block logic below is untouched.
const VISIBLE_RE = /\$?(message|msgbox|confirm|alert|success|error|warning|info)\s*\(|placeholder=|aria-label=|\btitle=|\blabel=|\b(?:title|label|placeholder|message)\s*:/i
// shared/*.mjs date/repeat PARSING rules legitimately contain Chinese string literals
// (nl-date-core's 今天/明天 rule set, repeat-core's '天'/'周'/'月'/'年' enum map) — they are parser
// inputs, not user-visible copy. Whitelisted here with a trace; per gate policy, if a
// whitelisted file still produces a VISIBLE_RE hit it must be reviewed line-by-line and
// confirmed to be a parsing rule before extending this list.
// src/main/db.js + src/main/scheduler.js are main-process modules with NO renderer UI — their
// Chinese is developer-facing log.error/log.warn text, never $t copy; they show up whenever the
// file goes dirty because the scan reads WHOLE dirty files, not hunks.
// browser-dev/todo-browser-shim.js is the DEBUG host: its Chinese strings are developer throw
// messages, never shipped UI copy.
const IGNORE_FILES = new RegExp([
  // Every exemption is anchored to whole path segments, never a bare substring: an unanchored
  // `i18n[/\\]` or `check-i18n` would silently skip any path merely CONTAINING it
  // (`renderer/js/vue-i18n-ext/`, `my-i18n/`, `renderer/js/check-i18n-helpers/`).
  '(^|[/\\\\])i18n[/\\\\]|(^|[/\\\\])check-i18n\\.m?js$|shared[/\\\\](nl-date-core|parse-date|repeat-core)\\.mjs$',
  'src[/\\\\]main[/\\\\]db\\.js$',
  'src[/\\\\]main[/\\\\]scheduler\\.js$',
  'browser-dev[/\\\\]todo-browser-shim\\.js$',
  // The unit specs below deliberately carry hardcoded Chinese fixtures — they are the RED
  // INPUTS proving detection works, never shipped UI copy. Editing one makes it dirty → the
  // incremental scan → a self-inflicted red without the exemption.
  'tests[/\\\\]unit[/\\\\]cli[/\\\\]gate-must-fail-golden\\.test\\.mjs$',
  'tests[/\\\\]unit[/\\\\]cli[/\\\\]w27-gates-fixes\\.test\\.mjs$',
  'tests[/\\\\]unit[/\\\\]cli[/\\\\]check-scripts-boundaries-and-prefix-families\\.test\\.mjs$',
  ].join('|'))

// Multi-line call handling: `ElMessage.error(\n  '中文'\n)` puts the Chinese on a line of its
// own that never matches VISIBLE_RE. Each VISIBLE_RE statement-start line therefore grows a
// BLOCK — lines are appended (bounded window, bracket-balanced) until the parens opened on the
// start line close — and the CN scan runs on the merged block. Per-line filters keep their own
// semantics: comment lines are dropped from the block, console.*/$t filters are applied to the
// CN-bearing line itself (so `$t('a')` on one line of a block never launders a raw-CN line on
// another), and the start line still short-circuits on console.*.
const BLOCK_MAX_LINES = 5
// bracketDelta must not count brackets inside string literals and comments: a `)` in a string
// ('文案 x)') would truncate the block window early (a real CN continuation line missed), while
// a `(` in a comment/string would over-extend it (an unrelated raw-CN line swallowed — false
// red). Literals + comments are stripped first with a quote state machine: // ... to EOL and
// /* ... */ blanked, with an unterminated /* or quote swallowing to EOL — symmetric noise,
// both directions.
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
// The `t(` alternative must have the i18n-helper call shape: `t(` preceded by line start /
// non-identifier-non-dot char AND followed by a string literal (`$t(` / `i18n.t(` keep their
// own alternations). A bare `\bt\(` anywhere in the line would whitelist the WHOLE line, and
// arrow params like `items.forEach(t => t(中文))` would let hardcoded CN escape the gate.
const T_HELPER = /\$t\(|i18n\.t\(|(^|[^\w.$])t\(\s*['"`]/
const CONSOLE_RE = /(?:console|log)\.(log|error|warn|info)\(/

function scanFile (p, text, ignoreDebt) {
  const hits = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i]
    if (!VISIBLE_RE.test(start)) continue
    if (COMMENT_LINE.test(start)) continue
    if (CONSOLE_RE.test(start)) continue // console.*/electron-log is developer logging, not user-visible
    // grow the block while the start line's brackets are still open (bounded window)
    let end = i
    let depth = bracketDelta(start)
    // end + 1 < lines.length guards against running past end-of-file: an unbalanced bracket on
    // the LAST line must not push `end` past `lines.length` and crash the gate.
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

// .mjs is accepted everywhere (the shipped shared/*.mjs surface must be scanned), and --all
// walks renderer/js, shared/ and src/; incremental mode picks shared/ up via the same extension
// filter below.
const SCAN_EXT = f => /\.(m?js|vue)$/.test(f)
let files = []
if (process.argv.includes('--all')) {
  const walk = d => {
    for (const f of require('fs').readdirSync(d)) {
      const p = path.join(d, f)
      // Pruned directories are anchored to WHOLE names: an unanchored substring would prune any
      // directory whose name merely contains them (i18n-helpers/, my-vendor-bridge/).
      // A bare statSync can throw ENOENT when the entry vanishes between readdir and stat
      // (concurrent build/clean) — skip such an entry instead of crashing.
      let isDir = false
      try { isDir = require('fs').statSync(p).isDirectory() } catch { continue }
      if (isDir) { if (!/^(node_modules|vendor|i18n)$/.test(f)) walk(p); continue }
      if (SCAN_EXT(f) && !IGNORE_FILES.test(p)) files.push(p)
    }
  }
  walk(path.join(ROOT, 'renderer', 'js'))
  walk(path.join(ROOT, 'shared'))
  // --all walks src/ too (hardcoded CN in main-process files must not wait for a file to go
  // dirty); the same IGNORE_FILES exemptions apply (log text in src/main/db.js,
  // src/main/scheduler.js etc. stay whitelisted). existsSync guard: trees without a src/
  // subtree (fixture trees, non-Electron consumers) simply have nothing to walk.
  if (require('fs').existsSync(path.join(ROOT, 'src'))) walk(path.join(ROOT, 'src'))
} else {
  const gitOpts = { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  // git quotes non-ASCII paths as octal escapes by default; the SCAN_EXT regex (no trailing
  // quote) would then silently drop such a file from BOTH the diff list and the dirtyJs
  // self-check and the scan would collapse to 0 files green. Pin quotePath=false so raw UTF-8
  // names flow through (the `-c` flag is per-invocation and does NOT propagate into child
  // gates, hence the pin here too).
  const QUOTE_PATH_OFF = ['-c', 'core.quotePath=false']
  // Both git outputs must be pickdone-RELATIVE paths: a bare `git diff --name-only HEAD`
  // prints REPO-ROOT-relative paths (pickdone/...) and a `pickdone` prefix filter then drops
  // or double-prefixes them, so incremental mode scans 0 files and exits green. `--relative`
  // pins both outputs (NOT `--relative=.`: on git 2.53 it returns an EMPTY diff from a
  // subdirectory and the scan surface silently collapses to zero).
  // `git diff --name-only HEAD` DOES list deleted paths; a deletion reaching statSync would
  // trip the fail-closed guard below and make any file deletion a false red. --diff-filter=d
  // (lowercase = exclude deletions) keeps deleted paths out of the scan list while
  // added/copied/modified/renamed ones (which all exist on disk) still get scanned.
  const diff = execFileSync('git', [...QUOTE_PATH_OFF, 'diff', '--name-only', '--relative', '--diff-filter=d', 'HEAD'], gitOpts)
    + '\n' + execFileSync('git', [...QUOTE_PATH_OFF, 'ls-files', '--others', '--exclude-standard'], gitOpts) // untracked new files are scanned too, otherwise a new file bypasses the check
  files = diff.split('\n').map(f => f.trim().replace(/\\/g, '/'))
    .filter(f => SCAN_EXT(f) && !f.startsWith('../'))
  // Fake-green tripwire: a file whose stat fails must NOT be silently dropped (the scan surface
  // silently shrinks). js/vue paths from the diff necessarily exist on disk (--diff-filter=d
  // already removed deleted paths; the remaining A/C/M/R all exist), so a failed stat can only
  // be an environment/path-normalization problem → red.
  const statFailed = files.filter(f => { try { return !require('fs').statSync(path.join(ROOT, f)).isFile() } catch { return true } })
  if (statFailed.length) {
    console.error('✗ 增量扫描面塌缩:' + statFailed.length + ' 个 diff 中的 js/vue 文件 stat 失败,拒绝静默剔除:\n  ' + statFailed.join('\n  '))
    process.exit(1)
  }
  files = files.map(f => path.join(ROOT, f))
  if (!files.length) {
    // Self-check (fake-green tripwire): the worktree DOES hold dirty js/vue files but none were
    // scanned — that is scan-surface collapse (filter/normalization rot), not a clean pass. Fail
    // red instead. Same extension set as the scan filter, so dirty shared/*.mjs files count too.
    const dirtyJs = execFileSync('git', [...QUOTE_PATH_OFF, 'status', '--porcelain'], gitOpts).split('\n').filter(l => {
      const f = l.slice(3).trim().replace(/\\/g, '/')
      // Deletions (status X/Y = D) are legitimately unscannable — --diff-filter=d already
      // dropped them above; counting them here would false-red a deletion-only worktree.
      // `../` (out-of-tree) paths are dropped too, same as the scan filter above: `git status
      // --porcelain` prints REPO-ROOT-relative paths, so a dirty js file outside this project
      // shows up as `../foo.js`; counting it here would false-red the gate whenever any
      // sibling js file is dirty.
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
  // Tolerant read: a file may vanish between the stat guard above and this read; a raw ENOENT
  // must not crash the gate. Skip with a note, keep scanning.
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
// lost its reason to exist — the list must not grow one-way.
for (const debt of KNOWN_DEBT) {
  const p = path.join(ROOT, debt)
  let stale = true
  try { stale = scanFile(p, require('fs').readFileSync(p, 'utf8'), true).length === 0 } catch (e) { stale = true }
  if (stale) console.error('提示: KNOWN_DEBT 条目已失效（文件缺失或已无硬编码命中），应从白名单移除: ' + debt)
}
console.log('✓ i18n 硬编码扫描通过（扫了 ' + files.length + ' 个文件）')
