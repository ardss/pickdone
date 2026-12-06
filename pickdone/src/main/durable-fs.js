/** Durable atomic file write (main-ipc-2 fsync fix, 2026-09-22).
 *  Plain Node, no electron — requireable from node --test.
 *
 *  Problem: every critical atomic write (the encryption db.key around the encrypted-DB rename,
 *  disaster-recovery JSON, config.json) used writeFileSync + renameSync. Neither call fsyncs, so
 *  after a power cut the OS cache may hold the data while the RENAME (a metadata operation that
 *  can hit disk earlier) is already persistent — e.g. an encrypted todos.db on disk with db.key
 *  still only in memory = the library is unrecoverable. The order guarantee the comments promise
 *  ("write db.key to disk before the pragma / before the rename") was never actually enforced at
 *  the persistence layer.
 *
 *  writeFileDurable: write tmp → fsync(file fd) → rename → best-effort fsync(parent dir).
 *  Directory fsync is POSIX-only; on Windows the dir open fails and is ignored (renameSync on
 *  NTFS is metadata-journaled, the file-data fsync above is the load-bearing part). On any
 *  failure the tmp residue is removed and the error rethrown.
 *
 *  fsMod is injectable so unit tests can keep driving failure injection through the same entry
 *  point (existing backup/config-store suites). A minimal fs-like fake without openSync falls
 *  back to the path-based writeFileSync (no fsync — only ever used by those fakes). */
const fs = require('fs')
const path = require('path')

/** C3 (P2 2026-09-24): the tmp name used to be a shared constant `file + '.dtmp'` — the App main
 *  process and a concurrent CLI process writing the SAME target file raced on one tmp path
 *  (open 'w' truncates the other writer's in-flight tmp; rename then publishes a hybrid or a
 *  foreign file). Now each write gets `<file>.<pid>.<ms>.dtmp` — unique per process per call.
 *  The name still ENDS with '.dtmp' so autoBackup.selectStaleTmp's /\.dtmp$/ residue sweep keeps
 *  matching crash residue. CONTRACT UPDATE (M2, 2026-10-09): writeFileDurable RETURNS the actual
 *  tmp path it used (and attaches it to a thrown error as err.dtmpPath) — callers must use THAT
 *  value for failure-cleanup checks. An earlier comment told handlers/backup.js to pre-compute
 *  the path with dtmpPath(): a separate call mints a different seq, i.e. a DIFFERENT path — the
 *  handler's cleanup check could never have matched. Exported dtmpPath stays for legacy
 *  callers/tests only; do NOT use it to predict writeFileDurable's internal path. */
function dtmpPath (file) {
  // seq disambiguates two calls within the same millisecond (writeFileDurable is synchronous, so
  // in-process calls never overlap, but the name stays collision-free regardless).
  return file + '.' + process.pid + '.' + Date.now() + '.' + (++dtmpSeq) + '.dtmp'
}
let dtmpSeq = 0

/** Returns the actual tmp path on success. On failure: removes the tmp residue (best-effort),
 *  attaches the tmp path to the error as err.dtmpPath, and rethrows — so a caller that wants a
 *  second-chance cleanup targets the REAL path, not a re-minted guess. */
function writeFileDurable (file, data, fsMod = fs) {
  const tmp = dtmpPath(file)
  let fd = null
  try {
    if (typeof fsMod.openSync === 'function') {
      fd = fsMod.openSync(tmp, 'w')
      fsMod.writeFileSync(fd, data)
      // W72-F2 (2026-11-21): 'w' open creates 0666&~umask on POSIX — the encryption db.key (and
      // every other durable write here) was group/other-readable on machines with a lax umask,
      // on a product that ships Linux builds. Tighten to owner-only BEFORE fsync so the mode is
      // durable with the data. 0600 is safe for ALL callers through this path (config.json,
      // disaster-recovery JSON, backup whitelists are same-user files); Windows ignores POSIX
      // modes (fchmod is a near no-op on win32) — best-effort try so a platform quirk can never
      // fail the durability contract itself.
      try { if (typeof fsMod.fchmodSync === 'function') fsMod.fchmodSync(fd, 0o600) } catch { /* best-effort tighten */ }
      // The load-bearing durability step: data hits the disk BEFORE the rename below.
      fsMod.fsyncSync(fd)
      fsMod.closeSync(fd)
      fd = null
    } else {
      // Test-fake fallback: path-based write without fsync (fakes exist to inject failures).
      fsMod.writeFileSync(tmp, data)
    }
    fsMod.renameSync(tmp, file)
  } catch (err) {
    try { (fsMod.rmSync || fs.rmSync)(tmp, { force: true }) } catch { /* best-effort */ }
    try { if (err && typeof err === 'object') err.dtmpPath = tmp } catch { /* best-effort */ }
    throw err
  } finally {
    if (fd !== null) { try { fsMod.closeSync(fd) } catch { /* already closed */ } }
  }
  // Best-effort durability of the rename itself (POSIX). Windows cannot openSync a directory —
  // ignore that failure; the tmp-file fsync already ordered the data before the rename.
  try {
    const dirFd = fs.openSync(path.dirname(file), 'r')
    try { fs.fsyncSync(dirFd) } finally { fs.closeSync(dirFd) }
  } catch { /* platform without directory fsync */ }
  return tmp // M2 (2026-10-09): the ACTUAL tmp path, for caller-side failure-cleanup contracts
}

module.exports = { writeFileDurable, dtmpPath }
