/** F3 remote-update guard — extracted from EditPanel.vue checkRemoteUpdate (structure-size
 *  ratchet). Live todo-store row changed while the panel is open: pristine panel (no unsaved
 *  user edits in the core fields) → silently re-hydrate from the store; panel holding user
 *  input → show the inline notice + manual refresh, never overwrite user text. */
import { shouldRefreshRemote, contentFingerprint } from '../../utils/editPanelRemoteSync.js'

export function checkRemoteUpdate (ctx, row) {
  if (!ctx.e || !row || row.taskId !== ctx.e.taskId) return
  if (!ctx.$store.state.ui.rightSidebarTodoEdit.visible) return
  const verdict = shouldRefreshRemote({
    baseFingerprint: ctx._remoteFingerprint,
    baseUpdateTime: ctx._remoteUpdateTime,
    row
  })
  if (verdict === 'none') return
  if (contentFingerprint(ctx.e) === ctx._remoteFingerprint) {
    ctx.hydrate(true) // pristine: adopt the peer edit silently (forced — same-key dedup must not skip it)
  } else {
    ctx.remoteStale = true // user has unsaved edits: ask before overwriting
  }
}
