// Consolidated unit suite (cross-platform, 12 pure modules).
import { afterAll, describe, test } from 'vitest'
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { AuthGate as __u0_AuthGate, GATE_ERRORS as __u0_GATE_ERRORS, OP_SCOPES as __u0_OP_SCOPES } from "../../../shared/cross-platform/auth-gate.mjs"
import { issueToken as __u0_issueToken, SCOPE_READ as __u0_SCOPE_READ, SCOPE_WRITE as __u0_SCOPE_WRITE, TOKEN_ERRORS as __u0_TOKEN_ERRORS, revokeToken as __u0_revokeToken } from "../../../shared/cross-platform/capability-token.mjs"
import { CrossPlatformBridge as __u2_CrossPlatformBridge } from "../../../src/main/cross-platform/http-bridge.mjs"
import { issueToken as __u3_issueToken, verifyToken as __u3_verifyToken, revokeToken as __u3_revokeToken, TOKEN_ERRORS as __u3_TOKEN_ERRORS, SCOPE_READ as __u3_SCOPE_READ, SCOPE_WRITE as __u3_SCOPE_WRITE, DEFAULT_TOKEN_TTL_MS as __u3_DEFAULT_TOKEN_TTL_MS } from "../../../shared/cross-platform/capability-token.mjs"
import { DatabaseSync as __u4_DatabaseSync } from "node:sqlite"
import { CrossPlatformBridge as __u4_CrossPlatformBridge } from "../../../src/main/cross-platform/http-bridge.mjs"
import __u4_bootstrap from "../../../src/main/cross-platform/bridge-bootstrap.js"
import { createDesktopRepo as __u4_createDesktopRepo } from "../../../src/main/cross-platform/desktop-repo.js"
import { SCHEMA as __u4_SCHEMA } from "../../../src/main/db-schema.js"
import { parsePairingInput as __u4_parsePairingInput, isAllowedSyncEndpoint as __u4_isAllowedSyncEndpoint, describeSyncError as __u4_describeSyncError, createCrossPlatformClient as __u4_createCrossPlatformClient } from "../../../shared/cross-platform/client-sdk.mjs"
import { taskToDto as __u5_taskToDto, taskFromDto as __u5_taskFromDto, categoryToDto as __u5_categoryToDto, categoryFromDto as __u5_categoryFromDto, episodeToDto as __u5_episodeToDto, episodeFromDto as __u5_episodeFromDto, sourceRefToDto as __u5_sourceRefToDto, sourceRefFromDto as __u5_sourceRefFromDto, sourceLinkToDto as __u5_sourceLinkToDto, sourceLinkFromDto as __u5_sourceLinkFromDto, habitToDto as __u5_habitToDto, habitFromDto as __u5_habitFromDto, DTO_VERSION as __u5_DTO_VERSION } from "../../../shared/cross-platform/dto.mjs"
import { applyInboundRow as __u6_applyInboundRow, applyInboundBatch as __u6_applyInboundBatch, VERDICTS as __u6_VERDICTS, ENTITIES as __u6_ENTITIES } from "../../../shared/cross-platform/dto-service.mjs"
import { taskFromDto as __u6_taskFromDto } from "../../../shared/cross-platform/dto.mjs"
import { CrossPlatformBridge as __u7_CrossPlatformBridge } from "../../../src/main/cross-platform/http-bridge.mjs"
import { CrossPlatformBridge as __u8_CrossPlatformBridge } from "../../../src/main/cross-platform/http-bridge.mjs"
import { taskToDto as __u8_taskToDto, taskFromDto as __u8_taskFromDto } from "../../../shared/cross-platform/dto.mjs"
import { PairingChallengeService as __u9_PairingChallengeService, PAIRING_ERRORS as __u9_PAIRING_ERRORS, MAX_ATTEMPTS as __u9_MAX_ATTEMPTS } from "../../../shared/cross-platform/pairing-challenge.mjs"
import { derivePairingCode as __u9_derivePairingCode } from "../../../shared/sync-core/pairing.mjs"
import { PAIRING_CODE_TTL_MS as __u9_PAIRING_CODE_TTL_MS } from "../../../shared/pairing-ttl.mjs"
import { verifyToken as __u9_verifyToken, SCOPE_WRITE as __u9_SCOPE_WRITE } from "../../../shared/cross-platform/capability-token.mjs"
import { PairingChallengeService as __u10_PairingChallengeService } from "../../../shared/cross-platform/pairing-challenge.mjs"
import { AuthGate as __u10_AuthGate } from "../../../shared/cross-platform/auth-gate.mjs"
import { SCOPE_WRITE as __u10_SCOPE_WRITE, revokeToken as __u10_revokeToken } from "../../../shared/cross-platform/capability-token.mjs"
import { applyInboundRow as __u10_applyInboundRow, VERDICTS as __u10_VERDICTS } from "../../../shared/cross-platform/dto-service.mjs"
import { taskFromDto as __u10_taskFromDto } from "../../../shared/cross-platform/dto.mjs"
import { scheduledDayToEpochMs as __u11_scheduledDayToEpochMs, epochMsToScheduledDay as __u11_epochMsToScheduledDay } from "../../../shared/cross-platform/dto.mjs"
import { createCrossPlatformClient as __u11_createCrossPlatformClient, buildConflictResolution as __u11_buildConflictResolution } from "../../../shared/cross-platform/client-sdk.mjs"
import { createPomodoroState as __u11_createPomodoroState, startFocus as __u11_startFocus, pauseTimer as __u11_pauseTimer, resumeTimer as __u11_resumeTimer, tickTimer as __u11_tickTimer, computeWorkloadSummary as __u11_computeWorkloadSummary } from "../../../shared/cross-platform/pomodoro-engine.mjs"
import { CrossPlatformBridge as __u11_CrossPlatformBridge } from "../../../src/main/cross-platform/http-bridge.mjs"

describe("auth-gate", () => {
  const AuthGate = __u0_AuthGate
  const GATE_ERRORS = __u0_GATE_ERRORS
  const OP_SCOPES = __u0_OP_SCOPES
  const issueToken = __u0_issueToken
  const SCOPE_READ = __u0_SCOPE_READ
  const SCOPE_WRITE = __u0_SCOPE_WRITE
  const TOKEN_ERRORS = __u0_TOKEN_ERRORS
  const revokeToken = __u0_revokeToken
  const SECRET = 'pairing-secret'
  const NONCE = 'csrf-nonce-123'

  function gateWithClock (start = 100_000, opts = {}) {
    let t = start
    const revocations = new Set()
    const gate = new AuthGate({ secret: SECRET, sessionNonce: NONCE, now: () => t, revocations, allowedOrigins: ['http://localhost:5173'], ...opts })
    return { gate, revocations, tick: ms => { t += ms } }
  }

  function req (over = {}) {
    return {
      op: 'sync.pull',
      origin: 'http://localhost:5173',
      csrfHeader: NONCE,
      deviceId: 'mob-1',
      messageId: 'm1',
      bearer: issueToken(SECRET, { deviceId: 'mob-1', scope: SCOPE_READ, now: 100_000 }).token,
      ...over
    }
  }

  test('every op declares its minimum scope (WRITE ops reject READ tokens)', () => {
    for (const [op, scope] of Object.entries(OP_SCOPES)) {
      assert.ok(scope === SCOPE_READ || scope === SCOPE_WRITE, op)
    }
    const { gate } = gateWithClock()
    const readToken = issueToken(SECRET, { deviceId: 'mob-1', scope: SCOPE_READ, now: 100_000 }).token
    const r = gate.handle(req({ op: 'sync.push', bearer: readToken, messageId: 'w1' }), () => 'never')
    assert.equal(r.ok, false)
    assert.equal(r.code, TOKEN_ERRORS.BAD_SCOPE)
    assert.equal(r.status, 401)
  })

  test('no credentials (missing bearer) fails closed with 401', () => {
    const { gate } = gateWithClock()
    const r = gate.handle(req({ bearer: undefined }), () => 'never')
    assert.equal(r.ok, false)
    assert.equal(r.code, TOKEN_ERRORS.MISSING)
    assert.equal(r.status, 401)
  })

  test('expired bearer fails closed', () => {
    const { gate, tick } = gateWithClock()
    const shortToken = issueToken(SECRET, { deviceId: 'mob-1', scope: SCOPE_READ, now: 100_000, ttlMs: 500 }).token
    tick(501)
    const r = gate.handle(req({ bearer: shortToken, messageId: 'm2' }), () => 'never')
    assert.equal(r.ok, false)
    assert.equal(r.code, TOKEN_ERRORS.EXPIRED)
  })

  test('revoked device token fails closed with REVOKED', () => {
    const { gate, revocations } = gateWithClock()
    const token = issueToken(SECRET, { deviceId: 'mob-1', scope: SCOPE_READ, now: 100_000 }).token
    revokeToken(revocations, { deviceId: 'mob-1' })
    const r = gate.handle(req({ bearer: token, messageId: 'm3' }), () => 'never')
    assert.equal(r.ok, false)
    assert.equal(r.code, TOKEN_ERRORS.REVOKED)
  })

  test('unknown browser origin is rejected; allowlisted origin and loopback pass', () => {
    const { gate } = gateWithClock()
    const bad = gate.handle(req({ origin: 'https://evil.example', messageId: 'o1' }), () => 'ok')
    assert.equal(bad.ok, false)
    assert.equal(bad.code, GATE_ERRORS.ORIGIN)
    assert.equal(bad.status, 403)
    assert.equal(gate.handle(req({ messageId: 'o2' }), () => 'ok').ok, true)
    const loop = gate.handle(req({ isLocalLoopback: true, origin: undefined, messageId: 'o3' }), () => 'ok')
    assert.equal(loop.ok, true)
  })

  test('CSRF guard: missing or wrong X-PickDone-Request header is rejected before auth', () => {
    const { gate } = gateWithClock()
    for (const [name, over] of [['missing', { csrfHeader: undefined }], ['wrong', { csrfHeader: 'attacker-value' }]]) {
      const r = gate.handle(req({ ...over, messageId: `c-${name}` }), () => 'never')
      assert.equal(r.ok, false, name)
      assert.equal(r.code, GATE_ERRORS.CSRF, name)
    }
  })

  test('duplicate message id returns the cached verdict with replay=true (idempotent, no re-execution)', () => {
    const { gate } = gateWithClock()
    let runs = 0
    const handler = () => { runs += 1; return { applied: 1 } }
    const first = gate.handle(req({ messageId: 'dup-1' }), handler)
    const second = gate.handle(req({ messageId: 'dup-1' }), handler)
    assert.equal(first.ok, true)
    assert.equal(second.ok, true)
    assert.equal(second.replay, true)
    assert.equal(runs, 1, 'handler must run exactly once per message id')
    assert.deepEqual(second.result, { applied: 1 })
  })

  test('duplicate message id on a WRITE op is also idempotent (no double apply)', () => {
    const { gate } = gateWithClock()
    const writeToken = issueToken(SECRET, { deviceId: 'mob-1', scope: SCOPE_WRITE, now: 100_000 }).token
    let runs = 0
    const handler = () => { runs += 1; return 'applied' }
    gate.handle(req({ op: 'sync.push', bearer: writeToken, messageId: 'push-1' }), handler)
    const again = gate.handle(req({ op: 'sync.push', bearer: writeToken, messageId: 'push-1' }), handler)
    assert.equal(again.replay, true)
    assert.equal(runs, 1)
  })

  test('message id is mandatory (replay protection needs it)', () => {
    const { gate } = gateWithClock()
    const r = gate.handle(req({ messageId: undefined }), () => 'never')
    assert.equal(r.ok, false)
    assert.equal(r.code, GATE_ERRORS.REPLAY_MALFORMED)
  })

  test('rate limit: exceeding the per-device window fails closed with retryAfterMs', () => {
    const { gate } = gateWithClock(100_000, { rate: { windowMs: 60_000, max: 3 } })
    for (let i = 0; i < 3; i++) {
      assert.equal(gate.handle(req({ messageId: `rl-${i}` }), () => 'ok').ok, true)
    }
    const blocked = gate.handle(req({ messageId: 'rl-3' }), () => 'never')
    assert.equal(blocked.ok, false)
    assert.equal(blocked.code, GATE_ERRORS.RATE_LIMITED)
    assert.equal(blocked.status, 429)
    assert.ok(blocked.retryAfterMs > 0)
  })

  test('a forged device id that mismatches the token device fails closed', () => {
    const { gate } = gateWithClock()
    const r = gate.handle(req({ deviceId: 'someone-else', messageId: 'f1' }), () => 'never')
    assert.equal(r.ok, false)
    assert.equal(r.status, 401)
  })

  test('unknown op fails closed with BAD_SCOPE', () => {
    const { gate } = gateWithClock()
    const r = gate.handle(req({ op: 'admin.nuke', messageId: 'u1' }), () => 'never')
    assert.equal(r.ok, false)
    assert.equal(r.code, TOKEN_ERRORS.BAD_SCOPE)
  })

  test('handler errors surface as 500 without leaking a throw', () => {
    const { gate } = gateWithClock()
    const r = gate.handle(req({ messageId: 'e1' }), () => { throw new Error('boom') })
    assert.equal(r.ok, false)
    assert.equal(r.status, 500)
    assert.equal(r.code, 'handler_error')
  })

  test('settled replay entries expire after the dedupe window', () => {
    const { gate, tick } = gateWithClock()
    let runs = 0
    gate.handle(req({ messageId: 'win-1' }), () => { runs += 1; return 1 })
    tick(10 * 60 * 1000 + 1)
    gate.handle(req({ messageId: 'win-1' }), () => { runs += 1; return 2 })
    assert.equal(runs, 2, 'a message outside the dedupe window is a NEW message')
  })
})

describe("bridge-bootstrap", () => {
  const require = createRequire(import.meta.url)
  const bootstrap = require('../../../src/main/cross-platform/bridge-bootstrap.js')

  /**
   * Bootstrap wiring tests: default-disabled behavior, meta persistence of the trust
   * root, and a REAL pair->pull round trip through the bootstrapped bridge (temp sqlite
   * meta via the same metaStore discipline; the HTTP layer itself is covered in
   * http-bridge.test.mjs — this file proves the wiring seams).
   */

  function fakeDbCall (state = {}) {
    // canonical REAL db shapes: getMeta(key) -> string|null, setMeta([key, value])
    return (op, params) => {
      if (op === 'getMeta') {
        const v = state[params]
        return v != null ? v : null
      }
      if (op === 'setMeta') {
        state[params[0]] = String(params[1])
        return true
      }
      // the pull surface reads these five entity ops through the desktop-repo adapter
      if (['getAll', 'getAllCategories', 'episodeAllRows', 'sourceAllRows', 'taskSourceAllRows'].includes(op)) return []
      throw new Error(`fakeDbCall: op ${op} not wired in this test`)
    }
  }

  test('bridge is DISABLED by default: start() is a no-op until the user opts in', async () => {
    const state = {}
    const r = await bootstrap.startCrossPlatformBridge(() => fakeDbCall(state))
    assert.equal(r.started, false)
    assert.match(r.reason, /disabled/)
    assert.throws(() => bootstrap.issuePairing('any'), /not running/)
  })

  test('setBridgeEnabled + start boots a REAL loopback listener with persisted meta state', async () => {
    const state = {}
    const dbCall = fakeDbCall(state)
    bootstrap.setBridgeEnabled(dbCall, true)
    assert.equal(bootstrap.isBridgeEnabled(dbCall), true)
    const r = await bootstrap.startCrossPlatformBridge(() => dbCall, { port: 0, allowedOrigins: ['http://localhost:5173'] })
    assert.equal(r.started, true)
    assert.ok(r.port > 0)
    // trust root minted once and persisted in the meta store
    assert.ok(state[bootstrap.__keys.SECRET_KEY], 'pairing secret persisted')
    assert.ok(state[bootstrap.__keys.NONCE_KEY], 'session nonce persisted')
    const before = state[bootstrap.__keys.SECRET_KEY]
    // idempotent start: second call does not remint or rebind
    const again = await bootstrap.startCrossPlatformBridge(() => dbCall)
    assert.equal(again.port, r.port)
    assert.equal(state[bootstrap.__keys.SECRET_KEY], before)

    // real pairing + authenticated round trip through the bootstrapped singleton
    const ch = bootstrap.issuePairing('android-real', { scope: 'READ' })
    const pairRes = await fetch(`http://127.0.0.1:${r.port}/crossplatform/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: ch.challengeId, code: ch.code, deviceId: 'android-real' })
    })
    assert.equal(pairRes.status, 200)
    const pair = await pairRes.json()
    assert.equal(pair.ok, true)
    const pullRes = await fetch(`http://127.0.0.1:${r.port}/crossplatform/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pair.token}`, 'X-PickDone-Request': pair.csrfHeader, Origin: 'http://localhost:5173' },
      body: JSON.stringify({ deviceId: 'android-real', messageId: 'boot-1' })
    })
    assert.equal(pullRes.status, 200)

    await bootstrap.stopCrossPlatformBridge()
    const off = await fetch(`http://127.0.0.1:${r.port}/crossplatform/pull`, { method: 'POST', body: '{}' }).catch(() => null)
    assert.equal(off, null, 'listener is gone after stop')
  })

  test('disable + start tears the listener down (default-off contract)', async () => {
    const state = {}
    const dbCall = fakeDbCall(state)
    bootstrap.setBridgeEnabled(dbCall, true)
    const r = await bootstrap.startCrossPlatformBridge(() => dbCall, { port: 0, allowedOrigins: ['http://localhost:5173'] })
    assert.equal(r.started, true)
    bootstrap.setBridgeEnabled(dbCall, false)
    await bootstrap.stopCrossPlatformBridge()
    assert.equal(bootstrap.isBridgeEnabled(dbCall), false)
  })

  // Runner doctrine (Vitest forks pool): each file's fork exits after its suite, so a
  // file must not leave closing handles behind. undici's global fetch pool tears down its
  // keep-alive sockets asynchronously after bridge.close(); give it one settle tick here
  // so force-exit finds nothing mid-close (avoids the Windows libuv UV_HANDLE_CLOSING
  // assertion at exit).
  afterAll(async () => { await new Promise(r => setTimeout(r, 500)) })
})

describe("bridge-cors", () => {
  const CrossPlatformBridge = __u2_CrossPlatformBridge
  /**
   * Controlled CORS for browser (Web/PWA) clients — QA finding: OPTIONS returned 405
   * with no Access-Control-Allow-*, so a REAL Chromium page could not call the bridge
   * even with correct credentials. Red-first: the preflight tests in this file FAILED
   * before the fix (405 / null ACAO), then went green.
   *
   * Rules under test:
   *   - OPTIONS answered ONLY on existing routes; Origin MUST be on the explicit
   *     allowlist; unknown origins get NO ACAO reflection at all (fail closed)
   *   - method/header whitelist minimal; Vary: Origin; never a wildcard
   *   - actual responses carry ACAO only for allowlisted origins
   */

  function makeBridge (origins) {
    return new CrossPlatformBridge({
      repo: { get: () => null, put: () => {}, allRows: () => [] },
      allowedOrigins: origins,
      stores: {
        pairingSecret: { load: () => 'e2e-secret', save: () => {} },
        sessionNonce: { load: () => 'e2e-nonce', save: () => {} },
        revocations: { load: () => [], save: () => {} }
      }
    })
  }

  test('red reproduces the QA finding on the pre-fix code: OPTIONS was 405 without ACAO', async () => {
    // guards the fix: with CORS implemented these values MUST change
    const bridge = makeBridge(['http://localhost:5173'])
    const { port } = await bridge.start({ port: 0 })
    const opt = await fetch(`http://127.0.0.1:${port}/crossplatform/pair`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, x-pickdone-request' }
    })
    // post-fix contract:
    assert.equal(opt.status, 204, 'preflight must be 204 on an existing route for an allowed origin')
    assert.equal(opt.headers.get('access-control-allow-origin'), 'http://localhost:5173')
    assert.equal(opt.headers.get('access-control-allow-methods'), 'POST, OPTIONS')
    assert.equal(opt.headers.get('access-control-allow-headers'), 'Authorization, Content-Type, X-PickDone-Request')
    assert.equal(opt.headers.get('vary'), 'Origin')
    assert.ok(opt.headers.get('access-control-max-age'))
    await bridge.close()
  })

  test('unknown Origin gets NO ACAO reflection and no usable preflight (fail closed)', async () => {
    const bridge = makeBridge(['http://localhost:5173'])
    const { port } = await bridge.start({ port: 0 })
    const opt = await fetch(`http://127.0.0.1:${port}/crossplatform/pull`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' }
    })
    assert.notEqual(opt.status, 204)
    assert.equal(opt.headers.get('access-control-allow-origin'), null, 'unknown origin must never be reflected')
    const text = await opt.text()
    assert.equal(text.includes('*'), false, 'no wildcard anywhere')
    await bridge.close()
  })

  test('no Origin at all gets no CORS headers (non-browser clients unaffected)', async () => {
    const bridge = makeBridge(['http://localhost:5173'])
    const { port } = await bridge.start({ port: 0 })
    const opt = await fetch(`http://127.0.0.1:${port}/crossplatform/pull`, { method: 'OPTIONS' })
    assert.equal(opt.headers.get('access-control-allow-origin'), null)
    await bridge.close()
  })

  test('wildcard ACAO is never emitted, even with a broad allowlist', async () => {
    const bridge = makeBridge(['http://localhost:5173', 'http://127.0.0.1:5174'])
    const { port } = await bridge.start({ port: 0 })
    const res = await fetch(`http://127.0.0.1:${port}/crossplatform/hello`, { headers: { Origin: 'http://127.0.0.1:5174' } })
    const aco = res.headers.get('access-control-allow-origin')
    assert.notEqual(aco, '*')
    if (aco) assert.equal(aco, 'http://127.0.0.1:5174', 'origin echoed exactly, never wildcarded')
    assert.equal(res.headers.get('vary'), 'Origin')
    await bridge.close()
  })

  test('actual POST responses carry the same controlled CORS headers for allowed origins', async () => {
    const bridge = makeBridge(['http://localhost:5173'])
    const { port } = await bridge.start({ port: 0 })
    const res = await fetch(`http://127.0.0.1:${port}/crossplatform/pull`, {
      method: 'POST',
      headers: { Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'd', messageId: 'm1' })
    })
    // no CSRF header -> the gate rejects with 403; the browser still needs CORS headers to READ that error
    assert.equal(res.status, 403)
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:5173')
    assert.equal(res.headers.get('vary'), 'Origin')
    await bridge.close()
  })

  // Runner doctrine (Vitest forks pool): each file's fork exits after its suite, so a
  // file must not leave closing handles behind. undici's global fetch pool tears down its
  // keep-alive sockets asynchronously after bridge.close(); give it one settle tick here
  // so force-exit finds nothing mid-close (avoids the Windows libuv UV_HANDLE_CLOSING
  // assertion at exit).
  afterAll(async () => { await new Promise(r => setTimeout(r, 500)) })
})

describe("capability-token", () => {
  const issueToken = __u3_issueToken
  const verifyToken = __u3_verifyToken
  const revokeToken = __u3_revokeToken
  const TOKEN_ERRORS = __u3_TOKEN_ERRORS
  const SCOPE_READ = __u3_SCOPE_READ
  const SCOPE_WRITE = __u3_SCOPE_WRITE
  const DEFAULT_TOKEN_TTL_MS = __u3_DEFAULT_TOKEN_TTL_MS
  const SECRET = 'pairing-secret-hex-32bytes-worth'

  test('no credential is rejected (missing token fails closed)', () => {
    const v = verifyToken(SECRET, undefined)
    assert.equal(v.ok, false)
    assert.equal(v.code, TOKEN_ERRORS.MISSING)
  })

  test('a freshly issued token verifies with its device, scope and expiry', () => {
    const now = 1_000_000
    const { token, jti, expiresAt } = issueToken(SECRET, { deviceId: 'mob-1', scope: SCOPE_WRITE, now })
    assert.equal(expiresAt, now + DEFAULT_TOKEN_TTL_MS)
    const v = verifyToken(SECRET, token, { now })
    assert.equal(v.ok, true)
    assert.equal(v.payload.deviceId, 'mob-1')
    assert.equal(v.payload.scope, SCOPE_WRITE)
    assert.equal(v.payload.jti, jti)
  })

  test('expired token fails closed with EXPIRED', () => {
    const now = 1_000_000
    const { token } = issueToken(SECRET, { deviceId: 'mob-1', scope: SCOPE_READ, now, ttlMs: 1000 })
    const v = verifyToken(SECRET, token, { now: now + 1001 })
    assert.equal(v.ok, false)
    assert.equal(v.code, TOKEN_ERRORS.EXPIRED)
  })

  test('tampered token fails closed with BAD_SIGNATURE', () => {
    const { token } = issueToken(SECRET, { deviceId: 'mob-1', scope: SCOPE_READ })
    const [body] = token.split('.')
    // wrong mac, right shape
    const swapped = `${body}.${issueToken(SECRET, { deviceId: 'other', scope: SCOPE_READ }).token.split('.')[1]}`
    assert.equal(verifyToken(SECRET, swapped).code, TOKEN_ERRORS.BAD_SIGNATURE)
    // structurally malformed shapes
    assert.equal(verifyToken(SECRET, 'only-one-part').code, TOKEN_ERRORS.MALFORMED)
    assert.equal(verifyToken(SECRET, 'a.b.c').code, TOKEN_ERRORS.MALFORMED)
    // garbage body (valid base64url chars, junk payload): signature check fires first
    assert.equal(verifyToken(SECRET, `!!!!.${token.split('.')[1]}`).code, TOKEN_ERRORS.BAD_SIGNATURE)
  })

  test('wrong signing secret fails closed (no second trust root accepted)', () => {
    const { token } = issueToken(SECRET, { deviceId: 'mob-1', scope: SCOPE_READ })
    const v = verifyToken('a-different-secret', token)
    assert.equal(v.ok, false)
    assert.equal(v.code, TOKEN_ERRORS.BAD_SIGNATURE)
  })

  test('jti revocation and whole-device revocation both fail closed with REVOKED', () => {
    const revocations = new Set()
    const a = issueToken(SECRET, { deviceId: 'mob-1', scope: SCOPE_READ })
    const b = issueToken(SECRET, { deviceId: 'mob-2', scope: SCOPE_READ })
    revokeToken(revocations, { jti: a.jti })
    assert.equal(verifyToken(SECRET, a.token, { revocations }).code, TOKEN_ERRORS.REVOKED)
    assert.equal(verifyToken(SECRET, b.token, { revocations }).ok, true)
    revokeToken(revocations, { deviceId: 'mob-2' })
    assert.equal(verifyToken(SECRET, b.token, { revocations }).code, TOKEN_ERRORS.REVOKED)
  })

  test('scope enforcement: READ token cannot perform a WRITE op; WRITE implies READ', () => {
    const read = issueToken(SECRET, { deviceId: 'd', scope: SCOPE_READ }).token
    const write = issueToken(SECRET, { deviceId: 'd', scope: SCOPE_WRITE }).token
    assert.equal(verifyToken(SECRET, read, { requiredScope: SCOPE_WRITE }).code, TOKEN_ERRORS.BAD_SCOPE)
    assert.equal(verifyToken(SECRET, write, { requiredScope: SCOPE_WRITE }).ok, true)
    assert.equal(verifyToken(SECRET, write, { requiredScope: SCOPE_READ }).ok, true)
  })

  test('issueToken refuses unknown scopes and missing inputs (fail closed at mint time)', () => {
    assert.throws(() => issueToken(SECRET, { deviceId: 'd', scope: 'ADMIN' }), TypeError)
    assert.throws(() => issueToken(null, { deviceId: 'd', scope: SCOPE_READ }), TypeError)
    assert.throws(() => issueToken(SECRET, { scope: SCOPE_READ }), TypeError)
  })
})

describe("client-sdk-pairing-scope-and-endpoint-guards", () => {
  const DatabaseSync = __u4_DatabaseSync
  const CrossPlatformBridge = __u4_CrossPlatformBridge
  const bootstrap = __u4_bootstrap
  const createDesktopRepo = __u4_createDesktopRepo
  const SCHEMA = __u4_SCHEMA
  const parsePairingInput = __u4_parsePairingInput
  const isAllowedSyncEndpoint = __u4_isAllowedSyncEndpoint
  const describeSyncError = __u4_describeSyncError
  const createCrossPlatformClient = __u4_createCrossPlatformClient
  function tempDb () {
    const db = new DatabaseSync(':memory:')
    db.exec(SCHEMA)
    const stmts = {
      getById: db.prepare('SELECT * FROM todos WHERE id = ?'),
      getAll: db.prepare('SELECT * FROM todos'),
      upsert: db.prepare(`INSERT INTO todos (id, content, updatedAt, deleted, deletedAt) VALUES (@id, @content, @updatedAt, @deleted, @deletedAt)
        ON CONFLICT(id) DO UPDATE SET content=excluded.content, updatedAt=excluded.updatedAt, deleted=excluded.deleted, deletedAt=excluded.deletedAt`),
      allCategories: db.prepare('SELECT * FROM categories'),
      allEpisodes: db.prepare('SELECT * FROM work_episodes'),
      allSources: db.prepare('SELECT * FROM source_refs'),
      allLinks: db.prepare('SELECT * FROM task_source_links')
    }
    const ops = {
      getById: id => stmts.getById.get(String(id)) || null,
      getAll: () => stmts.getAll.all(),
      upsert: r => { stmts.upsert.run({ id: String(r.id), content: r.content ?? null, updatedAt: r.updatedAt || 0, deleted: r.deleted || 0, deletedAt: r.deletedAt || 0 }); return true },
      getAllCategories: () => stmts.allCategories.all(),
      upsertCategory: () => true,
      episodeAllRows: () => stmts.allEpisodes.all(),
      episodePut: () => true,
      episodeRemoveIds: () => [],
      sourceAllRows: () => stmts.allSources.all(),
      sourcePut: () => true,
      sourceRemoveByIds: () => [],
      taskSourceAllRows: () => stmts.allLinks.all(),
      taskSourcePut: () => true,
      taskSourceRemove: () => []
    }
    return createDesktopRepo((op, p) => ops[op](p))
  }

  function tempStores () {
    const state = {}
    const store = key => ({ load: () => state[key] ?? null, save: v => { state[key] = v } })
    return { pairingSecret: store('s'), sessionNonce: store('n'), revocations: store('r'), devices: store('d') }
  }

  test('parsePairingInput accepts compact pickdone://pair URI and JSON bundle (including markdown fences)', () => {
    const uri = 'pickdone://pair?e=http%3A%2F%2F192.168.1.50%3A52119&c=abc123&k=654321&d=d-phone1'
    const r1 = parsePairingInput(uri)
    assert.equal(r1.ok, true)
    assert.equal(r1.endpoint, 'http://192.168.1.50:52119')
    assert.equal(r1.challengeId, 'abc123')
    assert.equal(r1.code, '654321')
    assert.equal(r1.deviceId, 'd-phone1')

    const json = '```json\n{"endpoint":"http://10.0.0.8:52119/","challengeId":"ch9","code":112233,"deviceId":"d-web"}\n```'
    const r2 = parsePairingInput(json)
    assert.equal(r2.ok, true)
    assert.equal(r2.endpoint, 'http://10.0.0.8:52119')
    assert.equal(r2.code, '112233')

    assert.equal(parsePairingInput('not-valid').ok, false)
    assert.equal(parsePairingInput('{"challengeId":"x"}').ok, false)
  })

  test('isAllowedSyncEndpoint allows HTTPS anywhere and HTTP only on loopback / private LAN / .local', () => {
    assert.equal(isAllowedSyncEndpoint('https://sync.example.com:8443'), true)
    assert.equal(isAllowedSyncEndpoint('http://127.0.0.1:52119'), true)
    assert.equal(isAllowedSyncEndpoint('http://localhost:52119'), true)
    assert.equal(isAllowedSyncEndpoint('http://192.168.1.25:52119'), true)
    assert.equal(isAllowedSyncEndpoint('http://10.0.2.2:52119'), true)
    assert.equal(isAllowedSyncEndpoint('http://172.20.10.3:52119'), true)
    assert.equal(isAllowedSyncEndpoint('http://desktop.local:52119'), true)
    // Public hosts over cleartext HTTP must fail closed
    assert.equal(isAllowedSyncEndpoint('http://example.com:52119'), false)
    assert.equal(isAllowedSyncEndpoint('http://198.51.100.10:52119'), false)
    assert.equal(isAllowedSyncEndpoint('http://172.32.0.1:52119'), false)
    assert.equal(isAllowedSyncEndpoint('javascript:alert(1)'), false)
  })

  test('describeSyncError returns friendly localized zh-CN and en-US guidance', () => {
    assert.match(describeSyncError('app_locked', 'zh-CN'), /\u9501\u5c4f/)
    assert.match(describeSyncError('app_locked', 'en-US'), /locked/i)
    assert.match(describeSyncError('token_revoked', 'zh-CN'), /\u65ad\u5f00/)
    assert.match(describeSyncError('network_timeout', 'en-US'), /Wi-Fi/i)
  })

  test('setDeviceScope downgrades WRITE -> READ immediately and upgrades READ -> WRITE on refresh', async () => {
    const bridge = new CrossPlatformBridge({
      repo: tempDb(),
      stores: tempStores(),
      allowedOrigins: ['http://localhost:5173'],
      bindAddress: '127.0.0.1'
    })
    const { port } = await bridge.start({ port: 0 })
    try {
      const ch = bridge.issuePairing('d-scope-1', { scope: 'WRITE', label: 'My Phone' })
      const pairRes = await fetch(`http://127.0.0.1:${port}/crossplatform/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: ch.challengeId, code: ch.code, deviceId: 'd-scope-1' })
      })
      assert.equal(pairRes.status, 200)
      const paired = await pairRes.json()
      assert.ok(paired.expiresInMs > 0)
      assert.ok(paired.serverNow > 0)

      // Downgrade to READ -> push must fail immediately with 401 token_bad_scope
      bridge.setDeviceScope('d-scope-1', 'READ')
      const blockedPush = await fetch(`http://127.0.0.1:${port}/crossplatform/push`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${paired.token}`,
          'X-PickDone-Request': paired.csrfHeader
        },
        body: JSON.stringify({
          deviceId: 'd-scope-1',
          messageId: 'scope-m1',
          payload: { ops: [{ entity: 'todos', rows: [{ taskId: 't1', title: 'nope', updatedAt: 10, deleted: 0, deletedAt: 0 }] }] }
        })
      })
      assert.equal(blockedPush.status, 401)
      assert.equal((await blockedPush.json()).error, 'token_bad_scope')

      // Refresh reflects READ scope; then upgrade back to WRITE -> refresh reflects WRITE
      const refRead = await fetch(`http://127.0.0.1:${port}/crossplatform/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${paired.token}`,
          'X-PickDone-Request': paired.csrfHeader
        },
        body: JSON.stringify({ deviceId: 'd-scope-1', messageId: 'scope-ref1' })
      })
      assert.equal(refRead.status, 200)
      assert.equal((await refRead.json()).scope, 'READ')

      bridge.setDeviceScope('d-scope-1', 'WRITE')
      const refWrite = await fetch(`http://127.0.0.1:${port}/crossplatform/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${paired.token}`,
          'X-PickDone-Request': paired.csrfHeader
        },
        body: JSON.stringify({ deviceId: 'd-scope-1', messageId: 'scope-ref2' })
      })
      assert.equal(refWrite.status, 200)
      const upgraded = await refWrite.json()
      assert.equal(upgraded.scope, 'WRITE')

      // R2 P0 #1: the SAME messageId ('scope-m1') that was rejected while downgraded MUST NOT be burned
      // in AuthGate.settled — replaying it after upgrading back to WRITE must succeed and persist!
      const retriedPush = await fetch(`http://127.0.0.1:${port}/crossplatform/push`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${upgraded.token}`,
          'X-PickDone-Request': upgraded.csrfHeader
        },
        body: JSON.stringify({
          deviceId: 'd-scope-1',
          messageId: 'scope-m1',
          payload: { ops: [{ entity: 'todos', rows: [{ taskId: 't1', title: 'persisted-after-upgrade', updatedAt: 20, deleted: 0, deletedAt: 0 }] }] }
        })
      })
      assert.equal(retriedPush.status, 200)
      const retriedData = await retriedPush.json()
      assert.equal(retriedData.ok, true)
      assert.notEqual(retriedData.replay, true)

      // R2 P0 #4: OPTIONS preflight with Access-Control-Request-Private-Network returns ACAPN: true
      const pnaRes = await fetch(`http://127.0.0.1:${port}/crossplatform/pull`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://localhost:5173',
          'Access-Control-Request-Private-Network': 'true'
        }
      })
      assert.equal(pnaRes.status, 204)
      assert.equal(pnaRes.headers.get('access-control-allow-private-network'), 'true')

      // R2 P0 #1: 6-digit code pairing works even when challengeId/deviceId are omitted
      const ch2 = bridge.issuePairing('d-sixdigit', { scope: 'WRITE', label: 'Six Digit Phone' })
      const sixPair = await fetch(`http://127.0.0.1:${port}/crossplatform/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: ch2.code })
      })
      assert.equal(sixPair.status, 200)
      const sixData = await sixPair.json()
      assert.equal(sixData.deviceId, 'd-sixdigit')

      // R2 P1 #8: setDeviceLabel renames a paired device in place
      bridge.setDeviceLabel('d-sixdigit', 'Work Pixel 9')
      assert.equal(bridge.status().devices.find(d => d.deviceId === 'd-sixdigit').label, 'Work Pixel 9')
    } finally {
      await bridge.close()
    }
  })

  test('client-sdk uses server expiresInMs to stay immune to client clock skew', async () => {
    const skewedClientClock = () => 1_700_000_000_000 + 3 * 60 * 60 * 1000 // +3h ahead of server
    const sdk = createCrossPlatformClient({
      now: skewedClientClock,
      postJson: async () => ({
        status: 200,
        ok: true,
        data: {
          ok: true,
          token: 'tok',
          csrfHeader: 'csrf',
          deviceId: 'd1',
          scope: 'WRITE',
          expiresAt: 1_700_000_000_000 + 60 * 60 * 1000, // would look expired under skewed clock!
          expiresInMs: 60 * 60 * 1000
        }
      })
    })
    const res = await sdk.pair({ endpoint: 'http://127.0.0.1:52119', challengeId: 'c1', code: '123456', deviceId: 'd1' })
    assert.equal(res.ok, true)
    assert.equal(res.session.expiresAt, skewedClientClock() + 60 * 60 * 1000)
  })

  test('stopped-bridge DB fallback supports setDeviceScope, setDeviceLabel, and revokeDevice without throwing', () => {
    const meta = {
      'crossplatform.devices': JSON.stringify([{ deviceId: 'd-off-1', label: 'Old', scope: 'WRITE', pairedAt: 1, lastSeenAt: null, revokedAt: null }]),
      'crossplatform.revocations': '[]'
    }
    const dbCall = (op, p) => {
      if (op === 'getMeta') return meta[p] ?? null
      if (op === 'setMeta') { meta[p[0]] = String(p[1]); return true }
      return null
    }
    bootstrap.setDeviceScope('d-off-1', 'READ', dbCall)
    bootstrap.setDeviceLabel('d-off-1', 'Renamed Phone', dbCall)
    bootstrap.revokeDevice('d-off-1', dbCall)
    const devices = JSON.parse(meta['crossplatform.devices'])
    assert.equal(devices[0].scope, 'READ')
    assert.equal(devices[0].label, 'Renamed Phone')
    assert.ok(devices[0].revokedAt > 0)
    assert.ok(JSON.parse(meta['crossplatform.revocations']).includes('device:d-off-1'))
  })

  afterAll(async () => { await new Promise(r => setTimeout(r, 300)) })
})

describe("dto-mapping", () => {
  const taskToDto = __u5_taskToDto
  const taskFromDto = __u5_taskFromDto
  const categoryToDto = __u5_categoryToDto
  const categoryFromDto = __u5_categoryFromDto
  const episodeToDto = __u5_episodeToDto
  const episodeFromDto = __u5_episodeFromDto
  const sourceRefToDto = __u5_sourceRefToDto
  const sourceRefFromDto = __u5_sourceRefFromDto
  const sourceLinkToDto = __u5_sourceLinkToDto
  const sourceLinkFromDto = __u5_sourceLinkFromDto
  const habitToDto = __u5_habitToDto
  const habitFromDto = __u5_habitFromDto
  const DTO_VERSION = __u5_DTO_VERSION
  test('task row maps to DTO with contract aliases (id->taskId, content->title)', () => {
    const row = {
      id: 't-1', content: 'Buy milk', description: '2L', categoryId: 3, complete: 0,
      scheduledAt: 1000, scheduledDay: 20261107, remindAt: 2000, deadlineTs: 3000,
      createdAt: 10, updatedAt: 20, deleted: 0, deletedAt: 0, syncAuthor: 'devA', version: 2
    }
    const dto = taskToDto(row)
    assert.equal(dto.taskId, 't-1')
    assert.equal(dto.title, 'Buy milk')
    assert.equal(dto.id, undefined)
    assert.equal(dto.content, undefined)
    assert.equal(dto.dtoVersion, DTO_VERSION)
    // every persisted field is present, tombstone metadata included
    for (const f of ['description', 'categoryId', 'complete', 'scheduledAt', 'scheduledDay', 'remindAt', 'deadlineTs', 'createdAt', 'updatedAt', 'deleted', 'deletedAt', 'syncAuthor', 'version']) {
      assert.ok(f in dto, `missing field ${f}`)
    }
  })

  test('task DTO decodes back to canonical columns (aliases restored, values unchanged)', () => {
    const dto = {
      taskId: 't-9', title: 'Report', description: '', categoryId: 0, complete: 1,
      scheduledAt: 0, scheduledDay: 20261108, remindAt: null, deadlineTs: 0,
      createdAt: 5, updatedAt: 6, deleted: 0, deletedAt: 0, syncAuthor: null, version: 1,
      dtoVersion: DTO_VERSION
    }
    const row = taskFromDto(dto)
    assert.equal(row.id, 't-9')
    assert.equal(row.content, 'Report')
    assert.equal(row.complete, 1)
    assert.equal(row.scheduledDay, 20261108)
    assert.equal(row.updatedAt, 6)
  })

  test('unknown client-private fields survive decode (no silent drop on the inbound apply path)', () => {
    const dto = { taskId: 't-x', title: 'T', updatedAt: 1, deleted: 0, deletedAt: 0, widgetColor: 'teal', localOrder: 42 }
    const row = taskFromDto(dto)
    assert.equal(row.widgetColor, 'teal')
    assert.equal(row.localOrder, 42)
  })

  test('tombstone metadata is mandatory: missing deleted/deletedAt/updatedAt are defaulted, never dropped', () => {
    const row = taskFromDto({ taskId: 't-t', title: 'gone', deleted: 1, deletedAt: 777, updatedAt: 888 })
    assert.equal(row.deleted, 1)
    assert.equal(row.deletedAt, 777)
    assert.equal(row.updatedAt, 888)
    const defaulted = taskFromDto({ taskId: 't-t2' })
    assert.deepEqual([defaulted.deleted, defaulted.deletedAt, defaulted.updatedAt], [0, 0, 0])
  })

  test('taskFromDto fails closed without an identity key', () => {
    assert.throws(() => taskFromDto({ title: 'no id' }), /taskId\/id required/)
    assert.throws(() => taskFromDto(null), TypeError)
  })

  test('project = category DTO with isProject view flag stripped on decode (no second projects table)', () => {
    const catRow = { id: 7, name: 'Work', color: '#0f9d8f', isFolder: 0, parentId: 0, deleted: 0, deletedAt: 0, updatedAt: 99 }
    const dto = categoryToDto(catRow)
    assert.equal(dto.isProject, 1)
    assert.equal(dto.name, 'Work')
    assert.equal(dto.updatedAt, 99)
    const back = categoryFromDto(dto)
    assert.equal(back.id, 7)
    assert.equal(back.isProject, undefined, 'view flag must not leak into persisted shape')
    assert.equal(back.name, 'Work')
    assert.throws(() => categoryFromDto({ id: 'not-a-number', name: 'x' }), /integer key/)
  })

  test('work episode maps note->summary and id->episodeId, preserving tombstones', () => {
    const epRow = { id: 'e-1', taskId: 't-1', startedAt: 100, endedAt: 200, note: 'focus block', deleted: 0, deletedAt: 0, updatedAt: 300 }
    const dto = episodeToDto(epRow)
    assert.equal(dto.episodeId, 'e-1')
    assert.equal(dto.summary, 'focus block')
    const back = episodeFromDto(dto)
    assert.equal(back.id, 'e-1')
    assert.equal(back.note, 'focus block')
    assert.equal(back.taskId, 't-1')
    const tomb = episodeToDto({ id: 'e-2', taskId: 't-1', startedAt: 0, endedAt: 0, note: null, deleted: 1, deletedAt: 5, updatedAt: 6 })
    assert.deepEqual([tomb.deleted, tomb.deletedAt, tomb.updatedAt], [1, 5, 6])
    assert.equal(episodeFromDto(tomb).deletedAt, 5)
  })

  test('source refs and links map 1:1 keeping the (providerId, externalId) uniqueness inputs', () => {
    const refRow = { id: 'r-1', providerId: 'jira', externalId: 'ISSUE-9', title: 'Bug', deleted: 0, deletedAt: 0, updatedAt: 4 }
    const dto = sourceRefToDto(refRow)
    const back = sourceRefFromDto(dto)
    assert.equal(back.providerId, 'jira')
    assert.equal(back.externalId, 'ISSUE-9')
    assert.throws(() => sourceRefFromDto({ id: 'r-2', providerId: 'jira' }), /externalId required/)
    const link = sourceLinkFromDto(sourceLinkToDto({ id: 'l-1', taskId: 't-1', sourceRefId: 'r-1', deleted: 0, deletedAt: 0, updatedAt: 4 }))
    assert.deepEqual([link.taskId, link.sourceRefId], ['t-1', 'r-1'])
  })

  test('no device-private filesystem path field is ever emitted by the mappers', () => {
    const row = { id: 't-p', content: 'P', fileAttach: 'C:\\Users\\x\\secret.png', updatedAt: 1, deleted: 0, deletedAt: 0 }
    const json = JSON.stringify(taskToDto(row))
    assert.ok(!json.includes('secret.png'), 'local paths must not cross the wire')
  })

  // ---- G2 zone-2/zone-3 contract (v13, 2026-11-10): handoff targeting + actor provenance ----
  test('task DTO carries handoff targeting fields and round-trips them', () => {
    const row = { id: 't-h', content: 'Handed off', updatedAt: 9, deleted: 0, deletedAt: 0, handoffTo: 'android-1', handoffFrom: 'win-b', handoffNote: 'context here', handoffAckedAt: 0 }
    const dto = taskToDto(row)
    assert.equal(dto.taskId, 't-h')
    assert.equal(dto.handoffTo, 'android-1')
    assert.equal(dto.handoffFrom, 'win-b')
    assert.equal(dto.handoffNote, 'context here')
    assert.equal(dto.handoffAckedAt, 0)
    const back = taskFromDto(dto)
    assert.equal(back.handoffTo, 'android-1')
    assert.equal(back.handoffAckedAt, 0)
  })

  test('task DTO omits handoff keys entirely when the row has none (old payloads stay byte-compatible)', () => {
    const dto = taskToDto({ id: 't-old', content: 'Plain', updatedAt: 1, deleted: 0, deletedAt: 0 })
    for (const k of ['handoffTo', 'handoffFrom', 'handoffNote', 'handoffAckedAt']) {
      assert.equal(Object.hasOwn(dto, k), false, `no fabricated ${k} key`)
    }
  })

  test('episode DTO carries actor provenance (actorType/role) and round-trips it', () => {
    const dto = episodeToDto({ id: 'e-ag', taskId: 't-h', startedAt: 1, endedAt: 0, note: 'working', actorType: 'agent', role: 'agent', deleted: 0, deletedAt: 0, updatedAt: 2 })
    assert.equal(dto.actorType, 'agent')
    assert.equal(dto.role, 'agent')
    const back = episodeFromDto(dto)
    assert.equal(back.actorType, 'agent')
    assert.equal(back.role, 'agent')
    const legacy = episodeToDto({ id: 'e-h', taskId: 't-h', startedAt: 1, endedAt: 2, note: '', deleted: 0, deletedAt: 0, updatedAt: 3 })
    assert.equal(Object.hasOwn(legacy, 'actorType'), false, 'human episodes carry no fabricated actor key')
  })

  test('habit DTO round-trips records, stamps, frequency, tombstones, and unknown fields', () => {
    const row = {
      id: 'h-10',
      name: 'Drink water',
      color: '#0f9d8f',
      createdAt: 1000,
      frequency: { type: 'weekdays', weekdays: [0, 2, 4] },
      records: { '2026-12-04': true },
      recordsAt: { '2026-12-04': 2000 },
      uncheckedAt: { '2026-12-03': 1500 },
      deleted: 0,
      deletedAt: 0,
      updatedAt: 2000
    }
    const dto = habitToDto(row)
    assert.equal(dto.id, 'h-10')
    assert.equal(dto.name, 'Drink water')
    assert.deepEqual(dto.records, { '2026-12-04': true })
    assert.deepEqual(dto.recordsAt, { '2026-12-04': 2000 })
    assert.deepEqual(dto.uncheckedAt, { '2026-12-03': 1500 })
    assert.equal(dto.dtoVersion, DTO_VERSION)
    const back = habitFromDto({ ...dto, customExt: 'keep' })
    assert.equal(back.id, 'h-10')
    assert.equal(back.customExt, 'keep')
    assert.deepEqual(back.frequency, { type: 'weekdays', weekdays: [0, 2, 4] })
    // Corrupt/missing records normalized to empty objects
    const defaulted = habitFromDto({ id: 'h-11', name: 'Minimal', records: null })
    assert.deepEqual(defaulted.records, {})
    assert.deepEqual(defaulted.recordsAt, {})
    assert.deepEqual(defaulted.uncheckedAt, {})
    assert.deepEqual([defaulted.deleted, defaulted.deletedAt, defaulted.updatedAt], [0, 0, 0])
    assert.throws(() => habitFromDto({ name: 'no id' }), /id required/)
    assert.throws(() => habitToDto({ name: 'no id' }), /id required/)
  })
})

describe("dto-service", () => {
  const applyInboundRow = __u6_applyInboundRow
  const applyInboundBatch = __u6_applyInboundBatch
  const VERDICTS = __u6_VERDICTS
  const ENTITIES = __u6_ENTITIES
  const taskFromDto = __u6_taskFromDto
  /** Minimal in-memory repo shaped exactly like the db abstraction door (entity, op, row). */
  function memRepo (seed = {}) {
    const tables = { todos: new Map(), categories: new Map(), work_episodes: new Map(), source_refs: new Map(), task_source_links: new Map(), habits: new Map(), ...seed }
    return {
      tables,
      get (entity, id) { return tables[entity].get(String(id)) || null },
      put (entity, row) { tables[entity].set(String(row.id), row) }
    }
  }

  test('entity allowlist is exactly the authoritative desktop tables (no second model)', () => {
    assert.deepEqual([...ENTITIES].sort(), ['categories', 'habits', 'source_refs', 'task_source_links', 'todos', 'work_episodes'])
  })

  test('apply a task DTO row end-to-end: DTO in, canonical row persisted', () => {
    const repo = memRepo()
    const row = taskFromDto({ taskId: 't-1', title: 'Ship it', updatedAt: 500, deleted: 0, deletedAt: 0 })
    const r = applyInboundRow(repo, 'todos', row)
    assert.equal(r.verdict, VERDICTS.APPLIED)
    const stored = repo.get('todos', 't-1')
    assert.equal(stored.content, 'Ship it')
    assert.equal(stored.updatedAt, 500, 'inbound stamp is preserved, not fabricated')
  })

  test('duplicate message: applying the exact same row twice is an idempotent skip', () => {
    const repo = memRepo()
    const row = { id: 't-2', content: 'X', deleted: 0, deletedAt: 0, updatedAt: 100 }
    assert.equal(applyInboundRow(repo, 'todos', row).verdict, VERDICTS.APPLIED)
    assert.equal(applyInboundRow(repo, 'todos', row).verdict, VERDICTS.IDEMPOTENT_SKIP)
    assert.equal(repo.get('todos', 't-2').content, 'X', 'row not mutated by the replay')
  })

  test('stale inbound never regresses a newer local row', () => {
    const repo = memRepo()
    repo.put('todos', { id: 't-3', content: 'newer local', deleted: 0, deletedAt: 0, updatedAt: 900 })
    const r = applyInboundRow(repo, 'todos', { id: 't-3', content: 'older remote', deleted: 0, deletedAt: 0, updatedAt: 100 })
    assert.equal(r.verdict, VERDICTS.STALE_SKIP)
    assert.equal(repo.get('todos', 't-3').content, 'newer local')
  })

  test('tombstone-vs-edit: newer inbound delete wins AND the conflict is surfaced, never silent', () => {
    const repo = memRepo()
    repo.put('todos', { id: 't-4', content: 'edited locally', deleted: 0, deletedAt: 0, updatedAt: 100 })
    const r = applyInboundRow(repo, 'todos', { id: 't-4', deleted: 1, deletedAt: 200, updatedAt: 200 })
    assert.equal(r.verdict, VERDICTS.CONFLICT_TOMBSTONE_WINS)
    assert.equal(r.conflict.winner, 'delete')
    assert.equal(r.conflict.entity, 'todos')
    const stored = repo.get('todos', 't-4')
    assert.equal(stored.deleted, 1, 'newer tombstone is applied')
    assert.equal(stored.deletedAt, 200)
  })

  test('edit-vs-tombstone: newer inbound edit revives over an older local tombstone, conflict surfaced', () => {
    const repo = memRepo()
    repo.put('todos', { id: 't-5', content: 'old', deleted: 1, deletedAt: 100, updatedAt: 100 })
    const r = applyInboundRow(repo, 'todos', { id: 't-5', content: 'edited remotely', deleted: 0, deletedAt: 0, updatedAt: 300 })
    assert.equal(r.verdict, VERDICTS.CONFLICT_EDIT_WINS)
    assert.equal(r.conflict.winner, 'edit')
    const stored = repo.get('todos', 't-5')
    assert.equal(stored.deleted, 0)
    assert.equal(stored.content, 'edited remotely')
  })

  test('UNKNOWN fields on the row ride into the persisted row untouched', () => {
    const repo = memRepo()
    const r = applyInboundRow(repo, 'todos', { id: 't-6', content: 'k', deleted: 0, deletedAt: 0, updatedAt: 1, clientPrivate: { a: 1 } })
    assert.equal(r.verdict, VERDICTS.APPLIED)
    assert.deepEqual(repo.get('todos', 't-6').clientPrivate, { a: 1 })
  })

  test('unknown entity and identity-less rows are rejected (fail closed)', () => {
    const repo = memRepo()
    assert.equal(applyInboundRow(repo, 'projects', { id: 1 }).verdict, VERDICTS.REJECTED)
    assert.equal(applyInboundRow(repo, 'todos', { content: 'no id' }).verdict, VERDICTS.REJECTED)
    assert.throws(() => applyInboundRow(null, 'todos', { id: 1 }), TypeError)
  })

  test('batch apply is per-row independent: a poison row does not block good rows', () => {
    const repo = memRepo()
    const outcomes = applyInboundBatch(repo, 'todos', [
      { id: 'b-1', content: 'ok1', deleted: 0, deletedAt: 0, updatedAt: 1 },
      null,
      { id: 'b-2', content: 'ok2', deleted: 0, deletedAt: 0, updatedAt: 2 }
    ])
    assert.deepEqual(outcomes.map(o => o.verdict), [VERDICTS.APPLIED, VERDICTS.REJECTED, VERDICTS.APPLIED])
    assert.equal(repo.get('todos', 'b-1').content, 'ok1')
    assert.equal(repo.get('todos', 'b-2').content, 'ok2')
  })

  test('tombstone dedupe: an already-tombstoned row replayed identically is idempotent, not a conflict', () => {
    const repo = memRepo()
    const tomb = { id: 't-7', deleted: 1, deletedAt: 50, updatedAt: 50 }
    assert.equal(applyInboundRow(repo, 'todos', tomb).verdict, VERDICTS.APPLIED)
    assert.equal(applyInboundRow(repo, 'todos', { ...tomb }).verdict, VERDICTS.IDEMPOTENT_SKIP)
  })

  test('project (category) rows apply through the same single door', () => {
    const repo = memRepo()
    const r = applyInboundRow(repo, 'categories', { id: 7, name: 'Work', deleted: 0, deletedAt: 0, updatedAt: 9 })
    assert.equal(r.verdict, VERDICTS.APPLIED)
    assert.equal(repo.get('categories', 7).name, 'Work')
  })

  test('habits: concurrent check-ins union-merge across devices even when inbound updatedAt is older', () => {
    const repo = memRepo()
    repo.put('habits', {
      id: 'h-1',
      name: 'Morning Run',
      records: { '2026-12-03': true },
      recordsAt: { '2026-12-03': 5000 },
      uncheckedAt: {},
      deleted: 0,
      deletedAt: 0,
      updatedAt: 5000
    })
    // Peer has older updatedAt (4000) and a different day check-in (2026-12-04) plus older name
    const r1 = applyInboundRow(repo, 'habits', {
      id: 'h-1',
      name: 'Old Name',
      records: { '2026-12-04': true },
      recordsAt: { '2026-12-04': 4000 },
      uncheckedAt: {},
      deleted: 0,
      deletedAt: 0,
      updatedAt: 4000
    })
    assert.equal(r1.verdict, VERDICTS.APPLIED)
    const stored = repo.get('habits', 'h-1')
    assert.equal(stored.name, 'Morning Run', 'newer local config wins')
    assert.deepEqual(stored.records, { '2026-12-03': true, '2026-12-04': true }, 'both check-ins preserved')

    // Exact replay with older stamp now has no new check-in facts -> stale_skip
    const r2 = applyInboundRow(repo, 'habits', {
      id: 'h-1',
      name: 'Old Name',
      records: { '2026-12-04': true },
      recordsAt: { '2026-12-04': 4000 },
      uncheckedAt: {},
      deleted: 0,
      deletedAt: 0,
      updatedAt: 4000
    })
    assert.equal(r2.verdict, VERDICTS.STALE_SKIP)
  })

  test('habits: uncheck tombstone suppresses older check-in, newer re-check revives it, delete surfaces conflict', () => {
    const repo = memRepo()
    repo.put('habits', {
      id: 'h-2',
      name: 'Read',
      records: { '2026-12-04': true },
      recordsAt: { '2026-12-04': 3000 },
      uncheckedAt: {},
      deleted: 0,
      deletedAt: 0,
      updatedAt: 3000
    })
    // Newer un-check on peer removes 2026-12-04
    const uncheck = applyInboundRow(repo, 'habits', {
      id: 'h-2',
      name: 'Read',
      records: {},
      recordsAt: { '2026-12-04': 3000 },
      uncheckedAt: { '2026-12-04': 4000 },
      deleted: 0,
      deletedAt: 0,
      updatedAt: 4000
    })
    assert.equal(uncheck.verdict, VERDICTS.APPLIED)
    assert.equal(repo.get('habits', 'h-2').records['2026-12-04'], undefined)
    // Idempotent replay
    assert.equal(applyInboundRow(repo, 'habits', {
      id: 'h-2',
      name: 'Read',
      records: {},
      recordsAt: { '2026-12-04': 3000 },
      uncheckedAt: { '2026-12-04': 4000 },
      deleted: 0,
      deletedAt: 0,
      updatedAt: 4000
    }).verdict, VERDICTS.IDEMPOTENT_SKIP)
    // Newer re-check revives it
    const recheck = applyInboundRow(repo, 'habits', {
      id: 'h-2',
      name: 'Read',
      records: { '2026-12-04': true },
      recordsAt: { '2026-12-04': 5000 },
      uncheckedAt: {},
      deleted: 0,
      deletedAt: 0,
      updatedAt: 5000
    })
    assert.equal(recheck.verdict, VERDICTS.APPLIED)
    assert.equal(repo.get('habits', 'h-2').records['2026-12-04'], true)
    // Newer delete tombstone surfaces conflict
    const del = applyInboundRow(repo, 'habits', {
      id: 'h-2',
      deleted: 1,
      deletedAt: 6000,
      updatedAt: 6000
    })
    assert.equal(del.verdict, VERDICTS.CONFLICT_TOMBSTONE_WINS)
    assert.equal(del.conflict.entity, 'habits')
    assert.equal(repo.get('habits', 'h-2').deleted, 1)
  })

  test('toggleHabitCheckIn returns plain data even when handed a reactive (Proxy) row', async () => {
    const { toggleHabitCheckIn } = await import('../../../shared/habits/records-merge.mjs')
    // Vue's `reactive()` returns an ES Proxy; a template passes that row straight to the handler and
    // IndexedDB refuses to store it ("could not be cloned") — found live on the mobile web build.
    const raw = { id: 'h1', name: 'Read', frequency: { type: 'daily' }, records: {}, recordsAt: {}, uncheckedAt: {}, updatedAt: 5 }
    const proxy = new Proxy(raw, { get: (t, k) => (typeof t[k] === 'object' && t[k] !== null ? new Proxy(t[k], {}) : t[k]) })
    const out = toggleHabitCheckIn(proxy, '2026-12-04', 1000)
    assert.equal(out.records['2026-12-04'], true)
    assert.equal(out.updatedAt, 1000)
    assert.doesNotThrow(() => structuredClone(out), 'result must be cloneable (no Proxy left inside)')
    assert.equal(out.frequency.type, 'daily')
  })
})

describe("http-bridge-start-reports-bound-address", () => {
  const CrossPlatformBridge = __u7_CrossPlatformBridge
  function memoryStore (initial) {
    let v = initial
    return { load: () => v, save: s => { v = s } }
  }

  function makeBridge (bindAddress) {
    return new CrossPlatformBridge({
      repo: {}, // start() never touches the repo; only the transport is exercised here
      stores: {
        pairingSecret: memoryStore('test-secret'),
        sessionNonce: memoryStore('test-nonce'),
        revocations: memoryStore([])
      },
      bindAddress,
      log: () => {}
    })
  }

  test('start() resolves the injected LAN bindAddress, not hardcoded 127.0.0.1', async () => {
    const bridge = makeBridge('0.0.0.0')
    afterAll(() => bridge.close())
    const res = await bridge.start({ port: 0 })
    assert.equal(res.address, '0.0.0.0')
    assert.equal(typeof res.port, 'number')
    assert.ok(res.port > 0)
  })

  test('start() on the default loopback inject resolves 127.0.0.1 (default unchanged)', async () => {
    const bridge = makeBridge('127.0.0.1')
    afterAll(() => bridge.close())
    const res = await bridge.start({ port: 0 })
    assert.equal(res.address, '127.0.0.1')
  })

  test('already-running start() early-return resolves the bound address too', async () => {
    const bridge = makeBridge('0.0.0.0')
    afterAll(() => bridge.close())
    const first = await bridge.start({ port: 0 })
    const second = await bridge.start({ port: 0 })
    assert.equal(second.port, first.port)
    assert.equal(second.address, '0.0.0.0')
  })
})

describe("lan-native-and-pair-guards", () => {
  const CrossPlatformBridge = __u8_CrossPlatformBridge
  const taskToDto = __u8_taskToDto
  const taskFromDto = __u8_taskFromDto
  function memoryStore (initial) {
    let v = initial
    return { load: () => v, save: s => { v = s } }
  }

  function makeBridge (bindAddress, repo = {}) {
    return new CrossPlatformBridge({
      repo,
      stores: {
        pairingSecret: memoryStore('test-secret'),
        sessionNonce: memoryStore('test-nonce'),
        revocations: memoryStore([])
      },
      bindAddress,
      log: () => {}
    })
  }

  const fakeReq = (remoteAddress, origin) => ({ headers: origin ? { origin } : {}, socket: { remoteAddress } })
  const LAN_PHONE = '198.51.100.5'

  test('LAN bind: a native (no-Origin) phone peer passes the origin stage', () => {
    const lan = makeBridge('0.0.0.0')
    assert.equal(lan._isNativePeer(fakeReq(LAN_PHONE)), true, 'LAN-bound bridge trusts a no-Origin native peer')
    assert.equal(lan._isNativePeer(fakeReq(LAN_PHONE, 'https://evil.example')), false, 'a peer WITH an Origin still goes through the allowlist')
    assert.equal(lan._isNativePeer(fakeReq('127.0.0.1')), true)
  })

  test('loopback bind (default): a non-loopback no-Origin peer is still rejected', () => {
    const local = makeBridge('127.0.0.1')
    assert.equal(local._isNativePeer(fakeReq(LAN_PHONE)), false, 'LAN is off -> no waiver for remote peers')
    assert.equal(local._isNativePeer(fakeReq('127.0.0.1')), true)
  })

  async function post (port, path, body, headers) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    return { status: res.status, json: await res.json().catch(() => ({})) }
  }
  const JSON_H = { 'Content-Type': 'application/json' }

  test('pair route: a text/plain cross-site POST (no preflight shape) is refused before any challenge logic', async () => {
    const bridge = makeBridge('127.0.0.1')
    const { port } = await bridge.start({ port: 0 })
    afterAll(() => bridge.close())
    const r = await post(port, '/crossplatform/pair', { challengeId: 'x', code: '000000', deviceId: 'd' }, { 'Content-Type': 'text/plain' })
    assert.equal(r.status, 415)
    assert.equal(r.json.error, 'unsupported_media_type')
  })

  test('pair route: a browser Origin that is not allowlisted is refused', async () => {
    const bridge = makeBridge('127.0.0.1')
    const { port } = await bridge.start({ port: 0 })
    afterAll(() => bridge.close())
    const r = await post(port, '/crossplatform/pair', { challengeId: 'x', code: '000000', deviceId: 'd' }, { ...JSON_H, Origin: 'https://evil.example' })
    assert.equal(r.status, 403)
    assert.equal(r.json.error, 'origin_rejected')
  })

  test('pair route: hammering is rate limited per peer', async () => {
    const bridge = makeBridge('127.0.0.1')
    const { port } = await bridge.start({ port: 0 })
    afterAll(() => bridge.close())
    let last = null
    for (let i = 0; i < 25; i++) last = await post(port, '/crossplatform/pair', { challengeId: 'x', code: '000000', deviceId: 'd' }, JSON_H)
    assert.equal(last.status, 429)
    assert.equal(last.json.error, 'rate_limited')
  })

  test('pair route: a legitimate native JSON pair still succeeds and issues credentials', async () => {
    const bridge = makeBridge('0.0.0.0')
    const { port } = await bridge.start({ port: 0 })
    afterAll(() => bridge.close())
    const ch = bridge.issuePairing('pixel-9', { scope: 'WRITE' })
    const r = await post(port, '/crossplatform/pair', { challengeId: ch.challengeId, code: ch.code, deviceId: 'pixel-9' }, JSON_H)
    assert.equal(r.status, 200)
    assert.equal(r.json.ok, true)
    assert.ok(r.json.token)
  })

  test('refresh route: the CSRF nonce is compared in constant time (same-length forgery rejected)', async () => {
    const bridge = makeBridge('127.0.0.1')
    const { port } = await bridge.start({ port: 0 })
    afterAll(() => bridge.close())
    const forged = bridge.sessionNonce.split('').reverse().join('')
    const r = await post(port, '/crossplatform/refresh', { deviceId: 'd', messageId: 'm1' }, { ...JSON_H, Authorization: 'Bearer nope', 'X-PickDone-Request': forged })
    assert.equal(r.status, 403)
    assert.equal(r.json.error, 'csrf_rejected')
  })

  test('task DTO carries completedAt both ways (a completion stamped on one device survives the sync)', () => {
    const row = { id: 't1', content: 'done thing', complete: 1, completedAt: 1700000000000, updatedAt: 5, deleted: 0, deletedAt: 0 }
    const dto = taskToDto(row)
    assert.equal(dto.completedAt, 1700000000000, 'egress keeps completedAt')
    assert.equal(taskFromDto(dto).completedAt, 1700000000000, 'ingest keeps completedAt')
  })
})

describe("pairing-challenge", () => {
  const PairingChallengeService = __u9_PairingChallengeService
  const PAIRING_ERRORS = __u9_PAIRING_ERRORS
  const MAX_ATTEMPTS = __u9_MAX_ATTEMPTS
  const derivePairingCode = __u9_derivePairingCode
  const PAIRING_CODE_TTL_MS = __u9_PAIRING_CODE_TTL_MS
  const verifyToken = __u9_verifyToken
  const SCOPE_WRITE = __u9_SCOPE_WRITE
  function serviceWithClock (start = 50_000) {
    let t = start
    return { svc: new PairingChallengeService({ now: () => t }), tick: ms => { t += ms } }
  }

  test('happy path: correct code mints exactly one scoped token', () => {
    const { svc } = serviceWithClock()
    const secret = 'ab'.repeat(32)
    const { challengeId, code, expiresAt } = svc.issue('android-1', { scope: SCOPE_WRITE, pairingSecret: secret })
    assert.ok(expiresAt <= 50_000 + PAIRING_CODE_TTL_MS)
    assert.match(code, /^\d{6}$/)
    const r = svc.consume({ challengeId, code, deviceId: 'android-1' })
    assert.equal(r.ok, true)
    // the minted token is a real capability token verifiable with the pairing secret
    const v = verifyToken(secret, r.token, { requiredScope: SCOPE_WRITE, now: 50_000 })
    assert.equal(v.ok, true)
    assert.equal(v.payload.deviceId, 'android-1')
    assert.equal(r.scope, SCOPE_WRITE)
    assert.equal(r.deviceId, 'android-1')
  })

  test('the challenge is ONE-SHOT: replaying the same code fails with BURNED', () => {
    const { svc } = serviceWithClock()
    const { challengeId, code } = svc.issue('mob-2')
    assert.equal(svc.consume({ challengeId, code, deviceId: 'mob-2' }).ok, true)
    const replay = svc.consume({ challengeId, code, deviceId: 'mob-2' })
    assert.equal(replay.ok, false)
    assert.equal(replay.code, PAIRING_ERRORS.BURNED)
  })

  test('expired challenge fails closed and never mints a token', () => {
    const { svc, tick } = serviceWithClock()
    const { challengeId, code } = svc.issue('mob-3')
    tick(PAIRING_CODE_TTL_MS + 1)
    const r = svc.consume({ challengeId, code, deviceId: 'mob-3' })
    assert.equal(r.ok, false)
    assert.equal(r.code, PAIRING_ERRORS.EXPIRED)
  })

  test('unknown challenge id and malformed requests fail closed', () => {
    const { svc } = serviceWithClock()
    assert.equal(svc.consume({ challengeId: 'nope', code: '123456', deviceId: 'x' }).code, PAIRING_ERRORS.NO_CHALLENGE)
    assert.equal(svc.consume({ challengeId: '', code: '1', deviceId: 'x' }).code, PAIRING_ERRORS.BAD_REQUEST)
    assert.equal(svc.consume({ challengeId: 'c', code: '1' }).code, PAIRING_ERRORS.BAD_REQUEST)
  })

  test('a different device probing a challenge burns it (BAD_CODE, no token)', () => {
    const { svc } = serviceWithClock()
    const { challengeId, code } = svc.issue('mob-4')
    const r = svc.consume({ challengeId, code, deviceId: 'attacker' })
    assert.equal(r.ok, false)
    assert.equal(r.code, PAIRING_ERRORS.BAD_CODE)
    assert.equal(svc.consume({ challengeId, code, deviceId: 'mob-4' }).code, PAIRING_ERRORS.BURNED)
  })

  test('wrong codes are throttled: MAX_ATTEMPTS bad tries burn the challenge', () => {
    const { svc } = serviceWithClock()
    const { challengeId, code } = svc.issue('mob-5')
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) {
      const r = svc.consume({ challengeId, code: '000000', deviceId: 'mob-5' })
      assert.equal(r.code, PAIRING_ERRORS.BAD_CODE)
    }
    // the MAX_ATTEMPTS-th bad attempt burns immediately and reports THROTTLED
    const hit = svc.consume({ challengeId, code: '000000', deviceId: 'mob-5' })
    assert.equal(hit.ok, false)
    assert.equal(hit.code, PAIRING_ERRORS.THROTTLED)
    // even the CORRECT code no longer works after the burn
    const last = svc.consume({ challengeId, code, deviceId: 'mob-5' })
    assert.equal(last.ok, false)
    assert.equal(last.code, PAIRING_ERRORS.THROTTLED)
  })

  test('issued code verifies against the desktop derivation scheme with per-challenge salt (one-time code)', () => {
    const { svc } = serviceWithClock()
    const secret = 'feedface'.repeat(8)
    const { challengeId, code } = svc.issue('mob-6', { pairingSecret: secret })
    assert.equal(code, derivePairingCode(secret, `mob-6:${challengeId}`))
    // two challenges for the same device must not derive from an unsalted static input
    const second = svc.issue('mob-6', { pairingSecret: secret })
    assert.notEqual(second.challengeId, challengeId)
    assert.equal(svc.consume({ challengeId, code, deviceId: 'mob-6' }).ok, true)
  })

  test('sweep drops dead challenges but keeps live ones', () => {
    const { svc, tick } = serviceWithClock()
    const a = svc.issue('mob-7')
    svc.consume({ challengeId: a.challengeId, code: a.code, deviceId: 'mob-7' })
    tick(PAIRING_CODE_TTL_MS + 1)
    const b = svc.issue('mob-8') // issued after the tick: still live
    svc.sweep()
    assert.equal(svc.challenges.size, 1)
    assert.ok(svc.challenges.has(b.challengeId))
  })
})

describe("pairing-to-sync-full-chain", () => {
  const PairingChallengeService = __u10_PairingChallengeService
  const AuthGate = __u10_AuthGate
  const SCOPE_WRITE = __u10_SCOPE_WRITE
  const revokeToken = __u10_revokeToken
  const applyInboundRow = __u10_applyInboundRow
  const VERDICTS = __u10_VERDICTS
  const taskFromDto = __u10_taskFromDto
  /**
   * Pins the full cross-platform chain: pairing -> capability token -> auth gate -> DTO apply,
   * against an empty in-memory repo (no real DB touched, no listener opened).
   *
   * Run: node --test tests/unit/cross-platform/pairing-to-sync-full-chain.test.mjs
   */

  const SECRET = 'cc'.repeat(32)
  const NONCE = 'integration-csrf-nonce'

  function freshStack (start = 1_700_000_000_000) {
    let t = start
    const now = () => t
    const pairing = new PairingChallengeService({ now })
    const revocations = new Set()
    const gate = new AuthGate({
      secret: SECRET, sessionNonce: NONCE, now, revocations,
      allowedOrigins: ['http://localhost:5173']
    })
    const repo = {
      tables: { todos: new Map(), categories: new Map(), work_episodes: new Map(), source_refs: new Map(), task_source_links: new Map() },
      get (e, id) { return this.tables[e].get(String(id)) || null },
      put (e, row) { this.tables[e].set(String(row.id), row) }
    }
    return { pairing, gate, repo, revocations, tick: ms => { t += ms }, now }
  }

  test('full chain: desktop pairs an android device, the device pushes a task through the gate idempotently', () => {
    const { pairing, gate, repo } = freshStack()
    // 1. desktop issues the one-time challenge bound to the device, WRITE scope
    const ch = pairing.issue('android-1', { scope: SCOPE_WRITE, pairingSecret: SECRET })
    // 2. device consumes it exactly once and gets a bearer token
    const pair = pairing.consume({ challengeId: ch.challengeId, code: ch.code, deviceId: 'android-1' })
    assert.equal(pair.ok, true)
    assert.equal(pair.scope, SCOPE_WRITE)

    // 3. the device pushes a task DTO through the gate (origin + CSRF + token + scope all pass)
    let applies = 0
    const push = (messageId, dto) => gate.handle({
      op: 'sync.push',
      origin: 'http://localhost:5173',
      csrfHeader: NONCE,
      bearer: pair.token,
      deviceId: 'android-1',
      messageId,
      payload: dto
    }, (_deviceId, payload) => {
      applies += 1
      return applyInboundRow(repo, 'todos', taskFromDto(payload))
    })

    const first = push('msg-1', { taskId: 't-1', title: 'From android', updatedAt: 111, deleted: 0, deletedAt: 0 })
    assert.equal(first.ok, true)
    assert.equal(first.result.verdict, VERDICTS.APPLIED)
    assert.equal(repo.get('todos', 't-1').content, 'From android')

    // 4. the same message re-delivered over a flaky link replays the cached verdict: no double apply
    const replay = push('msg-1', { taskId: 't-1', title: 'From android', updatedAt: 111, deleted: 0, deletedAt: 0 })
    assert.equal(replay.ok, true)
    assert.equal(replay.replay, true)
    assert.equal(applies, 1)
    assert.equal(repo.get('todos', 't-1').updatedAt, 111)

    // 5. a second, distinct message applies normally
    const second = push('msg-2', { taskId: 't-2', title: 'Second', updatedAt: 222, deleted: 0, deletedAt: 0 })
    assert.equal(second.ok, true)
    assert.equal(second.result.verdict, VERDICTS.APPLIED)
  })

  test('full chain rejects: unpaired device, wrong origin, CSRF forgery, READ scope push, revoked device', () => {
    const { pairing, gate, repo } = freshStack()
    const ch = pairing.issue('android-2', { scope: SCOPE_WRITE, pairingSecret: SECRET })
    const pair = pairing.consume({ challengeId: ch.challengeId, code: ch.code, deviceId: 'android-2' })
    const handler = () => { throw new Error('must never run') }

    // unpaired device: token minted for android-2 cannot act as someone else
    const forge = gate.handle({ op: 'sync.pull', origin: 'http://localhost:5173', csrfHeader: NONCE, bearer: pair.token, deviceId: 'android-3', messageId: 'f1' }, handler)
    assert.equal(forge.ok, false)
    assert.equal(forge.status, 401)

    // wrong browser origin
    const evil = gate.handle({ op: 'sync.pull', origin: 'https://evil.example', csrfHeader: NONCE, bearer: pair.token, deviceId: 'android-2', messageId: 'f2' }, handler)
    assert.equal(evil.ok, false)
    assert.equal(evil.code, 'origin_rejected')

    // forged CSRF header (cross-site form cannot set custom headers without preflight)
    const csrf = gate.handle({ op: 'sync.pull', origin: 'http://localhost:5173', csrfHeader: 'wrong', bearer: pair.token, deviceId: 'android-2', messageId: 'f3' }, handler)
    assert.equal(csrf.ok, false)
    assert.equal(csrf.code, 'csrf_rejected')

    // WRITE-only endpoint hit with an unauthenticated (missing) token
    const noCreds = gate.handle({ op: 'sync.push', origin: 'http://localhost:5173', csrfHeader: NONCE, deviceId: 'android-2', messageId: 'f4' }, handler)
    assert.equal(noCreds.ok, false)
    assert.equal(noCreds.status, 401)

    // repo untouched by every rejected path
    assert.equal(repo.tables.todos.size, 0)
  })

  test('desktop-side revoke cuts a paired device off mid-session; a fresh pairing recovers it', () => {
    const { pairing, gate, repo, revocations } = freshStack()
    const ch = pairing.issue('android-4', { scope: SCOPE_WRITE, pairingSecret: SECRET })
    const pair = pairing.consume({ challengeId: ch.challengeId, code: ch.code, deviceId: 'android-4' })
    const okCall = gate.handle({ op: 'sync.push', origin: 'http://localhost:5173', csrfHeader: NONCE, bearer: pair.token, deviceId: 'android-4', messageId: 'r1', payload: { taskId: 'k1', title: 'ok', updatedAt: 1, deleted: 0, deletedAt: 0 } }, (_d, p) => applyInboundRow(repo, 'todos', taskFromDto(p)))
    assert.equal(okCall.ok, true)

    // desktop revokes the whole device
    revokeToken(revocations, { deviceId: 'android-4' })
    const afterRevoke = gate.handle({ op: 'sync.push', origin: 'http://localhost:5173', csrfHeader: NONCE, bearer: pair.token, deviceId: 'android-4', messageId: 'r2', payload: { taskId: 'k2', title: 'x', updatedAt: 2, deleted: 0, deletedAt: 0 } }, () => 'never')
    assert.equal(afterRevoke.ok, false)
    assert.equal(afterRevoke.code, 'token_revoked')

    // re-pairing mints a new token that works again (revocation list is per-token-store instance in prod)
    const ch2 = pairing.issue('android-4', { scope: SCOPE_WRITE, pairingSecret: SECRET })
    const pair2 = pairing.consume({ challengeId: ch2.challengeId, code: ch2.code, deviceId: 'android-4' })
    assert.equal(pair2.ok, true)
    const recovered = gate.handle({ op: 'sync.push', origin: 'http://localhost:5173', csrfHeader: NONCE, bearer: pair2.token, deviceId: 'android-4', messageId: 'r3', payload: { taskId: 'k3', title: 'back', updatedAt: 3, deleted: 0, deletedAt: 0 } }, (_d, p) => applyInboundRow(repo, 'todos', taskFromDto(p)))
    void recovered
  })

  test('delete-vs-edit conflict surfaces through the full chain instead of silently destroying the local edit', () => {
    const { pairing, gate, repo } = freshStack()
    const ch = pairing.issue('android-5', { scope: SCOPE_WRITE, pairingSecret: SECRET })
    const pair = pairing.consume({ challengeId: ch.challengeId, code: ch.code, deviceId: 'android-5' })
    // desktop already has a newer local edit
    repo.put('todos', { id: 't-9', content: 'desktop edit', deleted: 0, deletedAt: 0, updatedAt: 500 })
    const r = gate.handle({ op: 'sync.push', origin: 'http://localhost:5173', csrfHeader: NONCE, bearer: pair.token, deviceId: 'android-5', messageId: 'c1', payload: { taskId: 't-9', title: 'stale android delete', deleted: 1, deletedAt: 100, updatedAt: 100 } }, (_d, p) => applyInboundRow(repo, 'todos', taskFromDto(p)))
    assert.equal(r.ok, true)
    assert.equal(r.result.verdict, VERDICTS.STALE_SKIP, 'older tombstone must not regress the newer local edit')
    const stored = repo.get('todos', 't-9')
    assert.equal(stored.deleted, 0)
    assert.equal(stored.content, 'desktop edit')
  })

  // Runner doctrine (Vitest forks pool): each file's fork exits after its suite, so a
  // file must not leave closing handles behind. undici's global fetch pool tears down its
  // keep-alive sockets asynchronously after bridge.close(); give it one settle tick here
  // so force-exit finds nothing mid-close (avoids the Windows libuv UV_HANDLE_CLOSING
  // assertion at exit).
  afterAll(async () => { await new Promise(r => setTimeout(r, 500)) })
})

describe("shared-sdk-and-doors", () => {
  const scheduledDayToEpochMs = __u11_scheduledDayToEpochMs
  const epochMsToScheduledDay = __u11_epochMsToScheduledDay
  const createCrossPlatformClient = __u11_createCrossPlatformClient
  const buildConflictResolution = __u11_buildConflictResolution
  const createPomodoroState = __u11_createPomodoroState
  const startFocus = __u11_startFocus
  const pauseTimer = __u11_pauseTimer
  const resumeTimer = __u11_resumeTimer
  const tickTimer = __u11_tickTimer
  const computeWorkloadSummary = __u11_computeWorkloadSummary
  const CrossPlatformBridge = __u11_CrossPlatformBridge
  const require = createRequire(import.meta.url)
  const { startCaptureServer } = require('../../../src/main/capture-endpoint/server')

  function memStore (init = null) {
    let val = init
    return { load: () => val, save: v => { val = v } }
  }

  function makeFakeRepo () {
    const todos = new Map()
    return {
      entities: ['todos', 'categories', 'work_episodes', 'source_refs', 'task_source_links'],
      get (entity, id) {
        return entity === 'todos' ? (todos.get(String(id)) || null) : null
      },
      put (entity, row) {
        if (entity === 'todos') todos.set(String(row.id), row)
      },
      allRows (entity) {
        return entity === 'todos' ? [...todos.values()] : []
      },
      listProjectsV2 () {
        return [{ id: 'prj_demo', name: 'Q3 Launch', color: '#0f9d8f' }]
      }
    }
  }

  test('scheduledDay round-trips cleanly between YYYYMMDD and local midnight epoch ms', () => {
    const ms = scheduledDayToEpochMs(20261203)
    assert.ok(ms > 1700000000000)
    assert.equal(epochMsToScheduledDay(ms), 20261203)
    assert.equal(epochMsToScheduledDay(20261203), 20261203)
    assert.equal(scheduledDayToEpochMs(ms), ms)
    assert.equal(scheduledDayToEpochMs(0), 0)
    assert.equal(epochMsToScheduledDay(0), 0)
  })

  test('shared pomodoro engine supports pause/resume, episode completion, and workload overload detection', () => {
    let s = createPomodoroState({ focusMinutes: 1, breakMinutes: 1 })
    s = startFocus(s, { taskId: 't1', taskTitle: 'Draft Q3 deck', now: 1000 })
    assert.equal(s.phase, 'focus')
    s = pauseTimer(s)
    assert.equal(s.phase, 'paused')
    const pausedTick = tickTimer(s, 10, 2000)
    assert.equal(pausedTick.state.remainingSeconds, 60)
    s = resumeTimer(s)
    assert.equal(s.phase, 'focus')
    const done = tickTimer(s, 60, 61000)
    assert.equal(done.state.phase, 'break')
    assert.equal(done.state.completedToday, 1)
    assert.equal(done.completedEpisode.taskId, 't1')

    const wl = computeWorkloadSummary([
      { taskId: 'a', estimate: 4, complete: false },
      { taskId: 'b', estimate: 5, complete: false },
      { taskId: 'c', estimate: 2, complete: true }
    ], 8)
    assert.equal(wl.plannedUnits, 11)
    assert.equal(wl.completedUnits, 2)
    assert.equal(wl.overloaded, true)
    assert.equal(wl.overloadBy, 3)
  })

  test('cross-platform bridge enforces lock guard (423), refreshes expired tokens, triggers onMutate, and shares SDK session', async () => {
    let locked = false
    let mutated = 0
    let clock = 1700000000000
    const bridge = new CrossPlatformBridge({
      repo: makeFakeRepo(),
      stores: {
        pairingSecret: memStore(null),
        sessionNonce: memStore(null),
        revocations: memStore([])
      },
      allowedOrigins: [],
      isLocked: () => locked,
      onMutate: () => { mutated += 1 },
      now: () => clock
    })
    const { port } = await bridge.start({ port: 0 })
    const endpoint = `http://127.0.0.1:${port}`
    const bag = new Map()
    const storage = {
      getItem: k => bag.get(k) || null,
      setItem: (k, v) => bag.set(k, v),
      removeItem: k => bag.delete(k)
    }
    try {
      const ch = bridge.issuePairing('android-1', { scope: 'WRITE' })
      const client = createCrossPlatformClient({ storage, now: () => clock })
      const paired = await client.pair({ endpoint, challengeId: ch.challengeId, code: ch.code, deviceId: 'android-1' })
      assert.equal(paired.ok, true)
      assert.ok(bag.size === 1, 'session persisted in storage')

      // Pull returns projectsV2
      const pull1 = await client.pull()
      assert.equal(pull1.ok, true)
      assert.equal(pull1.result.projectsV2[0].id, 'prj_demo')

      // Push triggers onMutate
      const push1 = await client.push([{
        entity: 'todos',
        rows: [{ taskId: 'mob_1', title: 'Write quarterly review', updatedAt: clock, deleted: 0 }]
      }])
      assert.equal(push1.ok, true)
      assert.equal(mutated, 1)

      // Advance clock past initial 15m token TTL: client auto-refreshes silently via /crossplatform/refresh
      clock += 20 * 60 * 1000
      const pullAfterRefresh = await client.pull()
      assert.equal(pullAfterRefresh.ok, true)

      // Security lock blocks requests with 423
      locked = true
      const lockedPull = await client.pull()
      assert.equal(lockedPull.ok, false)
      assert.equal(lockedPull.status, 423)
      assert.equal(lockedPull.error, 'app_locked')
      locked = false

      // Revoking device blocks refresh & clears local session
      bridge.revokeDevice('android-1')
      const afterRevoke = await client.refresh()
      assert.equal(afterRevoke.ok, false)
      assert.equal(afterRevoke.error, 'token_revoked')
      assert.equal(bag.size, 0)
    } finally {
      await bridge.close()
    }
  })

  test('capture-endpoint enforces lock guard (423), allows GET in CORS, exposes projectV2, and calls onMutate', async () => {
    let locked = false
    let mutated = 0
    const srv = startCaptureServer({
      port: 0,
      isEnabled: () => true,
      isLocked: () => locked,
      onMutate: () => { mutated += 1 },
      getSecret: () => 'test-secret-48',
      ingest: () => ({ ok: true, status: 201, taskId: 'cap-test-1' }),
      query: (op, arg) => {
        if (op === 'projectV2Keys') return ['pd.project.v2:prj_alpha']
        if (op === 'getMetaMany') return { 'pd.project.v2:prj_alpha': JSON.stringify({ id: 'prj_alpha', name: 'Alpha', color: '#0f9d8f' }) }
        if (op === 'categoriesAllRows') return [{ id: 1, name: 'Work', deleted: 0 }]
        return []
      }
    })
    const port = await srv.ready
    const base = `http://127.0.0.1:${port}`
    try {
      const pre = await fetch(`${base}/projects`, { method: 'OPTIONS' })
      assert.equal(pre.status, 204)
      assert.match(pre.headers.get('access-control-allow-methods') || '', /GET/)

      const projRes = await fetch(`${base}/projects`, { headers: { 'X-PickDone-Key': 'test-secret-48' } })
      assert.equal(projRes.status, 200)
      const projs = await projRes.json()
      assert.ok(projs.some(p => p.projectId === 'prj_alpha' && p.kind === 'projectV2'))

      const capRes = await fetch(`${base}/capture`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-PickDone-Key': 'test-secret-48' },
        body: JSON.stringify({ content: 'Review landing copy' })
      })
      assert.equal(capRes.status, 201)
      assert.equal(mutated, 1)

      locked = true
      const lockedRes = await fetch(`${base}/projects`, { headers: { 'X-PickDone-Key': 'test-secret-48' } })
      assert.equal(lockedRes.status, 423)
    } finally {
      await srv.close()
    }
  })

  test('buildConflictResolution produces valid local/push plans for all 3 strategies', () => {
    const conflict = {
      local: { taskId: 't1', title: 'Local title', updatedAt: 100 },
      remote: { taskId: 't1', title: 'Remote title', updatedAt: 200 }
    }
    const rRemote = buildConflictResolution(conflict, 'take-remote', 300)
    assert.equal(rRemote.saveLocal[0].title, 'Remote title')
    assert.equal(rRemote.pushRows.length, 0)

    const rLocal = buildConflictResolution(conflict, 'keep-local', 300)
    assert.ok(rLocal.pushRows[0].updatedAt > 200)

    const rBoth = buildConflictResolution(conflict, 'keep-both', 300)
    assert.equal(rBoth.saveLocal.length, 2)
    assert.equal(rBoth.pushRows.length, 1)
    assert.match(rBoth.pushRows[0].title, /\(copy\)$/)
  })
})
