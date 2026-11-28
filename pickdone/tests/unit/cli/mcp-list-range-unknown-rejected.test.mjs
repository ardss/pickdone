/* W92 F3: pickdone_list_tasks with an unknown `range` (e.g. "tomorow") silently returned the
   WHOLE library — lib.listTodos has no default branch for an unrecognized range, so no dayStart
   filter was applied, contradicting the tool description ("Defaults to today") and the schema
   enum. The MCP layer now rejects an explicitly-provided unknown range with a USAGE CliError
   (mirroring the W91 CLI `list <bad-token>` fix). An ABSENT range keeps the no-date/all-tasks
   query behavior untouched (real use case for agents; the dataset must not silently change).
   Run: node --test tests/unit/cli/mcp-list-range-unknown-rejected.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(ROOT, 'cli', 'pickdone.js')

/* Direct module-level dispatch: the unknown-range rejection happens BEFORE any DB access */
const serverUrl = 'file:///' + path.join(ROOT, 'cli', 'mcp-server.mjs').replace(/\\/g, '/')
const { handleMessage } = await import(serverUrl)

const callList = args => handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pickdone_list_tasks', arguments: args } })

test('unknown range is rejected with a structured USAGE message, not the whole library', () => {
  for (const bad of ['tomorow', 'Today', 'yesterday', '']) {
    const res = callList({ range: bad })
    assert.ok(!res.error, 'a bad argument is a tool result, not a protocol error')
    assert.equal(res.result.isError, true, `range ${JSON.stringify(bad)} must be an error result`)
    assert.match(res.result.content[0].text, /range must be one of today\|tomorrow\|week\|next7d\|overdue\|future/)
  }
})

test('every enum value from the schema is accepted by the dispatcher (no false rejection)', () => {
  const list = handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  const enumValues = list.result.tools.find(t => t.name === 'pickdone_list_tasks').inputSchema.properties.range.enum
  for (const v of enumValues) {
    // Each valid value must get past the range gate (it then hits lib.listTodos; the tool
    // result may be a real list or a DB error, but NEVER the range USAGE rejection).
    const res = callList({ range: v, limit: 0 })
    const text = res.result.content[0].text
    assert.ok(!/range must be one of/.test(text), `schema enum value "${v}" must not be rejected by the range gate`)
  }
})

/* End-to-end over the stdio loop with an ISOLATED database: the absent range must keep the
   no-dayStart all-tasks query (a created no-date task is returned), i.e. the fix gates only
   explicitly-provided unknown values. */
const rpc = (child, req) => new Promise(resolve => {
  child.stdout.once('data', d => {
    const line = d.toString().split('\n').find(l => l.trim())
    resolve(JSON.parse(line))
  })
  child.stdin.write(JSON.stringify(req) + '\n')
})

test('absent range keeps the all-tasks no-date query over a spawned server (isolated DB)', async () => {
  const iso = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-mcp-range-'))
  const setup = spawn(process.execPath, [CLI, 'add', 'mcp range probe', '--json'],
    { env: { ...process.env, TODO_DB_DIR: iso } })
  await new Promise(r => setup.on('close', r))
  const child = spawn(process.execPath, [CLI, 'mcp'], { env: { ...process.env, TODO_DB_DIR: iso }, stdio: ['pipe', 'pipe', 'pipe'] })
  try {
    const init = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } })
    assert.ok(init.result.serverInfo, 'handshake must succeed')
    const res = await rpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'pickdone_list_tasks', arguments: {} } })
    const payload = JSON.parse(res.result.content[0].text)
    assert.ok(!res.result.isError, 'absent range must not error')
    assert.ok(Array.isArray(payload.tasks), 'absent range still returns the tasks array')
    assert.ok(payload.tasks.some(t => t.content === 'mcp range probe'),
      'the no-date task must be in the absent-range result (all-tasks query unchanged)')
  } finally {
    child.kill()
    try { fs.rmSync(iso, { recursive: true, force: true }) } catch { /* the killed child may still hold the dir on win32 */ }
  }
})
