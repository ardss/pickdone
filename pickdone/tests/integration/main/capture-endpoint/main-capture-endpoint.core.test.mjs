// Consolidated unit suite (main/capture-endpoint, 5 pure modules).
import { afterAll, describe, test } from 'vitest'
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { DEFAULT_CAPTURE_ENDPOINT as __u0_EXT_ENDPOINT } from "../../../../extension/shared/endpoint-contract.js"
import { ingestCapture as __u1_ingestCapture, META_TASK_LINK_PREFIX as __u1_META_TASK_LINK_PREFIX, CAPTURE_PROVIDER_ID as __u1_CAPTURE_PROVIDER_ID } from "../../../../src/main/capture-endpoint/handlers.js"
import { createBus as __u1_createBus } from "../../../../src/main/command-bus.js"
import __u1_manifest from "../../../../src/main/command-manifest.js"
import __u2_http from "node:http"
import { startCaptureServer as __u2_startCaptureServer } from "../../../../src/main/capture-endpoint/server.js"
import { encryptSecretValue as __u3_encryptSecretValue, decryptSecretValue as __u3_decryptSecretValue, migrateSecret as __u3_migrateSecret, SECRET_ENC_PREFIX as __u3_SECRET_ENC_PREFIX } from "../../../../src/main/capture-endpoint/index.js"
import { generateKey as __u4_generateKey, keysMatch as __u4_keysMatch, KEY_HEADER as __u4_KEY_HEADER } from "../../../../src/main/capture-endpoint/secret.js"

describe("contract", () => {
  const EXT_ENDPOINT = __u0_EXT_ENDPOINT
  const require = createRequire(import.meta.url)
  const { DEFAULT_CAPTURE_ENDPOINT: MAIN_ENDPOINT, CAPTURE_HOST, CAPTURE_PORT, CAPTURE_PATH } =
    require('../../../../src/main/capture-endpoint/contract.cjs')

  test('contract: extension and main declare the SAME default endpoint', () => {
    assert.equal(EXT_ENDPOINT, MAIN_ENDPOINT)
  })

  test('contract: the shared literal is the real server surface (127.0.0.1:7789 + POST /capture)', () => {
    assert.equal(MAIN_ENDPOINT, 'http://127.0.0.1:7789/capture')
    assert.equal(CAPTURE_HOST, '127.0.0.1') // loopback ONLY, never 0.0.0.0
    assert.equal(CAPTURE_PORT, 7789)
    assert.equal(CAPTURE_PATH, '/capture')
  })
})

describe("handlers", () => {
  const ingestCapture = __u1_ingestCapture
  const META_TASK_LINK_PREFIX = __u1_META_TASK_LINK_PREFIX
  const CAPTURE_PROVIDER_ID = __u1_CAPTURE_PROVIDER_ID
  const createBus = __u1_createBus
  const manifest = __u1_manifest
  /* ---------- harness: a fake db layer + a REAL bus over it ---------- */

  function makeHarness () {
    const ops = []
    const meta = new Map()
    let srcSeq = 0
    const dbCall = (op, params) => {
      ops.push([op, params])
      if (op === 'setMeta') { meta.set(params[0], String(params[1])); return true }
      if (op === 'setMetaMany') { for (const [k, v] of params) meta.set(String(k), String(v)); return params.length }
      // merged tree: capture.ingest routes through its own op (captureIngest) which delegates to the
      // same setMetaMany impl — the manifest's one-op-one-command invariant is shared with meta.putMany.
      if (op === 'captureIngest') { for (const [k, v] of params) meta.set(String(k), String(v)); return params.length }
      if (op === 'getMeta') return meta.has(params) ? meta.get(params) : null
      if (op === 'upsert') return true
      if (op === 'sourcePut') {
        assert.equal(params.providerId, CAPTURE_PROVIDER_ID)
        return 'src_test_' + (++srcSeq) // the S1 op returns the minted sourceRef id
      }
      if (op === 'taskSourcePut') return 'tsl_test_' + srcSeq
      throw new Error('fake db: unexpected op ' + op)
    }
    const bus = createBus(dbCall)
    return { ops, meta, bus, getMeta: k => (meta.has(k) ? meta.get(k) : null) }
  }

  const GOOD = { content: 'Read the sync design doc', dedupeFingerprint: 'fp-abc-1', sourceUrl: 'https://example.com/doc', sourceTitle: 'Design doc' }

  test('manifest: the capture internal row exists, is internal, and routes to captureIngest', () => {
    const row = manifest.COMMANDS['capture.ingest']
    assert.ok(row, 'capture.ingest manifest row exists')
    assert.equal(row.internal, true, 'capture.ingest is internal (never renderer-reachable)')
    // merged tree: dedicated op (delegates to the same setMetaMany impl) so the manifest's
    // one-op-one-command invariant holds alongside the W33 meta.putMany row.
    assert.equal(row.op, 'captureIngest')
    assert.equal(manifest.OP_TO_COMMAND.captureIngest, 'capture.ingest', 'op reverse-index routes captureIngest to the capture row')
  })

  test('valid payload: task lands via todo.put in INBOX shape (no category, no scheduled day)', () => {
    const h = makeHarness()
    const r = ingestCapture({ bus: h.bus, getMeta: h.getMeta, payload: GOOD })
    assert.equal(r.ok, true)
    assert.equal(r.status, 201)
    const todoCommits = h.ops.filter(([op]) => op === 'upsert')
    assert.equal(todoCommits.length, 1, 'exactly one todo row written')
    const t = todoCommits[0][1]
    assert.equal(t.taskContent, GOOD.content)
    assert.equal(t.categoryId, 0, 'inbox mode: no category')
    assert.equal(t.todoTime, 0, 'inbox mode: unscheduled')
    assert.equal(t.dayStart, 0, 'inbox mode: no scheduled day')
    assert.match(t.taskId, /^cap-[0-9a-f]{16}$/)
  })

  test('valid payload: SourceRef + TaskSourceLink land via the S1 internal rows', () => {
    const h = makeHarness()
    const r = ingestCapture({ bus: h.bus, getMeta: h.getMeta, payload: GOOD })
    const src = h.ops.find(([op]) => op === 'sourcePut')
    assert.ok(src, 'source.put row was committed (source_refs)')
    assert.equal(src[1].providerId, CAPTURE_PROVIDER_ID)
    assert.equal(src[1].externalId, 'https://example.com/doc', 'the URL is the external id')
    assert.equal(src[1].title, 'Design doc')
    const link = h.ops.find(([op]) => op === 'taskSourcePut')
    assert.ok(link, 'tasksource.put row was committed (task_source_links)')
    assert.equal(link[1].taskId, r.taskId)
    assert.match(link[1].sourceRefId, /^src_test_\d+$/, 'link points at the minted source ref id')
  })

  test('valid payload: the capture.ingest row carries the dedupe index pair', () => {
    const h = makeHarness()
    const r = ingestCapture({ bus: h.bus, getMeta: h.getMeta, payload: GOOD })
    const ingestOp = h.ops.find(([op]) => op === 'captureIngest')
    assert.ok(ingestOp, 'dedupe pair committed through the capture.ingest row (captureIngest op)')
    const pairs = Object.fromEntries(ingestOp[1])
    const linked = JSON.parse(pairs[META_TASK_LINK_PREFIX + 'fp-abc-1'])
    assert.equal(linked.taskId, r.taskId)
    assert.ok(linked.sourceRefId, 'the pair carries the sourceRef id too')
  })

  test('same dedupeFingerprint re-sent: 200 duplicate, NO second task/source/link row', () => {
    const h = makeHarness()
    const first = ingestCapture({ bus: h.bus, getMeta: h.getMeta, payload: GOOD })
    assert.equal(first.status, 201)
    const writesAfterFirst = h.ops.length
    const second = ingestCapture({ bus: h.bus, getMeta: h.getMeta, payload: GOOD })
    assert.equal(second.status, 200)
    assert.equal(second.duplicate, true)
    assert.equal(second.taskId, first.taskId, 'the duplicate resolves to the original task')
    assert.equal(h.ops.length, writesAfterFirst, 'a duplicate capture writes NOTHING')
    assert.equal(h.ops.filter(([op]) => op === 'upsert').length, 1, 'no second row')
  })

  test('invalid payloads are rejected with no bus write at all', () => {
    const bad = [
      {}, // no content
      { content: '   ' }, // blank content
      { content: 'x'.repeat(5001) }, // oversized content
      { content: 'ok', dedupeFingerprint: 'bad fp with spaces and 中文' }, // fp charset
      { content: 'ok', sourceUrl: 'javascript:alert(1)' }, // non-http scheme
      { content: 'ok', sourceTitle: 't'.repeat(501) }, // oversized title
      { content: 'ok', dueDay: '2026-02-31' }, // impossible calendar date
      { content: 'ok', dueDay: '12/04/2026' }, // bad date format
      { content: 'ok', estimateMinutes: 0 }, // non-positive minutes
      { content: 'ok', estimateMinutes: 1441 }, // exceeds 24h cap
      { content: 'ok', estimateMinutes: 12.5 } // non-integer minutes
    ]
    for (const payload of bad) {
      const h = makeHarness()
      const r = ingestCapture({ bus: h.bus, getMeta: h.getMeta, payload })
      assert.equal(r.ok, false, 'payload rejected: ' + JSON.stringify(payload).slice(0, 60))
      assert.equal(r.status, 400)
      assert.equal(h.ops.length, 0, 'no db write for the rejected payload')
    }
  })

  test('scheduled payload: dueDay sets dayStart/todoTime and estimateMinutes writes tomatoEstimateState', () => {
    const h = makeHarness()
    const r = ingestCapture({
      bus: h.bus,
      getMeta: h.getMeta,
      payload: {
        content: 'Watch deep-dive talk',
        dedupeFingerprint: 'fp-sched-1',
        sourceUrl: 'https://www.bilibili.com/video/BV1xx411c7mD',
        dueDay: '2026-12-04',
        estimateMinutes: 45
      }
    })
    assert.equal(r.status, 201)
    const expectedStart = new Date(2026, 11, 4, 0, 0, 0, 0).getTime()
    const t = h.ops.find(([op]) => op === 'upsert')[1]
    assert.equal(t.dayStart, expectedStart)
    assert.equal(t.todoTime, expectedStart)
    assert.equal(h.meta.get('tomatoEstimateState:' + r.taskId), '2', '45 min -> 2 pomodoro units')
    assert.ok(Number(h.meta.get('tomatoEstimateStateAt')) > 0, 'estimate timestamp stamped')
  })

  test('payload without a fingerprint still creates task + SourceRef + link (no dedupe pair)', () => {
    const h = makeHarness()
    const r = ingestCapture({ bus: h.bus, getMeta: h.getMeta, payload: { content: 'quick note' } })
    assert.equal(r.status, 201)
    assert.ok(h.ops.find(([op]) => op === 'sourcePut'), 'SourceRef still written')
    assert.ok(h.ops.find(([op]) => op === 'taskSourcePut'), 'TaskSourceLink still written')
    assert.equal(h.ops.some(([op]) => op === 'setMetaMany'), false, 'no dedupe pair without a fingerprint')
  })

  test('capture row must stay INTERNAL (never renderer-reachable, no facade row)', () => {
    const row = manifest.COMMANDS['capture.ingest']
    assert.equal(row.internal, true)
  })
})

describe("handoff-role-freshness", () => {
  const http = __u2_http
  const startCaptureServer = __u2_startCaptureServer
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
    afterAll(() => srv.close())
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
})

describe("secret-store", () => {
  const encryptSecretValue = __u3_encryptSecretValue
  const decryptSecretValue = __u3_decryptSecretValue
  const migrateSecret = __u3_migrateSecret
  const SECRET_ENC_PREFIX = __u3_SECRET_ENC_PREFIX
  const KEY = 'a'.repeat(48)

  /** Stub shape 1: a working OS keyring. */
  function workingSafeStorage () {
    return {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from('enc::' + plain, 'utf8'),
      decryptString: (buf) => Buffer.from(buf).toString('utf8').slice('enc::'.length)
    }
  }

  /** Stub shape 2: safeStorage present but the OS keyring is unavailable. */
  function brokenSafeStorage () {
    return {
      isEncryptionAvailable: () => false,
      encryptString: () => { throw new Error('no keyring') },
      decryptString: () => { throw new Error('no keyring') }
    }
  }

  test('encrypt/decrypt round-trip with a working safeStorage', () => {
    const ss = workingSafeStorage()
    const stored = encryptSecretValue(KEY, ss)
    assert.notEqual(stored, KEY) // never plaintext at rest
    assert.ok(stored.startsWith(SECRET_ENC_PREFIX))
    assert.equal(decryptSecretValue(stored, ss), KEY)
  })

  test('fallback: no safeStorage → stored plaintext, read returns it unchanged', () => {
    assert.equal(encryptSecretValue(KEY, null), KEY)
    assert.equal(decryptSecretValue(KEY, null), KEY)
    // an encrypted value WITHOUT a keyring must fail closed (null), never leak the blob as key
    assert.equal(decryptSecretValue(SECRET_ENC_PREFIX + 'Zm9v', null), null)
  })

  test('fallback: broken keyring (isEncryptionAvailable false) → plaintext at rest, readable', () => {
    const ss = brokenSafeStorage()
    assert.equal(encryptSecretValue(KEY, ss), KEY)
    assert.equal(decryptSecretValue(KEY, ss), KEY)
  })

  test('corrupt encrypted blob decrypts to null (fail closed)', () => {
    const ss = workingSafeStorage()
    ss.decryptString = () => { throw new Error('bad blob') }
    assert.equal(decryptSecretValue(SECRET_ENC_PREFIX + 'not-valid', ss), null)
  })

  test('migrateSecret: plaintext row + working keyring → re-written encrypted', () => {
    const ss = workingSafeStorage()
    const written = []
    migrateSecret({
      read: () => KEY,
      write: (v) => written.push(v),
      safeStorage: ss
    })
    assert.equal(written.length, 1)
    assert.ok(written[0].startsWith(SECRET_ENC_PREFIX))
    assert.equal(decryptSecretValue(written[0], ss), KEY)
  })

  test('migrateSecret: no keyring or already-encrypted or missing row → no write', () => {
    const writes = []
    migrateSecret({ read: () => KEY, write: v => writes.push(v), safeStorage: null })
    migrateSecret({ read: () => SECRET_ENC_PREFIX + 'x', write: v => writes.push(v), safeStorage: workingSafeStorage() })
    migrateSecret({ read: () => null, write: v => writes.push(v), safeStorage: workingSafeStorage() })
    assert.equal(writes.length, 0)
  })
})

describe("secret", () => {
  const generateKey = __u4_generateKey
  const keysMatch = __u4_keysMatch
  const KEY_HEADER = __u4_KEY_HEADER
  test('generateKey mints a 48-char lowercase-hex key', () => {
    const k = generateKey()
    assert.match(k, /^[0-9a-f]{48}$/)
  })

  test('generateKey never repeats (entropy sanity over 64 draws)', () => {
    const seen = new Set()
    for (let i = 0; i < 64; i++) seen.add(generateKey())
    assert.equal(seen.size, 64)
  })

  test('keysMatch: exact key matches', () => {
    const k = generateKey()
    assert.equal(keysMatch(k, k), true)
  })

  test('keysMatch: wrong key, missing header, empty string all reject', () => {
    const k = generateKey()
    assert.equal(keysMatch(generateKey(), k), false, 'a different valid-shape key must not match')
    assert.equal(keysMatch(undefined, k), false, 'missing header rejects')
    assert.equal(keysMatch(null, k), false)
    assert.equal(keysMatch('', k), false, 'empty header rejects')
    assert.equal(keysMatch(k, null), false, 'no configured secret fails closed')
    assert.equal(keysMatch(k, ''), false)
  })

  test('keysMatch is length-safe: short/long forgeries reject without throwing', () => {
    const k = generateKey()
    assert.equal(keysMatch('a', k), false)
    assert.equal(keysMatch(k + k, k), false)
    assert.doesNotThrow(() => keysMatch('x'.repeat(1000), k))
  })

  test('the handshake header is exactly X-PickDone-Key', () => {
    assert.equal(KEY_HEADER, 'X-PickDone-Key')
  })
})
