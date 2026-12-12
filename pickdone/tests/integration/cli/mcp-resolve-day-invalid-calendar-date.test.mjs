/**
 * cli/mcp-server.mjs resolveDay validates calendar validity, not just the YYYY-MM-DD shape: a
 * non-existent date (2026-02-30, month 13, non-leap Feb 29) is a USAGE-class error on both
 * pickdone_tomato_list and pickdone_tomato_backfill - never a silent empty ledger. Real dates keep
 * working. Runs in-process (handleMessage) on an isolated TODO_DB_DIR with MCP_ALLOW_WRITES=1.
 * Run: node --test tests/integration/cli/mcp-resolve-day-invalid-calendar-date.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PICKDONE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

process.env.TODO_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-resolve-day-'))
process.env.MCP_ALLOW_WRITES = '1'

const { handleMessage } = await import('file://' + path.join(PICKDONE_ROOT, 'cli', 'mcp-server.mjs').split(path.sep).join('/'))

const callTool = (name, args) => {
  const res = handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  return { isError: res.result.isError === true, text: res.result.content[0].text }
}

test('tomato_list rejects a non-existent calendar date with a USAGE-class error (no silent empty ledger)', () => {
  const r = callTool('pickdone_tomato_list', { date: '2026-02-30' })
  assert.ok(r.isError, '2026-02-30 must be a tool-level error')
  assert.match(r.text, /invalid calendar date/)
})

test('tomato_list rejects month 13 and a non-leap Feb 29 alike', () => {
  for (const bad of ['2026-13-01', '2026-02-29', '2026-04-31']) {
    const r = callTool('pickdone_tomato_list', { date: bad })
    assert.ok(r.isError, `${bad} must be a tool-level error`)
    assert.match(r.text, /invalid calendar date/)
  }
})

test('tomato_backfill rejects the same input (both tools symmetric, backfill no longer the lone catch)', () => {
  const r = callTool('pickdone_tomato_backfill', { date: '2026-02-30', minutes: 25 })
  assert.ok(r.isError, 'backfill must refuse a non-existent date too')
  assert.match(r.text, /invalid calendar date/)
})

test('real calendar dates keep working (guard adds no false failures)', () => {
  const list = callTool('pickdone_tomato_list', { date: '2026-02-27' })
  assert.ok(!list.isError, 'a valid date must list (empty) without error: ' + list.text)
  const leap = callTool('pickdone_tomato_list', { date: '2024-02-29' })
  assert.ok(!leap.isError, 'a real leap day must stay valid: ' + leap.text)
})
