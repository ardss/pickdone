#!/usr/bin/env node
/**
 * Sanitized-fingerprint check (SOP-02 automation) — greps six fingerprint classes; any non-whitelisted hit exits non-zero
 * Usage: node cli/check-fingerprint.js
 * Whitelist: this file itself, self-referential "must not appear" phrases in comments, test assertions
 */
const fs = require('fs')
const path = require('path')
// W33 fix(2026-11-03): bare statSync walker was TOCTOU-unsafe (a file/dir vanishing between
// readdir and stat crashed the whole gate) and did not prune dot-directories. Use the shared
// walker (lib-filescan.cjs) like check-esm-graph/check-ipc-op-coverage (W28): withFileTypes
// traversal skips vanished entries, and dot-dirs / dist* / node_modules are pruned centrally.
const { listFiles: walk } = require('./lib-filescan.cjs')

const ROOT = path.join(__dirname, '..')
// 2026-09-23 (domain-5): + shared/ — since wave #132 the shared/*.mjs modules are part of the
// shipped surface (repeat.js/nlDate.js/db.js/cli/nl-date.cjs all import them), so eight fingerprint
// rules had ZERO coverage there; + .mjs extension for the same reason.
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
  // W20 fix (2026-10-30): the old `\s?` tolerated exactly ONE whitespace and matching was
  // case-sensitive — `Day  Todo` (double space), `DAY TODO`, `Day-Todo` all escaped. Unify on
  // a repeated separator class (\s covers newlines too) + /i, BUT pin \b word boundaries:
  // without them /i matches camelCase identifiers (todayTodoList, switchToDaytodo — 13 real
  // false hits the case-sensitive old form never saw). A standalone `Day Todo`/`DAY TODO`/
  // `Day-Todo` brand mention matches; `todayTodoList` does not.
  // (no trailing \b on the 清单 branch: JS \b is ASCII-word-based, a CJK char is a non-word
  // char, so `清单` at end-of-string can never satisfy a trailing boundary — `Todo清单` must match)
  [/\bTodo[\s_-]*清单|\bDay[\s_-]*Todo\b|序事/i, '遗留品牌名'],
  // 开发者本机盘符绝对路径（K:\tmp 等）会随 cli/** 进安装包——例示文案一律用 $env:TEMP / /tmp 相对形态
  // \\{1,2}：源码里的 JS 转义形态（"K:\\tmp"，字节为双反斜杠）与原始单反斜杠形态都要抓（复核轮实锤单杠正则漏报）
  // W27 (2026-11-01)：分隔符放宽为 [\\/] —— 旧规则只认反斜杠，正斜杠形态（盘符:/tmp/x）整条逃逸；
  // 前缀类放宽含 / ，file-URL 形态（盘符前是斜杠而非引号）同样逃逸，一并抓。例示一律用占位符禁写真盘符（边界门禁）。
  // W33 (2026-11-03)：前缀类整体退役，改用开头 \b 词边界 —— 旧的 ["'`/] 前缀类对
  // url(<盘符>:/tmp/x.png)、cfg(<盘符>:/tmp)、[<盘符>:/Users/..]、a=<盘符>:/tmp 等
  // 非引号/斜杠前缀形态整条逃逸（例示一律用占位符禁写真盘符——边界门禁）；
  // \b 在任意非 word 字符（( [ { : , = 空白…）后均成立，且在标识符中间（如 driveX:）不成立，
  // 一类覆盖替代前缀枚举。尾部不再要求闭合引号：行尾裸写形态（盘符:/tmp）也纳入。
  // W85 F4 (2026-11-26)：旧规则只认 tmp|temp|Users 三段——本仓真实路径形态（盘符 +
  // "Project" 一级真实项目目录段）0 命中，规则对本机形同虚设。改为泛化盘符后一级真实目录段
  // 并配占位白名单：tmp/temp/Users 等文档例示段与 `X:/...` 省略号形态（notify-sound.js 的
  // 例示文案）放行，其余真实目录段（Project、Active-Projects 等）一律纳入扫描。
  [/\b[A-Za-z]:[\\/]{1,2}(?!(?:tmp|temp|users|placeholder|path|dir|example|sample|foo|bar|test|windows|data|backups)(?:[\\/"'`\s]|$)|\.\.(?:\.|[\\/"'`\s]|$))[^"'`\s\\/]+(?:[\\/][^"'`\s\\/]*)?/i, '本机绝对路径'],
]

const hits = []
function scanFile (p) {
  const f = path.basename(p)
  // Exempt only the gate file itself and SOURCES.md by EXACT basename: the old substring
  // match (/check-fingerprint|SOURCES\.md/.test(f)) silently skipped ANY file whose name
  // merely contained those strings (e.g. check-fingerprint-notes.js, SOURCES.md.bak) —
  // a whole fingerprint blind spot with the gate staying green.
  if (f === 'check-fingerprint.js' || f === 'SOURCES.md') return
  // W96 F3 TOCTOU: walk produced the path, but the bare readFileSync crashed the whole gate
  // with a raw ENOENT when the file vanished between walk and read (parallel-lane deletes).
  // Tolerant-read pattern (same family as the W21/W28 walker fixes): skip the vanished file
  // with a note instead of crashing the gate on it.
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
// 2026-09-23 (domain-5): fail CLOSED on a missing scan dir — the forEach silently skipped absent
// dirs, so a rename/move of a scan root (or a typo here) would quietly shrink the scan surface to
// nothing while the gate printed green (same rot family fixed for media-lang/op-feedback in #133).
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
