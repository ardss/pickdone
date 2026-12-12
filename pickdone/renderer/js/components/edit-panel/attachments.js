/**
 * EditPanel attachments orchestration — extracted from EditPanel.vue (maint/dw-arch 2026-09-24, D1 knife 2).
 *
 * Pure move, zero behavior change: every function takes the component as `ctx` and reads/writes
 * the same state (imgList/fileList/e) through it. The protocol is unchanged — EpAttachments only
 * EMITS pick/preview/remove; the parent owns the lists and funnels mutations through queueSave.
 * scrollImgsIntoView stays on the component (focus/scroll timing is knife 4's concern);
 * onDescPaste/onDescDrop invoke it via ctx exactly as before.
 */
import { reportError } from '../../utils/core.js'
import { removeWithUndo } from '../../utils/confirm.js'
import { attachmentUrlPresent } from '../../utils/attachmentRefs.js'

export function pickFiles (ctx, kind) {
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  if (kind === 'img') input.accept = 'image/*'
  // P2 fix (2026-09-25): serialize the uploads — the old fire-and-forget loop raced uploadOne
  // calls, landing thumbnails out of pick order (and interleaving queueSave writes)
  input.onchange = async () => {
    // [w28 P2 fix 2026-11-01] snapshot the owning task once per batch: a hydrate that switches the
    // edited task while a slow upload awaits must not land the remaining files on the NEW task.
    const ownerTaskId = currentTaskId(ctx)
    for (const f of input.files) {
      if (!await uploadOne(ctx, kind, f, ownerTaskId)) break
    }
  }
  input.click()
}

export async function onDescPaste (ctx, e) {
  // [w28 P2 fix] same ownership snapshot discipline as the batch loops (see pickFiles)
  const ownerTaskId = currentTaskId(ctx)
  const items = e.clipboardData ? e.clipboardData.items : []
  // P0 fix (2026-09-25): DataTransferItemList is an indexed collection with NO .filter — calling
  // items.filter threw a TypeError before preventDefault could run, so image paste was dead.
  // Convert to a real array first.
  // The same clipboard image often carries multiple format entries (png/jpeg/bmp coexist); accepting all would upload duplicate image tiles; take only the first usable bitmap, png preferred
  const imgItems = Array.from(items).filter(i => i.type.startsWith('image/'))
  if (!imgItems.length) return
  e.preventDefault()
  const pick = imgItems.find(i => i.type === 'image/png') || imgItems[0]
  const f = pick.getAsFile()
  if (f) await uploadOne(ctx, 'img', new File([f], f.name || 'clipboard.' + (pick.type.split('/')[1] || 'png'), { type: pick.type }), ownerTaskId)
  ctx.scrollImgsIntoView()
}

export async function onDescDrop (ctx, e) {
  // [w28 P2 fix] snapshot before the await-loop, abort the remainder on task switch
  const ownerTaskId = currentTaskId(ctx)
  const files = e.dataTransfer ? e.dataTransfer.files : []
  for (const f of files) {
    if (f.type.startsWith('image/')) {
      if (!await uploadOne(ctx, 'img', f, ownerTaskId)) break
      ctx.scrollImgsIntoView()
    } else {
      // P2 fix (2026-09-25): non-image files were silently swallowed — route them to the
      // file-attachment list instead of pretending the drop never happened
      if (!await uploadOne(ctx, 'file', f, ownerTaskId)) break
    }
  }
}

// [w28 P2 fix 2026-11-01] the edit-panel edit state (`ctx.e`) is re-hydrated wholesale when the
// user switches tasks; `_uploadOne` used to re-read `ctx.e.taskId` AFTER each file's async
// arrayBuffer/base64 work, so files 2..n of a batch could be attributed to whichever task was
// open by the time their turn came. Every upload in a batch now carries the taskId captured at
// batch entry and aborts if the panel has moved on.
function currentTaskId (ctx) { return ctx.e ? ctx.e.taskId : undefined }

export async function uploadOne (ctx, kind, f, ownerTaskId) {
  try {
    return await _uploadOne(ctx, kind, f, ownerTaskId)
  } catch (err) {
    reportError('upload:' + f.name, err)
    ctx.$message.error(ctx.$t('statsJ.EditPanel.uploadFailedMsg') + f.name)
    return true // a failed upload must not strand the rest of the batch (pre-existing semantics)
  }
}

// [maint-0925 A7/C7] mirrors src/main/attachments.js MAX_BYTES (50MB): reject oversize files in the
// renderer BEFORE reading arrayBuffer / hitting IPC — the old path base64-encoded a 65MB paste into
// memory just to have the main process throw it away
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024

async function _uploadOne (ctx, kind, f, ownerTaskId) {
  if (f && f.size > MAX_UPLOAD_BYTES) {
    throw new Error('attachment too large (max 50MB): ' + f.name)
  }
  const taskId = ownerTaskId !== undefined ? ownerTaskId : currentTaskId(ctx)
  const buf = new Uint8Array(await f.arrayBuffer())
  let binary = ''
  for (let i = 0; i < buf.length; i += 0x8000) binary += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000))
  // Ownership re-check AFTER the async work: if the panel switched tasks while we awaited,
  // this file belongs to the OLD task's batch — drop it rather than mis-attribute it.
  if (currentTaskId(ctx) !== taskId) return false
  const res = await window.todoAPI.uploadAttachment({ taskId, name: f.name, dataBase64: btoa(binary), type: f.type })
  // A task can switch WHILE the main process writes the file. The earlier check
  // before IPC is not sufficient: the old code appended task A's newly-minted file
  // to task B's panel and queued it to B's SQLite row.
  if (currentTaskId(ctx) !== taskId) {
    // The response was never added to any task's metadata; remove only this
    // unique, unreferenced upload. delete-file checks DB references before unlink.
    try {
      const removed = await window.todoAPI.deleteFile(res.url)
      if (!removed) reportError('upload-abort-cleanup:' + f.name, new Error('unreferenced upload cleanup refused'))
    } catch (err) {
      reportError('upload-abort-cleanup:' + f.name, err)
    }
    return false
  }
  const item = { url: res.url, name: f.name, size: res.size }
  if (kind === 'img') { ctx.imgList.push(item); ctx.markDirty('imgs') } else { ctx.fileList.push(item); ctx.markDirty('files') }
  ctx.queueSave({})
  return true
}

/** Recycle-safe attachment removal (moved verbatim from EditPanel.vue removeFile, structure-size
 *  ratchet). Deletion is deferred to the undo toast's dismiss hook — the undo timer PAUSES ON
 *  HOVER, so a fixed 5.5s setTimeout deleted the disk file while the list entry could still be
 *  revived (P1 fix 2026-09-25). */
export function removeFileWithUndo (ctx, arrName, idx) {
  const item = ctx[arrName][idx]
  if (!item) return
  let undone = false
  // [w56 F1] capture the OWNER task at delete time: the undo closure fires up to 5s later.
  // If the panel switched to another task in between, an unguarded undo spliced task A's
  // attachment object into task B's list (indexOf misses -> appended at the end) and
  // queueSave persisted it onto B's row — same cross-task corruption class as the w28
  // attachments ownerTaskId contract / EpReminders sameTask guard.
  const ownerTaskId = ctx.e && ctx.e.taskId
  const sameTask = () => !!(ctx.e && ctx.e.taskId) && ctx.e.taskId === ownerTaskId
  const deleteFromDisk = () => {
    if (undone || !item.url) return
    // Data-safety guard: re-check the latest task row in the store before touching the disk. If the JSON update never landed (save failed / panel unmounted mid-write), the row still references the url — deleting the file then would corrupt the task's attachments. [w16 P2 fix] the recycleList counts too: with the undo toast pending, the task can be whole-deleted into the bin — there the todoList lookup misses, the guard passed, and the physical file was deleted anyway (a later bin restore revived a row whose attachment 404'd).
    const row = ctx.$store.state.todo.todoList.concat(ctx.$store.state.todo.recycleList).find(t => t.taskId === ownerTaskId)
    if (attachmentUrlPresent(row, item.url)) return
    // .catch: delete-file now surfaces structured errors instead of swallowing them (2026-09-11); this call is a fire-and-forget sweep — a failure must not become an unhandled rejection.
    // [maint-0925 D] the old catch(() => {}) discarded the structured error entirely: log it via the
    // shared reportError path (main's contract expects the error to surface; no toast — the row
    // removal already committed, only the disk sweep can fail here).
    window.todoAPI.deleteFile(item.url).catch(err => reportError('delete-file:' + (item && item.url), err))
  }
  // Review-fix (2026-09-25): when the toast can't be shown (no $message / no Vue — removeWithUndo
  // early-returns BEFORE arming any dismissal), onDismiss would never fire and the disk file
  // would leak forever. Fall back to the old fixed-delay deletion (same store-row guard).
  if (!removeWithUndo(ctx,
    () => {
      if (!sameTask()) return // [w56 F1] task switched mid-window: dropping is correct — the removal already lives on the owner's row
      const at = ctx[arrName].indexOf(item) // P2: indexOf — a captured idx goes stale when an earlier row is removed first (out-of-order undos)
      ctx[arrName].splice(at < 0 ? ctx[arrName].length : at, 1)
      ctx.markDirty(arrName === 'imgList' ? 'imgs' : 'files')
      ctx.queueSave({})
    },
    () => {
      // [w56 F1] task switched mid-window: do NOT splice the old task's attachment into the
      // new task's list (it landed at the end and was persisted by queueSave) — abandon and
      // tell the user why.
      if (!sameTask()) { ctx.$message.warning(ctx.$t('statsJ.EditPanel.undoStaleTaskMsg')); return }
      undone = true
      const at = ctx[arrName].indexOf(item)
      ctx[arrName].splice(at < 0 ? ctx[arrName].length : at, 0, item)
      ctx.markDirty(arrName === 'imgList' ? 'imgs' : 'files')
      ctx.queueSave({})
    },
    { onDismiss: deleteFromDisk })) {
    setTimeout(deleteFromDisk, 5500)
  }
}
