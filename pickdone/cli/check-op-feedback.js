#!/usr/bin/env node
/**
 * Change-operation feedback consistency gate (systematically closed out 2026-09-01).
 * Background: after the 7b0c5a7 closeout, newly extracted shared menu/linkage paths again showed "bare dispatch without undo", proving
 * manual inventory will always miss something — this gate blocks it mechanically: views/components must not bypass the utils unified outlets to mutate task data directly.
 *
 * Three-layer rule (see sop/ and the utils/confirm.js header comment for details):
 *   可逆操作 → moveWithUndo / batchMoveWithUndo / deleteWithUndo / toggleCompleteWithUndo / showUndoToast
 *   Irreversible operations → $confirm / openTomatoAbandon / askRepeatDelete
 *   Drag and drop → silent exemption (handler may only be triggered by dragging)
 *
 * 规则：
 *   R1a Completion must go through the unified outlet — any dispatch('todo/toggleComplete') in components|views fails
 *      (completion semantics include toast/announce/subtask linkage; completeAction.js is the single outlet).
 *   R1b Delete allowlist — dispatch('todo/deleteTodo') is reserved for specially approved files (batch/repeat-scope) that carry their own confirm+undo.
 *   R2 updateTodoFields is allowlist-based — any new file outside the allowlist fails; new files must first be mapped onto
 *      the three-layer rule before being allowlisted (each entry carries a semantic comment).
 */
const fs = require('fs')
const path = require('path')
// W21 (2026-10-30) P3: the hand-rolled walker's bare fs.statSync(p) is a TOCTOU crash — a file
// (or dir) deleted between readdirSync and statSync (concurrent build/clean, editor save) threw
// and the gate died with a raw stack instead of a verdict. listFiles (lib-filescan.cjs) uses the
// readdir Dirent kinds (no per-entry stat) and skips vanished entries; ext set (.js/.vue) matches.
const { listFiles } = require('./lib-filescan.cjs')

const ROOT = path.join(__dirname, '..')
const SCAN_DIRS = ['renderer/js/components', 'renderer/js/views']

// R1b: files allowed to dispatch todo/deleteTodo directly (each documents its confirm+undo coverage)
const DELETE_ALLOWLIST = [
  // (empty 2026-10-03: both entries had gone stale — TodoBoxView.vue / RepeatDeleteModal.vue now
  // dispatch todo/deleteTodosMany, which R1b's regex never matched; entries are auto-retired below)
]

// R2: files allowed to dispatch todo/updateTodoFields directly (each entry documents why it
// qualifies under the three-layer rule; new files must go through the same review, not copy-paste)
// W20 fix (2026-10-30): entries are scan-surface-RELATIVE paths (e.g. 'views/DepView.vue'), not
// basenames — basename matching let same-named files in components/ and views/ vouch for each
// other (one dispatched op silently keeped the other's exemption alive, and a violation in one
// was excused by the allowlist entry meant for its namesake).
const UPDATE_FIELDS_ALLOWLIST = [
  'components/DepView.vue', // dependency linking (moveWithUndo undo exit; the edge is drawn by dragging one card onto another)
  'components/side-nav/SnManageTagsModal.vue', // manage-tags dialog: rename/delete rewrites #tags with confirm flows
  'components/TodoItem.vue', // drag across days (hand-written undo toast) + subtask check persistence (inline visible state)
  'components/MatrixGrid.vue', // four-quadrant drag to swap cells (drag exemption)
  'components/DayDeck.vue', // card-stack drag to change day (moveWithUndo)
  'views/CalendarView.vue', // event drag / page-flip compensation / time-block drag (all moveWithUndo or drag exemption + toast)
  'components/DayRail.vue', // today-rail drop reschedules via crossDayMovePatch (drag exemption: the handler is only reachable from the drop gesture)
  'views/calendarOptions.js', // extracted from CalendarView.vue (pure move, aaf510c5): eventDrop / page-flip writes all inside moveWithUndo (drag gesture)
  'views/TodoBoxView.vue', // batch move-to-today / recategorize (batchMoveWithUndo) + restore (confirm-box context)
  'components/side-nav/categoryDelete.js', // D6: shared category-delete exit — reassignment writes run inside the undo-toast flow (whole delete is one undoable step)
  'views/CategoryView.vue', // expired move-to-today (rescheduleExpired+batchMoveWithUndo; only the revertOf callback here)
  'views/TagView.vue', // same as CategoryView (only the revertOf callback)
  'views/ProjectView.vue', // same as CategoryView (only the revertOf callback)
  'components/RepeatModal.vue', // stamps the group repeatId onto the template task inside the modal's own confirm flow (failure folded into the single summary toast, D6-F7) — metadata annotation, not a user-content mutation
]

// Retirement path for BOTH allowlists: an entry whose basename no longer has a matching dispatch
// anywhere in the scanned union is a dead exemption and turns the gate red (same lifecycle the
// sibling gate check-command-bus.cjs enforces on WRITE_OPS). Without this the allowlist is
// grow-only: it permanently passes once its dispatch is removed or renamed.
// Per-kind hit sets: an entry is dead only when NO file still dispatches ITS kind. A single
// kind-blind Map let a file that still dispatches todo/deleteTodo keep a stale
// UPDATE_FIELDS_ALLOWLIST entry green (cross-kind false negative — the invariant is
// "entry has a matching dispatch of ITS kind", not "basename is touched by any dispatch").
const deadEntries = (allowlist, kind) => allowlist.filter(name => !allowlistedHits[kind].has(name))

const hits = []
const files = [] // union across all scan dirs: walkSfc collects by `name`, so the dead-entry check must key on that union, not per-dir
for (const dir of SCAN_DIRS) {
  const abs = path.join(ROOT, dir)
  // 2026-09-23 P3: a missing scan dir previously meant R1a/R1b/R2 scanned NOTHING and the gate
  // exited GREEN — scan-surface collapse. Fail closed like check-css-freeze.mjs.
  if (!fs.existsSync(abs)) { hits.push(`${dir}  [扫描面缺失: 目录不存在 — 拒绝假绿]`); continue }
  // scan-surface-relative key ('components/DepView.vue') — the exact form the allowlists use
  for (const p of listFiles(abs, { exts: ['.js', '.vue'] })) {
    files.push({
      dir: abs,
      name: path.basename(p),
      p,
      rel: path.basename(abs) + '/' + path.relative(abs, p).split(path.sep).join('/')
    })
  }
}

// which scan-surface paths still carry each kind of dispatch (kind-keyed sets); rel is already
// the scan-surface-relative key ('components/DepView.vue') — the exact form the allowlists use
const allowlistedHits = { deleteTodo: new Set(), updateTodoFields: new Set() }
// W96 F3 TOCTOU: bare readFileSync after the walk crashed the whole gate with a raw ENOENT
// when a file vanished between walk and read (parallel-lane deletes). Tolerant-read pattern
// (same family as the W21/W28 walker fixes): skip the vanished file with a note. A skip does
// slightly shrink the live-dispatch surface, so the note is printed loudly.
const readSrc = p => {
  try { return fs.readFileSync(p, 'utf8') } catch (e) {
    if (e && e.code === 'ENOENT') { console.error('[op-feedback 扫描] 文件在读入前消失，跳过: ' + p); return null }
    throw e
  }
}
for (const { rel, p } of files) {
  const src = readSrc(p)
  if (src == null) continue
  if (/dispatch\(\s*['"]todo\/deleteTodo['"]/.test(src)) allowlistedHits.deleteTodo.add(rel)
  if (/dispatch\(\s*['"]todo\/updateTodoFields['"]/.test(src)) allowlistedHits.updateTodoFields.add(rel)
}
for (const name of deadEntries(DELETE_ALLOWLIST, 'deleteTodo')) {
  hits.push(`${name}  [R1b 死条目: DELETE_ALLOWLIST 中已无对应 dispatch('todo/deleteTodo') — 自动退役该白名单项]`)
}
for (const name of deadEntries(UPDATE_FIELDS_ALLOWLIST, 'updateTodoFields')) {
  hits.push(`${name}  [R2 死条目: UPDATE_FIELDS_ALLOWLIST 中已无对应 dispatch('todo/updateTodoFields') — 自动退役该白名单项]`)
}

for (const { rel, p } of files) {
  const src = readSrc(p)
  if (src == null) continue
  // R1a: completion must go through toggleCompleteWithUndo (zero tolerance)
  if (/dispatch\(\s*['"]todo\/toggleComplete['"]/.test(src)) {
    hits.push(`${rel}  [R1a 完成绕过统一出口 → toggleCompleteWithUndo(completeAction.js)]`)
  }
  // R1b: delete allowlist
  if (/dispatch\(\s*['"]todo\/deleteTodo['"]/.test(src) && !DELETE_ALLOWLIST.includes(rel)) {
    hits.push(`${rel}  [R1b 删除绕过统一出口 → deleteWithUndo(confirm.js),特批进 DELETE_ALLOWLIST]`)
  }
  // R2: updateTodoFields allowlist
  if (/dispatch\(\s*['"]todo\/updateTodoFields['"]/.test(src) && !UPDATE_FIELDS_ALLOWLIST.includes(rel)) {
    hits.push(`${rel}  [R2 updateTodoFields 不在白名单 → 先对号三层规范(撤销出口/确认框/拖拽豁免),再进 check-op-feedback.js UPDATE_FIELDS_ALLOWLIST]`)
  }
}

if (hits.length) {
  console.error('✗ 变更操作反馈一致性检查失败，' + hits.length + ' 处：')
  for (const h of hits) console.error('  ' + h)
  console.error('\n规范：可逆操作走 utils 撤销出口(confirm.js/completeAction.js/undoToast.js)；不可逆走确认框；拖拽豁免须 handler 仅由拖拽触发。')
  process.exit(1)
}
console.log('✓ 变更操作反馈一致性检查通过（R1 完成/删除统一出口 + R2 updateTodoFields 白名单）')
