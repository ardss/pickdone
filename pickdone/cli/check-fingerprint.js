#!/usr/bin/env node
/**
 * Sanitized-fingerprint check (SOP-02 automation) — greps six fingerprint classes; any non-whitelisted hit exits non-zero
 * Usage: node cli/check-fingerprint.js
 * Whitelist: this file itself, self-referential "must not appear" phrases in comments, test assertions
 */
const fs = require('fs')
const path = require('path')
// Shared walker (lib-filescan.cjs), as in check-esm-graph/check-ipc-op-coverage: withFileTypes
// traversal skips entries that vanish between readdir and stat, and dot-dirs / dist* /
// node_modules are pruned centrally.
const { listFiles: walk } = require('./lib-filescan.cjs')

const ROOT = path.join(__dirname, '..')
// shared/ is part of the shipped surface (repeat.js/nlDate.js/db.js/cli/nl-date.cjs import the
// shared/*.mjs modules) and .mjs is a shipped extension, so both are scanned.
const SCAN_DIRS = ['src', 'renderer', 'cli', 'assets/css', 'browser-dev', 'shared']
const EXT = new Set(['.js', '.mjs', '.cjs', '.css', '.json', '.html', '.vue'])

// Fingerprint classes (regex + description). To add a new fingerprint pattern: add a line here.
const RULES = [
  [/com\.eve\b/i, '遗留包名'],
  [/\btdChannel(Code)?\b/i, '遗留渠道字段'],
  [/原样拷贝|逐条拷贝|逐项拷贝|逐像素/, '不当措辞'],
  [/\bindex\.25f4ae00\b|\bchunk-common\.18eac467\b|\bwidget\.fdb3c04f\b|\bchunk-vendors\.5cacfce0\b/i, '遗留构建产物文件名'],
  [/e1b2d6ce|c93bd561|022fdf96|0fa4a437/, '遗留音频 hash 文件名'],
  [/\bdata-v-[0-9a-f]{8}\b/, '遗留 Vue scoped hash'],
  // Separator class is repeated (\s covers newlines) and matching is case-insensitive, BUT \b
  // word boundaries are required: without them /i matches camelCase identifiers (todayTodoList,
  // switchToDaytodo). A standalone `Day Todo`/`DAY TODO`/`Day-Todo` brand mention matches;
  // `todayTodoList` does not.
  // (no trailing \b on the 清单 branch: JS \b is ASCII-word-based, a CJK char is a non-word
  // char, so `清单` at end-of-string can never satisfy a trailing boundary — `Todo清单` must match)
  [/\bTodo[\s_-]*清单|\bDay[\s_-]*Todo\b|序事/i, '遗留品牌名'],
  // Developer-machine drive-letter absolute paths (e.g. K:\tmp) ship inside cli/** — example
  // copy must always use the $env:TEMP / /tmp relative shapes (never a real drive letter).
  // \\{1,2}: both the JS-escaped source form ("K:\\tmp", bytes = double backslash) and the raw
  // single-backslash form must be caught.
  // Separator class [\\/] admits either slash; a word boundary \b replaces any prefix enumeration
  // (\b holds after any non-word character — ( [ { : , = whitespace — and does not hold inside an
  // identifier such as driveX:), so url(<drive>:/tmp/x.png), cfg(<drive>:/tmp), [<drive>:/Users/..]
  // and a=<drive>:/tmp are all caught. No closing quote is required at the end: a bare
  // end-of-line form (<drive>:/tmp) is in scope too.
  // The first-level directory segment after the drive letter is generalized, with a placeholder
  // allow-list: documentation-example segments (tmp/temp/Users, path/dir/example/sample/...),
  // the `X:/...` ellipsis shape and `..` shapes pass; every other real directory segment is a hit.
  [/\b[A-Za-z]:[\\/]{1,2}(?!(?:tmp|temp|users|placeholder|path|dir|example|sample|foo|bar|test|windows|data|backups)(?:[\\/"'`\s]|$)|\.\.(?:\.|[\\/"'`\s]|$))[^"'`\s\\/]+(?:[\\/][^"'`\s\\/]*)?/i, '本机绝对路径'],
]

const hits = []
function scanFile (p) {
  const f = path.basename(p)
  // Exempt ONLY the gate file itself and SOURCES.md, by EXACT basename — a substring match
  // would skip any file whose name merely contains those strings (check-fingerprint-notes.js,
  // SOURCES.md.bak), a whole fingerprint blind spot with the gate staying green.
  if (f === 'check-fingerprint.js' || f === 'SOURCES.md') return
  // Tolerant read: the walk produced the path, but the file may vanish between walk and read; a
  // raw ENOENT must not crash the gate. Skip the vanished file with a note.
  let text
  try { text = fs.readFileSync(p, 'utf8') } catch (e) {
    if (e && e.code === 'ENOENT') { console.error(`[指纹扫描] 文件在读入前消失，跳过: ${p}`); return }
    throw e
  }
  for (const [re, label] of RULES) {
    const m = text.match(re)
    if (m) hits.push({ file: path.relative(ROOT, p), label, snippet: text.slice(Math.max(0, m.index - 30), m.index + 50).replace(/\n/g, ' ') })
  }
}
// Fail CLOSED on a missing scan dir: an absent scan root (a rename/move, or a typo here) must
// not quietly shrink the scan surface while the gate prints green. Every registered scan dir
// must exist.
SCAN_DIRS.forEach(d => {
  const p = path.join(ROOT, d)
  if (!fs.existsSync(p)) {
    console.error(`✗ 指纹扫描面塌缩：扫描目录缺失 "${d}"（${p}）——登记的扫描面必须逐目录存在，拒绝静默跳过`)
    process.exit(1)
  }
  for (const f of walk(p, { exts: [...EXT] })) scanFile(f)
})

if (hits.length) {
  console.error(`✗ 检出 ${hits.length} 处指纹（发布阻塞）：`)
  hits.slice(0, 20).forEach(h => console.error(`  - [${h.label}] ${h.file}: ${h.snippet}`))
  process.exit(1)
}
console.log('✓ 指纹扫描通过（八类规则 0 命中，含旧版品牌名与本机绝对路径）')
