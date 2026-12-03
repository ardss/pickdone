/* eslint-env node */
/**
 * Cross-platform unified DTO v0 (Lane A, 2026-11-07).
 *
 * This is a MAPPING layer over the authoritative desktop model (todos / categories /
 * work_episodes / source_refs / task_source_links at db-schema.js, HEAD ad76628a) —
 * NOT a second data model. Every DTO field maps 1:1 to an existing persisted column
 * with an explicit alias; unknown fields on inbound payloads are preserved verbatim
 * so a round trip never loses client-private extensions.
 *
 * Aliases (CROSSPLATFORM-CONTRACT-20261107.md):
 *   todos.id            <-> task.taskId        (UI alias only; storage key stays id)
 *   todos.content       <-> task.title         (never persist a second 'title')
 *   work_episodes.id    <-> episode.episodeId
 *   work_episodes.note  <-> episode.summary
 * Timestamps are ms since epoch. Tombstone metadata (deleted/deletedAt/updatedAt) is
 * mandatory in every mapping — never silently dropped.
 */

export const DTO_VERSION = 1

export const TASK_DTO_FIELDS = [
  'id', 'content', 'description', 'categoryId', 'complete',
  'scheduledAt', 'scheduledDay', 'remindAt', 'deadlineTs',
  'createdAt', 'updatedAt', 'deleted', 'deletedAt', 'syncAuthor', 'version',
  // Handoff targeting (v13, G2 zone-2): the desktop's addressed-device fields ride the
  // pull verbatim; rows without them (pre-v13, ordinary tasks) simply omit the keys —
  // pickKnown only copies fields present on the row, so old payloads stay byte-compatible.
  'handoffTo', 'handoffFrom', 'handoffNote', 'handoffAckedAt',
  // Rich task payload (2026-11-24): the remaining persisted todos columns, so a mobile push
  // can carry the full row and a pull can hydrate it — without these, every bridge put landed
  // on the desktop with defaults for subtasks/reminders/priority/sort/recurrence/images/
  // attachments (the alias branch in db-rows todoToRow mapped only the scalar columns).
  // pickKnown still copies only fields present on the row, so legacy payloads stay
  // byte-compatible; names are the db column names 1:1 (no second alias table).
  'syncTime', 'status', 'tz', 'priority', 'sort', 'focusMinutes', 'difficulty',
  'important', 'urgent', 'recurGroupId', 'subtasks', 'predecessors',
  'imageUrls', 'reminders', 'completedAt',
  // Workload & V2 project fields (optional — omitted when absent for wire compatibility)
  'estimate', 'projectId'
  // NOTE: 'fileAttach' is deliberately NOT here — it holds device-local filesystem paths
  // and must never cross the wire (pinned by dto-mapping's "no device-private filesystem
  // path" contract). Raw-row callers (LAN sync upsert) still carry it outside the DTO.
]

/**
 * Canonical scheduledDay unit conversion shared by Android, Web, and Desktop clients.
 * Desktop SQLite stores `dayStart` as local-midnight epoch ms; mobile/web UIs often
 * represent calendar dates as YYYYMMDD integers (e.g. 20261203). Keeping the exact
 * round-trip in one shared helper eliminates the mobile/web unit-mismatch class of bugs.
 */
export function scheduledDayToEpochMs (val) {
  if (val == null || val === 0 || val === '') return 0
  const n = Number(val)
  if (!Number.isFinite(n) || n <= 0) return 0
  // Already epoch ms (>= 1e11)
  if (n >= 100000000000) return Math.trunc(n)
  // YYYYMMDD integer (19700101..99991231)
  const y = Math.floor(n / 10000)
  const m = Math.floor((n % 10000) / 100)
  const d = n % 100
  if (y < 1970 || m < 1 || m > 12 || d < 1 || d > 31) return 0
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime()
}

export function epochMsToScheduledDay (val) {
  if (val == null || val === 0 || val === '') return 0
  const n = Number(val)
  if (!Number.isFinite(n) || n <= 0) return 0
  // Already YYYYMMDD integer
  if (n >= 19700101 && n <= 99991231) return Math.trunc(n)
  const dt = new Date(n)
  if (Number.isNaN(dt.getTime())) return 0
  return dt.getFullYear() * 10000 + (dt.getMonth() + 1) * 100 + dt.getDate()
}

export const CATEGORY_DTO_FIELDS = [
  'id', 'name', 'color', 'isFolder', 'parentId', 'deleted', 'deletedAt', 'updatedAt'
]

export const EPISODE_DTO_FIELDS = [
  'id', 'taskId', 'startedAt', 'endedAt', 'note',
  // Actor provenance (v13, G2 zone-3): 'agent' on either key marks an agent-worked episode;
  // NULL/absent = legacy human episode. Never fabricated on the egress side.
  'actorType', 'role',
  'deleted', 'deletedAt', 'updatedAt'
]

export const SOURCE_REF_DTO_FIELDS = [
  'id', 'providerId', 'externalId', 'title', 'deleted', 'deletedAt', 'updatedAt'
]

export const SOURCE_LINK_DTO_FIELDS = [
  'id', 'taskId', 'sourceRefId', 'deleted', 'deletedAt', 'updatedAt'
]

export const HABIT_DTO_FIELDS = [
  'id', 'name', 'color', 'createdAt', 'frequency',
  'records', 'recordsAt', 'uncheckedAt',
  'deleted', 'deletedAt', 'updatedAt'
]

function plainRecordMap (v) {
  return (v && typeof v === 'object' && !Array.isArray(v)) ? { ...v } : {}
}

/** Keep only the known persisted columns present on `row`. */
function pickKnown (row, fields) {
  const out = {}
  for (const f of fields) {
    if (Object.prototype.hasOwnProperty.call(row, f)) out[f] = row[f]
  }
  return out
}

/** Copy unknown keys from `dto` verbatim onto `out` (private extensions survive round trips). */
function carryUnknown (dto, out, fields) {
  for (const k of Object.keys(dto)) {
    if (!fields.includes(k) && !Object.prototype.hasOwnProperty.call(out, k)) out[k] = dto[k]
  }
}

/** Row -> outbound DTO. Tombstones always present; drop device-private fields. */
export function taskToDto (row) {
  if (!row || typeof row !== 'object') throw new TypeError('taskToDto: row object required')
  const dto = pickKnown(row, TASK_DTO_FIELDS)
  dto.taskId = dto.id
  dto.title = dto.content != null ? row.content : undefined
  delete dto.id
  delete dto.content
  dto.deleted = row.deleted ? 1 : 0
  dto.updatedAt = row.updatedAt || 0
  dto.dtoVersion = DTO_VERSION
  return dto
}

/** Inbound DTO -> canonical row shape (id/content keys restored). Unknown fields preserved. */
export function taskFromDto (dto) {
  if (!dto || typeof dto !== 'object') throw new TypeError('taskFromDto: dto object required')
  const id = dto.taskId != null ? dto.taskId : dto.id
  if (id == null || id === '') throw new TypeError('taskFromDto: taskId/id required')
  const row = pickKnown(dto, TASK_DTO_FIELDS)
  delete row.id
  row.id = String(id)
  if (Object.prototype.hasOwnProperty.call(dto, 'title')) row.content = dto.title
  else if (Object.prototype.hasOwnProperty.call(dto, 'content')) row.content = dto.content
  if (!Object.prototype.hasOwnProperty.call(row, 'deleted')) row.deleted = 0
  if (!Object.prototype.hasOwnProperty.call(row, 'deletedAt')) row.deletedAt = 0
  if (!Object.prototype.hasOwnProperty.call(row, 'updatedAt')) row.updatedAt = 0
  carryUnknown(dto, row, [...TASK_DTO_FIELDS, 'taskId', 'title', 'dtoVersion'])
  return row
}

export function categoryToDto (row) {
  if (!row || typeof row !== 'object') throw new TypeError('categoryToDto: row object required')
  const dto = pickKnown(row, CATEGORY_DTO_FIELDS)
  dto.isProject = 1 // projects are categories flagged via app metadata (contract §Identity)
  dto.deleted = row.deleted ? 1 : 0
  dto.updatedAt = row.updatedAt || 0
  dto.dtoVersion = DTO_VERSION
  return dto
}

export function categoryFromDto (dto) {
  if (!dto || typeof dto !== 'object') throw new TypeError('categoryFromDto: dto object required')
  if (dto.id == null || dto.id === '') throw new TypeError('categoryFromDto: id required')
  const row = pickKnown(dto, CATEGORY_DTO_FIELDS)
  row.id = Number(dto.id)
  if (!Number.isFinite(row.id)) throw new TypeError('categoryFromDto: id must be an integer key')
  if (!Object.prototype.hasOwnProperty.call(row, 'deleted')) row.deleted = 0
  if (!Object.prototype.hasOwnProperty.call(row, 'deletedAt')) row.deletedAt = 0
  if (!Object.prototype.hasOwnProperty.call(row, 'updatedAt')) row.updatedAt = 0
  // isProject is a view flag, not a persisted categories column — strip before apply.
  delete row.isProject
  carryUnknown(dto, row, [...CATEGORY_DTO_FIELDS, 'isProject', 'dtoVersion'])
  return row
}

export function episodeToDto (row) {
  if (!row || typeof row !== 'object') throw new TypeError('episodeToDto: row object required')
  const dto = pickKnown(row, EPISODE_DTO_FIELDS)
  dto.episodeId = dto.id
  dto.summary = dto.note
  delete dto.id
  delete dto.note
  dto.deleted = row.deleted ? 1 : 0
  dto.updatedAt = row.updatedAt || 0
  dto.dtoVersion = DTO_VERSION
  return dto
}

export function episodeFromDto (dto) {
  if (!dto || typeof dto !== 'object') throw new TypeError('episodeFromDto: dto object required')
  const id = dto.episodeId != null ? dto.episodeId : dto.id
  if (id == null || id === '') throw new TypeError('episodeFromDto: episodeId/id required')
  const row = pickKnown(dto, EPISODE_DTO_FIELDS)
  delete row.id
  row.id = String(id)
  if (Object.prototype.hasOwnProperty.call(dto, 'summary')) row.note = dto.summary
  else if (Object.prototype.hasOwnProperty.call(dto, 'note')) row.note = dto.note
  if (!Object.prototype.hasOwnProperty.call(row, 'deleted')) row.deleted = 0
  if (!Object.prototype.hasOwnProperty.call(row, 'deletedAt')) row.deletedAt = 0
  if (!Object.prototype.hasOwnProperty.call(row, 'updatedAt')) row.updatedAt = 0
  carryUnknown(dto, row, [...EPISODE_DTO_FIELDS, 'episodeId', 'summary', 'dtoVersion'])
  return row
}

export function sourceRefToDto (row) {
  if (!row || typeof row !== 'object') throw new TypeError('sourceRefToDto: row object required')
  const dto = pickKnown(row, SOURCE_REF_DTO_FIELDS)
  dto.deleted = row.deleted ? 1 : 0
  dto.updatedAt = row.updatedAt || 0
  dto.dtoVersion = DTO_VERSION
  return dto
}

export function sourceRefFromDto (dto) {
  if (!dto || typeof dto !== 'object') throw new TypeError('sourceRefFromDto: dto object required')
  if (dto.id == null || dto.id === '') throw new TypeError('sourceRefFromDto: id required')
  if (dto.providerId == null || dto.externalId == null) {
    throw new TypeError('sourceRefFromDto: providerId and externalId required (unique pair)')
  }
  const row = pickKnown(dto, SOURCE_REF_DTO_FIELDS)
  row.id = String(dto.id)
  if (!Object.prototype.hasOwnProperty.call(row, 'deleted')) row.deleted = 0
  if (!Object.prototype.hasOwnProperty.call(row, 'deletedAt')) row.deletedAt = 0
  if (!Object.prototype.hasOwnProperty.call(row, 'updatedAt')) row.updatedAt = 0
  carryUnknown(dto, row, [...SOURCE_REF_DTO_FIELDS, 'dtoVersion'])
  return row
}

export function sourceLinkToDto (row) {
  if (!row || typeof row !== 'object') throw new TypeError('sourceLinkToDto: row object required')
  const dto = pickKnown(row, SOURCE_LINK_DTO_FIELDS)
  dto.deleted = row.deleted ? 1 : 0
  dto.updatedAt = row.updatedAt || 0
  dto.dtoVersion = DTO_VERSION
  return dto
}

export function sourceLinkFromDto (dto) {
  if (!dto || typeof dto !== 'object') throw new TypeError('sourceLinkFromDto: dto object required')
  if (dto.id == null || dto.id === '') throw new TypeError('sourceLinkFromDto: id required')
  const row = pickKnown(dto, SOURCE_LINK_DTO_FIELDS)
  row.id = String(dto.id)
  if (!Object.prototype.hasOwnProperty.call(row, 'deleted')) row.deleted = 0
  if (!Object.prototype.hasOwnProperty.call(row, 'deletedAt')) row.deletedAt = 0
  if (!Object.prototype.hasOwnProperty.call(row, 'updatedAt')) row.updatedAt = 0
  carryUnknown(dto, row, [...SOURCE_LINK_DTO_FIELDS, 'dtoVersion'])
  return row
}

/** Habit row -> outbound DTO. Carries records, per-day stamps/uncheck tombstones, and delete tombstones. */
export function habitToDto (row) {
  if (!row || typeof row !== 'object') throw new TypeError('habitToDto: row object required')
  if (row.id == null || row.id === '') throw new TypeError('habitToDto: id required')
  const dto = pickKnown(row, HABIT_DTO_FIELDS)
  dto.id = String(row.id)
  dto.records = plainRecordMap(row.records)
  if (Object.prototype.hasOwnProperty.call(row, 'recordsAt')) dto.recordsAt = plainRecordMap(row.recordsAt)
  if (Object.prototype.hasOwnProperty.call(row, 'uncheckedAt')) dto.uncheckedAt = plainRecordMap(row.uncheckedAt)
  dto.deleted = row.deleted ? 1 : 0
  dto.deletedAt = Number(row.deletedAt || 0)
  dto.updatedAt = Number(row.updatedAt || 0)
  dto.dtoVersion = DTO_VERSION
  return dto
}

/** Inbound habit DTO -> canonical row shape. Normalizes record maps; preserves unknown fields verbatim. */
export function habitFromDto (dto) {
  if (!dto || typeof dto !== 'object') throw new TypeError('habitFromDto: dto object required')
  if (dto.id == null || dto.id === '') throw new TypeError('habitFromDto: id required')
  const row = pickKnown(dto, HABIT_DTO_FIELDS)
  row.id = String(dto.id)
  row.records = plainRecordMap(dto.records)
  row.recordsAt = plainRecordMap(dto.recordsAt)
  row.uncheckedAt = plainRecordMap(dto.uncheckedAt)
  row.deleted = dto.deleted ? 1 : 0
  row.deletedAt = Number(dto.deletedAt || 0)
  row.updatedAt = Number(dto.updatedAt || 0)
  carryUnknown(dto, row, [...HABIT_DTO_FIELDS, 'dtoVersion'])
  return row
}
