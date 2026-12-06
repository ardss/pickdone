/**
 * UX batch B (2026-12-04) — confirmation dialogs & destructive-action flows.
 *
 * Owner decisions implemented here:
 *   1. Two tiers: (a) undoable actions stay confirm-free with the 5s undo toast;
 *      (b) NOT-undoable actions confirm through the shared confirmDangerous helper where the
 *      DEFAULT FOCUS is the CANCEL button, the confirm button names the outcome, the title
 *      names the object — Enter must never perform an irreversible action.
 *   2. Deleting a category FOLDER whose cascade removes more than one category confirms first
 *      (title names the folder, message names the sub-category count + 未分类 move, confirm =
 *      删除, cancel focused); a single plain category stays confirm-free with undo.
 *
 * Element-plus evidence relied on by the helper (cited in utils/confirm.js): the message box
 * focuses the CONFIRM button whenever state.autofocus is truthy (index.vue...mjs:141, default
 * :79); `autofocus` is a documented option (message-box.type.d.ts:70) that messageBox.mjs:60-61
 * forwards onto the box state, and autofocus:false makes the box focus its tabindex="-1"
 * container (index.mjs:50) where Enter has NO keydown binding — only the buttons have one.
 *
 * Run: node --test tests/unit/renderer/ux-b-confirm-cancel-focus.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const { confirmDangerous } = await import('../../../renderer/js/utils/confirm.js')
const { deleteCategoryWithUndo } = await import('../../../renderer/js/components/side-nav/categoryDelete.js')

/* ==================== 1. confirmDangerous helper (behavior) ==================== */

test('confirmDangerous opens the box with autofocus:false + a tag class and outcome-named buttons', async () => {
  let captured = null
  const vm = {
    $t: k => k,
    $confirm: (message, title, opts) => {
      captured = { message, title, opts }
      return Promise.resolve('confirm')
    }
  }
  const r = await confirmDangerous(vm, 'MSG', 'TITLE', { confirmButtonText: '彻底删除' })
  assert.equal(r, 'confirm', 'the helper returns the $confirm promise verbatim (resolve = confirmed)')
  assert.equal(captured.message, 'MSG')
  assert.equal(captured.title, 'TITLE')
  assert.equal(captured.opts.autofocus, false, 'autofocus must be OFF — the box must not pre-focus the confirm button (EP evidence: autofocus on = confirmRef.$el focused, index.vue...mjs:141)')
  assert.match(captured.opts.customClass, /pd-danger-confirm/, 'tag class for the cancel-focus DOM query')
  assert.equal(captured.opts.confirmButtonText, '彻底删除', 'confirm button text passed through (outcome name)')
  assert.equal(captured.opts.cancelButtonText, 'statsJ.Confirm.cancel', 'cancel text defaults to the shared 取消 key')
})

test('confirmDangerous passes the caller type through and keeps rejection semantics', async () => {
  const vm = {
    $t: k => k,
    $confirm: (message, title, opts) => Promise.reject('cancel')
  }
  // rejection passthrough = callers keep their cancel/'close' catch filters unchanged
  let rejected = null
  try { await confirmDangerous(vm, 'M', 'T', { type: 'error' }) } catch (e) { rejected = e }
  assert.equal(rejected, 'cancel', "the cancel rejection ('cancel') reaches the caller unfiltered")
  let seenType = null
  const vm2 = { $t: k => k, $confirm: (m, t2, o) => { seenType = o.type; return Promise.resolve() } }
  await confirmDangerous(vm2, 'M', 'T', { type: 'error' })
  assert.equal(seenType, 'error', 'type option passes through (error for purge/clear, warning elsewhere)')
})

test('confirmDangerous is a no-op-focus safe under Node (no document) — never throws before the dialog', async () => {
  const vm = { $t: k => k, $confirm: () => Promise.resolve() }
  await assert.doesNotReject(() => confirmDangerous(vm, 'M', 'T', {}))
})

/* ==================== 2. folder-cascade gate in categoryDelete.js (behavior) ==================== */

const FOLDER = { categoryId: 1, categoryName: 'Folder', folderIs: true, folderId: 0, delete: false }
const CHILD = { categoryId: 7, categoryName: 'Child', folderIs: false, folderId: 1, delete: false }

/** $t stub with the zh texts of the (requested) cascade keys so dialog-content assertions read
 *  like the real box; unknown keys fall back to the key name. */
const T_MAP = {
  'statsG.SideNav.delFolderCascadeTitle': '删除分类文件夹「{name}」',
  'statsG.SideNav.delFolderCascadeConfirm': '该文件夹还包含 {count} 个子分类，将一并删除；其中的待办会移入「未分类」。',
  'statsG.SideNav.deleteBtn': '删除'
}

function makeCtx ({ categories, confirmImpl }) {
  const commits = []
  const ctx = {
    $t: (k, p) => String(T_MAP[k] || k).replace(/\{(\w+)\}/g, (_, n) => String(p && p[n] != null ? p[n] : '')),
    $message: Object.assign(() => ({ close () {} }), { warning () {} }),
    $store: {
      state: {
        todo: { todoList: [] },
        category: { list: categories, projectIds: [] },
        settings: {},
        filters: { list: [] }
      },
      commit (type, payload) { commits.push([type, payload]) },
      async dispatch () { return undefined }
    }
  }
  if (confirmImpl) ctx.$confirm = confirmImpl
  return { ctx, commits }
}

test('[decision 2] folder cascade >1 category confirms FIRST; cancel leaves the store untouched', async () => {
  const calls = []
  const { ctx, commits } = makeCtx({
    categories: [FOLDER, CHILD],
    confirmImpl: (message, title, opts) => {
      calls.push({ message, title, opts })
      return Promise.reject('cancel') // user presses the focused 取消 / hits Enter on it
    }
  })
  const ran = await deleteCategoryWithUndo(ctx, FOLDER)
  assert.equal(ran, false, 'canceled gate reports "not deleted"')
  assert.equal(calls.length, 1, 'exactly one confirm dialog')
  assert.match(calls[0].title, /Folder/, 'title names the folder')
  assert.match(calls[0].message, /1/, 'message says how many sub-categories go')
  assert.match(calls[0].message, /子分类/, 'message names the sub-categories')
  assert.match(calls[0].message, /未分类/, 'message says their to-dos move to 未分类')
  assert.match(calls[0].opts.confirmButtonText, /删除/, 'confirm button is named 删除')
  assert.equal(calls[0].opts.autofocus, false, 'default focus is the cancel side (helper)')
  assert.equal(commits.length, 0, 'NO mutation before the dialog resolves — cancel leaves everything intact')
})

test('[decision 2] confirming the folder dialog proceeds through the existing unchanged path', async () => {
  const { ctx, commits } = makeCtx({
    categories: [FOLDER, CHILD],
    confirmImpl: () => Promise.resolve('confirm')
  })
  const ran = await deleteCategoryWithUndo(ctx, FOLDER)
  assert.equal(ran, true, 'delete ran after confirm')
  assert.ok(commits.some(([t, id]) => t === 'category/softDelete' && id === 1), 'the existing softDelete path ran unchanged')
})

test('[decision 2] a SINGLE plain category never confirms (undoable tier, exactly as before)', async () => {
  let called = 0
  const { ctx } = makeCtx({ categories: [FOLDER, CHILD], confirmImpl: () => { called++; return Promise.resolve() } })
  const ran = await deleteCategoryWithUndo(ctx, CHILD)
  assert.equal(ran, true)
  assert.equal(called, 0, 'victims.length === 1 → no dialog, straight to the undo-toast path')
})

test('[decision 2] legacy stub contexts without $confirm keep the old no-dialog behavior', async () => {
  const { ctx, commits } = makeCtx({ categories: [FOLDER, CHILD] })
  const ran = await deleteCategoryWithUndo(ctx, FOLDER)
  assert.equal(ran, true, 'no $confirm capability → no gate (defensive; both real callers are components)')
  assert.ok(commits.some(([t]) => t === 'category/softDelete'))
})

/* ==================== 3. source-contract pins for the SFC sites ==================== */

const RECYCLE = read('renderer/js/views/RecycleBinView.vue')
const ACCOUNT = read('renderer/js/components/TaskAccountModal.vue')
const TFR = read('renderer/js/components/TomatoFocusRecordModal.vue')
const DAYRAIL = read('renderer/js/components/DayRail.vue')
const HABIT = read('renderer/js/views/HabitView.vue')
const TAGS = read('renderer/js/components/side-nav/SnManageTagsModal.vue')
const FILTER = read('renderer/js/views/FilterView.vue')
const PROJECT = read('renderer/js/views/ProjectView.vue')
const OVERVIEW = read('renderer/js/views/ProjectOverviewView.vue')
const CONFIRM_UTILS = read('renderer/js/utils/confirm.js')

test('helper carries the element-plus evidence and the cancel-focus DOM anchor', () => {
  assert.match(CONFIRM_UTILS, /autofocus: false/, 'autofocus off = container focus (Enter-safe), never the confirm button')
  assert.match(CONFIRM_UTILS, /message-box\.type\.d\.ts:70/, 'cites the documented option')
  assert.match(CONFIRM_UTILS, /index\.vue_vue_type_script_lang\.mjs:139-144/, 'cites the confirm-focus watch the option disables')
  assert.match(CONFIRM_UTILS, /el-message-box__btns/, 'cancel-focus query anchors the EP button row')
  assert.match(CONFIRM_UTILS, /export function confirmDangerous/, 'one shared helper, all call sites')
})

test('RecycleBinView: purge + clear steps 1/3 go through the helper; step 3 names the outcome', () => {
  const purge = RECYCLE.slice(RECYCLE.indexOf('purge (t) {'), RECYCLE.indexOf('clearAll ()'))
  assert.match(purge, /confirmDangerous\(this/, 'single purge is cancel-focused')
  assert.match(purge, /btnPurge/, 'purge confirm keeps its outcome name 彻底删除')
  const clearAll = RECYCLE.slice(RECYCLE.indexOf('clearAll () {'), RECYCLE.indexOf('/** D14-A15'))
  const confirms = clearAll.match(/confirmDangerous\(this/g) || []
  assert.equal(confirms.length, 2, 'clear-all steps 1 and 3 open through the helper (step 2 stays a $prompt)')
  assert.ok(clearAll.indexOf('confirmDangerous') < clearAll.indexOf('$prompt'), 'step 1 confirms before the keyword prompt')
  assert.match(clearAll, /clearFinalConfirm[\s\S]*?confirmButtonText: this\.\$t\('statsC\.RecycleBin\.btnPurge'\)/, 'FINAL step confirm names the outcome (彻底删除), not 继续')
})

test('RecycleBinView: error toasts no longer concatenate raw exception text', () => {
  assert.ok(!/restoreFailedMsg'\) \+ \(e/.test(RECYCLE), 'restore failures stop appending e.message')
  assert.ok(!/purgeFailedMsg'\) \+ \(e/.test(RECYCLE), 'purge failures stop appending e.message')
  assert.match(RECYCLE, /console\.error\('\[recycle\] restore failed:', e\)/, 'original error is logged instead')
})

test('TaskAccountModal: discard-unsaved confirms are cancel-focused with outcome labels', () => {
  const discardCount = (ACCOUNT.match(/statsE\.w7\.accountDiscardConfirm/g) || []).length
  assert.equal(discardCount, 2, 'requestClose AND the row-switch path keep the same discard key')
  assert.match(ACCOUNT, /confirmButtonText: this\.\$t\('statsJ\.Confirm\.discardChanges'\)/, 'confirm = 放弃修改')
  assert.match(ACCOUNT, /cancelButtonText: this\.\$t\('statsJ\.Confirm\.keepEditing'\)/, 'cancel = 继续编辑')
  assert.ok(!ACCOUNT.includes("this.$confirm("), 'no raw $confirm left in the ledger modal')
})

test('all three focus-record delete dialogs share ONE message key', () => {
  const shared = 'statsJ.Confirm.focusRecordDeleteConfirm'
  assert.match(ACCOUNT, new RegExp(shared), 'ledger delRecord uses the shared key')
  assert.match(TFR, new RegExp(shared), 'focus-record modal uses the shared key')
  assert.match(DAYRAIL, new RegExp(shared), 'DayRail deleteEntry uses the shared key')
  assert.ok(!TFR.includes('statsD.TomatoFocusRecord.confirmDelete'), 'the old disagreeing wording is gone')
  assert.ok(!DAYRAIL.includes('statsG.DayRail.cardDeleteConfirm'), 'the old disagreeing wording is gone')
  assert.ok(!ACCOUNT.includes('statsK.TomatoAccount.deleteConfirm'), 'the old disagreeing wording is gone')
  assert.match(TFR, /statsD\.TomatoFocusRecord\.deleteTitle/, 'generic tip title replaced by 删除记录')
})

test('HabitView: habit/moment confirm buttons carry outcome labels via the helper', () => {
  assert.match(HABIT, /confirmButtonText: this\.\$t\('statsB\.HabitView\.btnDeleteConfirm'\)/, '删除习惯')
  assert.match(HABIT, /confirmButtonText: this\.\$t\('statsB\.HabitView\.delMomentBtn'\)/, '删除时刻')
  const delHabit = HABIT.slice(HABIT.indexOf('delHabitConfirm'))
  assert.match(delHabit, /confirmDangerous\(/)
})

test('SnManageTagsModal: object-naming title + restructured partial-failure toast', () => {
  assert.match(TAGS, /this\.\$t\('statsG\.SideNav\.tagDeleteTitle'\)/, '删除标签 replaces the generic 提示 title')
  assert.match(TAGS, /confirmDangerous\(this[\s\S]*?delTagConfirm/, 'tag delete confirm is cancel-focused')
  assert.match(TAGS, /tagRewritePartial', \{ done, total: todos\.length \}/, '已改 {done}/{total} 条，其余未改，可重试')
  assert.ok(!/syncFailMsg.*\$\{done\}/.test(TAGS), 'the old ambiguous "(2/5)" suffix is gone')
})

test('FilterView: delete is undoable-tier (no confirm; snapshot + filters/save undo toast)', () => {
  const del = FILTER.slice(FILTER.indexOf('delFilter () {'), FILTER.indexOf('saved (id) {'))
  assert.ok(!del.includes('$confirm'), 'undoable tier: NO confirm dialog any more')
  assert.match(del, /filters\/remove/, 'delete still dispatched')
  assert.match(del, /\.\.\.f, conds: \{ \.\.\.\(f\.conds \|\| \{\}\) \}/, 'value snapshot taken BEFORE the remove')
  assert.match(del, /filters\/save/, 'undo re-puts the snapshot via the existing save action (no store changes needed)')
  assert.match(del, /showUndoToast/, 'same 5-second undo-toast pattern as tag delete')
  assert.match(del, /undoLink\(/, 'shared keyboard-reachable undo link')
  assert.ok(!/delFilter'\) \+ ': '/.test(FILTER), 'error toast no longer concatenates the raw message')
})

test('ProjectView: milestone remove + unproject are cancel-focused with object-naming titles', () => {
  assert.match(PROJECT, /msRemoveTitle/, '删除里程碑 title replaces 提示')
  assert.match(PROJECT, /unprojectTitle/, '取消项目 title replaces 提示')
  const ms = PROJECT.slice(PROJECT.indexOf('async removeMilestone'), PROJECT.indexOf('toggleMsExpand ('))
  assert.match(ms, /confirmDangerous\(this/, 'milestone dialog is cancel-focused')
  assert.ok(!PROJECT.includes("'statsB.ProjectView.tip'"), 'generic 提示 title gone from both dialogs')
})

test('ProjectOverviewView: duplicate 当前阶段 fact row removed; error toasts de-rawed', () => {
  assert.ok(!OVERVIEW.includes("statsJ.overview.stage"), 'the pill is the only status surface on the card')
  assert.match(OVERVIEW, /proj-status/, 'the status pill itself stays')
  assert.ok(!/statusChangeFailed', \{ m:/.test(OVERVIEW), 'statusChangeFailed no longer fed the raw message')
  assert.match(OVERVIEW, /console\.error\('\[overview\] project status change failed:', e\)/)
  assert.ok(!/recoveryFailed'\) \+ ': '/.test(OVERVIEW), 'recovery toasts stop appending e.message')
  assert.ok(!/createFailed', \{ name \}\) \+ ': '/.test(OVERVIEW), 'create toast stops appending e.message')
})

test('completeAction.js + confirm.js: failure toasts keep the short prefix only', () => {
  const CA = read('renderer/js/utils/completeAction.js')
  assert.ok(!CA.includes("actionFailedMsg') + ((e && e.message) || '')"), 'completeAction stops appending e.message')
  assert.match(CA, /console\.error\('\[completeAction\] completion failed:', e\)/, 'errors logged instead')
  assert.ok(!CONFIRM_UTILS.includes("actionFailedMsg') + ((e && e.message) || '')"), 'confirm.js failure toasts stop appending e.message')
})
