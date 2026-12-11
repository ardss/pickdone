/**
 * cli/mcp-server.mjs input guards:
 *   - pickdone_update_task rejects blank/whitespace content with a USAGE-class tool error;
 *   - {limit:null} / {n:null} use the DEFAULT page size (not an empty array); negative values are
 *     USAGE errors, not a silent clamp to 0;
 *   - the write-gate error message states the real contract (MCP_ALLOW_WRITES=1 AND an isolated
 *     data dir or aiAllowWrite), not Settings alone;
 *   - a JSON-RPC batch of only notifications produces NO response (never a literal []); a mixed
 *     batch answers only its requests.
 * Runs in-process (handleMessage) on an isolated TODO_DB_DIR with MCP_ALLOW_WRITES=1.
 * Run: node --test tests/integration/cli/mcp-server-input-guards.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const PICKDONE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const require = createRequire(import.meta.url)

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-input-guards-'))
process.env.TODO_DB_DIR = sandbox
process.env.MCP_ALLOW_WRITES = '1' // write-gate env leg; TODO_DB_DIR is the isolation leg

const { handleMessage } = await import('file://' + path.join(PICKDONE_ROOT, 'cli', 'mcp-server.mjs').split(path.sep).join('/'))
const lib = require(path.join(PICKDONE_ROOT, 'cli', 'lib.js'))

const callTool = (name, args) => {
  const res = handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  const text = res.result.content[0].text
  return { isError: res.result.isError === true, text, res }
}

test('update_task rejects blank/whitespace content with a USAGE-class tool error (no blank title write)', () => {
  const t = lib.addTodo({ content: 'seed task w93' })
  const blank = callTool('pickdone_update_task', { taskId: String(t.taskId), content: '   ' })
  assert.ok(blank.isError, 'blank content is a tool-level error')
  assert.match(blank.text, /content required/)
  const after = lib.liveTasks().find(x => x.taskId === t.taskId)
  assert.equal(after.taskContent, 'seed task w93', 'the task title was NOT blanked')
  const empty = callTool('pickdone_update_task', { taskId: String(t.taskId), content: '' })
  assert.ok(empty.isError && /content required/.test(empty.text))
})

test('update_task still accepts real content (guard adds no false failures)', () => {
  const t = lib.addTodo({ content: 'rename me w93' })
  const r = callTool('pickdone_update_task', { taskId: String(t.taskId), content: 'renamed w93' })
  assert.ok(!r.isError, r.text)
  assert.equal(lib.liveTasks().find(x => x.taskId === t.taskId).taskContent, 'renamed w93')
})

test('audit_log {n:null} uses the DEFAULT page size, not an empty array', () => {
  // seed at least one audit entry
  const t = lib.addTodo({ content: 'audit seed w93' })
  lib.patchTodo(t.taskId, { taskContent: 'audit seed w93 edited' }, { action: 'edit' })
  const withNull = callTool('pickdone_audit_log', { n: null })
  assert.ok(!withNull.isError, withNull.text)
  const entries = JSON.parse(withNull.text).entries
  assert.ok(Array.isArray(entries) && entries.length >= 1,
    'null n must fall back to the default (>=1 seeded entry), got ' + entries.length)
})

test('audit_log negative n is a USAGE error, not a silent clamp to 0', () => {
  const r = callTool('pickdone_audit_log', { n: -3 })
  assert.ok(r.isError && /must be >= 0/.test(r.text))
})

test('tomato_list {limit:null} uses the default page size, not an empty array', () => {
  const t = lib.addTodo({ content: 'tomato seed w93' })
  lib.backfillRecord({ taskId: t.taskId, content: 'tomato seed w93', minutes: 25 })
  const withNull = callTool('pickdone_tomato_list', { limit: null })
  assert.ok(!withNull.isError, withNull.text)
  const arr = JSON.parse(withNull.text)
  assert.ok(Array.isArray(arr) && arr.length >= 1, 'null limit must use the default (>=1 seeded record), got ' + withNull.text.slice(0, 120))
  
  
})

test('tomato_list negative limit is a USAGE error, not a silent clamp to 0', () => {
  const r = callTool('pickdone_tomato_list', { limit: -1 })
  assert.ok(r.isError && /must be >= 0/.test(r.text))
})

test('write-gate error message states the REAL contract (flag AND data-dir authorization), not Settings alone', () => {
  delete process.env.MCP_ALLOW_WRITES
  try {
    const r = callTool('pickdone_add_task', { content: 'x' })
    assert.ok(r.isError)
    assert.match(r.text, /MCP_ALLOW_WRITES=1/, 'names the env flag leg')
    assert.match(r.text, /TODO_DB_DIR/, 'names the isolation-dir leg')
    assert.match(r.text, /BOTH/i, 'states the conjunction — Settings alone is not sufficient')
  } finally {
    process.env.MCP_ALLOW_WRITES = '1'
  }
})

test('a JSON-RPC batch of ONLY notifications produces NO response (never a literal [])', () => {
  const res = handleMessage([
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } }
  ])
  assert.equal(res, null, 'no response object at all — the stdio loop writes nothing')
})

test('a mixed batch still answers only its requests', () => {
  const res = handleMessage([
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'ping' }
  ])
  assert.equal(res.length, 1)
  assert.equal(res[0].id, 2)
})
