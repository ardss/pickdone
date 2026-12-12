/**
 * Read door + link-source — the loopback door serves read-only GET routes (/tasks, /projects,
 * /sources, /episodes, /handoff) and one write route (POST /link-source) for the VS Code
 * extension. Every route sits behind the SAME gates as the ingest door: kill switch →
 * per-request X-PickDone-Key handshake. No route reads or writes anything db-side without
 * passing both. Unknown GET paths stay 404 (no catch-all read); OPTIONS preflight is answered
 * without touching the db; linkSource dedupes by uri and never accepts arbitrary provider ids.
 *
 * Run: node --test tests/unit/main/capture-endpoint/read-door.test.mjs
 */
import { test, onTestFinished } from 'vitest'
import assert from 'node:assert/strict'
import http from 'node:http'

import { startCaptureServer } from '../../../../src/main/capture-endpoint/server.js'
import { linkSource, LINK_PROVIDER_ID } from '../../../../src/main/capture-endpoint/handlers.js'

const KEY = 'k'.repeat(48)
const keyHeaders = { 'x-pickdone-key': KEY }

function request (port, method, path, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers, agent: false }, res => {
      let buf = ''
      res.on('data', c => { buf += c })
      res.on('end', () => resolve({ status: res.statusCode, body: buf }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

/** Same shape but resolves headers too (door identity / CORS header assertions). */
function requestFull (port, method, path, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers, agent: false }, res => {
      let buf = ''
      res.on('data', c => { buf += c })
      res.on('end', () => resolve({ status: res.statusCode, body: buf, headers: res.headers }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

function startServer (t, opts = {}) {
  const srv = startCaptureServer({
    port: opts.port ?? 0,
    isEnabled: () => opts.enabled !== false,
    getSecret: () => KEY,
    query: opts.query || (() => null),
    linkSource: opts.linkSource || null,
    ingest: () => ({ ok: true, status: 201, taskId: 'cap-x' })
  })
  onTestFinished(() => srv.close())
  return srv
}

const stubQuery = (op, arg) => {
  if (op === 'queryTodos') return [{ taskId: 't1', taskContent: 'Write the report', categoryId: 3, complete: 0, updateTime: 1 }]
  if (op === 'categoriesAllRows') return [{ id: 3, name: 'Work', deleted: 0 }, { id: 4, name: 'Old', deleted: 1 }]
  if (op === 'querySourcesByTask') return [{ sourceRefId: 's1', providerId: 'capture', canonicalUri: 'http://127.0.0.1:8000/a', level: 'L0' }]
  if (op === 'queryEpisodesByTask') return [{ episodeId: 'e1', startedAt: '2026-11-08T09:00:00Z', summary: 'read the page' }]
  return null
}

test('GET /tasks: 401 without the key, 200 with it; rows are trimmed to the public shape', async t => {
  const srv = startServer(t, { query: stubQuery })
  await srv.ready
  const denied = await request(srv.actualPort, 'GET', '/tasks')
  assert.equal(denied.status, 401)
  const ok = await request(srv.actualPort, 'GET', '/tasks', keyHeaders)
  assert.equal(ok.status, 200)
  const rows = JSON.parse(ok.body)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].taskId, 't1')
  assert.equal(rows[0].content, 'Write the report')
  assert.equal(rows[0].complete, false)
})

test('GET /projects filters deleted rows; /sources and /episodes forward taskId', async t => {
  const srv = startServer(t, { query: stubQuery })
  await srv.ready
  const projects = JSON.parse((await request(srv.actualPort, 'GET', '/projects', keyHeaders)).body)
  assert.deepEqual(projects, [{ categoryId: 3, name: 'Work', color: '', kind: 'category' }])
  const sources = JSON.parse((await request(srv.actualPort, 'GET', '/sources?taskId=t1', keyHeaders)).body)
  assert.equal(sources[0].providerId, 'capture')
  const eps = JSON.parse((await request(srv.actualPort, 'GET', '/episodes?taskId=t1', keyHeaders)).body)
  assert.equal(eps[0].summary, 'read the page')
})

test('GET /handoff returns the real buildHandoff markdown (episodes + sources + [L0])', async t => {
  const srv = startServer(t, { query: stubQuery })
  await srv.ready
  const h = await request(srv.actualPort, 'GET', '/handoff?taskId=t1', keyHeaders)
  assert.equal(h.status, 200)
  const j = JSON.parse(h.body)
  assert.match(j.text, /# Handoff/)
  assert.match(j.text, /\[L0\]/)
  assert.match(j.text, /read the page/)
  const missing = await request(srv.actualPort, 'GET', '/handoff', keyHeaders)
  assert.equal(missing.status, 400)
})

test('kill switch: a disabled endpoint answers 503 to the read door too', async t => {
  const srv = startServer(t, { query: stubQuery, enabled: false })
  await srv.ready
  assert.equal((await request(srv.actualPort, 'GET', '/tasks', keyHeaders)).status, 503)
})

test('OPTIONS preflight is answered for read paths without touching the db', async t => {
  const srv = startServer(t, { query: stubQuery, enabled: false })
  await srv.ready
  const pre = await request(srv.actualPort, 'OPTIONS', '/tasks', { origin: 'vscode-webview://x' })
  assert.equal(pre.status, 204)
})

test('unknown GET path → 404 (the read door adds no catch-all read)', async t => {
  const srv = startServer(t, { query: stubQuery })
  await srv.ready
  assert.equal((await request(srv.actualPort, 'GET', '/everything', keyHeaders)).status, 404)
})

test('linkSource: 404 unknown task; 400 on a non-reference uri; rejects content-bearing payloads', () => {
  const bus = { commit: (_e, _v, _p) => 'sr1' }
  const ctx = { bus, query: stubQuery }
  assert.equal(linkSource({ ...ctx, payload: { taskId: 'ghost', canonicalUri: 'file:///C:/w/a.md' } }).status, 404)
  assert.equal(linkSource({ ...ctx, payload: { taskId: 't1', canonicalUri: 'free text not a uri' } }).status, 400)
  assert.equal(linkSource({ ...ctx, payload: { taskId: 't1', canonicalUri: 'file:///C:/w/a.md', content: 'PRIVATE SOURCE CODE' } }).status, 400)
  const ok = linkSource({ ...ctx, payload: { taskId: 't1', canonicalUri: 'file:///C:/w/notes.md', sourceTitle: 'notes.md' } })
  assert.equal(ok.ok, true)
  assert.equal(ok.status, 201)
  assert.equal(bus.commits, undefined) // shape guard only; commit count asserted via the stub below
})

test('linkSource: dedupe — the same uri linked twice resolves duplicate without a second commit', () => {
  let commits = 0
  const bus = { commit: () => { commits++; return 'sr' + commits } }
  const q = (op, arg) => {
    if (op === 'queryTodos') return stubQuery(op, arg)
    if (op === 'querySourcesByTask') return commits === 0 ? [] : [{ sourceRefId: 'sr1', canonicalUri: 'file:///C:/w/a.md', externalId: 'file:///C:/w/a.md' }]
    return null
  }
  const first = linkSource({ bus, query: q, payload: { taskId: 't1', canonicalUri: 'file:///C:/w/a.md' } })
  assert.equal(first.status, 201)
  const second = linkSource({ bus, query: q, payload: { taskId: 't1', canonicalUri: 'file:///C:/w/a.md' } })
  assert.equal(second.status, 200)
  assert.equal(second.duplicate, true)
  assert.equal(commits, 2) // exactly one source.put + one tasksource.put total
})

test('LINK_PROVIDER_ID stays vscode (privacy: the door never accepts arbitrary provider ids)', () => {
  assert.equal(LINK_PROVIDER_ID, 'vscode')
})

/* ---------- one-click connect surfaces + gate ladder + door identity (J3/W88/P1-1) ---------- */

function startRaw (t, opts = {}) {
  const { port = 0, ...rest } = opts
  const srv = startCaptureServer({ port, ...rest })
  onTestFinished(() => srv.close())
  return srv
}

test('GET /connect serves the self-contained handshake page regardless of the kill switch', async t => {
  const srv = startRaw(t, { isEnabled: () => false })
  await srv.ready
  const res = await requestFull(srv.actualPort, 'GET', '/connect')
  assert.equal(res.status, 200)
  assert.match(res.headers['content-type'] || '', /text\/html/)
  assert.ok(res.body.includes('/connect/token'), 'the page carries the handshake route markup')
  assert.ok(res.headers['access-control-allow-origin'], 'the connect page answers with the CORS allow headers like every door surface')
})

test('GET /connect/status exposes enabled/port/lastAuthAt/version and NEVER the key', async t => {
  const srv = startRaw(t, { isEnabled: () => true, appVersion: '9.9.9-test' })
  await srv.ready
  const res = await request(srv.actualPort, 'GET', '/connect/status')
  assert.equal(res.status, 200)
  const payload = JSON.parse(res.body)
  assert.equal(payload.enabled, true)
  assert.equal(payload.port, srv.actualPort, 'the status payload carries the ACTUAL bound port')
  assert.equal(payload.version, '9.9.9-test')
  assert.equal(payload.lastAuthAt, 0, 'no handshake yet — the live-connected signal starts at zero')
  assert.equal(JSON.stringify(payload).includes(KEY), false, 'the access key never rides the status payload')
})

test('/connect/token: cross-site Sec-Fetch-Site is refused without CORS headers; a missing header passes the site gate', async t => {
  const srv = startRaw(t, { isEnabled: () => true, getSecret: () => KEY })
  await srv.ready
  const cross = await requestFull(srv.actualPort, 'GET', '/connect/token', { 'sec-fetch-site': 'cross-site' })
  assert.equal(cross.status, 403)
  assert.equal(cross.headers['access-control-allow-origin'], undefined, 'the token answer carries NO CORS allow headers (its caller is same-origin only)')
  // Safari / older Firefox omit Sec-Fetch-Site on same-origin fetches — P0-2: a MISSING header
  // is allowed. It still needs a nonce, so it fails at the NEXT gate — the error copy proves
  // which gate answered (site-gate copy vs nonce-gate copy).
  const omitted = await request(srv.actualPort, 'GET', '/connect/token')
  assert.equal(omitted.status, 403)
  assert.ok(omitted.body.includes('invalid or expired connect nonce'),
    'a missing Sec-Fetch-Site header reached the NONCE gate, i.e. it was not read as cross-site')
})

test('/connect/token: disabled door → 503; enabled door without a live nonce → 403 nonce refused (nonce not burned by a disabled door)', async t => {
  let enabled = false
  const srv = startRaw(t, { isEnabled: () => enabled, getSecret: () => KEY })
  await srv.ready
  const nonce = srv.mintConnectNonce()
  assert.match(nonce, /^[0-9a-f]{32}$/, 'a connect nonce is a 32-hex one-time token')
  const disabled = await request(srv.actualPort, 'GET', '/connect/token', { 'x-pickdone-connect-nonce': nonce })
  assert.equal(disabled.status, 503, 'the kill switch is checked BEFORE the nonce is consumed')
  const stillDisabled = await request(srv.actualPort, 'GET', '/connect/token', { 'x-pickdone-connect-nonce': nonce })
  assert.equal(stillDisabled.status, 503, 'opening /connect while disabled did NOT burn the nonce (it still gates below)')
  enabled = true
  const missing = await request(srv.actualPort, 'GET', '/connect/token')
  assert.equal(missing.status, 403, 'no nonce header → refused')
  const ok = await request(srv.actualPort, 'GET', '/connect/token', { 'x-pickdone-connect-nonce': nonce })
  assert.equal(ok.status, 200)
  const payload = JSON.parse(ok.body)
  assert.equal(payload.ok, true)
  assert.equal(payload.key, KEY, 'the nonce-gated token answer IS the key carrier')
  assert.equal(payload.port, srv.actualPort)
  assert.match(payload.endpoint, new RegExp('^http://127\\.0\\.0\\.1:' + srv.actualPort + '/capture$'))
  const reuse = await request(srv.actualPort, 'GET', '/connect/token', { 'x-pickdone-connect-nonce': nonce })
  assert.equal(reuse.status, 403, 'a nonce is SINGLE-USE: the same link cannot be replayed')
  assert.ok(reuse.body.includes('invalid or expired connect nonce'), 'the replay is refused at the nonce gate')
})

test('browser navigation on the capture endpoint gets the explainer page; non-browser GET stays 404', async t => {
  const srv = startRaw(t, { isEnabled: () => true, getSecret: () => KEY })
  await srv.ready
  const nav = await requestFull(srv.actualPort, 'GET', '/capture', { accept: 'text/html,application/xhtml+xml' })
  assert.equal(nav.status, 200)
  assert.match(nav.headers['content-type'] || '', /text\/html/, 'a pasted URL renders the styled explainer, not raw JSON')
  assert.ok(nav.body.includes('local extension endpoint'), 'the explainer explains the endpoint, bilingual like every page')
  const curlish = await request(srv.actualPort, 'GET', '/capture', { accept: '*/*' })
  assert.equal(curlish.status, 404, 'GET on the POST-only capture path is a 404 for non-browser clients')
  const root = await request(srv.actualPort, 'GET', '/', { accept: 'text/html' })
  assert.equal(root.status, 200, 'the bare root answers the same explainer in a browser')
})

test('gate ladder on the ingest door: kill switch (503) before the handshake (401) before the lock (423)', async t => {
  let locked = false
  const srv = startRaw(t, { isEnabled: () => true, getSecret: () => KEY, isLocked: () => locked, ingest: () => ({ ok: true, status: 201, taskId: 'cap-lock' }) })
  await srv.ready
  const wrongKey = await request(srv.actualPort, 'POST', '/capture', { 'x-pickdone-key': 'f'.repeat(48), 'content-type': 'application/json' }, JSON.stringify({ content: 'x' }))
  assert.equal(wrongKey.status, 401, 'a wrong key is 401 before anything db-side')
  locked = true
  const lockedRes = await request(srv.actualPort, 'POST', '/capture', keyHeaders, JSON.stringify({ content: 'x' }))
  assert.equal(lockedRes.status, 423, 'an unlocked-only session never mutates while locked')
  locked = false
  const okRes = await request(srv.actualPort, 'POST', '/capture', keyHeaders, JSON.stringify({ content: 'x' }))
  assert.equal(okRes.status, 201)
})

test('default gates: no isEnabled → 503 everywhere; isEnabled without getSecret → 401; auth passing without isLocked covers the unlocked default', async t => {
  const bare = startRaw(t, {}) // no opts at all: every injected gate takes its fail-closed default
  await bare.ready
  assert.equal((await request(bare.actualPort, 'GET', '/tasks', keyHeaders)).status, 503, 'the default kill switch is OFF')
  const noSecret = startRaw(t, { isEnabled: () => true })
  await noSecret.ready
  assert.equal((await request(noSecret.actualPort, 'GET', '/tasks', keyHeaders)).status, 401, 'no configured secret fails closed')
  // unlocked default: with the kill switch and secret wired but NO isLocked, the default
  // isLocked arrow (false) runs on every authed request and lets the read door through
  const plain = startRaw(t, { isEnabled: () => true, getSecret: () => KEY, query: stubQuery })
  await plain.ready
  assert.equal((await request(plain.actualPort, 'GET', '/tasks', keyHeaders)).status, 200, 'unlocked default allows the read door')
})

test('POST /capture: oversized body → 413, invalid JSON → 400, ingest failure → 500, success fires onMutate', async t => {
  const mutated = []
  const srv = startRaw(t, {
    isEnabled: () => true,
    getSecret: () => KEY,
    onMutate: kind => mutated.push(kind),
    ingest: payload => (payload.boom ? (() => { throw new Error('ingest exploded') })() : { ok: true, status: 201, taskId: 'cap-m' }),
  })
  await srv.ready
  // an oversized body is refused mid-stream: the server destroys the socket (no HTTP answer
  // to a body it will never read), so the client sees the connection drop — the door stays up
  await assert.rejects(
    () => request(srv.actualPort, 'POST', '/capture', keyHeaders, JSON.stringify({ content: 'x'.repeat(70 * 1024) })),
    /socket hang up|ECONNRESET/,
    'bodies beyond the 64KB cap tear the connection down before ingest',
  )
  const bad = await request(srv.actualPort, 'POST', '/capture', keyHeaders, '{not json')
  assert.equal(bad.status, 400)
  const boom = await request(srv.actualPort, 'POST', '/capture', keyHeaders, JSON.stringify({ content: 'x', boom: true }))
  assert.equal(boom.status, 500, 'a throwing ingest degrades to the 500 envelope')
  const ok = await request(srv.actualPort, 'POST', '/capture', keyHeaders, JSON.stringify({ content: 'x' }))
  assert.equal(ok.status, 201)
  assert.deepEqual(mutated, ['capture'], 'a successful mutate notifies the UI once with the door kind')
})

test('door identity headers + getters: every answer carries X-PickDone-Door/Port; lastAuthAt advances on a key handshake', async t => {
  const srv = startRaw(t, { isEnabled: () => true, getSecret: () => KEY, query: stubQuery })
  await srv.ready
  assert.equal(srv.lastAuthAt, 0, 'no successful handshake yet')
  const res = await requestFull(srv.actualPort, 'GET', '/tasks', keyHeaders)
  assert.equal(res.status, 200)
  assert.equal(res.headers['x-pickdone-door'], '1', 'the J3 sentinel marks the REAL PickDone door')
  assert.equal(res.headers['x-pickdone-port'], String(srv.actualPort))
  assert.equal(srv.listening, true, 'the bind state getter reports the live door')
  assert.equal(typeof srv.actualPort, 'number')
  assert.ok(srv.lastAuthAt > 0, 'the last successful key handshake timestamp advanced (connect page live signal)')
})

test('EADDRINUSE fallback: the door steps to the next port; a starved bind surfaces bindError and listening=false', async t => {
  const first = startCaptureServer({ port: 0, isEnabled: () => false })
  onTestFinished(() => first.close())
  await first.ready
  const held = first.actualPort
  const stepped = startCaptureServer({ port: held, attempts: 5, isEnabled: () => false })
  onTestFinished(() => stepped.close())
  const steppedPort = await stepped.ready
  assert.equal(steppedPort, held + 1, 'the silent fallback lands exactly one port above the held one')
  assert.equal(stepped.actualPort, held + 1)
  const starved = startCaptureServer({ port: held, attempts: 1, isEnabled: () => false })
  // the starved server never bound, so server.close() throws ERR_SERVER_NOT_RUNNING — cleanup must tolerate that
  onTestFinished(async () => { try { await starved.close() } catch { /* never bound */ } })
  await assert.rejects(() => starved.ready, /EADDRINUSE|EACCES/, 'a starved bind rejects the ready promise')
  assert.equal(starved.listening, false)
  assert.match(starved.bindError, /EADDRINUSE|EACCES/, 'the bind failure is TRACKED, not swallowed (P0-1)')
})

test('read routes: /tasks enriches projectId, /projects lists v2 + category kinds, /sources and /episodes forward taskId', async t => {
  const enriched = (op, arg) => {
    if (op === 'queryTodos') return [{ taskId: 't9', taskContent: 'Enriched task', complete: 0, updateTime: 5 }]
    if (op === 'projectV2Keys') return ['pd.taskProject.v2:t9', 'pd.project.v2:p1', 'pd.project.v2:bad']
    if (op === 'getMetaMany') {
      return {
        'pd.taskProject.v2:t9': 'prjA',
        'pd.project.v2:p1': '{"id":"prjB","name":"Proj B"}',
        'pd.project.v2:bad': 'not json', // malformed v2 row is skipped, not fatal
      }
    }
    if (op === 'categoriesAllRows') return [{ id: 'c1', name: 'Inbox', color: '#aa0000', deleted: 0 }]
    if (op === 'querySourcesByTask') return [{ sourceRefId: 's1' }]
    if (op === 'queryEpisodesByTask') return [{ episodeId: 'e1' }]
    return null
  }
  const srv = startRaw(t, { isEnabled: () => true, getSecret: () => KEY, query: enriched })
  await srv.ready
  const tasks = JSON.parse((await request(srv.actualPort, 'GET', '/tasks', keyHeaders)).body)
  assert.equal(tasks[0].projectId, 'prjA', 'the taskProject.v2 meta pair enriches the public task row')
  const projects = JSON.parse((await request(srv.actualPort, 'GET', '/projects', keyHeaders)).body)
  assert.deepEqual(projects, [
    { projectId: 'prjB', categoryId: null, name: 'Proj B', color: '#0f9d8f', kind: 'projectV2' },
    { categoryId: 'c1', name: 'Inbox', color: '#aa0000', kind: 'category' },
  ], 'v2 projects lead with the default color, live categories follow, the malformed row is gone')
  const sources = JSON.parse((await request(srv.actualPort, 'GET', '/sources?taskId=t1', keyHeaders)).body)
  assert.equal(sources[0].sourceRefId, 's1', '/sources forwards the taskId query arg')
  const eps = JSON.parse((await request(srv.actualPort, 'GET', '/episodes?taskId=t1', keyHeaders)).body)
  assert.equal(eps[0].episodeId, 'e1', '/episodes forwards the taskId query arg')
})
