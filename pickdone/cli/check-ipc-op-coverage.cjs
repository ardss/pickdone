/**
 * IPC op coverage gate — statically cross-checks three-way consistency:
 *   (1) The full set of ops from the renderer's dbCall / dbCall?.( ⊆ index.js ALLOWED_RENDERER_OPS whitelist
 *       (an op missing from the whitelist breaks its feature silently: the main process throws and a
 *       renderer .catch swallows the error with no UI feedback)
 *   (2) Every whitelisted op truly exists in db.js OPS (guards against dead entries whose call would throw "unknown operation")
 * Run: node cli/check-ipc-op-coverage.cjs (wired into npm run ci)
 */
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')

// Op identifier class MUST match db.js's own OPS-key extraction ([A-Za-z_][A-Za-z0-9_]*): all
// three scan patterns share it, so an op containing an underscore or digit (e.g. export_v2) is
// seen by the used-scan and the whitelist extraction alike (an alpha-only class would let a whole
// feature drop out of the whitelist with this gate staying green).
const OP_ID = '([A-Za-z_][A-Za-z0-9_]*)'
const PATTERNS = {
  whitelist: new RegExp(`'${OP_ID}'`, 'g'),
  // The op slot admits any of ' " ` — `dbCall("getAll")` must be scanned too, or a whitelist
  // narrowing would silently drop such an op.
  call: new RegExp(`(?:dbCall(?:\\?\\.)?|ledgerWrite)\\(\\s*['"\`]${OP_ID}['"\`]`, 'g'),
  opLiteral: new RegExp(`\\{\\s*op:\\s*'${OP_ID}'`, 'g')
}

module.exports = { PATTERNS }
if (require.main !== module) return

let failed = 0
const bad = m => { console.error('  ✗ ' + m); failed++ }
const ok = m => console.log('  ✓ ' + m)

// Shared walker (lib-filescan.cjs), as in check-esm-graph/check-boot-order — it skips vanished
// entries via withFileTypes and prunes node_modules/dist/dot dirs.
const { listFiles: walk } = require('./lib-filescan.cjs')

// ALLOWED_RENDERER_OPS lives in handlers/todo.js (index.js only as the fallback source).
const idxSrc = fs.existsSync(path.join(root, 'src/main/handlers/todo.js'))
  ? fs.readFileSync(path.join(root, 'src/main/handlers/todo.js'), 'utf8')
  : fs.readFileSync(path.join(root, 'src/main/index.js'), 'utf8')
const wlMatch = idxSrc.match(/ALLOWED_RENDERER_OPS = new Set\(\[([\s\S]*?)\]\)/)
if (!wlMatch) { bad('handlers/todo.js 中找不到 ALLOWED_RENDERER_OPS'); process.exit(1) }
const allowed = new Set([...wlMatch[1].matchAll(PATTERNS.whitelist)].map(x => x[1]))

// Renderer call surface: both dbCall('op' and dbCall?.('op' forms must be captured.
// ledgerWrite('op' MUST be scanned too: every ledger write goes through the ledgerWrite wrapper
// in store/tomato.js — scanning only dbCall makes the whole ledger write surface invisible to
// the gate (a new ledgerWrite op missing from the whitelist = main-process throw + swallowed
// catch = silent total breakage).
// Dynamic dispatch via dbCall(entry.op): store/todo.js queues
// { op: 'upsert'|'upsertMany'|'commitSyncBatch' } objects and fires them through
// `window.todoAPI.dbCall(entry.op, ...)`, so the literal-regex above never sees those three ops;
// a whitelist narrowing that dropped one of them would be a silently broken write with the gate
// staying green. Extraction is limited to files that actually contain a dynamic `dbCall(x.op`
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
// OPS keys use the same identifier class as OP_ID ([A-Za-z_][A-Za-z0-9_]*): a digit-carrying
// op key (e.g. export_v2) must be captured whole, otherwise it is split out of OPS and a dead
// whitelist entry passes check (2) falsely. Underscore-internal keys (_recToRow etc.) should not
// be whitelisted, but the regex must still recognize them. A same-line key `}, key:` shape is
// forbidden by formatting convention (it would be missed).
const dbOps = new Set([...opsMatch[1].matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)(?::|,)/gm)].map(x => x[1]))
for (const op of allowed) {
  if (!dbOps.has(op)) bad(`白名单 op "${op}" 在 db.js OPS 中不存在（死条目，调用即抛未知操作）`)
}
ok(`白名单 ${allowed.size} 个 op 全部存在于 db.js OPS`)

// (3) Dedicated dangerous channels must exist in handlers and carry the main-window guard.
// The guard is anchored into the channel's OWN registration block: the `'channel': (e) => {`
// key, then assertMainWindow(e) is required within a bounded window right after it. A whole-file
// window would let a channel whose block lost its guard pass as long as ANY later handler in
// handlers/todo.js carried one.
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
