/** Unified exit for delete-type confirmations/undo: shared by all "move to recycle bin" entries; copy and grace period have a single source (via tt(), works without component context) */
import { tt } from './core.js'
import { showUndoToast } from './undoToast.js'

/** Single source for "is this row a live repeating instance" — repeatId is a valid repeatId.
 *  The legacy string 'null' sentinel is NOT a repeat: before this shared predicate, leftovers.js
 *  treated it as truthy and silently excluded those plain tasks from move-to-today. */
export function isRepeatTask (t) {
  return !!(t && t.repeatId && t.repeatId !== 'null')
}

/** [F2 wave 2026-10-13] Shared undo-link vnode for the 5s undo toasts. The old bare styled <a>
 *  (color+cursor only) was unreachable by keyboard — no role/tabindex/keydown, so within the 5s
 *  window a keyboard user could never activate undo. One helper, all call sites (deleteWithUndo /
 *  removeWithUndo / moveWithUndo / batchMoveWithUndo here + ui.js's orphan cleanup). */
export function undoLink (h, label, onClick) {
  return h('a', {
    style: { color: 'var(--brand)', cursor: 'pointer' },
    role: 'button',
    tabindex: '0',
    onClick,
    onKeydown: e => {
      if (e && (e.key === 'Enter' || e.key === ' ')) {
        if (e.preventDefault) e.preventDefault()
        onClick(e)
      }
    }
  }, label)
}

/**
 * Delete to recycle bin (undoable): low-friction path — no confirmation dialog; after deletion shows a 5-second undo toast.
 * Repeating tasks automatically go through the dedicated confirmation modal (this one only / entire series); all entries are unified, must not bypass it.
 * Pre-action confirmation dialogs are reserved for irreversible scenarios only (permanent delete / empty recycle bin).
 * Returns true if deleted, false if not (including the case of diverting to the repeat-scope confirmation modal).
 */
export function deleteWithUndo (vm, store, task) {
  if (!task) return Promise.resolve(false)
  // Repeating task: must ask about scope before deletion (same criterion as TodoItem.isRepeat)
  if (isRepeatTask(task)) {
    store.commit('ui/askRepeatDelete', task.taskId)
    return Promise.resolve(false)
  }
  return store.dispatch('todo/deleteTodo', task).then((r) => {
    // [W92 F2] deleteTodo RESOLVES with the structured { notFound: true, taskId } object when the
    // task is already gone (peer/CLI removed it first) — truthy, so the unconditional success path
    // below used to show a fake "deleted" toast plus an undo link whose click could only warn
    // "restore failed". Same discipline as toggleComplete's `r && !r.notFound`: an already-gone
    // task gets no success toast (and returns false, like the not-deleted paths above).
    if (r && r.notFound) return false
    const undo = () => restoreAndToast(vm, store, task)
    // Must use the component instance $message (EP 2.x): the old window.ELEMENT.Message is the element-ui (Vue2) global,
    // which doesn't exist in this stack — it once caused the undo toast to silently never appear on all delete paths
    if (vm.$message && window.Vue) {
      showUndoToast(vm.$message.bind(vm), [
        tt('statsJ.Confirm.deleted') + '：' + (task.taskContent || tt('statsJ.TodoItem.untitled')) + '　',
        undoLink(window.Vue.h, tt('statsJ.Confirm.undo'), undo)
      ])
    }
    // [maint-0925 A4] the bare .catch(() => false) below swallowed write failures silently — the
    // user saw nothing while the delete never landed. Honest-failure toast, same shape as moveFailToast.
    return true
  }).catch((e) => {
    try {
      console.error('[todo] delete failed:', e)
      if (vm && vm.$message) vm.$message.error(tt('statsH.main.actionFailedMsg') + ((e && e.message) || ''))
    } catch { /* toast must never become the new failure */ }
    return false
  })
}

/**
 * Shared undo-link step for deleteWithUndo: dispatch the single-path todo/restoreFromRecycle
 * and converge the toast on reality. [P2 fix] the old inline undo fired the dispatch
 * fire-and-forget and showed the "Restored" success toast unconditionally — a failed restore
 * (IPC/db error) told the user the task was back while it was still in the bin. Now: success
 * toast only after the dispatch resolves; a rejection shows the honest-failure toast (same
 * shape as moveFailToast/observeMove above). Only a REAL repeatId feeds the B5 guard — the
 * legacy 'null' string sentinel must not trigger a pointless repeatRule meta lookup on every undo.
 */
export function restoreAndToast (vm, store, task) {
  const cur = store.state.todo.recycleList.find(t => t.taskId === task.taskId)
  // [P3 fix 2026-10-09] the task may have left the bin while the undo toast was up (purged,
  // bin cleared, peer sync). The old bare `return` left a dead undo link: clicking it did
  // nothing AND the stale toast kept promising a restore that can no longer happen. Now:
  // dismiss the toast first (closeAll before the new message so the warning survives), then
  // say why. Reuses the recycle-bin "restore failed" key — no new i18n key was allowed here.
  if (!cur) {
    try {
      if (vm && vm.$message && vm.$message.closeAll) vm.$message.closeAll()
      if (vm && vm.$message) vm.$message.warning(tt('statsC.RecycleBin.restoreFailedMsg'))
    } catch { /* toast must never become the new failure */ }
    return
  }
  store.dispatch('todo/restoreFromRecycle', { taskId: task.taskId, repeatId: isRepeatTask(cur) ? cur.repeatId : undefined })
    .then(
      () => { if (vm && vm.$message) vm.$message.success(tt('statsJ.Confirm.restored')) },
      e => moveFailToast(vm, e)
    )
}

/** Unified undo exit for irreversible removals inside the edit panel (tags/subtasks/reminder rows/attachments):
 *  shares the same 5-second undo toast as deleteWithUndo, avoiding "silent, unrecoverable deletion inside the panel".
 *  Usage: removeWithUndo(this, () => { ...perform removal... }, () => { ...restore... }) */
export function removeWithUndo (vm, doRemove, undo, opts = {}) {
  doRemove()
  if (!vm.$message || !window.Vue) return false // review-fix (2026-09-25): callers with onDismiss follow-ups must know no toast (and thus no dismiss) happened
  // opts (2026-09-25): pass-through to showUndoToast — notably { onDismiss }, which callers like
  // EditPanel.removeFile use to defer destructive follow-ups (physical file deletion) until the
  // toast actually closes (hover-pause aware) instead of a fixed setTimeout racing the undo.
  showUndoToast(vm.$message.bind(vm), [
    tt('statsJ.Confirm.removed') + '　',
    undoLink(window.Vue.h, tt('statsJ.Confirm.undo'), undo)
  ], opts)
  return true
}

/** Unified exit for rescheduling (drag / move to today/tomorrow / calendar eventDrop): applies the change + "Moved to X + Undo" toast.
 *  apply/revert are dispatched by the caller as patches, keeping the data channel consistent with this place. */
/** U-21 (2026-09-20): quadrant drag snapshot — the three fields a matrix move rewrites, with the
 *  normalized defaults the revert must restore exactly (extracted from MatrixGrid so the snapshot
 *  contract is unit-testable without a .vue loader). */
export function moveSnapshot (t) {
  return { important: (t && t.important) || 0, urgent: (t && t.urgent) || 0, priority: t ? t.priority : undefined }
}

/** F-D7 (maint/dw 2026-09-23): moveWithUndo/batchMoveWithUndo used to fire-and-forget apply()/
 *  revert() — when a patch dispatch rejects (e.g. todo.js write-time dependency-cycle throw on
 *  revert), the user still saw "moved + undo" and the undo died silently as an unhandled
 *  rejection. One shared wrapper: observe the promise, honest failure toast (same shape as the
 *  undo/redo P3-7 catch in main.js). Only ever shows on a real rejection. */
function moveFailToast (vm, e) {
  try {
    console.error('[todo] move apply/revert failed:', e)
    if (vm && vm.$message) vm.$message.error(tt('statsH.main.actionFailedMsg') + ((e && e.message) || ''))
  } catch { /* toast must never become the new failure */ }
}
function observeMove (vm, step) {
  try {
    const r = step()
    if (r && typeof r.catch === 'function') r.catch(e => moveFailToast(vm, e))
  } catch (e) { moveFailToast(vm, e) }
}

export function moveWithUndo (vm, { label, apply, revert }) {
  observeMove(vm, apply)
  if (!vm.$message || !window.Vue) return
  // [F2 wave 2026-10-13] close only THIS toast: the old closeAll() also killed any concurrent
  // undo toast (e.g. a second deletion still inside its own 5s window). showUndoToast returns
  // the message handle; the undo link closes exactly its own.
  const msg = showUndoToast(vm.$message.bind(vm), [
    label + '　',
    undoLink(window.Vue.h, tt('statsJ.TodoItem.undoMove'), () => { observeMove(vm, revert); try { msg.close() } catch { /* already gone */ } })
  ])
}

/** Batch-move exit with undo: snap = original-value snapshot array; revertOf(item) restores one entry.
 *  One-click revert restores the whole group (same undo layer as batch delete); label is the success text. */
export function batchMoveWithUndo (vm, { label, snap, revertOf }) {
  if (!vm.$message || !window.Vue || !snap.length) return
  // [F2 wave 2026-10-13] own-toast close only (same as moveWithUndo above)
  const msg = showUndoToast(vm.$message.bind(vm), [
    label + '　',
    undoLink(window.Vue.h, tt('statsJ.TodoItem.undoMove'), () => { for (const s of snap) observeMove(vm, () => revertOf(s)); try { msg.close() } catch { /* already gone */ } })
  ])
}


/** Unified triple confirmation for emptying the recycle bin (warning → keyword → second confirmation). The recycle-bin page and settings page used to have one vs. three confirmations; strength is now aligned.
 *  resolve = fully confirmed; reject = canceled at any step / keyword mismatch (callers can just catch). */
export function confirmRecycleClear (vm, n) {
  const tt = k => vm.$t(k)
  return vm.$confirm(tt('statsC.RecycleBin.clearConfirm'), tt('statsC.RecycleBin.dangerAction'), {
    type: 'error',
    confirmButtonText: tt('statsC.RecycleBin.continueText')
  }).then(() => vm.$prompt(
    tt('statsC.RecycleBin.clearKeywordPrompt', { n, kw: tt('statsC.RecycleBin.clearKeyword') }),
    tt('statsC.RecycleBin.dangerAction'),
    { confirmButtonText: tt('statsC.RecycleBin.continueText'), cancelButtonText: tt('statsC.RecycleBin.cancelText') }
  )).then(({ value }) => {
    if (String(value || '').trim() !== tt('statsC.RecycleBin.clearKeyword')) {
      vm.$message.warning(tt('statsC.RecycleBin.clearKeywordMismatch'))
      return Promise.reject(new Error('keyword-mismatch'))
    }
    return vm.$confirm(tt('statsC.RecycleBin.clearFinalConfirm', { n }), tt('statsC.RecycleBin.dangerAction'), {
      type: 'error',
      confirmButtonText: tt('statsC.RecycleBin.continueText')
    })
  })
}
