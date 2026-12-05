/** Attachment filename ownership rules (electron-free domain module, D3 2026-09-24).
 *  Extracted from handlers/shared.js so the CLI (cli/lib.js, which runs in pure Node) can
 *  depend on this module WITHOUT dragging in the electron-log require that shared.js carries.
 *  Dependency direction: handlers/shared.js and cli/lib.js → here; nothing electron-related
 *  may appear in this file. */
const fs = require('fs')
const path = require('path')

/** Ownership test for attachment filenames (P2 2026-09-17). saveAttachment names files
 * `${taskId}_${Date.now()}_${name}`, so a bare startsWith(taskId + '_') let a task whose id is a
 * prefix of another id ('a' vs 'a_b') delete the other task's files. The segment right after the
 * id must be the all-digit timestamp: 'a_b_1.png' fails for id 'a' ('b' is not digits) while
 * 'a_173…_x.png' matches. Exported for unit tests. */
function ownsAttachmentFile (f, id) {
  const s = String(id)
  if (!s || !f.startsWith(s + '_')) return false
  const seg = f.slice(s.length + 1).split('_', 1)[0]
  return /^\d+$/.test(seg)
}

/** D3 (2026-09-24, verbatim extraction from handlers/todo.js hardDelete pre-collection):
 *  list the attachment files in attachDir owned by a single task id, BEFORE the row is
 *  deleted (files-before-rows, P3 R4 2026-09-21). Caller keeps its warn-only try/catch. */
function collectOwnedAttachmentFiles (attachDir, id) {
  return fs.readdirSync(attachDir()).filter(f => ownsAttachmentFile(f, id))
}

/** W58 F2 (P2, moved verbatim from handlers/shared.js — same electron-free-seam rationale as D3
 *  above: the CLI's purge (cli/lib.js purgeRecycleBin) needed the W30 shared-reference guard but
 *  cannot require handlers/shared.js (electron-log at module top). handlers/shared.js now
 *  re-exports this implementation so every existing consumer keeps its import path; if the two
 *  ever drift, the drift can only over-keep files (safe direction), never unlink a referenced one.
 *
 *  Shared-reference guard for BATCH/cascade attachment deletes (W30 P2, F2 follow-up 2026-11-01):
 *  given the candidate on-disk filenames and the CURRENT full row set ({deleted:null} —
 *  tombstones count, a recycle-bin row is one restore click away), drop every file whose key is
 *  still referenced by a row whose taskId is NOT in `excludeIds` (the rows about to die —
 *  hardDelete/purge pass them). Pure: files in, surviving-candidate files out, no IO. A `rows`
 *  fetch failure at the caller is fail-open (callers pass rows=null → every candidate survives
 *  the filter). Reference scan is ONE pass over the rows (a Set of referenced keys), not
 *  findKeyRefs per file — batch scale. */
function filterSharedAttachmentFiles (files, { rows = null, excludeIds = [] } = {}) {
  const list = Array.isArray(files) ? files : [files]
  const excl = new Set((excludeIds || []).map(String))
  const surviving = (rows || []).filter(r => r && r.taskId != null && !excl.has(String(r.taskId)))
  if (!surviving.length) return list
  // Key extraction mirrors attachments.attachmentKeyOfUrl verbatim (local:// prefix, optional
  // path-form slash, decodeURIComponent fallback, basename). Inlined instead of required because
  // attachments.js drags electron in at module top — the same electron-free-seam rationale that
  // produced attachment-ownership.js; if the two ever drift, the drift can only over-keep files
  // (safe direction), never unlink a referenced one.
  const keyOfUrl = url => {
    if (typeof url !== 'string' || !url.startsWith('local://')) return null
    let k = url.slice(8)
    if (k.startsWith('/')) k = k.slice(1)
    try { k = decodeURIComponent(k) } catch { /* malformed encoding: raw key */ }
    return path.basename(k)
  }
  const refs = new Set()
  for (const row of surviving) {
    for (const field of ['image', 'files']) {
      let items
      try { items = JSON.parse(row[field] || '[]'); if (!Array.isArray(items)) continue } catch { continue }
      for (const item of items) {
        const k = keyOfUrl(item && item.url)
        if (k) refs.add(k)
      }
    }
  }
  if (!refs.size) return list
  return list.filter(f => !refs.has(path.basename(String(f))))
}

module.exports = { ownsAttachmentFile, collectOwnedAttachmentFiles, filterSharedAttachmentFiles }
