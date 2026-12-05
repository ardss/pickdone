/**
 * W86 F2 regression — cli/mcp-server.mjs pickdone_update_task with a date change must apply the
 * same side-effects as `edit --date` / `batch date` (lib-tags.cjs exec.date):
 *   1. the main reminder re-anchors to the new day at its original time-of-day
 *      (dateChangeReminderPatch), and
 *   2. schedule chips follow the task to the new day (migrateChipsOnDayChange).
 * The old bare { todoTime } patch left the reminder on the old day and orphaned the chips on the
 * old day grid — a semantic split between the MCP channel and the CLI channels.
 *
 * Run: node --test tests/unit/cli/mcp-update-date-reanchor-chips.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(ROOT, 'cli', 'pickdone.js')

function rpcSession (args, env, requests) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'mcp', ...args], {
      env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe']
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

test('update_task with a new date re-anchors the reminder and migrates chips to the new day', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-date-reanchor-'))
  process.env.TODO_DB_DIR = dir
  const require_ = createRequire(import.meta.url)
  const dayjs = require_('dayjs')
  const lib = require_(path.join(ROOT, 'cli', 'lib.js'))
  const dbm = require_(path.join(ROOT, 'src/main/db.js'))
  try {
    lib.addTodo({ content: 'reanchor target', date: '2026-12-01' })
    const before = lib.resolveTask('reanchor target', lib.liveTasks())
    lib.patchTodo(before.taskId, { reminderTime: +dayjs('2026-12-01T09:00:00') })
    dbm.call('planAddMany', [{ taskId: before.taskId, day: '2026-12-01', mm: '10:30' }])

    const [, res] = await rpcSession(['--allow-writes'], { TODO_DB_DIR: dir, MCP_ALLOW_WRITES: '1' }, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'pickdone_update_task', arguments: { taskId: 'reanchor target', date: '2026-12-03' } } }
    ])
    assert.ok(!res.result.isError, 'update succeeds over MCP: ' + (res.result.content || [{}])[0].text)

    // Give the killed server a beat to release its WAL handle before the fresh reads.
    await new Promise(r => setTimeout(r, 500))
    const after = lib.resolveTask('reanchor target', lib.liveTasks())
    assert.equal(after.todoTime, lib.parseDate('2026-12-03'), 'the date itself moved')
    assert.equal(after.reminderTime, +dayjs('2026-12-03T09:00:00'),
      'the main reminder re-anchored to the new day keeping its 09:00 time-of-day (old code: stayed on 12-01)')
    const chips = dbm.call('planAll').filter(c => c.taskId === before.taskId)
    assert.ok(chips.some(c => c.day === '2026-12-03' && c.mm === '10:30'),
      'the schedule chip followed the task to 2026-12-03 (old code: stayed on 12-01)')
    assert.ok(!chips.some(c => c.day === '2026-12-01'), 'no chip is left on the old day')
  } finally {
    delete process.env.TODO_DB_DIR
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

test('update_task without a date still patches plainly (no reminder/chips side-effects triggered)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-date-reanchor-'))
  const { execFileSync } = await import('node:child_process')
  try {
    execFileSync(process.execPath, [CLI, 'add', 'plain patch target', '--date', '2026-12-01'],
      { env: { ...process.env, TODO_DB_DIR: dir }, encoding: 'utf8', timeout: 60000 })
    const [, res] = await rpcSession(['--allow-writes'], { TODO_DB_DIR: dir, MCP_ALLOW_WRITES: '1' }, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'pickdone_update_task', arguments: { taskId: 'plain patch target', priority: 2 } } }
    ])
    assert.ok(!res.result.isError, 'priority-only update succeeds: ' + (res.result.content || [{}])[0].text)
    await new Promise(r => setTimeout(r, 500))
    const search = execFileSync(process.execPath, [CLI, 'search', 'plain patch target', '--json'],
      { env: { ...process.env, TODO_DB_DIR: dir }, encoding: 'utf8', timeout: 60000 })
    const after = JSON.parse(search.trim()).data[0]
    assert.equal(after.priority, 2, 'the priority landed')
    assert.ok(after.todoTime, 'the untouched date stayed put')
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
})
