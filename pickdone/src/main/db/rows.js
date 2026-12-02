/* Row/serialization helpers extracted from db.js (2026-09-15 size-ratchet split):
 * reminders pack/parse, todo/category row<->object mappers, content normalization.
 * Pure functions only — no db handle, no module state. */

// Normalize whitespace in titles (common practice: collapse line breaks/tabs into spaces)
function normalizeContent (s) {
  if (typeof s !== 'string') return s
  // Control chars + RTL/LTR/RLO override sanitization (guards against spoofing via notifications/export/system clipboard and line-break breakage),
  // including the newer LRI/RLI/FSI/PDI (2066-2069) plus LRM/RLM/BOM — the older 202A-202E set no longer covers the spoofing surface.
  // Then collapse multiple whitespace + truncate to 5000 chars (consistent with the editor/DB column constraints).
  // eslint-disable-next-line no-control-regex -- control characters are exactly the target of this sanitization
  return require('../sanitize').sanitizeText(s)
}

// Named accessor for callers needing the truncating form (todoToRow description, H2 2026-09-16)
function sanitizeText (s, maxLen) { return require('../sanitize').sanitizeText(s, maxLen) }

// electron-log exists only inside the packaged app; the standalone CLI bundle has none. Same
// try/fallback shape as the other db-* modules.
let log
try { log = require('electron-log') } catch { log = { warn () {} } }

// W89 F3 (P3): the corrupt-reminders warn below used to fire on EVERY row materialization —
// every queryTodos scan of a row with an unreadable reminders column logged the full warn
// again, indefinitely. Module-level dedupe (the header's "no module state" note is amended by
// this fix: log-noise bounding is presentation, not db state): keep the FIRST full warn per row
// id, then stay silent and count repeats, logging a one-line count only every 100th repeat.
const corruptReminderWarned = new Map() // taskId -> {repeats}
const CORRUPT_WARN_REPEAT_STRIDE = 100
function warnCorruptReminders (id, raw) {
  const seen = corruptReminderWarned.get(id)
  if (!seen) {
    corruptReminderWarned.set(id, { repeats: 0 })
    log.warn('[db] unreadable reminders column (kept verbatim until the user edits reminders):', id, String(raw).slice(0, 80))
    return
  }
  seen.repeats++
  if (seen.repeats % CORRUPT_WARN_REPEAT_STRIDE === 0) {
    log.warn(`[db] unreadable reminders column repeats: id=${id} +${seen.repeats} since last summary`)
  }
}
/** Test surface: reset the dedupe state between isolated unit-test cases. */
function resetCorruptReminderWarnsForTest () { corruptReminderWarned.clear() }

/** Extra reminder offsets (minutes, negative = earlier) JSON parsing; fault tolerance: invalid/out-of-range values are dropped outright.
 *  The reminders column has two shapes: old = [offset...] numeric array; new = {o:[offsets], x:[absolute ts...]} (multiple reminders) */
function parseOffsets (s) {
  const v = parseReminders(s)
  return v.o
}

/** Parse the reminders column. A value we cannot understand is NOT "no reminders": the old
 *  `catch { return empty }` turned a corrupt column (or a shape written by a newer version) into
 *  "this task has none", and the next ordinary edit re-packed that empty set as NULL — one
 *  unreadable read became a real deletion, and sync then pushed it to every peer. The corrupt
 *  flag lets the caller keep the raw column (rowToTodo → remindersRaw → todoToRow). */
function parseReminders (s) {
  const empty = { o: [], x: [] }
  if (!s) return empty
  try {
    const a = JSON.parse(s)
    if (Array.isArray(a)) return { o: normOffsets(a), x: [] }
    // An object is the multi-reminder shape ONLY if it carries one of its two keys. Anything else
    // is a shape this build does not understand (a newer version's column) — reading it as
    // "no reminders" is what let an unrelated edit write the empties back as NULL.
    if (a && typeof a === 'object') {
      if (!('o' in a) && !('x' in a)) return { ...empty, corrupt: true }
      return { o: normOffsets(a.o), x: normAbs(a.x) }
    }
    return { ...empty, corrupt: true } // a bare number/string: neither known shape
  } catch { return { ...empty, corrupt: true } }
}

function normOffsets (a) {
  if (!Array.isArray(a)) return []
  return [...new Set(a.filter(v => Number.isFinite(v) && v !== 0 && v >= -43200 && v <= 43200).map(Number))].sort((x, y) => x - y)
}

function normAbs (a) {
  if (!Array.isArray(a)) return []
  return [...new Set(a.filter(v => Number.isFinite(v) && v > 0).map(Number))].sort((x, y) => x - y)
}

/** Pack the reminders column: offsets only → keep the old array shape (readable by older versions); extra absolute reminders present → object shape.
 *  W77-F2 #4: route through the read-side normOffsets/normAbs caliber (clamp ±43200, drop 0/non-finite,
 *  dedupe, sort) so write-A/read-B is an identity — re-packing a parseReminders result must never
 *  mutate the column (out-of-range or duplicated entries used to slip in via the write path only). */
function packReminders (offsets, extra) {
  const o = normOffsets(offsets)
  const x = normAbs(extra)
  if (!o.length && !x.length) return null
  if (!x.length) return JSON.stringify(o)
  return JSON.stringify({ o, x })
}

/** Row -> app object */
function rowToTodo (r) {
  if (!r) return null
  // Parse r.reminders once per row (perf-rowtotodo-double-reminders-parse): parseOffsets
  // itself called parseReminders, so non-null reminder rows paid two JSON.parse calls.
  const rm = parseReminders(r.reminders)
  // [P2 edge 2026-10-08] normAbs dedupes only WITHIN the extras — an extra entry equal to the
  // main reminderTime survived here, and scheduler.js reminderInstances schedules main + extras
  // independently (separate job keys), so both fired. Data-layer fix: drop extras equal to the
  // main reminderTime at read time (packReminders is shape-agnostic and stays so).
  const reminderTime = r.remindAt || 0
  const reminderExtra = reminderTime ? rm.x.filter(ts => ts !== reminderTime) : rm.x
  // Corrupt column: keep the verbatim value so the write path can put it back instead of NULLing it.
  if (rm.corrupt) warnCorruptReminders(r.id, r.reminders)
  return {
    taskId: r.id,
    userId: r.userId,
    taskContent: r.content,
    taskDescribe: r.description,
    complete: !!r.complete,
    completedAt: r.completedAt || 0,
    deletedAt: r.deletedAt || 0,
    delete: !!r.deleted,
    createTime: r.createdAt,
    updateTime: r.updatedAt,
    syncTime: r.syncTime,
    todoTime: r.scheduledAt,
    dayStart: r.scheduledDay,
    reminderTime,
    reminderOffsets: rm.o,
    reminderExtra,
    taskSort: r.sort,
    estimate: r.focusMinutes,
    difficulty: r.difficulty,
    repeatId: r.recurGroupId,
    subtasks: r.subtasks,
    predecessors: r.predecessors,
    image: r.imageUrls,
    files: r.fileAttach,
    categoryId: r.categoryId,
    priority: r.priority || 0,
    deadlineTs: r.deadlineTs || 0,
    important: r.important || 0,
    urgent: r.urgent || 0,
    status: r.status,
    version: r.version,
    tz: r.tz || null,
    // Provenance passthrough (protocol v3): who wrote this version. NULL = pre-v7 legacy row.
    syncAuthor: r.syncAuthor || null,
    // Handoff targeting passthrough (migration v13, G2 zone-2): the addressed-device fields,
    // read back verbatim so the bridge DTO egress (desktop-repo canonical mapping) can carry
    // them. NULL/0 on ordinary tasks = not a handoff — never fabricated.
    handoffTo: r.handoffTo || null,
    handoffFrom: r.handoffFrom || null,
    handoffNote: r.handoffNote || null,
    handoffAckedAt: r.handoffAckedAt || 0,
    // Present ONLY on a corrupt column: todoToRow writes this back instead of NULL when the
    // reminder arrays are still empty (i.e. nobody has touched reminders since the failed read).
    ...(rm.corrupt ? { remindersRaw: String(r.reminders) } : {})
  }
}

/** Category row -> app object */
function rowToCategory (r) {
  if (!r) return null
  return {
    categoryId: r.id,
    userId: r.userId,
    categoryName: r.name,
    categoryColor: r.color,
    createTime: r.createdAt,
    listSort: r.sort,
    folderIs: !!r.isFolder,
    folderId: r.parentId || 0,
    delete: !!r.deleted,
    // D19-DOM2 (#8): deletedAt was write-only (categoryToRow persists the tombstone stamp, this
    // mapper dropped it on read) — the recover/GC aging of a tombstone degraded cross-machine
    // because the read-back row had no stamp. Mirror categoryToRow (0 when absent).
    deletedAt: r.deletedAt || 0
  }
}

const dayjs = require('dayjs')

// Device IANA timezone (docs/sync §5): stamped onto every todo row at write time so a receiving
// device can reinterpret the creator-local scheduledDay. NULL means pre-tz "local history".
// Cached: resolvedOptions() is stable for the process lifetime.
let cachedTz = null
function deviceTz () {
  if (cachedTz == null) {
    try { cachedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch { cachedTz = '' }
  }
  return cachedTz || null
}

// Row provenance (2026-09-29 root fix, protocol v3): syncAuthor = the device whose WRITE
// produced the row's current updatedAt. The merge layer needs it to tell "stale echo of the
// same writer's line" (never a conflict) apart from "independent divergent edit" (real
// conflict) — without it the apply loop accumulated one guard per new timing class. The
// stamp is injected (setSyncAuthor) once the identity exists; local writes before that, and
// every row written before this column existed, carry NULL = "unknown" — the merge treats
// unknown as always-divergent (conservative: it can mint a junk copy, it can never lose one).
let currentSyncAuthor = null
/** Stored sync.deviceId unwrap: the settings_rows door (db-sync-schema putRow) JSON-ENCODES
 *  every value, so the persisted form is '"<uuid>"'. Readers that feed the raw stored string
 *  into the author stamp would split the syncAuthor namespace (quoted vs bare forms — the
 *  exact bug W78 fixed on the db.js boot read). Unwrap the JSON string form; tolerate legacy
 *  raw (never-JSON-encoded) values defensively. Returns the bare id or null. */
function coerceDeviceId (v) {
  let raw = v == null ? '' : String(v).trim()
  if (!raw) return null
  try { const p = JSON.parse(raw); if (typeof p === 'string' && p.trim()) raw = p.trim() } catch { /* raw was not JSON-encoded: legacy bare value */ }
  return raw || null
}
// Defensive chokepoint: even a caller that forgot to unwrap (boot read, mid-session restore)
// can no longer stamp a quoted '"<uuid>"' author — the namespace stays single-form.
function setSyncAuthor (deviceId) { currentSyncAuthor = coerceDeviceId(deviceId) }
function selfSyncAuthor () { return currentSyncAuthor || null }

function todoToRow (t) {
  // Shape tolerance (G2 contract fix, 2026-11-10): the canonical STORAGE shape {id, content,
  // updatedAt, deleted, ...} is accepted alongside the renderer VIEW-MODEL shape {taskId,
  // taskContent, updateTime, delete, ...}. The cross-platform bridge put path (desktop-repo →
  // upsert) now feeds canonical rows straight through; callers keep their existing shapes.
  if (t && t.taskId == null && t.id != null) {
    const canonicalDay = Number.isFinite(+t.scheduledDay) && +t.scheduledDay > 0 ? +t.scheduledDay : 0
    t = {
      taskId: t.id,
      taskContent: t.content,
      taskDescribe: t.description,
      complete: t.complete,
      completedAt: t.completedAt,
      // Mobile/Web day-level tasks carry scheduledDay (>0) with scheduledAt = 0.
      // Anchor todoTime to scheduledDay when scheduledAt is unset so todoToRow preserves
      // scheduledDay instead of dropping day-scheduled tasks into Desktop's undated TodoBox.
      todoTime: t.scheduledAt || canonicalDay || 0,
      dayStart: canonicalDay,
      reminderTime: t.remindAt,
      deadlineTs: t.deadlineTs,
      createTime: t.createdAt,
      updateTime: t.updatedAt,
      delete: t.deleted,
      deletedAt: t.deletedAt,
      categoryId: t.categoryId,
      version: t.version,
      syncAuthor: t.syncAuthor,
      userId: t.userId,
      // W80-F3: handoff targeting (migration v13, G2 zone-2 contract) — rowToTodo reads these
      // four columns back, so the canonical aliasing branch must carry them through too or
      // disaster-restore / bridge-ingress whole-row writes silently nulled them.
      handoffTo: t.handoffTo,
      handoffFrom: t.handoffFrom,
      handoffNote: t.handoffNote,
      handoffAckedAt: t.handoffAckedAt,
      // Full rich-column passthrough (bridge-ingress data-loss fix, 2026-11-24): the upsert
      // column set is derived from todoToRow's keys (db.js buildUpsertSql), so a canonical
      // whole-row put that omitted any of these view-model keys made the row land with the
      // DEFAULT for every rich column — a mobile peer pushing a task with subtasks / multi
      // reminders / priority / sort / recurrence / images / attachments wiped them on the
      // desktop and the wipe fanned out via the oplog. Canonical names below (db column
      // names, exactly what dto.mjs taskFromDto restores) alias onto the view-model keys the
      // mapper body reads. The packed reminders string rides the remindersRaw corridor so it
      // is preserved verbatim (no re-pack round trip); an old-style numeric array maps to
      // the offsets input instead.
      subtasks: t.subtasks,
      predecessors: t.predecessors,
      priority: t.priority,
      taskSort: t.sort,
      estimate: t.focusMinutes,
      difficulty: t.difficulty,
      repeatId: t.recurGroupId,
      image: t.imageUrls,
      files: t.fileAttach,
      important: t.important,
      urgent: t.urgent,
      status: t.status,
      tz: t.tz,
      syncTime: t.syncTime,
      ...(typeof t.reminders === 'string'
        ? { remindersRaw: t.reminders }
        : (Array.isArray(t.reminders) ? { reminderOffsets: t.reminders } : {}))
    }
  }
  const todoTime = t.todoTime || 0
  return {
    id: t.taskId,
    userId: t.userId != null ? t.userId : null,
    content: t.taskContent != null ? normalizeContent(String(t.taskContent)) : '',
    // H2 2026-09-16: description was stored raw while the title went through normalizeContent —
    // control chars/RTL overrides reached the CLI list/audit output unfiltered. Sanitize + truncate
    // at the same 5000 cap as the title (sanitizeText default).
    description: t.taskDescribe != null ? sanitizeText(String(t.taskDescribe), 5000) : null,
    complete: t.complete ? 1 : 0,
    completedAt: t.completedAt || 0,
    deletedAt: t.deletedAt || 0,
    deleted: t.delete ? 1 : 0,
    createdAt: t.createTime || 0,
    // Sync-1 tombstone stamp fallback: a tombstone landing through the sync bulk path carries
    // ONLY deletedAt (sync-apply.js pushes {taskId, delete:1, deletedAt, syncAuthor} — the
    // winner's payload was already dropped by the merge). updatedAt used to fall through to 0,
    // making the landed tombstone epoch-oldest: any peer live row (or the row's own next echo)
    // then beat it on the next LWW round and the deletion resurrected. A deleted row's honest
    // LWW age is its deletedAt; live rows keep the plain updateTime semantics.
    updatedAt: t.updateTime || (t.delete ? (t.deletedAt || 0) : 0),
    syncTime: t.syncTime || 0,
    scheduledAt: todoTime,
    // Echo-stability fix (2026-09-26 first-pair incident): honor a caller-carried dayStart.
    // This column used to be UNCONDITIONALLY re-derived from todoTime in the WRITING device's
    // local timezone, so a peer that applied this row recomputed a different day whenever the
    // two devices' timezones differ; its re-captured echo then content-differed from the
    // origin forever, and (winning the seq tiebreak, where the local side always reads 0)
    // binned the origin's own task to the recycle bin on first pair. Renderer/CLI writers keep
    // dayStart consistent with todoTime (the renderer store re-derives it on every todoTime
    // patch), and callers that omit it still get the derived value — this only removes the
    // cross-timezone roundtrip drift on the sync write path.
    scheduledDay: todoTime
      ? (Number.isFinite(+t.dayStart) && +t.dayStart > 0 ? +t.dayStart : +dayjs(todoTime).startOf('day'))
      : 0,
    remindAt: t.reminderTime || 0,
    // A row whose reminders column could not be read carries its raw value; re-packing the empty
    // arrays it was shown as would overwrite the column with NULL. Keep the original until the
    // caller actually supplies reminders (then the new value is what the user meant).
    reminders: (t.remindersRaw != null && !(t.reminderOffsets && t.reminderOffsets.length) && !(t.reminderExtra && t.reminderExtra.length))
      ? String(t.remindersRaw)
      : packReminders(t.reminderOffsets, t.reminderExtra),
    sort: t.taskSort != null ? t.taskSort : 0,
    focusMinutes: t.estimate || 0,
    difficulty: t.difficulty != null ? t.difficulty : null,
    recurGroupId: t.repeatId != null ? t.repeatId : null,
    subtasks: t.subtasks != null ? t.subtasks : null,
    predecessors: t.predecessors != null ? t.predecessors : null,
    imageUrls: t.image != null ? t.image : null,
    fileAttach: t.files != null ? t.files : null,
    categoryId: t.categoryId != null ? t.categoryId : 0,
    priority: t.priority != null ? t.priority : 0,
    deadlineTs: t.deadlineTs != null ? t.deadlineTs : 0,
    important: t.important != null ? t.important : 0,
    urgent: t.urgent != null ? t.urgent : 0,
    status: t.status || 'add',
    version: t.version || 0,
    // Caller-supplied tz wins (sync echo / LWW winner keeps its origin tz); otherwise stamp the
    // current device timezone (P2 2026-09-16, docs/sync §5)
    tz: t.tz != null && t.tz !== '' ? String(t.tz) : deviceTz(),
    // Provenance: caller-supplied syncAuthor wins (sync apply / LWW winner keeps the ORIGINAL
    // author across hops — this field must survive the round trip); otherwise this device wrote
    // the version right now. NULL = written before the identity existed or before v7.
    syncAuthor: t.syncAuthor != null && t.syncAuthor !== '' ? String(t.syncAuthor) : selfSyncAuthor(),
    // W80-F3: handoff targeting passthrough (migration v13, G2 zone-2) — rowToTodo reads these
    // columns back, and the upsert column set is derived from todoToRow's keys (db.js buildUpsertSql),
    // so omitting them here silently NULLed handoff data on every whole-row write (restore
    // re-import, LAN-sync landing, cross-platform bridge ingress). Same normalization as
    // rowToTodo: NULL strings, 0 ack stamp; absent = not a handoff, never fabricated.
    handoffTo: t.handoffTo != null && t.handoffTo !== '' ? String(t.handoffTo) : null,
    handoffFrom: t.handoffFrom != null && t.handoffFrom !== '' ? String(t.handoffFrom) : null,
    handoffNote: t.handoffNote != null && t.handoffNote !== '' ? String(t.handoffNote) : null,
    handoffAckedAt: t.handoffAckedAt || 0
  }
}

/* ---------- B8 (2026-10-02): --keyword matcher (queryTodos post-filter) ----------
 * Aligns the CLI/db search surface with the renderer's utils/search.js matchTodo contract
 * (NFKC folding, whitespace-split multi-term AND, subtask scope). Pinyin/fuzzy matching stays
 * renderer-only: it depends on the pinyin-pro UMD bundle and is a UI affordance, not a data
 * contract — a fullwidth/ASCII + subtask-faithful includes() is the honest DB-side floor.
 * Pure functions (no db handle) so tests can pin the contract directly. */

/** Split a keyword into NFKC-folded lowercase terms (empty/whitespace keyword -> null = no filter) */
function matchTodoKeywordTerms (keyword) {
  if (keyword == null) return null
  const terms = String(keyword).normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean)
  return terms.length ? terms : null
}

/** True when every term appears in content, description or any subtask text (NFKC-folded contains) */
function matchTodoKeyword (todo, terms) {
  if (!terms) return true
  const fields = [todo && todo.taskContent, todo && todo.taskDescribe]
  try {
    const subs = typeof (todo && todo.subtasks) === 'string' ? JSON.parse(todo.subtasks) : todo && todo.subtasks
    if (Array.isArray(subs)) {
      for (const s of subs) {
        const text = s && (s.text != null ? s.text : s.content)
        if (text) fields.push(text)
      }
    }
  } catch { /* malformed subtask JSON: fall back to the plain fields */ }
  return terms.every(term => fields.some(f => typeof f === 'string' && f.normalize('NFKC').toLowerCase().includes(term)))
}

/** D19-DOM1 (2026-10-02): limit window for a keyword query. The SQL LIMIT used to run BEFORE the
 *  JS keyword post-filter, so matches beyond the cap were silently invisible (list --keyword
 *  over a table bigger than the limit could miss every match). When a keyword IS present, the
 *  SQL window is raised to the scan ceiling (5000 — sane bound for the local DB scale), the
 *  filter runs over that window, and the output is capped at the caller's limit afterwards.
 *  Returns { sqlLimit, outLimit } (null = no LIMIT). Validates limit like queryTodos did
 *  (fail closed). Non-keyword paths are byte-identical to before. Pure: no db handle, so the
 *  ordering contract is directly unit-testable. */
const KEYWORD_SCAN_CEILING = 5000
function keywordLimitWindow (keywordTerms, limit) {
  if (limit === null || limit === undefined) return { sqlLimit: null, outLimit: null }
  const n = Number(limit)
  if (!Number.isFinite(n) || n < 0) throw new Error('queryTodos: invalid limit')
  if (!keywordTerms) return { sqlLimit: n, outLimit: null } // non-keyword path: unchanged
  return { sqlLimit: Math.max(n, KEYWORD_SCAN_CEILING), outLimit: n }
}

// Single superset export (W78: the earlier duplicate module.exports above the keyword section
// was silently dead — merge both lists so every name is exported exactly once).
module.exports = { normalizeContent, parseOffsets, parseReminders, packReminders, rowToTodo, rowToCategory, todoToRow, setSyncAuthor, selfSyncAuthor, coerceDeviceId, matchTodoKeywordTerms, matchTodoKeyword, keywordLimitWindow, KEYWORD_SCAN_CEILING, resetCorruptReminderWarnsForTest }
