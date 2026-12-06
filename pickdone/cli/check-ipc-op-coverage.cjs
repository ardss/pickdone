/**
 * IPC op coverage gate — statically cross-checks three-way consistency:
 *   (1) The full set of ops from the renderer's dbCall / dbCall?.( ⊆ index.js ALLOWED_RENDERER_OPS whitelist
 *       (two missed checks once silently broke features entirely: filterList broke filters, bumpSnow broke pomodoro credit — errors were swallowed by .catch with no UI error)
 *   (2) Every whitelisted op truly exists in db.js OPS (guards against dead entries whose call would throw "unknown operation")
 * Run: node cli/check-ipc-op-coverage.cjs (wired into check:all)
 */
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')

// Op identifier class MUST match db.js's own OPS-key extraction ([A-Za-z_][A-Za-z0-9_]*).
// The three scan patterns previously captured [A-Za-z]+ only, so an op containing an
// underscore or digit (e.g. export_v2) was invisible to BOTH the used-scan and the whitelist
// extraction — a whole feature could drop out of the whitelist and this gate would stay green,
// voiding the threat model in the header (silent whole-feature breakage).
const OP_ID = '([A-Za-z_][A-Za-z0-9_]*)'
const PATTERNS = {
  whitelist: new RegExp(`'${OP_ID}'`, 'g'),
  // W83 F4 (2026-11-25): the op slot accepted single-quoted literals only — `dbCall("getAll")`
  // escaped the scan entirely. Zero occurrences today, but a whitelist narrowing would then
  // silently drop such an op (the exact filterList/bumpSnow incident shape this gate exists to
  // prevent). Widen the op slot to any of ' " `.
  call: new RegExp(`(?:dbCall(?:\\?\\.)?|ledgerWrite)\\(\\s*['"\`]${OP_ID}['"\`]`, 'g'),
  opLiteral: new RegExp(`\\{\\s*op:\\s*'${OP_ID}'`, 'g')
}

module.exports = { PATTERNS }
if (require.main !== module) return

let failed = 0
const bad = m => { console.error('  ✗ ' + m); failed++ }
const ok = m => console.log('  ✓ ' + m)

// W28 fix(2026-11-01): bare statSync walker was TOCTOU-unsafe (a file/dir vanishing between
// readdir and stat crashed the whole gate). Use the shared walker (lib-filescan.cjs) like
// check-esm-graph/check-boot-order — it skips vanished entries via withFileTypes and prunes
// node_modules/dist/dot dirs.
const { listFiles: walk } = require('./lib-filescan.cjs')

// R4 refactor: ALLOWED_RENDERER_OPS lives in handlers/todo.js (split out of index.js)
const idxSrc = fs.existsSync(path.join(root, 'src/main/handlers/todo.js'))
  ? fs.readFileSync(path.join(root, 'src/main/handlers/todo.js'), 'utf8')
  : fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8')
const wlMatch = idxSrc.match(/ALLOWED_RENDERER_OPS = new Set\(\[([\s\S]*?)\]\)/)
if (!wlMatch) { bad('handlers/todo.js 中找不到 ALLOWED_RENDERER_OPS'); process.exit(1) }
const allowed = new Set([...wlMatch[1].matchAll(PATTERNS.whitelist)].map(x => x[1]))

// Renderer call surface: both dbCall('op' and dbCall?.('op' forms must be captured (the optional-chain form was once missed).
// ledgerWrite('op' 必须同扫:账本写全走 store/tomato.js 的 ledgerWrite 变量包装,只扫 dbCall 会令账本写面对门禁整体隐身
// (新增 ledgerWrite op 忘加白名单=主进程 throw+catch 吞掉=静默全断,2026-09-04 并行审查 F8 实锤盲区)
// Channel 2 (2026-09-23 domain-5): dynamic dispatch via dbCall(entry.op) — store/todo.js queues
// { op: 'upsert'|'upsertMany'|'commitSyncBatch' } objects and fires them through
// `window.todoAPI.dbCall(entry.op, ...)`, so the literal-regex above never sees those three ops.
// A whitelist narrowing that dropped one of them would be a silently broken write with the gate
// staying green — the exact shape of the historical filterList/bumpSnow incidents this gate exists
// to prevent. Extraction is limited to files that actually contain a dynamic `dbCall(x.op`
// dispatch (planChips.js also has `op: '...'` literals but they are local in-memory effect
// descriptors, never IPC ops — scanning those would false-red on ops that are intentionally
// not whitelisted).
const used = new Map() // op -> first file it appears in
for (const f of walk(path.join(root, 'renderer/js'), { exts: ['.js', '.vue'] })) {
  const src = fs.readFileSync(f, 'utf8')
  for (const m of src.matchAll(PATTERNS.call)) {
    if (!used.has(m[1])) used.set(m[1], path.relative(root, f))
  }
  if (/dbCall(?:\?\.)?\(\s*[A-Za-z_$][\w$]*\.op\b/.test(src)) {
    for (const m of src.matchAll(PATTERNS.opLiteral)) {
      if (!used.has(m[1])) used.set(m[1], path.relative(root, f))
    }
  }
}

// (1) Every op used by the renderer must be on the whitelist
for (const [op, file] of [...used].sort()) {
  if (!allowed.has(op)) bad(`渲染端调用 op "${op}"（${file}）不在 ALLOWED_RENDERER_OPS —— 该功能此刻正静默全断`)
}
ok(`渲染端调用面 ${used.size} 个 op 全部在白名单内`)

// (2) Every whitelisted op must exist in db.js OPS
const dbSrc = fs.readFileSync(path.join(root, 'src/main/db.js'), 'utf8')
const opsMatch = dbSrc.match(/\nconst OPS = \{([\s\S]*?)\n\}/)
if (!opsMatch) { bad('db.js 中找不到 OPS 表'); process.exit(1) }
// OPS 键用 [A-Za-z_]:下划线内部键(_recToRow 等)虽不应进白名单,但正则漏识别会造成误报方向失真;同行键 `}, key:` 形状由格式约定禁止(批1曾实锤漏检 tomatoRemoveByIds,已换行)
// W33 fix: the key class was [A-Za-z_]+ — a DIGIT-carrying op key (e.g. export_v2) would have
// been split out of OPS (matching only up to the digit), a dead whitelist entry would pass
// check (2) falsely. Same identifier class as OP_ID above ([A-Za-z_][A-Za-z0-9_]*), per this
// file's own consistency requirement.
const dbOps = new Set([...opsMatch[1].matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)(?::|,)/gm)].map(x => x[1]))
for (const op of allowed) {
  if (!dbOps.has(op)) bad(`白名单 op "${op}" 在 db.js OPS 中不存在（死条目，调用即抛未知操作）`)
}
ok(`白名单 ${allowed.size} 个 op 全部存在于 db.js OPS`)

// (3) Dedicated dangerous channels must exist in handlers and carry the main-window guard
// W20 fix (2026-10-30): the old `[^]*?` window spanned the WHOLE file, so a channel whose own
// registration block lost its assertMainWindow(e) stayed "guarded" as long as ANY later handler
// in handlers/todo.js carried one (first-match-wins across the whole source). Anchor the guard
// into the channel's own registration block: the `'channel': (e) => {` key, then require
// assertMainWindow(e) within a bounded window right after it.
for (const ch of ['db:purge-recycle-bin', 'db:purge-seed-todos']) {
  if (!idxSrc.includes(`'${ch}'`)) { bad(`危险通道 ${ch} 从 handlers 消失（渲染端 todoAPI.purge* 将悬空）`); continue }
  // Slice the channel's OWN registration block (from its key to the next sibling key at the
  // same 4-space indent) so the guard can never be satisfied by a LATER handler's
  // assertMainWindow(e); within the block, the guard must appear in the handler's opening
  // window (current source: 1 line after `(e) => {`).
  const from = idxSrc.indexOf(`'${ch}'`)
  const rest = idxSrc.slice(from)
  const nextKey = rest.slice(1).search(/\n {4}'/)
  const block = nextKey === -1 ? rest : rest.slice(0, nextKey + 1)
  if (!/^'[^']*'\s*:\s*\(e\)\s*=>\s*\{[\s\S]{0,120}?assertMainWindow\(e\)/.test(block)) { bad(`危险通道 ${ch} 缺 assertMainWindow(e) 主窗守卫`); continue }
}
ok('purge 专用通道存在且带主窗守卫')

if (failed) { console.error(`✗ IPC op 覆盖门禁：${failed} 处失配`); process.exit(1) }
console.log('✓ IPC op 覆盖门禁通过')
