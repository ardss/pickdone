import { collectCascadeIds } from '../../store/category.js'
import { showUndoToast } from '../../utils/undoToast.js'
// [W50 F1] shared undo-link contract (confirm.js: "One helper, all call sites")
import { undoLink, confirmDangerous } from '../../utils/confirm.js'

/** D6 (2026-09-21) F4+F5 rework of category delete — ONE shared exit for the sidebar rows and the
 *  manage-categories modal (the modal used to carry a verbatim copy that drifted):
 *  - the confirm-only gate is inverted to the app's undo-toast doctrine (act first, 5s undo), and
 *    the toast names the cascade: how many tasks moved to uncategorized and how many saved filters
 *    were purged (category/softDelete hard-cascaded those filters with no undo — B9);
 *  - the per-task reassignment loop is failure-isolated: a row update throwing no longer aborts the
 *    whole cascade — the rest continue and a partial-failure toast reports ok/total honestly;
 *  - undo restores the category flags (category/recover, incl. project-meta backups), the task
 *    assignments and re-puts the purged saved filters (idempotent by id).
 *  `ctx` needs: $store, $t, $message. Returns true when the delete ran. */
export async function deleteCategoryWithUndo (ctx, c) {
  const st0 = ctx.$store.state
  const victims = collectCascadeIds(st0.category, c.categoryId)
  // [UX decision 2, 2026-12-04] a FOLDER whose cascade removes MORE THAN ONE category must
  // confirm first: the title names the folder, the message says how many sub-categories go
  // with it and that their to-dos move to 未分类, the confirm button says 删除 and the default
  // focus sits on 取消 (shared confirmDangerous helper). The gate runs BEFORE any mutation,
  // so a cancel leaves the store untouched. A single plain category (victims.length === 1)
  // keeps the confirm-free undo-toast path exactly as before. The `typeof` guard keeps bare
  // test stubs (no $confirm) on the old behavior instead of crashing.
  if (victims.length > 1 && typeof ctx.$confirm === 'function') {
    try {
      await confirmDangerous(ctx,
        ctx.$t('statsG.SideNav.delFolderCascadeConfirm', { name: c.categoryName, count: victims.length - 1 }),
        ctx.$t('statsG.SideNav.delFolderCascadeTitle', { name: c.categoryName }),
        { type: 'warning', confirmButtonText: ctx.$t('statsG.SideNav.deleteBtn') })
    } catch { return false } // user canceled — nothing deleted, no toast
  }
  // Shallow copies: these rows are the LIVE store objects, and the reassignment loop below writes
  // categoryId:0 onto them — without the copy the "pre-delete snapshot" the undo restores from
  // would already be overwritten (undo would patch categoryId:0, a silent no-op).
  const affectedTasks = st0.todo.todoList.filter(x => victims.includes(x.categoryId)).map(x => ({ ...x }))
  const victimKey = new Set(victims.map(String))
  const affectedFilters = (st0.filters.list || []).filter(f => f && f.conds && victimKey.has(String(f.conds.catId)))
  ctx.$store.commit('category/softDelete', c.categoryId)
  if (st0.category.projectIds.includes(c.categoryId)) ctx.$store.commit('category/setProject', { id: c.categoryId, flag: false })
  const failed = []
  for (const t of affectedTasks) {
    try {
      await ctx.$store.dispatch('todo/updateTodoFields', { taskId: t.taskId, patch: { categoryId: 0 } })
    } catch (e) { failed.push(t) }
  }
  if (failed.length) {
    ctx.$message.warning(ctx.$t('statsG.SideNav.delCatPartialFail', { ok: affectedTasks.length - failed.length, total: affectedTasks.length }))
  }
  // Clean up settings keys pointing at any DEAD id in the cascade victim set (renderer-2, sharp-review
  // 2026-09-22): the todo box / new-todo / calendar selectors can legitimately point at a folder's CHILD
  // category, which the delete cascades away — comparing only the top-level id left the setting aimed at
  // a dead id and the todo box permanently showing 0 items, the exact bug this block was added to prevent.
  const st = ctx.$store.state.settings
  // Review P1 (2026-09-22): test against the FULL cascade victim set, not just the root id — a folder
  // delete also tombstones its descendants, so a subcategory-targeted todoBoxCategoryId survived
  // pointing at a deleted id and the todo box stayed forever empty (0 items, even after undo).
  const reset = {}
  if (victimKey.has(String(st.todoBoxCategoryId))) reset.todoBoxCategoryId = -1
  if (victimKey.has(String(st.newTodoCategoryId))) reset.newTodoCategoryId = 0
  if (victimKey.has(String(st.calendarCategory))) reset.calendarCategory = 0
  const settingsReset = Object.keys(reset).length
  const preReset = { todoBoxCategoryId: st.todoBoxCategoryId, newTodoCategoryId: st.newTodoCategoryId, calendarCategory: st.calendarCategory }
  // Review P3 (2026-09-22): route through the settings/update ACTION (not the raw mutation) so the
  // reset mirrors to config.json / shortcuts like every other settings write — the raw commit used
  // to leave config.json pointing at the dead category id until the next unrelated settings change.
  if (settingsReset) await ctx.$store.dispatch('settings/update', reset)
  const undo = async () => {
    for (const vid of victims) ctx.$store.commit('category/recover', vid)
    // Review P2 (2026-09-22): re-check each task BEFORE restoring its snapshotted categoryId — the 5s
    // undo window allows concurrent user edits (task moved elsewhere, or soft-deleted). Stomping the
    // current categoryId with the stale snapshot would silently revert the user's move.
    for (const t of affectedTasks) {
      if (failed.some(f => f.taskId === t.taskId)) continue
      const cur = (ctx.$store.state.todo.todoList || []).find(x => x.taskId === t.taskId)
      if (!cur || cur.delete || cur.categoryId !== 0) continue
      try { await ctx.$store.dispatch('todo/updateTodoFields', { taskId: t.taskId, patch: { categoryId: t.categoryId } }) } catch (e) { /* best-effort */ }
    }
    for (const f of affectedFilters) {
      try { await ctx.$store.dispatch('filters/save', f) } catch (e) { /* best-effort */ }
    }
    if (settingsReset) await ctx.$store.dispatch('settings/update', preReset)
  }
  const summary = ctx.$t('statsG.SideNav.delCatUndone', {
    name: c.categoryName,
    tasks: affectedTasks.length,
    filters: affectedFilters.length
  })
  const h = window.Vue && window.Vue.h
  if (h && window.Vue) {
    // [W50 F1] the bare styled <a> bypassed the shared undoLink contract (confirm.js: "One
    // helper, all call sites") and was keyboard-dead — no role/tabindex/keydown within the 5s
    // undo window. Same shared helper as deleteWithUndo / removeWithUndo / the tag modal.
    showUndoToast(ctx.$message.bind(ctx), [
      summary + '　',
      undoLink(h, ctx.$t('statsJ.Confirm.undo'), undo)
    ])
  }
  return true
}
