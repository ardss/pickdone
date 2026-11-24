/** Undo-side auto-renewal cleanup, extracted verbatim from lib.js toggleComplete's undo branch
 *  (W82 size split; mirrors the complete-side renewRepeatAfterComplete extraction into
 *  lib-repeat.cjs). Deps injected by the factory, same pattern as the other lib-*.cjs modules. */
module.exports = ({ commit, chipsSnapshotForDelete, findRenewedNextInstance }) =>
  /** Remove the instance the completion's renewal created (same rid, nearest later dayStart, still
   *  last, not itself completed) — an accidental `done` on the group's last instance must not leave
   *  a phantom future instance behind once undone (F3 2026-09-21 / W7 P1 discriminator parity).
   *  Best-effort: the undo itself must succeed even if the cleanup hits a snag, but not silently. */
  function removeRenewedAfterUndo (db, t) {
    try {
      if (t.repeatId && t.dayStart) {
        const group = db.call('queryTodos', { deleted: 0, repeatId: t.repeatId })
          .filter(x => x.taskId !== t.taskId && x.dayStart > 0)
          .sort((a, b) => a.dayStart - b.dayStart)
        const renewedNext = findRenewedNextInstance(t, group)
        if (renewedNext) {
          const now = Date.now()
          // version: 0 (deleteTodo parity) so the soft delete re-enters the sync snapshot
          commit('todo', 'put', Object.assign({}, renewedNext, { delete: true, deletedAt: now, updateTime: now, version: 0, status: 'delete' }))
          chipsSnapshotForDelete(renewedNext.taskId) // same snapshot→clear cascade as deleteTodo
          return renewedNext
        }
      }
    } catch (e) {
      console.error(`warning: undo could not remove the auto-renewed instance for task ${t.taskId} (${e && e.message ? e.message : e})`)
    }
    return null
  }
