/**
 * PickDone VS Code extension — PURE helpers (no vscode import, Node-testable).
 *
 * Security & privacy contract:
 *   - Loopback only: every endpoint URL must be http://127.0.0.1 or http://localhost.
 *   - Context capture carries references ONLY (repo-relative path, selection LINES,
 *     diagnostics COUNTS + source names, git branch/sha) — never file content, never
 *     diagnostic message text.
 *   - Door verification: probing uses unauthenticated OPTIONS /capture across 7789..7798
 *     checking the `X-PickDone-Door: 1` header before any authenticated request sends
 *     `X-PickDone-Key`.
 */

const SEVERITY_ORDER = ['error', 'warning', 'info', 'hint']

const DEFAULT_HOST = '127.0.0.1'
const DEFAULT_PORT = 7789
const PROBE_PORT_START = 7789
const PROBE_PORT_END = 7798
const DEFAULT_ENDPOINT = 'http://' + DEFAULT_HOST + ':' + DEFAULT_PORT

const KEY_HEADER = 'X-PickDone-Key'
const DOOR_HEADER = 'x-pickdone-door'
const PORT_HEADER = 'x-pickdone-port'

const MAX_CAPTURE_CONTENT = 5000
const MAX_SOURCE_TITLE = 500
const MAX_SOURCE_URL = 2048
const FINGERPRINT_RE = /^[A-Za-z0-9._:\-/@+#]{1,256}$/

/**
 * Summarize VS Code diagnostics WITHOUT any message text: counts per severity plus the
 * source identifiers (eslint, typescript, ...) and 1-based line numbers. Strings only,
 * bounded length.
 * @param {Array<{severity?: number|string, source?: string, range?: {start?: {line?: number}}}>} diags
 */
function diagnosticsSummary (diags) {
  const counts = { error: 0, warning: 0, info: 0, hint: 0 }
  const sources = new Set()
  const lines = []
  const sevOf = d => {
    const s = d && d.severity
    if (typeof s === 'string' && SEVERITY_ORDER.includes(s)) return s
    if (s === 0) return 'error'
    if (s === 1) return 'warning'
    if (s === 2) return 'info'
    if (s === 3 || s === 4) return 'hint'
    return 'info'
  }
  for (const d of diags || []) {
    if (!d || typeof d !== 'object') continue
    const sev = sevOf(d)
    counts[sev] += 1
    if (typeof d.source === 'string' && d.source) sources.add(d.source.slice(0, 40))
    const ln = d.range && d.range.start && Number(d.range.start.line)
    if (Number.isFinite(ln)) lines.push(ln + 1)
  }
  const parts = []
  for (const sev of SEVERITY_ORDER) {
    if (counts[sev]) parts.push(counts[sev] + ' ' + sev)
  }
  const src = [...sources].sort().slice(0, 5).join(',')
  const loc = lines.slice(0, 8).sort((a, b) => a - b).join(',')
  let summary = parts.length ? parts.join('/') + ' problems' : 'no problems'
  if (src) summary += ' (' + src + ')'
  if (loc) summary += ' at L' + loc
  return summary
}

/**
 * The SourceRef title for a captured editor context: path + selection + diagnostics +
 * git identity. All bounded; reference-shaped only.
 * @param {{relPath: string, sel?: {start: number, end: number}, diagSummary?: string, branch?: string|null, sha?: string|null}} ctx
 */
function buildContextTitle ({ relPath, sel, diagSummary, branch, sha }) {
  const clean = String(relPath || '').replace(/\\/g, '/').slice(0, 200)
  let t = clean
  if (sel && Number.isFinite(sel.start)) {
    t += sel.end && sel.end !== sel.start ? ' L' + sel.start + '-' + sel.end : ' L' + sel.start
  }
  if (diagSummary) t += ' · ' + String(diagSummary).slice(0, 160)
  if (branch) t += ' · ' + String(branch).slice(0, 80) + (sha ? '@' + String(sha).slice(0, 12) : '')
  return t.slice(0, 500)
}

/**
 * The desktop/web deep link for one task — the SAME hash route the renderer ships
 * (router.js: /todo-list/task/:id), so desktop and web builds share one URL grammar.
 */
function buildDeepLink (base, taskId) {
  const b = String(base || '').replace(/\/+$/, '')
  return b + '#/todo-list/task/' + encodeURIComponent(String(taskId))
}

/**
 * Strict loopback-only HTTP URL validator. Refuses non-http protocols, non-loopback
 * hosts, embedded credentials, and malformed inputs.
 * @param {string} endpoint
 * @returns {boolean}
 */
function isLoopback (endpoint) {
  if (typeof endpoint !== 'string' || !endpoint.trim()) return false
  try {
    const u = new URL(endpoint.trim())
    if (u.protocol !== 'http:') return false
    if (u.username || u.password) return false
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost'
  } catch {
    return false
  }
}

/**
 * Normalize and validate a configured loopback endpoint URL.
 * Empty/nullish values fall back to DEFAULT_ENDPOINT. Non-loopback values throw.
 * @param {string|null|undefined} endpoint
 * @returns {string}
 */
function normalizeEndpoint (endpoint) {
  const raw = (endpoint == null || String(endpoint).trim() === '')
    ? DEFAULT_ENDPOINT
    : String(endpoint).trim()
  if (!isLoopback(raw)) {
    throw new Error('PickDone: endpoint must be a loopback http:// URL (refused: ' + raw + ')')
  }
  return raw.replace(/\/+$/, '')
}

/**
 * Build the editable default value for the Quick Capture input box:
 * prefers trimmed selected editor text, otherwise falls back to active file basename.
 * @param {{selectedText?: string|null, fileName?: string|null}} [ctx]
 * @returns {string}
 */
function buildQuickCapturePrefill ({ selectedText, fileName } = {}) {
  if (typeof selectedText === 'string') {
    const collapsed = selectedText.replace(/\s+/g, ' ').trim()
    if (collapsed) return collapsed.slice(0, 200)
  }
  if (typeof fileName === 'string' && fileName.trim()) {
    const base = fileName.trim().split(/[/\\]/).filter(Boolean).pop() || ''
    if (base) return base.slice(0, 200)
  }
  return ''
}

/**
 * Build and validate a POST /capture JSON payload matching the desktop capture-endpoint contract:
 * `{ content, dedupeFingerprint?, sourceUrl?, sourceTitle? }`.
 * @param {{content: string, dedupeFingerprint?: string, sourceUrl?: string, sourceTitle?: string}} input
 */
function buildQuickCapturePayload ({ content, dedupeFingerprint, sourceUrl, sourceTitle } = {}) {
  const trimmed = typeof content === 'string' ? content.trim() : ''
  if (!trimmed) throw new Error('PickDone: task content is required.')
  if (trimmed.length > MAX_CAPTURE_CONTENT) {
    throw new Error('PickDone: task content is too long (max ' + MAX_CAPTURE_CONTENT + ' chars).')
  }
  const payload = { content: trimmed }

  if (dedupeFingerprint != null && String(dedupeFingerprint).trim() !== '') {
    const fp = String(dedupeFingerprint).trim()
    if (!FINGERPRINT_RE.test(fp)) {
      throw new Error('PickDone: invalid dedupeFingerprint.')
    }
    payload.dedupeFingerprint = fp
  }

  if (sourceUrl != null && String(sourceUrl).trim() !== '') {
    const urlStr = String(sourceUrl).trim()
    if (urlStr.length > MAX_SOURCE_URL) {
      throw new Error('PickDone: sourceUrl too long (max ' + MAX_SOURCE_URL + ' chars).')
    }
    let parsed
    try {
      parsed = new URL(urlStr)
    } catch {
      throw new Error('PickDone: sourceUrl must be a valid http(s) URL.')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('PickDone: sourceUrl must be a valid http(s) URL.')
    }
    payload.sourceUrl = urlStr
  }

  if (sourceTitle != null && String(sourceTitle).trim() !== '') {
    payload.sourceTitle = String(sourceTitle).trim().slice(0, MAX_SOURCE_TITLE)
  }

  return payload
}

/**
 * Format a user-facing status message for POST /capture responses.
 * @param {{taskId?: string, duplicate?: boolean}|null|undefined} res
 * @returns {string}
 */
function formatQuickCaptureResult (res) {
  const id = res && res.taskId ? String(res.taskId) : ''
  if (res && res.duplicate) {
    return id
      ? 'PickDone: task already captured (duplicate, task ' + id + ').'
      : 'PickDone: task already captured (duplicate).'
  }
  return id
    ? 'PickDone: captured task ' + id + '.'
    : 'PickDone: task captured.'
}

/**
 * Determine whether a GET /projects entry represents a Project V2 entity.
 * @param {object|null|undefined} entry
 * @returns {boolean}
 */
function isProjectV2 (entry) {
  return Boolean(
    entry &&
    typeof entry === 'object' &&
    (entry.kind === 'projectV2' || (entry.projectId != null && entry.categoryId == null))
  )
}

/**
 * Format a GET /projects entry (either projectV2 or legacy category) into a VS Code
 * QuickPick item with clear `[Project]` vs `[List]` badge. Safe when categoryId is null.
 * @param {object} entry
 */
function formatProjectItem (entry) {
  const safe = entry && typeof entry === 'object' ? entry : {}
  const v2 = isProjectV2(safe)
  const kind = v2 ? 'projectV2' : 'category'
  const badge = v2 ? '[Project]' : '[List]'
  const projectId = safe.projectId != null ? String(safe.projectId) : null
  const categoryId = safe.categoryId != null ? safe.categoryId : null
  const rawName = typeof safe.name === 'string' ? safe.name.trim() : ''
  const name = rawName || (v2 ? (projectId || 'Untitled Project') : (categoryId != null ? 'List ' + categoryId : 'Untitled List'))
  const description = v2
    ? (projectId ? 'Project · ' + projectId : 'Project')
    : (categoryId != null ? 'List · #' + categoryId : 'List')

  return {
    label: badge + ' ' + name,
    description,
    badge,
    name,
    kind,
    projectId,
    categoryId,
    color: typeof safe.color === 'string' ? safe.color : ''
  }
}

/**
 * Format an array returned by GET /projects for QuickPick rendering.
 * @param {Array<object>|null|undefined} entries
 */
function formatProjectList (entries) {
  if (!Array.isArray(entries)) return []
  return entries.filter(e => e && typeof e === 'object').map(formatProjectItem)
}

/**
 * Filter GET /tasks rows belonging to a selected projectV2 or legacy category.
 * Never matches null === null on categoryId.
 * @param {Array<object>|null|undefined} tasks
 * @param {object|null|undefined} project
 */
function filterTasksForProject (tasks, project) {
  if (!Array.isArray(tasks) || !project || typeof project !== 'object') return []
  if (isProjectV2(project)) {
    if (!project.projectId) return []
    const targetId = String(project.projectId)
    return tasks.filter(t => t && t.projectId != null && String(t.projectId) === targetId)
  }
  if (project.categoryId == null) return []
  const targetCat = String(project.categoryId)
  return tasks.filter(t => t && t.categoryId != null && String(t.categoryId) === targetCat)
}

/**
 * Read a response header case-insensitively from either a Fetch Headers object or a plain object.
 * @param {Headers|Record<string,string>|null|undefined} headers
 * @param {string} name
 * @returns {string}
 */
function getHeader (headers, name) {
  if (!headers || !name) return ''
  if (typeof headers.get === 'function') {
    const val = headers.get(name)
    return val == null ? '' : String(val)
  }
  const target = String(name).toLowerCase()
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === target) {
      const val = headers[k]
      return val == null ? '' : String(val)
    }
  }
  return ''
}

/**
 * Check whether an HTTP response came from a real PickDone desktop capture door.
 * @param {{headers?: any}|null|undefined} res
 * @returns {boolean}
 */
function isPickDoneDoorResponse (res) {
  return Boolean(res && getHeader(res.headers, DOOR_HEADER) === '1')
}

/**
 * Extract the reported bound port from `X-PickDone-Port` if valid.
 * @param {{headers?: any}|null|undefined} res
 * @returns {number|null}
 */
function getReportedDoorPort (res) {
  if (!res) return null
  const n = Number(getHeader(res.headers, PORT_HEADER))
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : null
}

/**
 * Structured error returned when talking to the local PickDone capture door.
 */
class DoorRequestError extends Error {
  constructor (message, opts = {}) {
    super(message)
    this.name = 'DoorRequestError'
    this.status = opts.status != null ? opts.status : null
    this.code = opts.code || 'DOOR_ERROR'
    this.action = opts.action || null
    this.endpoint = opts.endpoint || null
  }
}

/**
 * Map a non-2xx HTTP status from the PickDone door to clear user-facing guidance and
 * optional recovery action (`'setKey'` for 401).
 * @param {number} status
 * @param {object|null} [body]
 * @returns {{status: number, code: string, action: string|null, message: string}}
 */
function mapDoorHttpError (status, body = null) {
  if (status === 423) {
    return {
      status: 423,
      code: 'LOCKED',
      action: null,
      message: 'PickDone is locked (423): unlock the PickDone desktop app and try again.'
    }
  }
  if (status === 503) {
    return {
      status: 503,
      code: 'DISABLED',
      action: null,
      message: 'PickDone Capture Door is disabled (503): enable it in PickDone Settings -> Connections and try again.'
    }
  }
  if (status === 401) {
    return {
      status: 401,
      code: 'UNAUTHORIZED',
      action: 'setKey',
      message: 'PickDone rejected the access key (401): copy the key from PickDone Settings -> Connections and click "Set Key".'
    }
  }
  const detail = body && typeof body === 'object' && body.error ? ': ' + body.error : ''
  return {
    status,
    code: 'HTTP_ERROR',
    action: null,
    message: 'PickDone door answered ' + status + detail
  }
}

/**
 * Create a DoorRequestError for a non-2xx HTTP response.
 */
function createDoorHttpError (status, body = null, opts = {}) {
  const mapped = mapDoorHttpError(status, body)
  return new DoorRequestError(mapped.message, {
    status: mapped.status,
    code: mapped.code,
    action: mapped.action,
    endpoint: opts.endpoint || null
  })
}

/**
 * Interpret a GET /handoff response for the "PickDone: Show Task Handoff" command.
 *
 * Work episodes are ON by default in the desktop app (pd20 promotion 2026-12-04; the switch
 * lives in Settings -> General -> Features), so an empty episode list means the task simply
 * has no episodes recorded yet (or the user turned the switch off). That is not an error to
 * throw on — it is an honest empty state. The command must show a clear message instead of
 * opening an empty document.
 * @param {{text?: string, json?: {episodes?: Array<object>}}|null|undefined} h
 * @param {string|number} [taskId]
 * @returns {{ok: true, text: string} | {ok: false, message: string}}
 */
function interpretHandoff (h, taskId = '') {
  const id = String(taskId || '')
  if (!h || typeof h !== 'object' || typeof h.text !== 'string') {
    return {
      ok: false,
      message: 'PickDone: handoff unavailable for task ' + id +
        ' — the desktop answered nothing useful. Make sure PickDone is running, unlocked, and the Capture door is enabled (Settings -> Connections).'
    }
  }
  const episodes = h.json && Array.isArray(h.json.episodes) ? h.json.episodes : []
  if (episodes.length === 0) {
    return {
      ok: false,
      message: 'PickDone: no work episodes recorded for task ' + id +
        '. Work episodes are ON by default in the PickDone desktop app — record an episode for this task in its edit panel (the "Continue work" section), then run Show Task Handoff again. If the section is missing, turn on Work Episodes under PickDone Settings -> General -> Features.'
    }
  }
  return { ok: true, text: h.text }
}

/**
 * Build the ordered list of loopback ports to probe for a PickDone capture door.
 * Always validates loopback first (fail-closed).
 * @param {string} configuredEndpoint
 * @param {{startPort?: number, endPort?: number, skipConfigured?: boolean}} [opts]
 */
function buildProbeCandidates (configuredEndpoint, opts = {}) {
  const normalized = normalizeEndpoint(configuredEndpoint)
  const u = new URL(normalized)
  const hostname = u.hostname
  const configuredPort = Number(u.port) || 80
  const startPort = Number.isInteger(opts.startPort) ? opts.startPort : PROBE_PORT_START
  const endPort = Number.isInteger(opts.endPort) ? opts.endPort : PROBE_PORT_END
  const skipConfigured = Boolean(opts.skipConfigured)

  const ports = []
  if (!skipConfigured) ports.push(configuredPort)
  for (let p = startPort; p <= endPort; p++) {
    if (skipConfigured && p === configuredPort) continue
    if (!ports.includes(p)) ports.push(p)
  }
  return { hostname, configuredPort, startPort, endPort, ports }
}

/**
 * Probe the configured loopback endpoint and fallback ports 7789..7798 using
 * unauthenticated `OPTIONS /capture` and checking `X-PickDone-Door: 1`.
 * @param {string} configuredEndpoint
 * @param {typeof fetch} [fetchImpl]
 * @param {{startPort?: number, endPort?: number, timeoutMs?: number, skipConfigured?: boolean, foreignOnConfigured?: boolean}} [opts]
 */
async function probeDoorEndpoint (configuredEndpoint, fetchImpl = fetch, opts = {}) {
  const { hostname, configuredPort, startPort, endPort, ports } = buildProbeCandidates(configuredEndpoint, opts)
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 800
  let foreignOnConfigured = Boolean(opts.foreignOnConfigured)
  const probedPorts = []

  for (const port of ports) {
    probedPorts.push(port)
    const base = 'http://' + hostname + ':' + port
    let timer = null
    let controller = null
    try {
      const fetchOpts = { method: 'OPTIONS' }
      if (timeoutMs > 0 && typeof AbortController === 'function') {
        controller = new AbortController()
        timer = setTimeout(() => controller.abort(), timeoutMs)
        fetchOpts.signal = controller.signal
      }
      const res = await fetchImpl(base + '/capture', fetchOpts)
      if (isPickDoneDoorResponse(res)) {
        const reported = getReportedDoorPort(res)
        const resolvedPort = reported || port
        const resolvedEndpoint = 'http://' + hostname + ':' + resolvedPort
        const portMoved = resolvedPort !== configuredPort
        return {
          found: true,
          endpoint: resolvedEndpoint,
          port: resolvedPort,
          configuredPort,
          portMoved,
          foreignOnConfigured,
          probedPorts,
          message: portMoved
            ? 'PickDone capture door moved to port ' + resolvedPort + ' (port ' + configuredPort + ' was occupied or unavailable).'
            : 'Connected to PickDone capture door at ' + resolvedEndpoint + '.'
        }
      }
      if (port === configuredPort) foreignOnConfigured = true
    } catch {
      // Port closed, refused, or timed out — continue probing remaining ports
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  return {
    found: false,
    endpoint: null,
    port: null,
    configuredPort,
    portMoved: false,
    foreignOnConfigured,
    probedPorts,
    message: foreignOnConfigured
      ? 'Port ' + configuredPort + ' on ' + hostname + ' is occupied by another program (missing X-PickDone-Door header) and no PickDone door was found on ports ' + startPort + '-' + endPort + '. Start PickDone and check Settings -> Connections.'
      : 'PickDone desktop is not reachable at http://' + hostname + ':' + configuredPort + ' (probed ports ' + startPort + '-' + endPort + '). Start PickDone and enable Settings -> Connections.'
  }
}

/**
 * Execute an authenticated request against the PickDone capture door with:
 *   - fail-closed loopback validation
 *   - fail-closed missing-key refusal
 *   - pre-auth `X-PickDone-Door: 1` probing (7789..7798) so `X-PickDone-Key` is never sent
 *     to an unknown/foreign process occupying port 7789
 *   - structured error mapping for 423, 503, 401, port-occupied, and unreachable states
 *
 * @param {{
 *   endpoint: string,
 *   cachedEndpoint?: string|null,
 *   key: string|null|undefined,
 *   method: string,
 *   path: string,
 *   body?: object|null,
 *   fetchImpl?: typeof fetch,
 *   probeOpts?: object
 * }} params
 */
async function performDoorRequest ({
  endpoint,
  cachedEndpoint = null,
  key,
  method,
  path,
  body = null,
  fetchImpl = fetch,
  probeOpts = {}
}) {
  const configured = normalizeEndpoint(endpoint)
  if (!key || typeof key !== 'string' || !key.trim()) {
    throw new DoorRequestError(
      'PickDone is not paired: set the access key first ("PickDone: Set Access Key"). Refusing to talk to the door without it.',
      { code: 'NO_KEY', action: 'setKey', endpoint: configured }
    )
  }

  const sendOnce = async (base) => {
    const res = await fetchImpl(base + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        [KEY_HEADER]: key
      },
      body: body == null ? undefined : JSON.stringify(body)
    })
    if (!isPickDoneDoorResponse(res)) {
      return { doorVerified: false, foreign: true, res }
    }
    let json = null
    try { json = await res.json() } catch { /* non-JSON error body */ }
    return { doorVerified: true, foreign: false, res, json }
  }

  let resolvedEndpoint = null
  let probeResult = null
  let attempt = null

  if (cachedEndpoint && isLoopback(cachedEndpoint)) {
    const cached = normalizeEndpoint(cachedEndpoint)
    try {
      attempt = await sendOnce(cached)
      if (attempt.doorVerified) {
        resolvedEndpoint = cached
      }
    } catch {
      attempt = null
    }
  }

  if (!resolvedEndpoint) {
    const foreignOnConfigured = Boolean(
      attempt && attempt.foreign && cachedEndpoint && normalizeEndpoint(cachedEndpoint) === configured
    )
    probeResult = await probeDoorEndpoint(configured, fetchImpl, Object.assign({}, probeOpts, {
      skipConfigured: Boolean(attempt && cachedEndpoint && normalizeEndpoint(cachedEndpoint) === configured),
      foreignOnConfigured
    }))
    if (!probeResult.found) {
      throw new DoorRequestError(probeResult.message, {
        code: probeResult.foreignOnConfigured ? 'PORT_OCCUPIED' : 'UNREACHABLE',
        endpoint: configured
      })
    }
    resolvedEndpoint = probeResult.endpoint
    try {
      attempt = await sendOnce(resolvedEndpoint)
    } catch {
      throw new DoorRequestError(
        'PickDone capture door stopped responding at ' + resolvedEndpoint + '.',
        { code: 'UNREACHABLE', endpoint: resolvedEndpoint }
      )
    }
    if (!attempt.doorVerified) {
      throw new DoorRequestError(
        'Endpoint ' + resolvedEndpoint + ' did not return the X-PickDone-Door header.',
        { code: 'PORT_OCCUPIED', endpoint: resolvedEndpoint }
      )
    }
  }

  if (!attempt.res.ok) {
    throw createDoorHttpError(attempt.res.status, attempt.json, { endpoint: resolvedEndpoint })
  }

  return {
    data: attempt.json,
    status: attempt.res.status,
    endpoint: resolvedEndpoint,
    probeResult
  }
}

module.exports = {
  SEVERITY_ORDER,
  DEFAULT_HOST,
  DEFAULT_PORT,
  PROBE_PORT_START,
  PROBE_PORT_END,
  DEFAULT_ENDPOINT,
  KEY_HEADER,
  DOOR_HEADER,
  PORT_HEADER,
  MAX_CAPTURE_CONTENT,
  MAX_SOURCE_TITLE,
  MAX_SOURCE_URL,
  FINGERPRINT_RE,
  diagnosticsSummary,
  buildContextTitle,
  buildDeepLink,
  isLoopback,
  normalizeEndpoint,
  buildQuickCapturePrefill,
  buildQuickCapturePayload,
  formatQuickCaptureResult,
  isProjectV2,
  formatProjectItem,
  formatProjectList,
  filterTasksForProject,
  getHeader,
  isPickDoneDoorResponse,
  getReportedDoorPort,
  DoorRequestError,
  mapDoorHttpError,
  createDoorHttpError,
  interpretHandoff,
  buildProbeCandidates,
  probeDoorEndpoint,
  performDoorRequest
}
