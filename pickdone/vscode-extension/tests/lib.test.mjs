import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const lib = require('../lib.js')

const {
  DEFAULT_ENDPOINT,
  PROBE_PORT_START,
  PROBE_PORT_END,
  KEY_HEADER,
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
  DoorRequestError,
  mapDoorHttpError,
  createDoorHttpError,
  buildProbeCandidates,
  probeDoorEndpoint,
  performDoorRequest
} = lib

function makeResponse ({ status = 200, ok = status >= 200 && status < 300, headers = {}, body = null } = {}) {
  const hdrs = new Headers(headers)
  return {
    status,
    ok,
    headers: hdrs,
    async json () {
      if (body === undefined) throw new SyntaxError('no json')
      return body
    }
  }
}

describe('loopback-only URL validation', () => {
  it('accepts valid loopback http URLs', () => {
    assert.equal(isLoopback('http://127.0.0.1:7789'), true)
    assert.equal(isLoopback('http://127.0.0.1:7798/'), true)
    assert.equal(isLoopback('http://localhost:7789'), true)
    assert.equal(isLoopback('  http://localhost:7790  '), true)
  })

  it('rejects non-loopback, non-http, credentialed, and malformed URLs', () => {
    const rejected = [
      '',
      '   ',
      null,
      undefined,
      42,
      'not-a-url',
      'https://127.0.0.1:7789',
      'https://localhost:7789',
      'http://198.51.100.20:7789',
      'http://0.0.0.0:7789',
      'http://203.0.113.1:7789',
      'http://example.com:7789',
      'http://127.0.0.1.evil.test:7789',
      'http://localhost.evil.test:7789',
      'http://user:pass@127.0.0.1:7789',
      'file:///etc/hosts'
    ]
    for (const candidate of rejected) {
      assert.equal(isLoopback(candidate), false, 'expected rejection for ' + String(candidate))
    }
  })

  it('normalizeEndpoint defaults empty inputs and refuses non-loopback', () => {
    assert.equal(normalizeEndpoint(undefined), DEFAULT_ENDPOINT)
    assert.equal(normalizeEndpoint(''), DEFAULT_ENDPOINT)
    assert.equal(normalizeEndpoint('http://127.0.0.1:7789///'), 'http://127.0.0.1:7789')
    assert.throws(() => normalizeEndpoint('http://198.51.100.5:7789'), /loopback/i)
    assert.throws(() => normalizeEndpoint('https://127.0.0.1:7789'), /loopback/i)
  })
})

describe('quickCapture helpers', () => {
  it('prefills from selected text (whitespace collapsed), then file basename, else empty', () => {
    assert.equal(
      buildQuickCapturePrefill({ selectedText: '  Fix   retry\n\tloop  ', fileName: 'src/app.js' }),
      'Fix retry loop'
    )
    assert.equal(
      buildQuickCapturePrefill({ selectedText: '   ', fileName: 'C:\\workspace\\src\\capture.js' }),
      'capture.js'
    )
    assert.equal(
      buildQuickCapturePrefill({ selectedText: '', fileName: '/workspace/pkg/index.ts' }),
      'index.ts'
    )
    assert.equal(buildQuickCapturePrefill({}), '')
    assert.equal(buildQuickCapturePrefill({ selectedText: 'a'.repeat(300) }).length, 200)
  })

  it('builds a clean POST /capture payload with optional fields', () => {
    assert.deepEqual(
      buildQuickCapturePayload({ content: '  Ship v0.3.0  ' }),
      { content: 'Ship v0.3.0' }
    )
    assert.deepEqual(
      buildQuickCapturePayload({
        content: 'Investigate port conflict',
        dedupeFingerprint: 'vscode:issue-42',
        sourceUrl: 'https://github.com/org/repo/issues/42',
        sourceTitle: 'vscode: src/server.js'
      }),
      {
        content: 'Investigate port conflict',
        dedupeFingerprint: 'vscode:issue-42',
        sourceUrl: 'https://github.com/org/repo/issues/42',
        sourceTitle: 'vscode: src/server.js'
      }
    )
  })

  it('rejects empty/oversized content, bad fingerprints, and non-http(s) sourceUrl', () => {
    assert.throws(() => buildQuickCapturePayload({ content: '   ' }), /required/i)
    assert.throws(() => buildQuickCapturePayload({ content: 'x'.repeat(5001) }), /too long/i)
    assert.throws(() => buildQuickCapturePayload({ content: 'ok', dedupeFingerprint: 'bad fp with spaces' }), /dedupeFingerprint/i)
    assert.throws(() => buildQuickCapturePayload({ content: 'ok', sourceUrl: 'file:///src/secret.js' }), /http\(s\)/i)
    assert.throws(() => buildQuickCapturePayload({ content: 'ok', sourceUrl: 'javascript:alert(1)' }), /http\(s\)/i)
  })

  it('formats created and duplicate quickCapture results clearly', () => {
    assert.match(formatQuickCaptureResult({ taskId: 'cap-1234abcd' }), /captured task cap-1234abcd/i)
    assert.match(formatQuickCaptureResult({ taskId: 'cap-1234abcd', duplicate: true }), /duplicate.*cap-1234abcd/i)
    assert.match(formatQuickCaptureResult({ duplicate: true }), /duplicate/i)
    assert.match(formatQuickCaptureResult(null), /captured/i)
  })
})

describe('Project V2 and legacy category formatting', () => {
  it('renders [Project] for projectV2 and [List] for categories without breaking on categoryId: null', () => {
    const raw = [
      { projectId: 'prj_launch', categoryId: null, name: 'Q4 Launch', color: '#0f9d8f', kind: 'projectV2' },
      { categoryId: 12, name: 'Inbox Work', color: '#3366ff', kind: 'category' },
      { projectId: 'prj_unnamed', categoryId: null, name: '', kind: 'projectV2' }
    ]
    const items = formatProjectList(raw)
    assert.equal(items.length, 3)

    assert.equal(isProjectV2(raw[0]), true)
    assert.equal(items[0].label, '[Project] Q4 Launch')
    assert.equal(items[0].badge, '[Project]')
    assert.equal(items[0].kind, 'projectV2')
    assert.equal(items[0].projectId, 'prj_launch')
    assert.equal(items[0].categoryId, null)

    assert.equal(isProjectV2(raw[1]), false)
    assert.equal(items[1].label, '[List] Inbox Work')
    assert.equal(items[1].badge, '[List]')
    assert.equal(items[1].kind, 'category')
    assert.equal(items[1].categoryId, 12)
    assert.equal(items[1].projectId, null)

    assert.equal(items[2].label, '[Project] prj_unnamed')
    assert.equal(items[2].categoryId, null)
  })

  it('filterTasksForProject never falsely matches categoryId: null on projectV2 entries', () => {
    const tasks = [
      { taskId: 't1', content: 'Uncategorized null', categoryId: null },
      { taskId: 't2', content: 'Legacy list task', categoryId: 12 },
      { taskId: 't3', content: 'Project V2 task', categoryId: null, projectId: 'prj_launch' },
      { taskId: 't4', content: 'Other project task', categoryId: null, projectId: 'prj_other' }
    ]
    const v2Item = formatProjectItem({ projectId: 'prj_launch', categoryId: null, name: 'Q4 Launch', kind: 'projectV2' })
    const emptyV2 = formatProjectItem({ projectId: 'prj_empty', categoryId: null, name: 'Empty Project', kind: 'projectV2' })
    const catItem = formatProjectItem({ categoryId: 12, name: 'Work', kind: 'category' })

    assert.deepEqual(filterTasksForProject(tasks, v2Item).map(t => t.taskId), ['t3'])
    assert.deepEqual(filterTasksForProject(tasks, emptyV2), [])
    assert.deepEqual(filterTasksForProject(tasks, catItem).map(t => t.taskId), ['t2'])
  })
})

describe('HTTP error mapping (423, 503, 401)', () => {
  it('maps 423 Locked with unlock guidance', () => {
    const err = createDoorHttpError(423, { error: 'app is locked' }, { endpoint: DEFAULT_ENDPOINT })
    assert.ok(err instanceof DoorRequestError)
    assert.equal(err.status, 423)
    assert.equal(err.code, 'LOCKED')
    assert.equal(err.action, null)
    assert.match(err.message, /locked/i)
    assert.match(err.message, /unlock/i)
  })

  it('maps 503 Disabled with PickDone Settings -> Connections guidance', () => {
    const mapped = mapDoorHttpError(503, { error: 'capture endpoint is disabled' })
    assert.equal(mapped.status, 503)
    assert.equal(mapped.code, 'DISABLED')
    assert.match(mapped.message, /disabled/i)
    assert.match(mapped.message, /Settings -> Connections/i)
  })

  it('maps 401 Unauthorized with one-click setKey action', () => {
    const err = createDoorHttpError(401, { error: 'missing or invalid X-PickDone-Key' })
    assert.equal(err.status, 401)
    assert.equal(err.code, 'UNAUTHORIZED')
    assert.equal(err.action, 'setKey')
    assert.match(err.message, /access key/i)
    assert.match(err.message, /Set Key/i)
  })

  it('maps other HTTP statuses preserving server error detail', () => {
    const mapped = mapDoorHttpError(400, { error: 'content is required' })
    assert.equal(mapped.code, 'HTTP_ERROR')
    assert.match(mapped.message, /400: content is required/)
  })
})

describe('port-probe fallback (7789..7798 checking X-PickDone-Door: 1)', () => {
  it('builds 7789..7798 probe candidates and refuses non-loopback', () => {
    const { ports, configuredPort } = buildProbeCandidates('http://127.0.0.1:7789')
    assert.equal(configuredPort, 7789)
    assert.equal(ports[0], PROBE_PORT_START)
    assert.equal(ports[ports.length - 1], PROBE_PORT_END)
    assert.equal(ports.length, 10)
    assert.throws(() => buildProbeCandidates('http://198.51.100.2:7789'), /loopback/i)
  })

  it('finds PickDone on fallback port when 7789 is occupied by a foreign server', async () => {
    const calls = []
    const fakeFetch = async (url, opts) => {
      calls.push({ url, method: opts.method })
      if (url.includes(':7789/')) {
        // Foreign server: answers 200 without X-PickDone-Door
        return makeResponse({ status: 200, headers: { 'content-type': 'text/html' } })
      }
      if (url.includes(':7790/')) {
        throw new Error('ECONNREFUSED')
      }
      if (url.includes(':7791/')) {
        return makeResponse({
          status: 204,
          headers: { 'X-PickDone-Door': '1', 'X-PickDone-Port': '7791' }
        })
      }
      throw new Error('ECONNREFUSED')
    }

    const res = await probeDoorEndpoint('http://127.0.0.1:7789', fakeFetch, { timeoutMs: 0 })
    assert.equal(res.found, true)
    assert.equal(res.port, 7791)
    assert.equal(res.endpoint, 'http://127.0.0.1:7791')
    assert.equal(res.portMoved, true)
    assert.equal(res.foreignOnConfigured, true)
    assert.deepEqual(res.probedPorts, [7789, 7790, 7791])
    assert.ok(calls.every(c => c.method === 'OPTIONS'))
  })

  it('reports port-occupied guidance when 7789 is foreign and 7790..7798 are closed', async () => {
    const fakeFetch = async (url) => {
      if (url.includes(':7789/')) return makeResponse({ status: 404 })
      throw new Error('ECONNREFUSED')
    }
    const res = await probeDoorEndpoint('http://127.0.0.1:7789', fakeFetch, { timeoutMs: 0 })
    assert.equal(res.found, false)
    assert.equal(res.foreignOnConfigured, true)
    assert.equal(res.probedPorts.length, 10)
    assert.match(res.message, /occupied by another program/i)
    assert.match(res.message, /7789-7798/)
  })

  it('reports unreachable guidance when no port in 7789..7798 responds', async () => {
    const fakeFetch = async () => { throw new Error('ECONNREFUSED') }
    const res = await probeDoorEndpoint('http://127.0.0.1:7789', fakeFetch, { timeoutMs: 0 })
    assert.equal(res.found, false)
    assert.equal(res.foreignOnConfigured, false)
    assert.equal(res.probedPorts.length, 10)
    assert.match(res.message, /not reachable/i)
    assert.match(res.message, /Settings -> Connections/i)
  })

  it('performDoorRequest never sends X-PickDone-Key to a foreign server on 7789 and succeeds on fallback port', async () => {
    const seen = []
    const fakeFetch = async (url, opts = {}) => {
      seen.push({ url, method: opts.method, headers: opts.headers || {} })
      if (url.includes(':7789/')) {
        // Foreign process occupying default port 7789
        return makeResponse({ status: 200, headers: { server: 'foreign-app' } })
      }
      if (url.includes(':7792/capture') && opts.method === 'OPTIONS') {
        return makeResponse({ status: 204, headers: { 'X-PickDone-Door': '1', 'X-PickDone-Port': '7792' } })
      }
      if (url.includes(':7792/capture') && opts.method === 'POST') {
        return makeResponse({
          status: 201,
          headers: { 'X-PickDone-Door': '1', 'X-PickDone-Port': '7792' },
          body: { taskId: 'cap-moved99' }
        })
      }
      throw new Error('ECONNREFUSED')
    }

    const result = await performDoorRequest({
      endpoint: 'http://127.0.0.1:7789',
      key: 'secret-test-key',
      method: 'POST',
      path: '/capture',
      body: { content: 'Captured across fallback port' },
      fetchImpl: fakeFetch,
      probeOpts: { timeoutMs: 0 }
    })

    assert.equal(result.endpoint, 'http://127.0.0.1:7792')
    assert.equal(result.data.taskId, 'cap-moved99')
    assert.equal(result.probeResult.portMoved, true)

    // Security check: port 7789 must NEVER receive X-PickDone-Key
    const callsTo7789 = seen.filter(c => c.url.includes(':7789/'))
    assert.equal(callsTo7789.length, 1)
    assert.equal(callsTo7789[0].method, 'OPTIONS')
    assert.equal(callsTo7789[0].headers[KEY_HEADER], undefined)

    // Verified port 7792 receives the authenticated POST /capture
    const postCalls = seen.filter(c => c.method === 'POST')
    assert.equal(postCalls.length, 1)
    assert.equal(postCalls[0].url, 'http://127.0.0.1:7792/capture')
    assert.equal(postCalls[0].headers[KEY_HEADER], 'secret-test-key')
  })

  it('performDoorRequest surfaces 423, 503, and 401 from verified door as DoorRequestError', async () => {
    for (const [status, expectedCode, expectedAction] of [
      [423, 'LOCKED', null],
      [503, 'DISABLED', null],
      [401, 'UNAUTHORIZED', 'setKey']
    ]) {
      const fakeFetch = async (url, opts) => {
        if (opts.method === 'OPTIONS') {
          return makeResponse({ status: 204, headers: { 'X-PickDone-Door': '1', 'X-PickDone-Port': '7789' } })
        }
        return makeResponse({
          status,
          headers: { 'X-PickDone-Door': '1', 'X-PickDone-Port': '7789' },
          body: { error: 'status-' + status }
        })
      }
      await assert.rejects(
        () => performDoorRequest({
          endpoint: DEFAULT_ENDPOINT,
          key: 'test-key',
          method: 'GET',
          path: '/tasks',
          fetchImpl: fakeFetch,
          probeOpts: { timeoutMs: 0 }
        }),
        err => err instanceof DoorRequestError && err.status === status && err.code === expectedCode && err.action === expectedAction
      )
    }
  })

  it('performDoorRequest fails closed when access key is missing (zero network calls)', async () => {
    let called = false
    const fakeFetch = async () => { called = true; throw new Error('should not be called') }
    await assert.rejects(
      () => performDoorRequest({
        endpoint: DEFAULT_ENDPOINT,
        key: '',
        method: 'GET',
        path: '/tasks',
        fetchImpl: fakeFetch
      }),
      err => err instanceof DoorRequestError && err.code === 'NO_KEY' && err.action === 'setKey'
    )
    assert.equal(called, false)
  })

  it('performDoorRequest reuses cachedEndpoint directly and re-probes if cached port goes down', async () => {
    const calls = []
    let cachedDown = false
    const fakeFetch = async (url, opts = {}) => {
      calls.push({ url, method: opts.method })
      if (url.includes(':7791/')) {
        if (cachedDown) throw new Error('ECONNREFUSED')
        return makeResponse({
          status: 200,
          headers: { 'X-PickDone-Door': '1', 'X-PickDone-Port': '7791' },
          body: [{ taskId: 't1', content: 'from cache' }]
        })
      }
      if (url.includes(':7789/capture') && opts.method === 'OPTIONS') {
        return { status: 204, ok: true, headers: { 'x-pickdone-door': '1', 'x-pickdone-port': '7789' } }
      }
      if (url.includes(':7789/tasks') && opts.method === 'GET') {
        return makeResponse({
          status: 200,
          headers: { 'X-PickDone-Door': '1', 'X-PickDone-Port': '7789' },
          body: [{ taskId: 't2', content: 'recovered on default' }]
        })
      }
      throw new Error('ECONNREFUSED')
    }

    // 1. Fast path using verified cachedEndpoint: single GET, zero OPTIONS probe
    const r1 = await performDoorRequest({
      endpoint: DEFAULT_ENDPOINT,
      cachedEndpoint: 'http://127.0.0.1:7791',
      key: 'test-key',
      method: 'GET',
      path: '/tasks',
      fetchImpl: fakeFetch,
      probeOpts: { timeoutMs: 0 }
    })
    assert.equal(r1.endpoint, 'http://127.0.0.1:7791')
    assert.equal(r1.data[0].taskId, 't1')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, 'GET')

    // 2. Cached endpoint dies; automatically re-probes 7789 and recovers
    cachedDown = true
    const r2 = await performDoorRequest({
      endpoint: DEFAULT_ENDPOINT,
      cachedEndpoint: 'http://127.0.0.1:7791',
      key: 'test-key',
      method: 'GET',
      path: '/tasks',
      fetchImpl: fakeFetch,
      probeOpts: { timeoutMs: 0 }
    })
    assert.equal(r2.endpoint, DEFAULT_ENDPOINT)
    assert.equal(r2.data[0].taskId, 't2')
    assert.equal(r2.probeResult.portMoved, false)
  })
})

describe('existing reference-only context helpers remain intact', () => {
  it('diagnosticsSummary never leaks diagnostic message text', () => {
    const summary = diagnosticsSummary([
      { severity: 0, source: 'eslint', range: { start: { line: 4 } }, message: 'PRIVATE_CODE_SNIPPET' }
    ])
    assert.match(summary, /1 error/)
    assert.match(summary, /eslint/)
    assert.match(summary, /L5/)
    assert.ok(!summary.includes('PRIVATE_CODE_SNIPPET'))
  })

  it('buildContextTitle and buildDeepLink stay bounded and encoded', () => {
    const title = buildContextTitle({ relPath: 'src\\a.js', sel: { start: 2, end: 5 }, branch: 'main', sha: '1234567890abcdef' })
    assert.equal(title, 'src/a.js L2-5 · main@1234567890ab')
    assert.equal(buildDeepLink('http://127.0.0.1:5173/', 'cap-1'), 'http://127.0.0.1:5173#/todo-list/task/cap-1')
  })
})
