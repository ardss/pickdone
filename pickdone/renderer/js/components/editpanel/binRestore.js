/** EditPanel recycle-bin restore — extracted from EditPanel.vue restoreFromBin (structure-size
 *  ratchet). `ctx` is the component: reads e/_save, writes via store/message/hydrate/markDirty. */
import { isRepeatTask } from '../../utils/confirm.js'

export async function restoreFromBin (ctx) {
  if (!ctx.e || !ctx.e.taskId) return
  // [w20 P2 fix 2026-10-30] flush (not just clearTimer) before takeDirty — clearTimer left queueSave's IMMEDIATE setPending slot unconsumed; an edit <350ms before 恢复 was silently dropped (H1 caliber)
  await ctx._save.flushSave()
  const all = ctx._save.takeDirty(['subtasks', 'imgs', 'files'])
  try {
    // [restore single-path fix] the banner used to dispatch a bare updateTodoFields
    // {delete:false,status:'update'} — it left the stale deletedAt on the row, skipped the
    // one-shot planChips snapshot restore and skipped the B5 dangling-repeatId guard,
    // exactly the gaps RecycleBinView's restore() already fixed by going through the single
    // todo/restoreFromRecycle entry. Same entry here; the dirty-field flush rides the same
    // atomic restore patch via dayPatch (the action spreads it into the updateTodoFields
    // patch; it carries no date fields, so chip re-homing is a no-op).
    await ctx.$store.dispatch('todo/restoreFromRecycle', {
      taskId: ctx.e.taskId,
      // [w56 F1] same 'null'-sentinel guard as RecycleBinView's restore (w36 F1): the legacy
      // 'null' string repeatId is truthy and hit the store's bare-truthy twin pre-check
      // (REPEAT_TWIN_EXISTS), cancelling the restore of plain tasks. Single judgment source:
      // utils/confirm.js isRepeatTask.
      repeatId: isRepeatTask(ctx.e) ? ctx.e.repeatId : undefined,
      dayPatch: all
    })
  } catch (e) {
    // Restore failed: keep the item in the bin and surface the error instead of a false-success toast
    ctx.$message.error(ctx.$t('statsC.RecycleBin.restoreFailedMsg') + (e && e.message ? e.message : e))
    for (const k of ['subtasks', 'imgs', 'files']) ctx.markDirty(k) // [w33 P2] takeDirty above CONSUMED these dirty flags — re-flag so a failed restore's edits still flush on a later save/restore retry (pre-fix they were stranded forever)
    return
  }
  ctx.$message.success(ctx.$t('statsJ.EditPanel.restoredMsg'))
  ctx.hydrate(true)
}
