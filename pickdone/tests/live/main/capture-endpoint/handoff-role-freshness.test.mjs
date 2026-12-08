/* GET /handoff must pass through the REAL episode role (not a hardcoded 'human') and the
 * source lastVerifiedAt (so normalizeSource can compute freshness instead of exporting every
 * source as unknown/unverified).
 * Harness: the real capture server driven by a pure-Node http client.
 * Run: node --test tests/unit/main/capture-endpoint/handoff-role-freshness.test.mjs
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

import { startCaptureServer } from '../../../../src/main/capture-endpoint/server.js'

const KEY = 'k'.repeat(48)
const keyHeaders = { 'x-pickdone-key': KEY }
const VERIFIED_AT = Date.now() - 60 * 1000 // verified a minute ago → fresh

function request (port, method, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, res => {
      let buf = ''
      res.on('data', c => { buf += c })
      res.on('end', () => resolve({ status: res.statusCode, body: buf }))
    })
    req.on('error', reject)
    req.end()
  })
}

const stubQuery = (op, arg) => {
  if (op === 'queryTodos') return [{ taskId: 't1', taskContent: 'Write the report', complete: 0 }]
  if (op === 'querySourcesByTask') {
    return [{ sourceRefId: 's1', providerId: 'web', canonicalUri: 'https://example.com/a', level: 'L1', lastVerifiedAt: VERIFIED_AT }]
  }
  if (op === 'queryEpisodesByTask') {
    return [
      { episodeId: 'e1', startedAt: '2026-11-08T09:00:00Z', role: 'agent', summary: 'goal: read' },
      { episodeId: 'e2', startedAt: '2026-11-08T09:05:00Z', role: 'human', summary: 'goal: write' }
    ]
  }
  return null
}

test('/handoff exports real episode roles and per-source verification freshness', async () => {
  const srv = startCaptureServer({
    port: 0,
    isEnabled: () => true,
    getSecret: () => KEY,
    query: stubQuery,
    linkSource: null,
    ingest: () => ({ ok: true, status: 201, taskId: 'cap-x' })
  })
  after(() => srv.close())
  await srv.ready
  const res = await request(srv.actualPort, 'GET', '/handoff?taskId=t1', keyHeaders)
  assert.equal(res.status, 200)
  const payload = JSON.parse(res.body)
  const json = payload.json
  const roles = json.episodes.map(e => e.role)
  assert.deepEqual(roles, ['agent', 'human'], 'episode roles pass through verbatim (no hardcoded human)')
  const src = json.sources[0]
  assert.equal(src.lastVerifiedAt, VERIFIED_AT, 'lastVerifiedAt rides through to normalizeSource')
  assert.equal(src.freshness, 'fresh', 'a recently verified source is exported as fresh, not unknown')
})
