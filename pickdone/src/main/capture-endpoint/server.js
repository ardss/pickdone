/**
 * capture-endpoint/server — the local HTTP capture door (S4 browser-extension track, P0).
 *
 * Binds 127.0.0.1 ONLY (never a LAN interface). Pure Node http, dependency-injected:
 *   - getSecret()  → the current access key (main wiring reads the machine-local
 *                    '_captureEndpointSecret' meta row per request, so a regenerate from the
 *                    settings tab invalidates the old key on the very next request);
 *   - isEnabled()  → the kill switch (main wiring reads '_captureEndpointEnabled'; DEFAULT
 *                    OFF = every request 503s and nothing is exposed);
 *   - getMeta()    → dedupe reads;
 *   - ingest()     → the capture handler (defaults to handlers.ingestCapture over a bus).
 *
 * Port: try `port` (default 7789); on EADDRINUSE step +1 up to `attempts` times. The bound
 * port is exposed as `actualPort` (set once listening) and via the `ready` promise.
 *
 * Request contract:
 *   POST /capture, header X-PickDone-Key, JSON body {content, dedupeFingerprint?, sourceUrl?,
 *   sourceTitle?}. Auth precedes EVERYTHING db-side: a missing/wrong key is 401 and no bus
 *   commit happens (red→green suite asserts the fake db sees zero ops).
 */

const http = require('http')
const crypto = require('crypto')
const path = require('path')
const { pathToFileURL } = require('url')
const { ingestCapture } = require('./handlers')
const { keysMatch, KEY_HEADER } = require('./secret')
const { CAPTURE_HOST, CAPTURE_PORT, CAPTURE_PATH } = require('./contract.cjs')
const { TOKEN_NONCE_HEADER, NONCE_TTL_MS, MAX_LIVE_NONCES, connectPageHtml, captureInfoPageHtml } = require('./connect-page')

const MAX_BODY = 64 * 1024
// shared/handoff.mjs is ESM (imported by the renderer); the CJS main side loads it by URL
const handoffModuleUrl = pathToFileURL(path.join(__dirname, '..', '..', '..', 'shared', 'handoff.mjs')).href

// CORS: the browser extension's origin is a random chrome-extension:// id, so the answer is
// `*`. The X-PickDone-Key handshake (fail-closed, per request) is the security boundary —
// CORS only lets the browser complete the fetch the key already gates.
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, ' + KEY_HEADER
}

function startCaptureServer (opts = {}) {
  const getSecret = opts.getSecret || (() => null)
  const isEnabled = opts.isEnabled || (() => false)
  const isLocked = opts.isLocked || (() => false)
  const onMutate = typeof opts.onMutate === 'function' ? opts.onMutate : null
  const getMeta = opts.getMeta || (() => null)
  const bus = opts.bus || null
  const customIngest = opts.ingest || null
  const query = opts.query || null // read door: (op, arg) => rows|null (fail-closed when unwired)
  const linkSource = opts.linkSource || null // POST /link-source handler (handlers.linkSource)
  const appVersion = typeof opts.appVersion === 'string' ? opts.appVersion : ''
  const basePort = Number.isFinite(opts.port) ? opts.port : CAPTURE_PORT
  const attempts = Number.isFinite(opts.attempts) && opts.attempts > 0 ? opts.attempts : 10
  // One-click connect page signal: the ms timestamp of the LAST successful key handshake
  // (auth gate passed — 423-locked still counts: the extension proved possession of the
  // key). /connect/status exposes it so the page can show live "connected" state.
  let lastAuthAt = 0

  // One-time connect nonces (loopback handshake): the desktop button mints one per click
  // (mintConnectNonce, exposed on the handle for the IPC layer), the /connect page echoes
  // it back to /connect/token, and the token route CONSUMES it — single-use + short TTL,
  // so a page or process that never saw the ?n= URL can never read the capture key.
  const connectNonces = new Map() // nonce → expiresAt (ms)
  const nonceTtlMs = Number.isFinite(opts.connectNonceTtlMs) && opts.connectNonceTtlMs > 0
    ? opts.connectNonceTtlMs
    : NONCE_TTL_MS
  function mintConnectNonce () {
    const now = Date.now()
    for (const [n, exp] of connectNonces) { if (exp <= now) connectNonces.delete(n) }
    while (connectNonces.size >= MAX_LIVE_NONCES) connectNonces.delete(connectNonces.keys().next().value)
    const nonce = crypto.randomBytes(16).toString('hex')
    connectNonces.set(nonce, now + nonceTtlMs)
    return nonce
  }
  /** Single-use consume: a live, unexpired nonce is removed and returned true. */
  function consumeConnectNonce (nonce) {
    if (typeof nonce !== 'string' || !nonce) return false
    const exp = connectNonces.get(nonce)
    if (!exp || exp <= Date.now()) { connectNonces.delete(nonce); return false }
    connectNonces.delete(nonce)
    return true
  }

  function runIngest (payload) {
    if (customIngest) return customIngest(payload)
    if (!bus) throw new Error('[capture-endpoint] no bus wired')
    return ingestCapture({ bus, getMeta, payload })
  }

  function readBody (req) {
    return new Promise((resolve, reject) => {
      const chunks = []
      let size = 0
      req.on('data', c => {
        size += c.length
        if (size > MAX_BODY) {
          const e = new Error('body too large')
          e.statusCode = 413
          req.destroy()
          reject(e)
          return
        }
        chunks.push(c)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })
  }

  function respond (res, status, json) {
    if (res.writableEnded) return
    // J3 sentinel: EVERY answer carries the door identity so a client (extension popup probe,
    // VS Code extension) can prove it reached the REAL PickDone door and learn the actual
    // bound port — the silent EADDRINUSE fallback to basePort+1 used to leave both ends blind.
    const headers = Object.assign({}, CORS_HEADERS, {
      'X-PickDone-Door': '1',
      'X-PickDone-Port': String(actualPort || basePort)
    })
    if (status === 204) {
      res.writeHead(204, headers)
      res.end()
      return
    }
    const body = JSON.stringify(json)
    headers['content-type'] = 'application/json'
    headers['content-length'] = Buffer.byteLength(body)
    res.writeHead(status, headers)
    res.end(body)
  }

  // One-click connect page (GET /connect?n=...): a self-contained HTML handshake page the
  // desktop button opens in the default browser. No external assets, NO secrets in the
  // payload — the endpoint + key travel only through the nonce-gated /connect/token.
  function respondHtml (res, status, html) {
    if (res.writableEnded) return
    res.writeHead(status, Object.assign({}, CORS_HEADERS, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(html)
    }))
    res.end(html)
  }

  // /connect/token answers WITHOUT the CORS allow headers: its only legitimate caller is
  // the same-origin /connect page, and Access-Control-Allow-Origin: * here would let any
  // web page on http://127.0.0.1|localhost read the capture key cross-origin.
  function respondNoCors (res, status, json) {
    if (res.writableEnded) return
    const body = JSON.stringify(json)
    res.writeHead(status, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store'
    })
    res.end(body)
  }

  // GET /connect/token — the handshake payload for the /connect page. Gate order:
  //   1. Sec-Fetch-Site must NOT be an explicit cross-site/same-site value. A MISSING
  //      header now counts as allowed (Safari and older Firefox omit it on same-origin
  //      fetches — P0-2 fix); only an explicit 'cross-site'/'same-site' is refused;
  //   2. the door must be enabled with a live secret (checked BEFORE the nonce is
  //      consumed: opening /connect while the door is off no longer burns the nonce —
  //      after enabling the door the same link still works);
  //   3. the X-PickDone-Connect-Nonce must match a live one-time nonce (single use, short TTL).
  async function respondConnectToken (req, res) {
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase()
    if (site && site !== 'none' && site !== 'same-origin') {
      return respondNoCors(res, 403, { error: 'cross-site connect/token requests are not allowed' })
    }
    if (!isEnabled()) return respondNoCors(res, 503, { error: 'capture endpoint is disabled' })
    const secret = getSecret()
    if (!secret) return respondNoCors(res, 503, { error: 'no access key configured' })
    const nonce = req.headers[TOKEN_NONCE_HEADER.toLowerCase()]
    const nonceValue = Array.isArray(nonce) ? nonce[0] : nonce
    if (!consumeConnectNonce(typeof nonceValue === 'string' ? nonceValue : '')) {
      return respondNoCors(res, 403, { error: 'invalid or expired connect nonce' })
    }
    const port = actualPort || basePort
    return respondNoCors(res, 200, {
      ok: true,
      endpoint: 'http://' + CAPTURE_HOST + ':' + port + CAPTURE_PATH,
      port,
      key: secret,
      version: appVersion
    })
  }

  // P1-1 fix: a user pasting http://127.0.0.1:<port>/capture into a browser (Accept
  // includes text/html) gets a styled explainer page instead of a bare 404 JSON. Only
  // real browser navigation matches (curl's default Accept */* keeps the JSON answers).
  function browserNavigation (req) {
    const accept = String((req.headers && req.headers.accept) || '')
    return accept.split(',').some(part => part.trim().toLowerCase().startsWith('text/html'))
  }

  // Read door (PD20 VS Code extension MVP): GET routes behind the SAME gates as the ingest
  // door (loopback bind + kill switch + per-request X-PickDone-Key). query(op, arg) is
  // injected by index.js over the real db handle and fails closed (null → 503) when the db
  // is closed. Read-only: no bus commits on any GET path.
  const READ_ROUTES = {
    '/tasks': () => {
      const rows = query('queryTodos', { deleted: 0 }) || []
      const taskToProject = new Map()
      try {
        const tpKeys = (query('projectV2Keys') || []).filter(k => typeof k === 'string' && k.startsWith('pd.taskProject.v2:'))
        if (tpKeys.length) {
          const map = query('getMetaMany', tpKeys) || {}
          for (const k of tpKeys) {
            const tid = k.slice('pd.taskProject.v2:'.length)
            const pid = map[k]
            if (tid && pid) taskToProject.set(tid, String(pid))
          }
        }
      } catch { /* minimal stubs without projectV2Keys */ }
      return rows.slice(0, 200).map(r => {
        const projectId = r.projectId || taskToProject.get(String(r.taskId)) || null
        return {
          taskId: r.taskId, content: r.taskContent, categoryId: r.categoryId,
          complete: !!r.complete, updateTime: r.updateTime,
          ...(projectId ? { projectId } : {})
        }
      })
    },
    '/projects': () => {
      const out = []
      try {
        const v2Keys = (query('projectV2Keys') || []).filter(k => typeof k === 'string' && k.startsWith('pd.project.v2:'))
        if (v2Keys.length) {
          const map = query('getMetaMany', v2Keys) || {}
          for (const k of v2Keys) {
            try {
              const raw = map[k]
              const p = typeof raw === 'string' ? JSON.parse(raw) : raw
              if (p && p.id && !p.archived && !p.deleted) {
                out.push({ projectId: p.id, categoryId: null, name: p.name || p.id, color: p.color || '#0f9d8f', kind: 'projectV2' })
              }
            } catch { /* skip malformed projectV2 row */ }
          }
        }
      } catch { /* projectV2 keys unavailable in minimal test stubs */ }
      const rows = query('categoriesAllRows') || []
      for (const r of rows) {
        if (!r || r.deleted) continue
        out.push({ categoryId: r.id, name: r.name, color: r.color || '', kind: 'category' })
      }
      return out
    },
    '/sources': taskId => query('querySourcesByTask', taskId) || [],
    '/episodes': taskId => query('queryEpisodesByTask', taskId) || []
  }
  const READ_PATHS = Object.keys(READ_ROUTES).concat(['/handoff', '/link-source'])
  // One-click connect surfaces (no auth, no db): the /connect page renders regardless of the
  // kill switch so it can EXPLAIN a disabled door. /connect/token is answered separately and
  // deliberately NOT listed here — an OPTIONS preflight for it must fail (404) so cross-origin
  // pages can never complete a read; its caller is the same-origin /connect page only.
  const CONNECT_PATHS = ['/connect', '/connect/status']
  const KNOWN_PATHS = READ_PATHS.concat(CONNECT_PATHS).concat([CAPTURE_PATH])

  const server = http.createServer((req, res) => {
    Promise.resolve().then(async () => {
      const pathOnly = (req.url || '').split('?')[0]
      // preflight first: browsers send OPTIONS WITHOUT the key header, so it must be answered
      // before the auth/kill-switch gates (it carries no payload and touches nothing db-side)
      if (req.method === 'OPTIONS' && KNOWN_PATHS.includes(pathOnly)) return respond(res, 204)
      // one-click connect page: GET /connect (handshake HTML) + GET /connect/status (live
      // poll payload) + GET /connect/token (nonce-gated endpoint+key for the page). No key,
      // no rows — only the door's enabled flag, bound port and the last successful
      // handshake timestamp, all already exposed by the door identity headers.
      if (req.method === 'GET' && pathOnly === '/connect') return respondHtml(res, 200, connectPageHtml())
      if (req.method === 'GET' && pathOnly === '/connect/status') {
        return respond(res, 200, { enabled: isEnabled(), port: actualPort || basePort, lastAuthAt, version: appVersion })
      }
      if (req.method === 'GET' && pathOnly === '/connect/token') return respondConnectToken(req, res)
      // Browser navigation on the bare endpoints gets the friendly explainer page
      // (before the route-existence 404 so users never see raw JSON in a browser tab).
      if (req.method === 'GET' && (pathOnly === '/' || pathOnly === CAPTURE_PATH) && browserNavigation(req)) {
        return respondHtml(res, 200, captureInfoPageHtml({ enabled: isEnabled(), port: actualPort || basePort }))
      }
      // route existence before the gates (the original ingest door answered 404 pre-auth; the
      // read door keeps that: an unknown path reveals nothing, a known path still gates below)
      const isRead = req.method === 'GET' && (READ_ROUTES[pathOnly] || pathOnly === '/handoff')
      const isLink = req.method === 'POST' && pathOnly === '/link-source'
      // W88 F3: match the query-stripped pathOnly like every sibling route — raw req.url made
      // `POST /capture?v=2` 404 while `GET /tasks?taskId=x` matched fine.
      const isCapture = req.method === 'POST' && pathOnly === CAPTURE_PATH
      if (!((isRead || isLink || isCapture))) return respond(res, 404, { error: 'not found' })
      // kill switch first: a disabled endpoint answers 503 to everything, exposing nothing
      if (!isEnabled()) return respond(res, 503, { error: 'capture endpoint is disabled' })
      // then the handshake — before anything touches the db
      const provided = req.headers[KEY_HEADER.toLowerCase()]
      const expected = getSecret()
      if (!expected || !keysMatch(typeof provided === 'string' ? provided : undefined, expected)) {
        return respond(res, 401, { error: 'missing or invalid ' + KEY_HEADER })
      }
      lastAuthAt = Date.now() // zero-copy connect page's live "connected" signal
      // Security lock guard: an unlocked-only desktop session never leaks or mutates tasks while locked
      if (isLocked()) return respond(res, 423, { error: 'app is locked' })

      if (req.method === 'GET' && READ_ROUTES[pathOnly]) {
        if (!query) return respond(res, 503, { error: 'read door not wired' })
        try {
          const taskId = new URL('http://x' + req.url).searchParams.get('taskId') || ''
          return respond(res, 200, READ_ROUTES[pathOnly](taskId))
        } catch {
          return respond(res, 500, { error: 'read failed' })
        }
      }
      if (req.method === 'GET' && pathOnly === '/handoff') {
        if (!query) return respond(res, 503, { error: 'read door not wired' })
        const taskId = new URL('http://x' + req.url).searchParams.get('taskId') || ''
        if (!taskId) return respond(res, 400, { error: 'taskId required' })
        try {
          const { parseNoteFields } = require('../db-episode-ops.cjs')
          const episodes = (query('queryEpisodesByTask', taskId) || []).map(ep => {
            const f = parseNoteFields(ep && ep.summary) // the SAME round-trip EditPanelWork uses
            return {
              startedAt: ep && ep.startedAt ? new Date(ep.startedAt).toISOString() : '',
              role: (ep && ep.role) || 'human', // W86-F3: real episode role, not hardcoded 'human'
              goal: f.goal,
              outcome: f.outcome,
              nextAction: f.nextAction
            }
          })
          // W86-F3: pass lastVerifiedAt through — normalizeSource needs it to compute freshness;
          // without it every source exported as unknown/unverified.
          const sources = (query('querySourcesByTask', taskId) || []).map(s => ({ level: s.level || 'L0', canonicalUri: s.canonicalUri, lastVerifiedAt: s.lastVerifiedAt }))
          const todos = query('queryTodos', { deleted: 0 }) || []
          const task = todos.find(t => t.taskId === taskId)
          const { buildHandoff } = await import(handoffModuleUrl)
          const h = buildHandoff(episodes, sources, { id: taskId, title: task ? task.taskContent : '' })
          return respond(res, 200, h)
        } catch {
          return respond(res, 500, { error: 'handoff read failed' })
        }
      }
      if (req.method === 'POST' && pathOnly === '/link-source') {
        if (!linkSource) return respond(res, 503, { error: 'link-source not wired' })
        let payload
        try {
          const raw = await readBody(req)
          payload = JSON.parse(raw)
        } catch (e) {
          return respond(res, e.statusCode === 413 ? 413 : 400, { error: e.statusCode === 413 ? 'body too large' : 'invalid JSON body' })
        }
        try {
          const r = linkSource(payload)
          if (!r.ok) return respond(res, r.status || 400, { error: r.error })
          if (r.status === 200) return respond(res, 200, { duplicate: true, sourceRefId: r.sourceRefId })
          if (onMutate) { try { onMutate('link-source') } catch { /* best-effort UI notify */ } }
          return respond(res, 201, { sourceRefId: r.sourceRefId })
        } catch {
          return respond(res, 500, { error: 'link-source failed' })
        }
      }
      if (req.method !== 'POST' || pathOnly !== CAPTURE_PATH) return respond(res, 404, { error: 'not found' })
      let payload
      try {
        const raw = await readBody(req)
        payload = JSON.parse(raw)
      } catch (e) {
        return respond(res, e.statusCode === 413 ? 413 : 400, { error: e.statusCode === 413 ? 'body too large' : 'invalid JSON body' })
      }
      try {
        const r = runIngest(payload)
        if (!r.ok) return respond(res, r.status || 400, { error: r.error })
        if (r.status === 200) return respond(res, 200, { duplicate: true, taskId: r.taskId })
        if (onMutate) { try { onMutate('capture') } catch { /* best-effort UI notify */ } }
        return respond(res, 201, { taskId: r.taskId })
      } catch (e) {
        return respond(res, 500, { error: 'capture ingest failed' })
      }
    }).catch(() => respond(res, 500, { error: 'capture ingest failed' }))
  })

  let actualPort = null
  let bindError = null
  let listening = false
  const ready = new Promise((resolve, reject) => {
    let p = basePort
    let tries = 0
    const listen = () => {
      server.once('error', e => {
        // EADDRINUSE: someone holds the port. EACCES: on Windows a port can also be unusable
        // without a listener (excluded/managed range or security software) — the earlier
        // EADDRINUSE-only gate made the fallback give up with an uncaught error on such boxes
        // (live-repro: 7789 held by the test blocker, 7790 answers EACCES, 7791 binds fine).
        if (e && (e.code === 'EADDRINUSE' || e.code === 'EACCES') && tries < attempts) {
          tries++
          p += 1
          listen()
        } else {
          bindError = String((e && (e.code || e.message)) || e || 'bind failed').slice(0, 120)
          reject(e)
        }
      })
      server.listen(p, CAPTURE_HOST, () => {
        actualPort = server.address().port
        listening = true
        resolve(actualPort)
      })
    }
    listen()
  })

  return {
    server,
    ready,
    get actualPort () { return actualPort },
    get lastAuthAt () { return lastAuthAt },
    /** P0-1 fix: the bind state is tracked (not swallowed) so the settings UI and the
     *  one-click connect handler can tell a live door from a dead port. */
    get listening () { return listening },
    get bindError () { return bindError },
    mintConnectNonce,
    close: () => new Promise(resolve => {
      listening = false
      server.close(resolve)
    })
  }
}

module.exports = { startCaptureServer }
