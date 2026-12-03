/**
 * capture-endpoint/handlers — the capture ingest logic (S4 browser-extension track, P0).
 *
 * Pure, dependency-injected: every write goes through the REAL command bus, every dedupe read
 * through an injected getMeta. One capture = three bus commands:
 *   1. bus.commit('todo', 'put', todo) — the INBOX task: no category (categoryId 0), no
 *      scheduled day (todoTime 0 / dayStart 0). The bus stamps updateTime itself.
 *   2. bus.commit('source', 'put', ref) + bus.commit('tasksource', 'put', link) — the S1
 *      internal rows (source_refs / task_source_links): the SourceRef carries the captured
 *      page (providerId 'capture', externalId = the source URL when present, else the
 *      fingerprint, else the task id) and the TaskSourceLink ties it to the inbox task.
 *   3. bus.commit('capture', 'ingest', pairs) — THIS slice's internal manifest row
 *      (op setMetaMany): the capture bookkeeping pair 'taskSourceLink:<fingerprint>' →
 *      JSON {taskId, sourceRefId}. That row IS the dedupe index — a re-sent fingerprint
 *      resolves to the original task without writing anything.
 *
 * Validation is fail-closed and happens BEFORE any bus commit — a rejected payload writes
 * nothing (asserted by the red→green suite).
 */

const crypto = require('crypto')

const META_TASK_LINK_PREFIX = 'taskSourceLink:'
const CAPTURE_PROVIDER_ID = 'capture'
const LINK_PROVIDER_ID = 'vscode' // PD20 VS Code extension: link-source door provider (fixed, never client-chosen)

const MAX_CONTENT = 5000 // same cap as the editor/db column (sanitizeText default)
const MAX_FINGERPRINT = 256
const MAX_TITLE = 500
const MAX_URL = 2048
const MAX_ESTIMATE_MINUTES = 1440
const POMODORO_MINUTES = 25
const MAX_POMODORO_UNITS = 20
// printable identifier chars — fingerprints are client-generated correlation ids, not free text
const FINGERPRINT_RE = /^[A-Za-z0-9._:\-/@+#]{1,256}$/
const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function invalid (error) { return { ok: false, status: 400, error } }

function parseDueDayStart (raw) {
  if (raw == null || raw === '') return { ok: true, dayStart: 0 }
  if (typeof raw !== 'string') return invalid('dueDay must be YYYY-MM-DD')
  const m = ISO_DAY_RE.exec(raw.trim())
  if (!m) return invalid('dueDay must be YYYY-MM-DD')
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3])
  const dt = new Date(y, mo - 1, d, 0, 0, 0, 0)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) {
    return invalid('dueDay is not a valid calendar date')
  }
  return { ok: true, dayStart: dt.getTime() }
}

function parseEstimateMinutes (raw) {
  if (raw == null || raw === '') return { ok: true, pomodoros: 0 }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > MAX_ESTIMATE_MINUTES) {
    return invalid('estimateMinutes must be an integer between 1 and ' + MAX_ESTIMATE_MINUTES)
  }
  return { ok: true, pomodoros: Math.max(1, Math.min(MAX_POMODORO_UNITS, Math.ceil(raw / POMODORO_MINUTES))) }
}

/**
 * Ingest one captured item.
 * @param {object} ctx
 * @param {object} ctx.bus  command bus ({ commit(entity, verb, payload) })
 * @param {(key: string) => string|null} ctx.getMeta  meta read (dedupe index lookup)
 * @param {object} ctx.payload  { content, dedupeFingerprint?, sourceUrl?, sourceTitle? }
 * @returns {{ok:true,status:201,taskId:string} | {ok:true,status:200,duplicate:true,taskId:string}
 *           | {ok:false,status:400,error:string}}
 */
function ingestCapture ({ bus, getMeta, payload }) {
  if (!payload || typeof payload !== 'object') return invalid('payload must be a JSON object')

  const content = typeof payload.content === 'string' ? payload.content.trim() : ''
  if (!content) return invalid('content is required')
  if (content.length > MAX_CONTENT) return invalid('content too long (max ' + MAX_CONTENT + ')')

  const fp = typeof payload.dedupeFingerprint === 'string' ? payload.dedupeFingerprint.trim() : ''
  if (fp && !FINGERPRINT_RE.test(fp)) {
    return invalid('dedupeFingerprint must be 1-' + MAX_FINGERPRINT + ' printable identifier chars')
  }

  let sourceUrl = null
  if (payload.sourceUrl != null && payload.sourceUrl !== '') {
    if (typeof payload.sourceUrl !== 'string' || payload.sourceUrl.length > MAX_URL) {
      return invalid('sourceUrl too long (max ' + MAX_URL + ')')
    }
    try {
      const u = new URL(payload.sourceUrl)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return invalid('sourceUrl must be http(s)')
      sourceUrl = payload.sourceUrl
    } catch {
      return invalid('sourceUrl is not a valid URL')
    }
  }

  let sourceTitle = null
  if (payload.sourceTitle != null && payload.sourceTitle !== '') {
    if (typeof payload.sourceTitle !== 'string' || payload.sourceTitle.length > MAX_TITLE) {
      return invalid('sourceTitle too long (max ' + MAX_TITLE + ')')
    }
    sourceTitle = payload.sourceTitle
  }

  const parsedDue = parseDueDayStart(payload.dueDay)
  if (!parsedDue.ok) return parsedDue
  const parsedEst = parseEstimateMinutes(payload.estimateMinutes)
  if (!parsedEst.ok) return parsedEst

  // dedupe: the capture bookkeeping meta row IS the fingerprint index
  if (fp) {
    const existing = getMeta(META_TASK_LINK_PREFIX + fp)
    if (existing) {
      try {
        const linked = JSON.parse(existing)
        if (linked && linked.taskId) return { ok: true, status: 200, duplicate: true, taskId: linked.taskId }
      } catch { /* corrupt row: fall through and re-ingest */ }
    }
  }

  const now = Date.now()
  // deterministic id for fingerprinted captures (idempotent even against a lost link row);
  // random suffix for fingerprint-less captures (each capture is its own task)
  const idSeed = fp || (content + '\n' + now + ':' + crypto.randomBytes(8).toString('hex'))
  const taskId = 'cap-' + crypto.createHash('sha256').update(idSeed, 'utf8').digest('hex').slice(0, 16)

  // 1. the captured task — inbox when dueDay is absent, day-scheduled when dueDay is supplied
  bus.commit('todo', 'put', {
    taskId,
    taskContent: content,
    userId: null,
    categoryId: 0, // inbox mode: no category
    todoTime: parsedDue.dayStart, // day-scheduled anchor (0 = unscheduled inbox)
    dayStart: parsedDue.dayStart,
    createTime: now,
    status: 'add'
  })

  // 2. SourceRef + TaskSourceLink — through the S1 internal manifest rows (source_refs /
  //    task_source_links). Both commits return their minted row ids.
  const externalId = sourceUrl || (fp ? 'fp:' + fp : 'capture:' + taskId)
  const sourceRefId = bus.commit('source', 'put', {
    providerId: CAPTURE_PROVIDER_ID,
    externalId,
    title: sourceTitle
  })
  bus.commit('tasksource', 'put', { taskId, sourceRefId: String(sourceRefId) })

  // 3. capture bookkeeping (dedupe index + optional planned pomodoro estimate)
  const metaPairs = []
  if (fp) {
    metaPairs.push([META_TASK_LINK_PREFIX + fp, JSON.stringify({ taskId, sourceRefId: String(sourceRefId) })])
  }
  if (parsedEst.pomodoros > 0) {
    metaPairs.push(['tomatoEstimateState:' + taskId, String(parsedEst.pomodoros)])
    metaPairs.push(['tomatoEstimateStateAt', String(now)])
  }
  if (metaPairs.length) {
    bus.commit('capture', 'ingest', metaPairs)
  }

  return { ok: true, status: 201, taskId }
}

module.exports = { ingestCapture, linkSource, META_TASK_LINK_PREFIX, CAPTURE_PROVIDER_ID, LINK_PROVIDER_ID }

const LINK_URI_RE = /^(file:\/\/\/|git:[a-z0-9]+:[a-zA-Z0-9._\-/]{1,500}|https?:\/\/)/ // loopback-local refs only: workspace files or git commits — never free text

/**
 * Link one SourceRef to an EXISTING task (PD20 VS Code extension read/write door, P0 MVP).
 * Same fail-closed shape as ingestCapture: validation BEFORE any bus commit; a rejected
 * payload writes nothing. Dedupe: an identical (taskId, externalId) link resolves to the
 * existing source row without writing.
 * @param {object} ctx
 * @param {object} ctx.bus  command bus
 * @param {(op: string, arg: any) => any} ctx.query  read-only db query (fail-closed: null)
 * @param {object} ctx.payload  { taskId, canonicalUri, sourceTitle?, externalId? }
 * @returns {{ok:true,status:201,sourceRefId:string} | {ok:true,status:200,duplicate:true,sourceRefId:string}
 *           | {ok:false,status:number,error:string}}
 */
function linkSource ({ bus, query, payload }) {
  if (!payload || typeof payload !== 'object') return invalid('payload must be a JSON object')
  const taskId = typeof payload.taskId === 'string' ? payload.taskId.trim() : ''
  if (!taskId || taskId.length > 64) return invalid('taskId required')
  const uri = typeof payload.canonicalUri === 'string' ? payload.canonicalUri.trim() : ''
  if (!uri || uri.length > MAX_URL) return invalid('canonicalUri required (max ' + MAX_URL + ')')
  if (!LINK_URI_RE.test(uri)) return invalid('canonicalUri must be a file://, git: or http(s) reference')
  // privacy hard line: the VS Code side never ships file CONTENT — only a path/commit ref.
  // A payload carrying content-ish bulk is rejected outright.
  for (const banned of ['content', 'body', 'text']) {
    if (payload[banned] != null) return invalid('"' + banned + '" is not accepted: source links carry references only')
  }
  let sourceTitle = null
  if (payload.sourceTitle != null && payload.sourceTitle !== '') {
    if (typeof payload.sourceTitle !== 'string' || payload.sourceTitle.length > MAX_TITLE) {
      return invalid('sourceTitle too long (max ' + MAX_TITLE + ')')
    }
    sourceTitle = payload.sourceTitle
  }
  const externalId = typeof payload.externalId === 'string' && payload.externalId.trim()
    ? payload.externalId.trim().slice(0, 256)
    : uri

  if (!query) return invalid('read channel not wired')
  const todos = query('queryTodos', { deleted: 0 }) || []
  if (!todos.some(t => t.taskId === taskId)) return { ok: false, status: 404, error: 'task not found' }

  // dedupe: same task already linked to this exact uri (or externalId) → nothing to write
  const existing = query('querySourcesByTask', taskId) || []
  const hit = existing.find(s => s.canonicalUri === uri || s.externalId === externalId)
  if (hit) return { ok: true, status: 200, duplicate: true, sourceRefId: hit.sourceRefId }

  const sourceRefId = bus.commit('source', 'put', { providerId: LINK_PROVIDER_ID, externalId, title: sourceTitle })
  bus.commit('tasksource', 'put', { taskId, sourceRefId: String(sourceRefId) })
  return { ok: true, status: 201, sourceRefId: String(sourceRefId) }
}
