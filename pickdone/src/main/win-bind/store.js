/** T7 win-bind persistence store — the main process's OWN JSON file (contract decision: no new
 *  SQLite table). File: <userData>/task-window-bindings.json.
 *
 *  Workspace shape (owner decision 2026-12-06: "一个任务可以多窗口，并且需要绑定到具体网页…它的定位其实是一个工作区"):
 *    { version: 2, bindings: [{ id, taskId, ref }] }  — one row per bound window/page, several
 *    rows may share a taskId (cap 12 per task, 500 rows in all). `ref` is the WindowRef plus the
 *    page URL when the window is a browser page (ref.url, '' for a plain app window).
 *  Version 1 files ({ version: 1, bindings: [{ taskId, ref }] }, one row per task) load as they
 *  are — each row gets an id on the way in — and are written back as version 2 on the next change.
 *
 *  The renderer NEVER reads this file — the only data channel is the five win-bind:* IPC channels,
 *  which keeps the dbCall three-way whitelist
 *  (handlers/todo.js ALLOWED_RENDERER_OPS ↔ cli/check-ipc-op-coverage.cjs ↔ contracts.d.ts)
 *  untouched, mirroring the purgeRecycleBin dedicated-channel precedent (preload:38-39).
 *
 *  Durability/quarantine semantics (config-store's, simplified per contract):
 *   - writes go through durable-fs.writeFileDurable (tmp → fsync → rename; config-store.js:190
 *     and windows.js:26 precedent);
 *   - a corrupt (unparseable) file is renamed to .bad — quarantined, NEVER overwritten — and
 *     the in-memory table falls back to empty;
 *   - fsMod is the official failure-injection seam (durable-fs.js:17-19);
 *   - __setDirForTests relocates the file root (config-store.js:17 __setConfigDir seam) so
 *     plain-Node unit tests need no electron.
 *  A put/remove that fails to persist leaves the in-memory table untouched — cache never drifts
 *  from disk. Orphan bindings (task deleted on the renderer side) are intentionally NOT GC'd here;
 *  the renderer filters them at hydration (minimal surface, frozen contract). */
'use strict'
const fs = require('fs')
const path = require('path')
const { writeFileDurable } = require('../durable-fs')

const MAX_BINDINGS = 500
const MAX_PER_TASK = 12
const FILE_NAME = 'task-window-bindings.json'

function newId () {
  return 'wb_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
}

function isRef (ref) { return !!ref && typeof ref === 'object' }

module.exports = function createWinBindStore (deps = {}) {
  const log = deps.log || console
  const fsMod = deps.fsMod || fs
  let dirOverride = null // test-only relocation (__setDirForTests)
  let cache = null // null = not loaded yet; entry[] after first access

  function file () {
    if (deps.file) return deps.file
    let dir = dirOverride
    if (!dir) {
      try { dir = require('electron').app.getPath('userData') } catch { dir = null }
    }
    if (!dir) return null // no electron, no override: nothing to persist on
    return path.join(dir, FILE_NAME)
  }

  /** Load once; corrupt content → quarantine to .bad + empty table (never overwrite). */
  function load () {
    if (cache !== null) return cache
    cache = []
    const f = file()
    if (!f) return cache
    let text = null
    try { text = fsMod.readFileSync(f, 'utf8') } catch { return cache } // absent = empty
    try {
      const parsed = JSON.parse(text)
      if (parsed && Array.isArray(parsed.bindings)) {
        // A version-1 row has no id; it becomes one workspace entry with a minted id.
        cache = parsed.bindings
          .filter(b => b && typeof b.taskId === 'string' && isRef(b.ref))
          .map(b => ({ id: typeof b.id === 'string' && b.id ? b.id : newId(), taskId: b.taskId, ref: b.ref }))
      }
    } catch (err) {
      // Corrupt: quarantine so the next write can never clobber whatever the file held.
      // W73-F2 #5: rotate the quarantine name when a previous .bad copy exists — a plain rename to
      // f + '.bad' silently OVERWROTE it (POSIX/Windows rename semantics), destroying the prior
      // corrupt copy the header contract promises to preserve ("NEVER overwritten").
      let badPath = f + '.bad'
      try { if (fsMod.existsSync(badPath)) badPath = f + '.bad.' + Date.now() } catch { /* stat failed: fall back to the plain name */ }
      try {
        fsMod.renameSync(f, badPath)
        try { log.warn('[win-bind] bindings file corrupt, quarantined to', badPath, err && err.message) } catch { /* best-effort */ }
      } catch (qErr) {
        try { log.warn('[win-bind] bindings file corrupt AND quarantine rename failed (locked?)', qErr && qErr.message) } catch { /* best-effort */ }
      }
      cache = []
    }
    return cache
  }

  /** Disk is the truth: the cache only moves after the write landed. */
  function commit (next) {
    const f = file()
    if (!f) return false
    const payload = JSON.stringify({ version: 2, bindings: next })
    try {
      writeFileDurable(f, payload, fsMod)
      cache = next
      return true
    } catch (err) {
      try { log.warn('[win-bind] bindings persist failed:', err && err.message) } catch { /* best-effort */ }
      return false
    }
  }

  const copy = e => ({ id: e.id, taskId: e.taskId, ref: e.ref })

  return {
    list () { return load().slice().map(copy) },
    forTask (taskId) { return load().filter(b => b.taskId === taskId).map(copy) },
    /** One entry by id; without an entryId the task's first entry (single-binding callers). */
    get (taskId, entryId) {
      const mine = load().filter(b => b.taskId === taskId)
      if (typeof entryId === 'string' && entryId) {
        const hit = mine.find(b => b.id === entryId)
        return hit ? copy(hit) : null
      }
      return mine.length ? copy(mine[0]) : null
    },
    /** Add or update one entry of a task.
     *    { taskId, ref }                        → a new entry (an id is minted)
     *    { id, taskId, ref }                    → that entry is updated in place (an unknown id is a new entry)
     *  Dropping the same PLAIN window on a task twice does not make two entries: with
     *  dedupeWindow (the default) a new entry whose window (hwnd + pid) is already bound to the
     *  task replaces that one and keeps its id. A browser window carries one entry per page, so
     *  its caller passes dedupeWindow:false and merges true duplicates once the page addresses
     *  are known.
     *  Resolves { ok: true, entry } | { ok: false, reason: 'BAD_ARGS'|'TASK_FULL'|'STORE_FULL'|'STORE_ERROR' }. */
    put (binding) {
      if (!binding || typeof binding.taskId !== 'string' || !isRef(binding.ref)) return { ok: false, reason: 'BAD_ARGS' }
      const cur = load()
      const mine = cur.filter(b => b.taskId === binding.taskId)
      const withId = typeof binding.id === 'string' && binding.id ? binding.id : null
      const existing = withId ? mine.find(b => b.id === withId) : null
      let entry
      if (existing) {
        entry = { id: existing.id, taskId: binding.taskId, ref: binding.ref }
      } else {
        const dedupe = binding.dedupeWindow !== false
        const sameWindow = (withId || !dedupe) ? null : mine.find(b => b.ref && binding.ref.hwnd && b.ref.hwnd === binding.ref.hwnd && b.ref.pidHint === binding.ref.pidHint)
        if (sameWindow) {
          entry = { id: sameWindow.id, taskId: binding.taskId, ref: binding.ref }
        } else {
          if (mine.length >= MAX_PER_TASK) return { ok: false, reason: 'TASK_FULL' }
          if (cur.length >= MAX_BINDINGS) return { ok: false, reason: 'STORE_FULL' }
          entry = { id: withId || newId(), taskId: binding.taskId, ref: binding.ref }
        }
      }
      const next = cur.slice()
      const idx = next.findIndex(b => b.id === entry.id)
      if (idx === -1) next.push(entry) // new entry: the task's workspace grows at the end
      else next[idx] = entry // update / same-window replace: keeps its place
      if (!commit(next)) return { ok: false, reason: 'STORE_ERROR' }
      return { ok: true, entry: copy(entry) }
    },
    /** Remove one entry of a task (entryId) or the task's whole workspace; idempotent. */
    remove (taskId, entryId) {
      const cur = load()
      const one = typeof entryId === 'string' && entryId
      const keep = cur.filter(b => !(b.taskId === taskId && (!one || b.id === one)))
      if (keep.length === cur.length) return false // nothing matched: no write
      return commit(keep)
    },
    __setDirForTests (dir) { dirOverride = dir; cache = null }
  }
}
