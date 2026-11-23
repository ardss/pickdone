/** EditPanel title-tag (#tag token) pure helpers — extracted from EditPanel.vue (structure-size
 *  ratchet). [maint-0925 A6] undo re-derives from the CURRENT title (the prevTitle snapshot
 *  clobbered edits made during the toast): re-insert at the original offset unless re-typed. */
import { removeWithUndo } from '../../utils/confirm.js'

const TOKEN_TAIL = '(?=[\\s#,，。.!?！？]|$)'

/** Append '#name' to the title (single space separation; trims trailing whitespace first). */
export function titleWithTag (title, name) {
  const base = (title || '').replace(/\s+$/, '')
  return base ? base + ' #' + name : '#' + name
}

/** Remove '#name' from the task's title with a 5s undo window. `ctx` is the component:
 *  reads ctx.e.title, writes via ctx.fieldPatch('title', ...). */
export function removeTagWithUndo (ctx, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const tokenRe = new RegExp('\\s*#' + esc + TOKEN_TAIL)
  const m = (ctx.e.title || '').match(new RegExp('#' + esc + TOKEN_TAIL))
  const removedAt = m ? m.index : null
  // [W79-F2] capture the OWNER task at remove time: the undo closure fires up to 5s later and
  // writes the '#tag' token into whatever row the panel currently shows (ctx.e). If the panel
  // hydrated another task in the window, an unguarded undo stamped the old task's tag onto the
  // new task's title and fieldPatch persisted it — same cross-task corruption class as the
  // attachments / subtaskOps ownerTaskId guards.
  const ownerTaskId = ctx.e && ctx.e.taskId
  const sameTask = () => !!(ctx.e && ctx.e.taskId) && ctx.e.taskId === ownerTaskId
  removeWithUndo(ctx,
    () => {
      if (!sameTask()) return // task switched mid-window: the removal already lives on the owner's row
      ctx.fieldPatch('title', (ctx.e.title || '').replace(tokenRe, ''))
    },
    () => {
      // [W79-F2] task switched mid-window: do NOT write the tag into the new task's title —
      // abandon the undo and tell the user why (same message as attachments/subtaskOps).
      if (!sameTask()) { ctx.$message.warning(ctx.$t('statsJ.EditPanel.undoStaleTaskMsg')); return }
      const cur = ctx.e ? (ctx.e.title || '') : ''
      if (new RegExp('(^|\\s)#' + esc + TOKEN_TAIL).test(cur)) return // re-added during the toast: nothing to restore
      const at = Math.min(removedAt == null ? cur.length : removedAt, cur.length)
      const before = cur.slice(0, at).replace(/\s+$/, '')
      ctx.fieldPatch('title', (before ? before + ' ' : '') + '#' + name + cur.slice(before.length))
    })
}
