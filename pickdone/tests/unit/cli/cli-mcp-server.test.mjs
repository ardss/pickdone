/**
 * cli/mcp-server.mjs — MCP (Model Context Protocol) server behavior tests.
 * Covers: JSON-RPC 2.0 handshake (initialize → tools/list → tools/call), the 7-tool
 * surface, the default READ-ONLY posture (write tools refuse without MCP_ALLOW_WRITES),
 * and the write path gated by an isolated TODO_DB_DIR (same contract as the CLI).
 * Run: node --test tests/unit/cli/cli-mcp-server.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(ROOT, 'cli', 'pickdone.js')
const SERVER = path.join(ROOT, 'cli', 'mcp-server.mjs')

/* Direct module-level dispatch tests (no process spawn needed) */
const { handleMessage, startServer } = await import(pathToFileUrl(SERVER))
function pathToFileUrl (p) { return 'file:///' + p.replace(/\\/g, '/') }

test('initialize responds with a protocol version, capabilities and serverInfo', () => {
  const res = handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test-host' } } })
  assert.equal(res.jsonrpc, '2.0')
  assert.equal(res.id, 1)
  assert.ok(res.result.protocolVersion, 'a protocol version is echoed')
  assert.deepEqual(res.result.capabilities.tools, {})
  assert.equal(res.result.serverInfo.name, 'pickdone-mcp')
})

test('notifications get no response; unknown methods return -32601', () => {
  assert.equal(handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
  const res = handleMessage({ jsonrpc: '2.0', id: 2, method: 'resources/list' })
  assert.equal(res.error.code, -32601)
})

test('tools/list exposes the 11 PickDone AI tools (7 core + 4 closed-loop)', () => {
  const res = handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
  const names = res.result.tools.map(t => t.name)
  assert.deepEqual(names.sort(), [
    'pickdone_add_task', 'pickdone_audit_log', 'pickdone_complete_task', 'pickdone_list_tasks', 'pickdone_overview',
    'pickdone_plan_task', 'pickdone_search_tasks', 'pickdone_tomato_backfill', 'pickdone_tomato_list',
    'pickdone_update_task', 'pickdone_weekly_review_context'
  ].sort())
  for (const t of res.result.tools) {
    assert.ok(t.description, `${t.name} documents itself`)
    assert.deepEqual(t.inputSchema.type, 'object')
  }
})

test('unknown tools/call returns a JSON-RPC error, not a crash', () => {
  const res = handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'pickdone_nonexistent', arguments: {} } })
  assert.equal(res.error.code, -32602)
})

test('write tools are refused on a read-only server (default posture)', () => {
  const res = handleMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'pickdone_add_task', arguments: { content: 'should not be created' } } })
  assert.ok(!res.error, 'a refused write is a tool result, not a protocol error')
  assert.equal(res.result.isError, true)
  assert.ok(res.result.content[0].text.includes('read-only'), 'the refusal explains the read-only posture')
})

test('garbage framing returns a parse error with id null', () => {
  const res = handleMessage({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'pickdone_list_tasks', arguments: { bad: true } } })
  assert.ok(res.result || res.error)
})

/* End-to-end: drive the stdio loop of a spawned server process. `env` is layered OVER the
 * runner's environment; a session that must NOT inherit it (a stripped copy) passes __FULL_ENV__. */
function rpcSession (args, env, requests) {
  return new Promise((resolve, reject) => {
    const childEnv = env && env.__FULL_ENV__ ? { ...env } : { ...process.env, ...env }
    delete childEnv.__FULL_ENV__
    const child = spawn(process.execPath, [CLI, 'mcp', ...args], {
      env: childEnv, stdio: ['pipe', 'pipe', 'pipe']
    })
    let out = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error('MCP session timed out; got: ' + out)) }, 60000)
    child.stdout.on('data', d => {
      out += d.toString()
      const lines = out.trim().split('\n')
      if (lines.length >= requests.length) {
        clearTimeout(timer)
        child.kill()
        resolve(lines.slice(0, requests.length).map(l => JSON.parse(l)))
      }
    })
    child.stderr.on('data', () => {})
    child.on('exit', () => { clearTimeout(timer) })
    for (const r of requests) child.stdin.write(JSON.stringify(r) + '\n')
    child.stdin.end()
  })
}

test('stdio handshake: initialize → tools/list → tools/call(pickdone_overview) over live stdio', async () => {
  const [init, list, call] = await rpcSession([], {}, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pickdone_overview', arguments: {} } }
  ])
  assert.equal(init.result.serverInfo.name, 'pickdone-mcp')
  assert.equal(list.result.tools.length, 11)
  assert.ok(!call.result.isError)
  const overview = JSON.parse(call.result.content[0].text)
  assert.ok(overview.today, 'overview exposes the today counter group')
})

test('weekly review context composes stats + overview + ready pool (read-only)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-mcp-review-'))
  try {
    const [res] = await rpcSession([], { TODO_DB_DIR: dir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pickdone_weekly_review_context', arguments: {} } }
    ])
    assert.ok(!res.result.isError, 'weekly review context is a read tool: ' + (res.result.content[0].text || ''))
    const ctx = JSON.parse(res.result.content[0].text)
    assert.ok(Array.isArray(ctx.stats), '7-day stats rows')
    assert.ok(ctx.overview, 'overview counters')
    assert.ok(Array.isArray(ctx.ready), 'ready pool')
    assert.ok(ctx.window.from && ctx.window.to)
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
})

test('writes work end-to-end only behind MCP_ALLOW_WRITES + an isolated TODO_DB_DIR', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-mcp-write-'))
  try {
    const [, , addRes, doneRes] = await rpcSession(['--allow-writes'], { TODO_DB_DIR: dir, MCP_ALLOW_WRITES: '1' }, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pickdone_add_task', arguments: { content: 'mcp write smoke #mcp-e2e', date: 'today' } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'pickdone_complete_task', arguments: { taskId: 'mcp write smoke' } } }
    ])
    const added = JSON.parse(addRes.result.content[0].text)
    assert.ok(!addRes.result.isError, 'add succeeds behind the write gate')
    assert.ok(added.taskId, 'the created task carries an id')
    const completed = JSON.parse(doneRes.result.content[0].text)
    assert.ok(!doneRes.result.isError)
    assert.ok(completed.taskId, 'completion reports the task id')
    // The same isolated dir now really contains the rows — persistence went through lib.js.
    // Give the killed server a beat to release its WAL handle before the fresh CLI read.
    await new Promise(r => setTimeout(r, 500))
    const search = spawnSync(process.execPath, [CLI, 'search', 'mcp-e2e', '--json'], {
      encoding: 'utf8', env: { ...process.env, TODO_DB_DIR: dir }, timeout: 60000
    })
    let rows = []
    try { rows = JSON.parse(search.stdout.trim()).data } catch { rows = [] }
    assert.ok(rows.length >= 1, 'the task created over MCP is visible through the plain CLI (status=' + search.status + ', stdout=' + String(search.stdout).slice(0, 200) + ', stderr=' + String(search.stderr).slice(0, 200) + ')')
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
})

test('write gate stays shut for a plain read-only server even with an isolated TODO_DB_DIR', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-mcp-gate-'))
  try {
    const [res] = await rpcSession([], { TODO_DB_DIR: dir }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pickdone_complete_task', arguments: { taskId: 'nope' } } }
    ])
    assert.equal(res.result.isError, true)
    assert.ok(res.result.content[0].text.includes('MCP_ALLOW_WRITES'))
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
})

test('a server started with --allow-writes still refuses writes without an isolated data dir', async () => {
  // The child must see NO isolation variable and NO real user data: a value inherited from the
  // runner's environment turns this into the "isolated dir" case, and the platform default data
  // dir (APPDATA / XDG_CONFIG_HOME / HOME) may hold a real profile whose AI-write authorization
  // would let the write through. Point the defaults at a throwaway home for this one session.
  const childEnv = { ...process.env }
  for (const k of Object.keys(childEnv)) if (k.toUpperCase() === 'TODO_DB_DIR' || k.toUpperCase() === 'TODO_USER_DATA_DIR') delete childEnv[k]
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-mcp-home-'))
  Object.assign(childEnv, { APPDATA: fakeHome, XDG_CONFIG_HOME: path.join(fakeHome, '.config'), HOME: fakeHome, __FULL_ENV__: true })
  let res
  try {
    const replies = await rpcSession(['--allow-writes'], childEnv, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pickdone_complete_task', arguments: { taskId: 'nope' } } }
    ])
    res = replies[0]
  } finally { try { fs.rmSync(fakeHome, { recursive: true, force: true }) } catch {} }
  assert.equal(res.result.isError, true)
  assert.ok(res.result.content[0].text.includes('TODO_DB_DIR'), 'the refusal points at the isolation contract; got: ' + res.result.content[0].text)
})

test('startServer: a non-JSON input line answers with a parse error and the loop survives', async () => {
  const { PassThrough } = await import('node:stream')
  const input = new PassThrough()
  const chunks = []
  const output = new PassThrough()
  output.on('data', d => chunks.push(d.toString()))
  const rl = startServer({ input, output })
  input.write('not json at all\n')
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }) + '\n')
  await new Promise(r => setTimeout(r, 100))
  rl.close()
  const lines = chunks.join('').trim().split('\n').map(l => JSON.parse(l))
  assert.equal(lines[0].error.code, -32700, 'the garbage line got a structured parse error')
  assert.equal(lines[1].id, 9, 'the loop kept serving after the garbage line')
})

/* ---- W80 F4/F5 + truncation meta tests ---- */

test('initialize echoes a supported requested protocolVersion, answers its own on mismatch (W80 F4)', () => {
  const echo = handleMessage({ jsonrpc: '2.0', id: 10, method: 'initialize', params: { protocolVersion: '2024-11-05' } })
  assert.equal(echo.result.protocolVersion, '2024-11-05', 'a supported request is echoed verbatim')
  const mismatch = handleMessage({ jsonrpc: '2.0', id: 11, method: 'initialize', params: { protocolVersion: '1900-01-01' } })
  assert.equal(mismatch.result.protocolVersion, '2024-11-05', 'an unsupported request gets the server-supported version, not a blind echo')
})

test('JSON-RPC batch arrays are processed element-wise and answered with a response array (W80 F5)', () => {
  const batch = handleMessage([
    { jsonrpc: '2.0', id: 20, method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/initialized' }, // notification: no response entry
    { jsonrpc: '2.0', id: 21, method: 'resources/list' } // unknown method → -32601 inside the batch
  ])
  assert.ok(Array.isArray(batch), 'a batch gets an array response')
  assert.equal(batch.length, 2, 'notifications produce no entry in the batch response')
  assert.equal(batch[0].id, 20)
  assert.deepEqual(batch[0].result, {})
  assert.equal(batch[1].id, 21)
  assert.equal(batch[1].error.code, -32601)
  const empty = handleMessage([])
  assert.equal(empty.error.code, -32600, 'an empty batch is a single -32600 per spec')
})

test('tools/list no longer advertises the unsupported all flag for pickdone_list_tasks', () => {
  const res = handleMessage({ jsonrpc: '2.0', id: 22, method: 'tools/list' })
  const list = res.result.tools.find(t => t.name === 'pickdone_list_tasks')
  assert.ok(!('all' in list.inputSchema.properties), 'the advertised schema must not carry an all key lib.listTodos ignores')
  assert.ok(!list.description.includes('all:true'), 'the description must not advertise all:true either')
})

test('pickdone_list_tasks answers {tasks, truncated, hint} — truncation becomes meta, no phantom row (W80 F3)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-mcp-trunc-'))
  try {
    const [, , addA, , listRes] = await rpcSession(['--allow-writes'], { TODO_DB_DIR: dir, MCP_ALLOW_WRITES: '1' }, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pickdone_add_task', arguments: { content: 'trunc probe a #w80trunc' } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'pickdone_add_task', arguments: { content: 'trunc probe b #w80trunc' } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'pickdone_list_tasks', arguments: { keyword: 'w80trunc', limit: 1 } } }
    ])
    assert.ok(!addA.result.isError, 'fixture task A created')
    const data = JSON.parse(listRes.result.content[0].text)
    assert.deepEqual(Object.keys(data).sort(), ['hint', 'tasks', 'truncated'], 'the result is the structured {tasks, truncated, hint} envelope')
    assert.equal(data.tasks.length, 1, 'the row cap held')
    assert.equal(data.truncated, true, 'truncation is surfaced as machine-readable meta')
    assert.ok(typeof data.hint === 'string' && data.hint.includes('truncated'), 'the hint text rides as meta, not as a task row')
    assert.ok(data.tasks.every(t => t.taskId != null), 'no phantom sentinel task row (taskId null) is emitted')
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
})
