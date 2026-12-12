/**
 * [client-sdk] shared/cross-platform/client-sdk.mjs — the guard and error paths the desktop
 * round-trip tests (tests/integration/cross-platform/cross-platform.core.test.mjs) do not
 * reach: endpoint allowlist boundaries, pairing-input error shapes, error-code translation
 * fallbacks, the default transport's timeout/network mapping (against a stubbed global
 * fetch — no real socket is opened), and the client lifecycle states (storage-backed session
 * load/save/clear, proactive refresh margin, 401 retry ladder, scope-change refresh).
 *
 * Run: node --test tests/unit/shared/cross-platform-client-sdk-guard-paths.test.mjs
 */
import { test, describe } from 'vitest'
import assert from 'node:assert/strict'

import {
  DEFAULT_SESSION_KEY,
  normalizeEndpoint,
  isAllowedSyncEndpoint,
  parsePairingInput,
  describeSyncError,
  createCrossPlatformClient,
  buildConflictResolution
} from '../../../shared/cross-platform/client-sdk.mjs'

/** In-memory durable storage shaped like localStorage/Capacitor Preferences. */
function memoryStorage (seed = {}) {
  const m = new Map(Object.entries(seed))
  const calls = { setItem: [], removeItem: [] }
  return Object.assign({
    getItem: async k => (m.has(k) ? m.get(k) : null),
    setItem: async (k, v) => { calls.setItem.push([k, v]); m.set(k, String(v)) },
    removeItem: async k => { calls.removeItem.push(k); m.delete(k) }
  }, {
    _calls: calls,
    _map: m,
    throwing (method) { const self = this; Object.assign(this, { [method]: async () => { throw new Error('storage disabled') } }); return self }
  })
}

/** Transport stub: shifts canned responses; records every call. A function response receives the call record. */
function recordingTransport (responses) {
  const calls = []
  const impl = async (url, headers, body) => {
    const call = { url, headers, body }
    calls.push(call)
    const r = responses.shift()
    return typeof r === 'function' ? r(call) : r
  }
  impl.calls = calls
  return impl
}

const VALID_SESSION = {
  endpoint: 'http://10.0.0.8:52119',
  deviceId: 'd-phone1',
  token: 'tok-1',
  expiresAt: 9_000_000_000,
  scope: 'WRITE',
  csrfHeader: 'X-PickDone-Request'
}

describe('endpoint normalization + cleartext allowlist boundaries', () => {
  test('normalizeEndpoint trims and strips trailing slashes (or returns "" for falsy input)', () => {
    assert.equal(normalizeEndpoint('  http://10.0.0.8:52119/// '), 'http://10.0.0.8:52119')
    assert.equal(normalizeEndpoint(null), '')
    assert.equal(normalizeEndpoint(''), '')
    assert.equal(DEFAULT_SESSION_KEY, 'pickdone.crossplatform.session.v1')
  })

  test('https is allowed anywhere; garbage and exotic schemes fail closed', () => {
    assert.equal(isAllowedSyncEndpoint('https://example.com:8443/sync'), true)
    assert.equal(isAllowedSyncEndpoint('not a url at all'), false, 'URL parse failure is a hard false')
    assert.equal(isAllowedSyncEndpoint('ftp://10.0.0.8/'), false, 'neither https nor http')
    assert.equal(isAllowedSyncEndpoint('about:blank'), false)
  })

  test('http is allowed only on loopback, private RFC 1918 LAN, .local and ::1', () => {
    assert.equal(isAllowedSyncEndpoint('http://127.0.0.1:52119'), true)
    assert.equal(isAllowedSyncEndpoint('http://127.0.0.55/capture'), true, 'the whole 127/8 counts as loopback')
    assert.equal(isAllowedSyncEndpoint('http://localhost:52119/'), true)
    assert.equal(isAllowedSyncEndpoint('http://[::1]:52119/'), true, 'bracketed IPv6 loopback (brackets stripped before matching)')
    assert.equal(isAllowedSyncEndpoint('http://desktop.local/'), true)
    assert.equal(isAllowedSyncEndpoint('http://10.1.2.3/'), true)
    assert.equal(isAllowedSyncEndpoint('http://172.16.0.1/'), true, '172.16/12 low bound')
    assert.equal(isAllowedSyncEndpoint('http://172.31.255.255/'), true, '172.16/12 high bound')
    assert.equal(isAllowedSyncEndpoint('http://192.168.5.5/'), true)
    // case-insensitive scheme/host parsing
    assert.equal(isAllowedSyncEndpoint('HTTP://LOCALHOST:8080/'), true)
    // every refusal side of the octet/range guards
    assert.equal(isAllowedSyncEndpoint('http://172.15.0.1/'), false, 'just below the 172.16/12 range')
    assert.equal(isAllowedSyncEndpoint('http://172.32.0.1/'), false, 'just above the 172.16/12 range')
    assert.equal(isAllowedSyncEndpoint('http://11.0.0.1/'), false, 'public IPv4 over cleartext')
    assert.equal(isAllowedSyncEndpoint('http://256.1.1.1/'), false, 'an octet above 255 is not an IPv4 host')
    assert.equal(isAllowedSyncEndpoint('http://[2001:db8::1]/'), false, 'public IPv6 is never cleartext-allowed')
    assert.equal(isAllowedSyncEndpoint('http://'), false, 'an empty host parses but is refused')
    assert.equal(isAllowedSyncEndpoint('http://example.com/'), false, 'a public hostname must use https')
  })
})

describe('parsePairingInput error shapes', () => {
  test('long parameter names in the compact URI are accepted and the endpoint is normalized', () => {
    const r = parsePairingInput('pickdone://pair?endpoint=http%3A%2F%2F10.0.0.8%3A52119%2F&challengeId=c9&code=123456&deviceId=d1')
    assert.deepEqual(r, { ok: true, endpoint: 'http://10.0.0.8:52119', challengeId: 'c9', code: '123456', deviceId: 'd1' })
  })

  test('an incomplete compact URI is rejected (every field is required)', () => {
    assert.equal(parsePairingInput('pickdone://pair?c=c9&k=123456').ok, false, 'missing the device id')
    assert.equal(parsePairingInput('pickdone://pair?d=d1').ok, false, 'missing challenge and code')
  })

  test('a pickdone://pair URI that the URL parser cannot digest is rejected, not thrown', () => {
    // port 99999 is out of range for any scheme: the constructor throws, the catch answers invalid_payload
    assert.deepEqual(parsePairingInput('pickdone://pair:99999?c=1&k=2&d=3'), { ok: false, error: 'invalid_payload' })
  })

  test('JSON bundles accept the short key aliases (c/k/d, url) and k only when code is absent', () => {
    const r = parsePairingInput('{"url":"http://10.0.0.8:52119/","c":"ch9","k":"654321","d":"d-web"}')
    assert.deepEqual(r, { ok: true, endpoint: 'http://10.0.0.8:52119', challengeId: 'ch9', code: '654321', deviceId: 'd-web' })
    const withNullCode = parsePairingInput('{"endpoint":"http://10.0.0.8:52119","challengeId":"c","code":null,"k":"111111","deviceId":"d"}')
    assert.equal(withNullCode.ok, true)
    assert.equal(withNullCode.code, '111111', 'k is the code fallback when code is null')
    const fenceless = parsePairingInput('```\n{"endpoint":"http://10.0.0.8:52119","challengeId":"c","code":"222222","deviceId":"d"}\n```')
    assert.equal(fenceless.ok, true, 'markdown fences without the json tag are peeled too')
  })

  test('JSON bundles missing fields degrade each lookup through its fallback chain before being rejected', () => {
    // no challengeId/c, no code/k, no deviceId/d, no endpoint/url/e: every || fallback runs, then the missing-field guard rejects
    assert.deepEqual(
      parsePairingInput('{"code":"123456"}'),
      { ok: false, error: 'invalid_payload' },
      'challengeId, deviceId and endpoint all fall back to "" and the payload is refused'
    )
    // the e alias is the last endpoint fallback before ''
    const withE = parsePairingInput('{"e":"http://10.0.0.8:52119","challengeId":"c","code":"123456","deviceId":"d"}')
    assert.deepEqual(withE, { ok: true, endpoint: 'http://10.0.0.8:52119', challengeId: 'c', code: '123456', deviceId: 'd' })
    // with code AND k absent the code lookup degrades to "" and the payload is refused
    assert.deepEqual(parsePairingInput('{"challengeId":"c","deviceId":"d"}'), { ok: false, error: 'invalid_payload' })
    // endpoint missing entirely still pairs structurally (endpoint_required is the client's later guard)
    const noEndpoint = parsePairingInput('{"challengeId":"c","code":"123456","deviceId":"d"}')
    assert.deepEqual(noEndpoint, { ok: true, endpoint: '', challengeId: 'c', code: '123456', deviceId: 'd' })
  })

  test('JSON-shaped but non-object payloads are rejected (numbers, strings, null)', () => {
    assert.deepEqual(parsePairingInput('123456'), { ok: false, error: 'invalid_payload' },
      'a bare 6-digit code NEVER reaches the catch fallback: JSON.parse succeeds first (see report)')
    assert.deepEqual(parsePairingInput('"just a string"'), { ok: false, error: 'invalid_payload' })
    assert.deepEqual(parsePairingInput('null'), { ok: false, error: 'invalid_payload' })
    assert.deepEqual(parsePairingInput('garbage input'), { ok: false, error: 'invalid_payload' })
    assert.deepEqual(parsePairingInput(''), { ok: false, error: 'invalid_payload' })
    assert.deepEqual(parsePairingInput('   '), { ok: false, error: 'invalid_payload' })
    assert.deepEqual(parsePairingInput(null), { ok: false, error: 'invalid_payload' })
  })
})

describe('describeSyncError translation fallbacks', () => {
  test('machine codes map through the zh/en tables (zh by default, en on request)', () => {
    assert.match(describeSyncError('challenge_throttled'), /锁定/)
    assert.match(describeSyncError('challenge_throttled', 'en-US'), /locked/i)
    assert.match(describeSyncError('cleartext_public_host_blocked', 'en'), /HTTPS/)
    assert.equal(describeSyncError('app_locked', 'de-DE'), describeSyncError('app_locked', 'en-US'), 'a non-zh locale falls to the en table')
  })

  test('transport failure text is classified into unreachable vs timeout copy', () => {
    assert.equal(describeSyncError('TypeError: Failed to fetch', 'en-US'), describeSyncError('network_unreachable', 'en-US'))
    assert.match(describeSyncError('ECONNREFUSED 127.0.0.1:52119'), /无法连接/)
    assert.match(describeSyncError('load failed'), /无法连接/)
    assert.match(describeSyncError('request timeout after 12000ms'), /超时/)
    assert.match(describeSyncError('The operation was aborted'), /超时/)
    // unreachable wins when a message mentions both families
    assert.match(describeSyncError('failed to fetch (timeout)'), /无法连接/)
  })

  test('unknown strings pass through verbatim (with the pairing prefix intact); empty falls to the generic copy', () => {
    assert.equal(describeSyncError('opaque desktop answer'), 'opaque desktop answer')
    assert.equal(describeSyncError('pairing failed: unknown-thing'), 'pairing failed: unknown-thing')
    assert.equal(describeSyncError(''), '同步失败，请稍后重试。')
    assert.equal(describeSyncError(null, 'en-US'), 'Sync failed. Please try again.')
    assert.equal(describeSyncError(undefined, 'en-US'), 'Sync failed. Please try again.')
  })

  test('the "pairing failed:" prefix is stripped before the table lookup', () => {
    assert.match(describeSyncError('pairing failed: challenge_burned'), /已使用|失效/)
    assert.match(describeSyncError('Pairing Failed: challenge_expired', 'en-US'), /expired/i)
  })

  test('an explicitly falsy locale skips the zh check entirely and reads the en table', () => {
    assert.equal(describeSyncError('app_locked', null), describeSyncError('app_locked', 'en-US'))
    assert.equal(describeSyncError('app_locked', ''), describeSyncError('app_locked', 'en-US'))
    assert.equal(describeSyncError('', null), 'Sync failed. Please try again.')
  })
})

describe('defaultPostJson (module default transport, against a stubbed global fetch — no socket)', () => {
  function withStubbedFetch (stub, fn) {
    const original = globalThis.fetch
    globalThis.fetch = stub
    try {
      return fn()
    } finally {
      globalThis.fetch = original
    }
  }

  test('posts JSON with merged headers, redirect:error and an abort signal; returns the parsed envelope', async () => {
    let seen = null
    const res = await withStubbedFetch(async (url, init) => {
      seen = { url, init }
      return { status: 200, ok: true, json: async () => ({ ok: true, token: 't', expiresInMs: 5000 }) }
    }, async () => {
      const client = createCrossPlatformClient({}) // no injected postJson: the default transport runs
      return client.pair({ endpoint: 'http://10.0.0.8:52119', challengeId: 'c', code: '123456', deviceId: 'd1' })
    })
    assert.equal(res.ok, true)
    assert.equal(seen.url, 'http://10.0.0.8:52119/crossplatform/pair')
    assert.equal(seen.init.method, 'POST')
    assert.equal(seen.init.redirect, 'error')
    assert.ok(seen.init.signal instanceof AbortSignal, 'the 12s timeout controller wires an abort signal')
    assert.equal(seen.init.headers['Content-Type'], 'application/json')
    assert.equal(seen.init.body, JSON.stringify({ challengeId: 'c', code: '123456', deviceId: 'd1' }))
    assert.equal(res.session.token, 't')
    // no injected `now`: the client's default clock (Date.now) turns expiresInMs into an absolute expiry
    assert.ok(Math.abs(res.session.expiresAt - (Date.now() + 5000)) < 5000, 'expiresAt = now + expiresInMs with the default clock')
  })

  test('a response whose body is not JSON degrades to data:null (the caller sees ok+status only)', async () => {
    const res = await withStubbedFetch(async () => ({
      status: 204, ok: false, json: async () => { throw new SyntaxError('no json') }
    }), async () => {
      const client = createCrossPlatformClient({})
      return client.pair({ endpoint: 'http://10.0.0.8:52119', challengeId: 'c', code: '123456', deviceId: 'd1' })
    })
    assert.deepEqual({ ok: res.ok, status: res.status, error: res.error }, { ok: false, status: 204, error: 'pair_failed' })
  })

  test('an AbortError rejection maps to network_timeout (status 0)', async () => {
    const abortErr = new Error('aborted')
    abortErr.name = 'AbortError'
    const res = await withStubbedFetch(async () => { throw abortErr }, async () => {
      const client = createCrossPlatformClient({})
      return client.pair({ endpoint: 'http://10.0.0.8:52119', challengeId: 'c', code: '123456', deviceId: 'd1' })
    })
    assert.deepEqual(res, { ok: false, status: 0, error: 'network_timeout' })
  })

  test('any other rejection maps to network_unreachable (status 0)', async () => {
    const res = await withStubbedFetch(async () => { throw new TypeError('fetch failed') }, async () => {
      const client = createCrossPlatformClient({})
      return client.pair({ endpoint: 'http://10.0.0.8:52119', challengeId: 'c', code: '123456', deviceId: 'd1' })
    })
    assert.deepEqual(res, { ok: false, status: 0, error: 'network_unreachable' })
  })
})

describe('client session lifecycle (storage-backed)', () => {
  test('a fresh client has no session; loadSession on empty storage is null', async () => {
    const client = createCrossPlatformClient({ storage: memoryStorage() })
    assert.equal(client.getSession(), null)
    assert.equal(await client.loadSession(), null)
  })

  test('a stored JSON session string hydrates (all four required fields present)', async () => {
    const storage = memoryStorage({ [DEFAULT_SESSION_KEY]: JSON.stringify(VALID_SESSION) })
    const client = createCrossPlatformClient({ storage })
    const s = await client.loadSession()
    assert.deepEqual(s, VALID_SESSION)
    assert.equal(client.getSession(), s, 'the hydrated session is cached in memory')
  })

  test('a stored session object (not string) hydrates directly', async () => {
    const storage = memoryStorage({ [DEFAULT_SESSION_KEY]: VALID_SESSION })
    const client = createCrossPlatformClient({ storage })
    assert.deepEqual(await client.loadSession(), VALID_SESSION)
  })

  test('a stored session missing any required field is treated as unpaired (fail closed)', async () => {
    for (const drop of ['endpoint', 'token', 'deviceId', 'csrfHeader']) {
      const partial = { ...VALID_SESSION }
      delete partial[drop]
      const client = createCrossPlatformClient({ storage: memoryStorage({ [DEFAULT_SESSION_KEY]: JSON.stringify(partial) }) })
      assert.equal(await client.loadSession(), null, 'missing ' + drop + ' must not hydrate')
    }
  })

  test('a corrupt stored session is unpaired, not a crash', async () => {
    const client = createCrossPlatformClient({ storage: memoryStorage({ [DEFAULT_SESSION_KEY]: '{ not json' }) })
    assert.equal(await client.loadSession(), null)
  })

  test('clearSession removes the stored key; the memory session is dropped too', async () => {
    const storage = memoryStorage({ [DEFAULT_SESSION_KEY]: JSON.stringify(VALID_SESSION) })
    const client = createCrossPlatformClient({ storage })
    await client.loadSession()
    await client.clearSession()
    assert.equal(client.getSession(), null)
    assert.deepEqual(storage._calls.removeItem, [DEFAULT_SESSION_KEY])
    assert.equal(await client.loadSession(), null, 'the next load finds nothing')
  })

  test('a throwing storage keeps the session in memory instead of failing the flow', async () => {
    const storage = memoryStorage()
    storage.throwing('setItem')
    const transport = recordingTransport([{ ok: true, status: 200, data: { ok: true, token: 't1', csrfHeader: 'X-Req', expiresInMs: 60000 } }])
    const client = createCrossPlatformClient({ storage, postJson: transport, now: () => 1000 })
    const r = await client.pair({ endpoint: 'http://10.0.0.8:52119', challengeId: 'c', code: '123456', deviceId: 'd1' })
    assert.equal(r.ok, true, 'pairing succeeds even though nothing persisted')
    assert.equal(client.getSession().token, 't1', 'the session lives in memory')
    assert.deepEqual(storage._calls.setItem, [], 'the persistence failure was swallowed')
  })
})

describe('pair guards and session construction', () => {
  test('an empty endpoint is endpoint_required before any transport call', async () => {
    const transport = recordingTransport([])
    const client = createCrossPlatformClient({ postJson: transport })
    assert.deepEqual(await client.pair({ endpoint: '   ' }), { ok: false, error: 'endpoint_required' })
    assert.deepEqual(await client.pair({}), { ok: false, error: 'endpoint_required' })
    assert.equal(transport.calls.length, 0, 'no network call was made')
  })

  test('a public cleartext host is refused before any transport call', async () => {
    const transport = recordingTransport([])
    const client = createCrossPlatformClient({ postJson: transport })
    assert.deepEqual(await client.pair({ endpoint: 'http://198.51.100.5:8080', challengeId: 'c', code: '123456', deviceId: 'd' }), { ok: false, error: 'cleartext_public_host_blocked' })
    assert.equal(transport.calls.length, 0)
  })

  test('a failed pair surfaces the server error code (or pair_failed when the body is empty)', async () => {
    const transport = recordingTransport([
      { ok: false, status: 500, data: { error: 'challenge_bad_code' } },
      { ok: false, status: 500, data: null }
    ])
    const client = createCrossPlatformClient({ postJson: transport })
    const args = { endpoint: 'http://10.0.0.8:52119', challengeId: 'c', code: '123456', deviceId: 'd1' }
    const r1 = await client.pair(args)
    assert.deepEqual(r1, { ok: false, status: 500, error: 'challenge_bad_code' })
    const r2 = await client.pair(args)
    assert.deepEqual(r2, { ok: false, status: 500, error: 'pair_failed' })
    assert.equal(client.getSession(), null, 'a failed pair leaves no session')
  })

  test('a successful pair builds the session: server identity wins, endpoint normalized, expiry from expiresInMs', async () => {
    const storage = memoryStorage()
    const transport = recordingTransport([{ ok: true, status: 200, data: { ok: true, token: 'srv-tok', deviceId: 'srv-device', scope: 'READ', csrfHeader: 'X-PickDone-Request', expiresInMs: 90000 } }])
    const client = createCrossPlatformClient({ storage, postJson: transport, now: () => 5000 })
    const r = await client.pair({ endpoint: 'http://10.0.0.8:52119///', challengeId: 'c1', code: '123456', deviceId: 'phone-1' })
    assert.equal(r.ok, true)
    assert.deepEqual(r.session, {
      endpoint: 'http://10.0.0.8:52119',
      deviceId: 'srv-device',
      token: 'srv-tok',
      expiresAt: 95000,
      scope: 'READ',
      csrfHeader: 'X-PickDone-Request'
    })
    assert.equal(transport.calls[0].url, 'http://10.0.0.8:52119/crossplatform/pair')
    assert.deepEqual(storage._calls.setItem, [[DEFAULT_SESSION_KEY, JSON.stringify(r.session)]], 'the session persists as JSON')
  })

  test('session field fallbacks: input deviceId, WRITE scope and a zero expiry when the server omits them', async () => {
    const transport = recordingTransport([{ ok: true, status: 200, data: { ok: true, token: 'srv-tok', csrfHeader: 'X-Req' } }])
    const client = createCrossPlatformClient({ postJson: transport, now: () => 7000 })
    const r = await client.pair({ endpoint: 'http://10.0.0.8:52119', challengeId: 'c', code: '123456', deviceId: 'phone-9' })
    assert.deepEqual(
      { deviceId: r.session.deviceId, scope: r.session.scope, expiresAt: r.session.expiresAt },
      { deviceId: 'phone-9', scope: 'WRITE', expiresAt: 0 }
    )
  })
})

describe('refresh ladder', () => {
  function pairedClient (transport, storage = memoryStorage(), now = () => 1000) {
    transport.calls.length = 0
    const client = createCrossPlatformClient({ storage, postJson: transport, now })
    return client
  }

  test('refresh without a session is not_paired; with a blocked endpoint it is cleartext_public_host_blocked', async () => {
    const transport = recordingTransport([])
    const client = pairedClient(transport)
    assert.deepEqual(await client.refresh(), { ok: false, error: 'not_paired' })
    await client.saveSession({ ...VALID_SESSION, endpoint: 'http://198.51.100.9:8080' })
    assert.deepEqual(await client.refresh(), { ok: false, error: 'cleartext_public_host_blocked' })
    assert.equal(transport.calls.length, 0)
  })

  test('a successful refresh posts the bearer token + csrf header and updates only the volatile fields', async () => {
    const transport = recordingTransport([{ ok: true, status: 200, data: { ok: true, token: 'tok-2', expiresAt: 8_888_888_888 } }])
    const storage = memoryStorage({ [DEFAULT_SESSION_KEY]: JSON.stringify(VALID_SESSION) })
    const client = pairedClient(transport, storage)
    const r = await client.refresh()
    assert.equal(r.ok, true)
    assert.equal(r.session.token, 'tok-2')
    assert.equal(r.session.expiresAt, 8_888_888_888, 'a concrete expiresAt from the server is used as-is')
    assert.equal(r.session.scope, 'WRITE', 'scope unchanged when the server omits it')
    assert.equal(r.session.csrfHeader, 'X-PickDone-Request', 'csrf header unchanged when the server omits it')
    assert.equal(r.session.deviceId, 'd-phone1', 'device identity is preserved')
    assert.equal(transport.calls[0].url, 'http://10.0.0.8:52119/crossplatform/refresh')
    assert.deepEqual(transport.calls[0].headers, { Authorization: 'Bearer tok-1', 'X-PickDone-Request': 'X-PickDone-Request' })
    assert.deepEqual(storage._calls.removeItem, [], 'a successful refresh does not clear the session')
  })

  test('refresh falls back to the current expiry when the server sends neither expiresInMs nor expiresAt', async () => {
    const transport = recordingTransport([{ ok: true, status: 200, data: { ok: true, token: 'tok-2' } }])
    const client = pairedClient(transport, memoryStorage({ [DEFAULT_SESSION_KEY]: JSON.stringify(VALID_SESSION) }))
    const r = await client.refresh()
    assert.equal(r.session.expiresAt, VALID_SESSION.expiresAt, 'the old expiry survives a silent server')
    // and expiresInMs form: now + expiresInMs
    const transport2 = recordingTransport([{ ok: true, status: 200, data: { ok: true, token: 'tok-3', expiresInMs: 5000 } }])
    const client2 = createCrossPlatformClient({ storage: memoryStorage({ [DEFAULT_SESSION_KEY]: JSON.stringify(VALID_SESSION) }), postJson: transport2, now: () => 12345 })
    const r2 = await client2.refresh()
    assert.equal(r2.session.expiresAt, 17345)
  })

  test('token_revoked clears the stored session (the desktop cut this device off)', async () => {
    const storage = memoryStorage({ [DEFAULT_SESSION_KEY]: JSON.stringify(VALID_SESSION) })
    const transport = recordingTransport([{ ok: false, status: 401, data: { error: 'token_revoked' } }])
    const client = pairedClient(transport, storage)
    const r = await client.refresh()
    assert.deepEqual({ ok: r.ok, status: r.status, error: r.error }, { ok: false, status: 401, error: 'token_revoked' })
    assert.deepEqual(storage._calls.removeItem, [DEFAULT_SESSION_KEY], 'the revoked session is wiped from storage')
    assert.equal(client.getSession(), null)
  })

  test('other refresh failures keep the session (a transient 500 must not log the device out)', async () => {
    const storage = memoryStorage({ [DEFAULT_SESSION_KEY]: JSON.stringify(VALID_SESSION) })
    const transport = recordingTransport([{ ok: false, status: 503, data: { error: 'network_timeout' } }])
    const client = pairedClient(transport, storage)
    const r = await client.refresh()
    assert.equal(r.ok, false)
    assert.deepEqual(storage._calls.removeItem, [])
    assert.equal(client.getSession().token, 'tok-1')
  })

  test('a 200 refresh body without a usable token is a refresh_failed (not trusted)', async () => {
    for (const data of [{ ok: true }, { ok: true, token: '' }, { ok: true, token: 42 }]) {
      const transport = recordingTransport([{ ok: true, status: 200, data }])
      const client = pairedClient(transport)
      await client.saveSession({ ...VALID_SESSION })
      const r = await client.refresh()
      assert.deepEqual({ ok: r.ok, error: r.error }, { ok: false, error: 'refresh_failed' }, JSON.stringify(data))
    }
  })
})

describe('authedPost: the 401 retry ladder and scope reconciliation', () => {
  /** Client pre-paired with VALID_SESSION at now=1000 (expiresAt 9e9: far from the margin). */
  function wired (transport, storage = memoryStorage()) {
    const client = createCrossPlatformClient({ storage, postJson: transport, now: () => 1000 })
    return client.saveSession({ ...VALID_SESSION }).then(() => client)
  }

  test('no session: 401 not_paired without a transport call; blocked endpoint: status 0 cleartext error', async () => {
    const transport = recordingTransport([])
    const client = createCrossPlatformClient({ storage: memoryStorage(), postJson: transport, now: () => 1000 })
    assert.deepEqual(await client.pull(), { ok: false, status: 401, error: 'not_paired' })
    await client.saveSession({ ...VALID_SESSION, endpoint: 'http://203.0.113.9/x' })
    const r = await client.pull()
    assert.deepEqual({ ok: r.ok, status: r.status, error: r.error }, { ok: false, status: 0, error: 'cleartext_public_host_blocked' })
    assert.equal(transport.calls.length, 0)
  })

  test('a session inside the 5-minute refresh margin refreshes BEFORE the request and uses the new token', async () => {
    const transport = recordingTransport([
      { ok: true, status: 200, data: { ok: true, token: 'tok-2', csrfHeader: 'X-Req2', expiresInMs: 60000 } },
      { ok: true, status: 200, data: { ok: true, result: { rows: [] } } }
    ])
    const storage = memoryStorage({ [DEFAULT_SESSION_KEY]: JSON.stringify({ ...VALID_SESSION, expiresAt: 1000 + 60_000 }) }) // 1 min left < 5 min margin
    const client = createCrossPlatformClient({ storage, postJson: transport, now: () => 1000 })
    const r = await client.pull()
    assert.equal(r.ok, true)
    assert.equal(transport.calls.length, 2, 'refresh then pull')
    assert.equal(transport.calls[0].url, 'http://10.0.0.8:52119/crossplatform/refresh')
    assert.equal(transport.calls[1].headers.Authorization, 'Bearer tok-2', 'the pull carries the refreshed token')
    assert.deepEqual(JSON.parse(storage._calls.setItem[0][1]), client.getSession(), 'the refreshed session persisted verbatim')
  })

  test('401 token_expired refreshes once and transparently retries the original request', async () => {
    const transport = recordingTransport([
      { ok: false, status: 401, data: { error: 'token_expired' } },
      { ok: true, status: 200, data: { ok: true, token: 'tok-2', csrfHeader: 'X-Req2' } },
      { ok: true, status: 200, data: { ok: true, result: { rows: [1] } } }
    ])
    const client = await wired(transport)
    const r = await client.pull()
    assert.deepEqual({ ok: r.ok, result: r.result, replay: r.replay }, { ok: true, result: { rows: [1] }, replay: false })
    assert.equal(transport.calls.length, 3, 'pull, refresh, pull-retry')
    assert.equal(transport.calls[2].headers.Authorization, 'Bearer tok-2')
    assert.equal(transport.calls[2].url, 'http://10.0.0.8:52119/crossplatform/pull')
    assert.equal(r.status, 200)
  })

  test('a failed refresh during a token_expired retry does not loop: the original 401 is surfaced', async () => {
    const transport = recordingTransport([
      { ok: false, status: 401, data: { error: 'token_expired' } },
      { ok: false, status: 503, data: { error: 'network_unreachable' } }
    ])
    const client = await wired(transport)
    const r = await client.pull()
    assert.deepEqual({ ok: r.ok, status: r.status, error: r.error }, { ok: false, status: 401, error: 'token_expired' },
      'the failed refresh falls through to the ORIGINAL request answer (pull: 401 token_expired)')
    assert.equal(transport.calls.length, 2, 'the retry ladder runs at most once')
  })

  test('401 token_bad_scope on /push with a WRITE upgrade refreshes and retries transparently', async () => {
    const transport = recordingTransport([
      { ok: false, status: 401, data: { error: 'token_bad_scope' } },
      { ok: true, status: 200, data: { ok: true, token: 'tok-write', scope: 'WRITE', csrfHeader: 'X-Req2' } },
      { ok: true, status: 200, data: { ok: true, result: { accepted: 1 } } }
    ])
    const client = await wired(transport)
    const r = await client.push([{ id: 't1' }])
    assert.deepEqual({ ok: r.ok, result: r.result }, { ok: true, result: { accepted: 1 } })
    assert.equal(transport.calls.length, 3)
    assert.equal(client.getSession().scope, 'WRITE')
  })

  test('401 token_bad_scope that stays READ (or lands on /pull) returns the coded error without a retry', async () => {
    const transport = recordingTransport([
      { ok: false, status: 401, data: { error: 'token_bad_scope' } },
      { ok: true, status: 200, data: { ok: true, token: 'tok-ro', scope: 'READ' } }
    ])
    const client = await wired(transport)
    const r = await client.pull()
    assert.deepEqual({ ok: r.ok, status: r.status, error: r.error }, { ok: false, status: 401, error: 'token_bad_scope' })
    assert.equal(transport.calls.length, 2, 'refresh happened but no retry')
    // same for a push when the refreshed scope is still READ
    const transport2 = recordingTransport([
      { ok: false, status: 401, data: { error: 'token_bad_scope' } },
      { ok: true, status: 200, data: { ok: true, token: 'tok-ro2', scope: 'READ' } }
    ])
    const client2 = await wired(transport2)
    const r2 = await client2.push([])
    assert.equal(r2.ok, false)
    assert.equal(transport2.calls.length, 2)
  })

  test('401 token_revoked clears the session and answers the error', async () => {
    const storage = memoryStorage({ [DEFAULT_SESSION_KEY]: JSON.stringify(VALID_SESSION) })
    const transport = recordingTransport([{ ok: false, status: 401, data: { error: 'token_revoked' } }])
    const client = await wired(transport, storage)
    const r = await client.pull()
    assert.deepEqual({ ok: r.ok, status: r.status, error: r.error }, { ok: false, status: 401, error: 'token_revoked' })
    assert.deepEqual(storage._calls.removeItem, [DEFAULT_SESSION_KEY])
    assert.equal(client.getSession(), null)
  })

  test('a non-ok response with no coded error degrades to request_failed', async () => {
    const transport = recordingTransport([{ ok: false, status: 500, data: null }])
    const client = await wired(transport)
    const r = await client.pull()
    assert.deepEqual({ ok: r.ok, status: r.status, error: r.error }, { ok: false, status: 500, error: 'request_failed' })
  })

  test('a pull whose result announces a different effectiveScope triggers a background refresh', async () => {
    const transport = recordingTransport([
      { ok: true, status: 200, data: { ok: true, result: { rows: [], effectiveScope: 'READ' }, replay: true } },
      { ok: true, status: 200, data: { ok: true, token: 'tok-ro', scope: 'READ', csrfHeader: 'X-Req2' } }
    ])
    const client = await wired(transport)
    const r = await client.pull()
    assert.deepEqual({ ok: r.ok, result: r.result, replay: r.replay }, { ok: true, result: { rows: [], effectiveScope: 'READ' }, replay: true })
    assert.equal(transport.calls.length, 2, 'pull then the scope-reconciliation refresh')
    assert.equal(transport.calls[1].url, 'http://10.0.0.8:52119/crossplatform/refresh')
    assert.equal(client.getSession().scope, 'READ')
  })

  test('push wraps the ops payload and pull posts an empty payload, both under the same envelope keys', async () => {
    const transport = recordingTransport([
      { ok: true, status: 200, data: { ok: true, result: {} } },
      { ok: true, status: 200, data: { ok: true, result: {} } }
    ])
    const client = await wired(transport)
    await client.push([{ id: 'a' }, { id: 'b' }])
    await client.pull()
    const [pushCall, pullCall] = transport.calls
    assert.equal(pushCall.url, 'http://10.0.0.8:52119/crossplatform/push')
    assert.equal(pushCall.body.payload.ops.length, 2, 'the ops travel inside the nested payload envelope')
    assert.ok(typeof pushCall.body.messageId === 'string' && pushCall.body.messageId.startsWith('m_'))
    assert.equal(pushCall.body.deviceId, 'd-phone1')
    assert.equal(pullCall.url, 'http://10.0.0.8:52119/crossplatform/pull')
    assert.deepEqual(pullCall.body.payload, {})
    assert.equal(pullCall.body.deviceId, 'd-phone1')
  })
})

describe('buildConflictResolution (3-way conflict plans)', () => {
  const conflict = {
    local: { id: 't1', taskId: 't1', title: 'Local edit', updatedAt: 100 },
    remote: { id: 't1', taskId: 't1', title: 'Remote edit', updatedAt: 500 }
  }

  test('take-remote: save the remote row, push nothing', () => {
    assert.deepEqual(buildConflictResolution(conflict, 'take-remote'), { saveLocal: [conflict.remote], pushRows: [] })
    assert.deepEqual(buildConflictResolution(conflict, 'take-remote', 900), { saveLocal: [{ ...conflict.remote }], pushRows: [] }, 'the remote copy is detached from the input object')
  })

  test('keep-local: the local row is bumped past the remote stamp so the desktop accepts the push', () => {
    const plan = buildConflictResolution(conflict, 'keep-local', 300)
    assert.equal(plan.saveLocal.length, 1)
    assert.equal(plan.pushRows.length, 1)
    assert.equal(plan.saveLocal[0].updatedAt, 501, 'remote.updatedAt + 1 wins over the passed now (300)')
    assert.equal(plan.saveLocal[0].title, 'Local edit')
    assert.equal(plan.pushRows[0], plan.saveLocal[0], 'the same bumped row is saved and pushed')
  })

  test('keep-local with no remote yet: the bump uses now when remote.updatedAt is absent', () => {
    const plan = buildConflictResolution({ local: conflict.local, remote: null }, 'keep-local', 400)
    assert.equal(plan.saveLocal[0].updatedAt, 400)
  })

  test('keep-both: the remote is saved as-is plus a local copy under a fresh id and "(copy)" title', () => {
    const now = 7_000_000
    const plan = buildConflictResolution(conflict, 'keep-both', now)
    assert.deepEqual(plan.saveLocal[0], conflict.remote)
    const copy = plan.saveLocal[1]
    const expectedCopyId = 't1_copy_' + now.toString(36)
    assert.equal(copy.id, expectedCopyId)
    assert.equal(copy.taskId, expectedCopyId)
    assert.equal(copy.title, 'Local edit (copy)')
    assert.equal(copy.content, 'Local edit (copy)')
    assert.equal(copy.createdAt, now)
    assert.equal(copy.updatedAt, now)
    assert.deepEqual(plan.pushRows, [copy], 'only the copy is pushed (the remote row already lives on the desktop)')
  })

  test('keep-both id/title fallback chains: taskId->id->"task", title->content->""', () => {
    const now = 8_000_000
    // no taskId: the id is used for the copy id
    const byId = buildConflictResolution({ local: { id: 'row-9', title: 'T' }, remote: conflict.remote }, 'keep-both', now)
    assert.equal(byId.saveLocal[1].id, 'row-9_copy_' + now.toString(36))
    assert.equal(byId.saveLocal[1].taskId, 'row-9_copy_' + now.toString(36))
    // neither taskId nor id: the 'task' placeholder
    const placeholder = buildConflictResolution({ local: { title: 'T' }, remote: conflict.remote }, 'keep-both', now)
    assert.equal(placeholder.saveLocal[1].id, 'task_copy_' + now.toString(36))
    // no title: the content becomes the "(copy)" title
    const byContent = buildConflictResolution({ local: { id: 'r', content: 'Body text' }, remote: conflict.remote }, 'keep-both', now)
    assert.equal(byContent.saveLocal[1].title, 'Body text (copy)')
    assert.equal(byContent.saveLocal[1].content, 'Body text (copy)')
    // neither title nor content: the copy title degrades to "(copy)" alone
    const bare = buildConflictResolution({ local: { id: 'r' }, remote: conflict.remote }, 'keep-both', now)
    assert.equal(bare.saveLocal[1].title, '(copy)')
    assert.equal(bare.saveLocal[1].content, '(copy)')
  })

  test('unknown choice or missing sides produce an empty plan (no silent data loss)', () => {
    assert.deepEqual(buildConflictResolution(conflict, 'merge-something'), { saveLocal: [], pushRows: [] })
    assert.deepEqual(buildConflictResolution(null, 'keep-local'), { saveLocal: [], pushRows: [] })
    assert.deepEqual(buildConflictResolution({ local: conflict.local }, 'take-remote', 5), { saveLocal: [], pushRows: [] }, 'no remote to take')
    assert.deepEqual(buildConflictResolution({ remote: conflict.remote }, 'keep-both'), { saveLocal: [], pushRows: [] }, 'keep-both needs both sides')
    assert.deepEqual(buildConflictResolution(undefined, 'anything'), { saveLocal: [], pushRows: [] })
  })
})
