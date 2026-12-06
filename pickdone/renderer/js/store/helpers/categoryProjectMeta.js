/** Project-category meta backup/restore domain (extracted verbatim from store/category.js,
 *  structure-size ratchet): the four durable meta surfaces (deadline/status/milestones/docs),
 *  the soft-delete backup-then-clear roundtrip (U-4), the durable cross-window pending marker
 *  (renderer-5), the milestone merge (D14-B10), and the recover path (U-4 restore). */
import { commit as commitCommand } from "../../utils/commandBus.js"
const projectFlagKey = id => 'projectCategoryFlag:' + id

const deadlineKey = id => 'projectDeadline:' + id
/** Project lifecycle status (contract shared with the CLI): string active|paused|done|cancelled, absent = 'active' */
const statusKey = id => 'projectStatus:' + id
const milestonesKey = id => 'projectMilestones:' + id
/** D15-B4: project documents (ProjectDocs.vue persist) live in `projectDocs:<id>` — the same
 *  durable, recoverable category-meta family as deadline/status/milestones, so the soft-delete
 *  backup roundtrip below treats it identically (backed up into catProjectMetaBak.<id>, cleared
 *  from the live key, restored on recover). */
const projectDocsKey = id => 'projectDocs:' + id
/** U-4 (2026-09-20): machine-local backup of a soft-deleted project category's meta. The old code
 *  hard-deleted projectCategoryFlag/Status/Deadline (and left milestones orphaned), so recovering the
 *  category irreversibly lost its project metadata. Pattern mirrors metaConflictBackup.*: the live keys
 *  are copied into one `catProjectMetaBak.<id>` JSON blob, cleared from their live keys, and restored +
 *  the backup deleted on recover. */
const catMetaBakKey = id => 'catProjectMetaBak.' + id
/** Review P2 (2026-09-22): per-victim in-flight backup promises. softDelete fires
 *  backupThenClearProjectMeta per victim without blocking the UI; recover used to read the backup
 *  key immediately — an undo clicked inside the read→backup-write→clear roundtrip saw NO backup yet
 *  and permanently lost deadline/milestones/status. recover now awaits the victim's pending backup
 *  promise before restoring, so the category only becomes recoverable once its meta is safely
 *  backed up (or provably absent). */
const pendingMetaBackups = new Map()
// Exported read-only for the leak regression (r5/r6 precedent of exporting internals for tests):
// the map must hold only IN-FLIGHT roundtrips, never settled promises of never-recovered victims.
/** renderer-5 (sharp-review 2026-09-22): pendingMetaBackups above is per-window module state, so a
 *  recover in window B never sees window A's in-flight delete-time backup and used to read the backup
 *  key before A's write landed — deadline/milestones/status permanently lost. A durable in-DB marker
 *  (`catProjectMetaBak.pending.<id>`) now brackets the read→backup-write→clear roundtrip: softDelete
 *  writes it first (ordering through the same IPC pipe as the backup reads/writes), the backup deletes
 *  it only after the live keys are cleared, and recover — in ANY window — waits it out (bounded) before
 *  restoring. Local promise map stays as the fast path for same-window undo. */
const pendingMetaBakKey = id => 'catProjectMetaBak.pending.' + id
const PENDING_META_BAK_WAIT_MS = 3000
function markPendingMetaBak (id) {
  // Error-safety fix: this marker is the cross-window gate that keeps recover from reading the
  // backup key before the roundtrip wrote it (renderer-5). A failed write previously vanished into
  // `.catch(() => {})` — recover could then proceed up to PENDING_META_BAK_WAIT_MS early and read a
  // not-yet-written backup. Surfaced loudly; the bounded wait stays the last-line guard.
  try { commitCommand('meta', 'put', [pendingMetaBakKey(id), '1']).catch(e => console.error('[category] pending-meta-backup MARKER write failed for', id, '— cross-window recover may race the backup roundtrip:', e)) } catch (e) { console.error('[category] pending-meta-backup marker unavailable (degraded host) for', id, e) }
}
function clearPendingMetaBak (id) {
  // A failed clear is tolerated (waitOutPendingMetaBak's bounded wait clears stale markers), but it
  // must not be invisible: every recover of this id would otherwise burn the full 3s wait silently.
  try { commitCommand('meta', 'delete', pendingMetaBakKey(id)).catch(e => console.warn('[category] pending-meta-backup marker clear failed for', id, '(bounded wait will clear it):', e)) } catch (e) { /* degraded host: no marker to clear */ }
}
/** Resolves once the durable marker is gone (backup roundtrip finished in whichever window) or the
 *  bounded wait expires — a leaked marker (crash mid-roundtrip) must not wedge recover forever, so the
 *  timeout also clears the stale marker. */
async function waitOutPendingMetaBak (id) {
  if (typeof window === 'undefined' || !window.todoAPI || !window.todoAPI.dbCall) return
  const deadline = Date.now() + PENDING_META_BAK_WAIT_MS
  while (Date.now() < deadline) {
    let marker = null
    try { marker = await window.todoAPI.dbCall('getMeta', pendingMetaBakKey(id)) } catch (e) { return }
    if (!marker) return
    await new Promise(r => setTimeout(r, 50))
  }
  clearPendingMetaBak(id)
}
/** Read a project category's four meta surfaces into one backup blob, write the backup, THEN clear the
 *  live keys (read→backup-write→delete sequence, never the reverse — a failed backup write keeps the
 *  live keys instead of destroying unbacked metadata). */
async function backupThenClearProjectMeta (id) {
  if (typeof window === 'undefined' || !window.todoAPI || !window.todoAPI.dbCall) return
  const blob = {}
  try { blob.flag = (await window.todoAPI.dbCall('getMeta', projectFlagKey(id))) === '1' } catch (e) { /* absent */ }
  try { blob.status = (await window.todoAPI.dbCall('getMeta', statusKey(id))) || '' } catch (e) { /* absent */ }
  try { blob.deadline = (await window.todoAPI.dbCall('getMeta', deadlineKey(id))) || '' } catch (e) { /* absent */ }
  try { blob.milestones = (await window.todoAPI.dbCall('getMeta', milestonesKey(id))) || '' } catch (e) { /* absent */ }
  // D15-B4: docs ride the same blob — absent raw ('' after the ||) stays falsy so an
  // old backup blob without the field restores cleanly.
  try { blob.docs = (await window.todoAPI.dbCall('getMeta', projectDocsKey(id))) || '' } catch (e) { /* absent */ }
  if (blob.flag || blob.status || blob.deadline || blob.milestones || blob.docs) {
    try {
      await commitCommand("meta", "put", [catMetaBakKey(id), JSON.stringify(blob)])
    } catch (e) {
      console.warn('[category] project-meta backup write failed — live keys kept for', id, e)
      // Marker cleared: the live keys stay authoritative, so a waiting recover must not wait on us
      clearPendingMetaBak(id)
      return
    }
  }
  try { await commitCommand("meta", "delete", projectFlagKey(id)) } catch (e) { /* absent is fine */ }
  try { await commitCommand("meta", "delete", statusKey(id)) } catch (e) { /* absent is fine */ }
  try { await commitCommand("meta", "delete", deadlineKey(id)) } catch (e) { /* absent is fine */ }
  try { await commitCommand("meta", "delete", milestonesKey(id)) } catch (e) { /* absent is fine */ }
  try { await commitCommand("meta", "delete", projectDocsKey(id)) } catch (e) { /* absent is fine */ }
  // Only now (backup key durably written, live keys cleared) may any window's recover proceed
  clearPendingMetaBak(id)
}
/** D14-B10 (2026-10-01): milestones written BETWEEN the delete and the recover (CLI `milestone add`)
 *  re-create the live key — the old unconditional backup put clobbered that newer list irreversibly.
 *  Merge instead: live entries win per id (they are newer by construction), backup-only entries are
 *  re-added, result re-sorted by date like saveMilestones does. */
function mergeMilestoneBlobs (liveRaw, backupRaw) {
  let liveList, bakList
  try { liveList = JSON.parse(liveRaw) } catch (e) { return backupRaw }
  try { bakList = JSON.parse(backupRaw) } catch (e) { return liveRaw }
  if (!Array.isArray(liveList) || !Array.isArray(bakList)) return liveList && liveList.length ? liveRaw : backupRaw
  if (!liveList.length) return backupRaw
  const ids = new Set(liveList.map(m => m && m.id))
  return JSON.stringify(
    liveList.concat(bakList.filter(m => m && m.id && !ids.has(m.id))).sort((a, b) => (Number(a.date) || 0) - (Number(b.date) || 0))
  )
}

/** U-4 recover path: restore the backed-up project meta to its live keys, then delete the backup.
 *  Resolves true when a backup existed and was restored. */
async function restoreProjectMetaBackup (id) {
  if (typeof window === 'undefined' || !window.todoAPI || !window.todoAPI.dbCall) return false
  let blob = null
  try { blob = JSON.parse((await window.todoAPI.dbCall('getMeta', catMetaBakKey(id))) || 'null') } catch (e) { blob = null }
  if (!blob || typeof blob !== 'object') return false
  try { if (blob.flag) await commitCommand("meta", "put", [projectFlagKey(id), '1']) } catch (e) { /* best-effort */ }
  try { if (blob.status) await commitCommand("meta", "put", [statusKey(id), blob.status]) } catch (e) { /* best-effort */ }
  try { if (blob.deadline) await commitCommand("meta", "put", [deadlineKey(id), blob.deadline]) } catch (e) { /* best-effort */ }
  if (blob.milestones) {
    let ms = blob.milestones
    try { ms = mergeMilestoneBlobs((await window.todoAPI.dbCall('getMeta', milestonesKey(id))) || '', blob.milestones) } catch (e) { /* backup verbatim */ }
    try { if (ms) await commitCommand("meta", "put", [milestonesKey(id), ms]) } catch (e) { /* best-effort */ }
  }
  // D15-B4: documents restore verbatim (a purged category has no newer live docs to merge with;
  // ProjectDocs.vue reloads from the live key on its next mount).
  if (blob.docs) {
    try { await commitCommand("meta", "put", [projectDocsKey(id), blob.docs]) } catch (e) { /* best-effort */ }
  }
  try { await commitCommand("meta", "delete", catMetaBakKey(id)) } catch (e) { /* best-effort */ }
  return !!blob.flag
}
export { projectFlagKey, deadlineKey, statusKey, milestonesKey, projectDocsKey, catMetaBakKey, pendingMetaBackups, markPendingMetaBak, clearPendingMetaBak, waitOutPendingMetaBak, backupThenClearProjectMeta, mergeMilestoneBlobs, restoreProjectMetaBackup }
