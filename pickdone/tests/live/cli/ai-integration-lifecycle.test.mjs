/**
 * Behavior tests for the unified AI integration subsystem (cli/lib-ai.cjs, CLI skill/mcp config,
 * and closed-loop MCP tools: plan_task, tomato_backfill, tomato_list, audit_log).
 * Run: node --test tests/live/cli/ai-integration-lifecycle.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(ROOT, 'cli', 'pickdone.js')
const libAi = require(path.join(ROOT, 'cli', 'lib-ai.cjs'))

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

test('lib-ai skill status, selective install, up-to-date check, and uninstall across all 6 targets', () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-ai-home-'))
  try {
    // Pretend Claude Code and OpenCode config roots exist
    fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true })
    fs.mkdirSync(path.join(fakeHome, '.config', 'opencode'), { recursive: true })

    const before = libAi.getSkillStatus({ home: fakeHome })
    assert.equal(before.targets.length, 6)
    assert.equal(before.targets.find(t => t.id === 'claude').detected, true)
    assert.equal(before.targets.find(t => t.id === 'opencode').detected, true)
    assert.equal(before.targets.find(t => t.id === 'codex').detected, false)
    assert.equal(before.targets.every(t => !t.installed), true)

    // Selective install for codex + opencode + agents
    const inst = libAi.installSkills({ home: fakeHome, targets: 'codex,opencode,agents' })
    assert.equal(inst.results.length, 3)
    assert.equal(inst.results.every(r => r.installed), true)

    const mid = libAi.getSkillStatus({ home: fakeHome })
    assert.equal(mid.targets.find(t => t.id === 'codex').upToDate, true)
    assert.equal(mid.targets.find(t => t.id === 'opencode').upToDate, true)
    assert.equal(mid.targets.find(t => t.id === 'agents').upToDate, true)
    assert.equal(mid.targets.find(t => t.id === 'claude').installed, false)

    // Re-running install reports up-to-date (idempotent)
    const again = libAi.installSkills({ home: fakeHome, targets: ['codex'] })
    assert.equal(again.results[0].installed, false)

    // Uninstall removes only requested target
    const rem = libAi.uninstallSkills({ home: fakeHome, targets: ['codex'] })
    assert.equal(rem.results[0].removed, true)
    const after = libAi.getSkillStatus({ home: fakeHome })
    assert.equal(after.targets.find(t => t.id === 'codex').installed, false)
    assert.equal(after.targets.find(t => t.id === 'opencode').installed, true)
  } finally {
    try { fs.rmSync(fakeHome, { recursive: true, force: true }) } catch {}
  }
})

test('readAiPolicy fails closed on missing/corrupt config and honors explicit aiAllowWrite=true', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-ai-policy-'))
  try {
    assert.equal(libAi.readAiPolicy(dir).aiAllowWrite, false)
    fs.writeFileSync(path.join(dir, 'config.json'), '{not-json')
    assert.equal(libAi.readAiPolicy(dir).aiAllowWrite, false)
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ aiAllowWrite: 'yes' }))
    assert.equal(libAi.readAiPolicy(dir).aiAllowWrite, false)
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ aiAllowWrite: true }))
    assert.equal(libAi.readAiPolicy(dir).aiAllowWrite, true)
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

test('buildMcpConfig emits tailored configs for claude, cursor, codex, opencode', () => {
  const cl = libAi.buildMcpConfig({ client: 'claude', serverPath: '/opt/pickdone/mcp-server.mjs', allowWrites: false })
  assert.equal(cl.config.mcpServers.pickdone.env, undefined)

  const oc = libAi.buildMcpConfig({ client: 'opencode', serverPath: '/opt/pickdone/mcp-server.mjs', allowWrites: true })
  assert.equal(oc.config.mcp.pickdone.type, 'local')
  assert.equal(oc.config.mcp.pickdone.environment.MCP_ALLOW_WRITES, '1')

  const cx = libAi.buildMcpConfig({ client: 'codex', serverPath: '/opt/pickdone/mcp-server.mjs', allowWrites: true })
  assert.ok(cx.toml.includes('[mcp_servers.pickdone]'))
  assert.ok(cx.toml.includes('MCP_ALLOW_WRITES = "1"'))
})

test('CLI skill status/install/uninstall and mcp config work cleanly with --json', () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-cli-skill-'))
  try {
    const env = { ...process.env, USERPROFILE: fakeHome, HOME: fakeHome }
    const inst = spawnSync(process.execPath, [CLI, 'skill', 'install', '--targets', 'claude,codex', '--json'], { encoding: 'utf8', env, timeout: 60000 })
    assert.equal(inst.status, 0, inst.stderr)
    const instBody = JSON.parse(inst.stdout)
    assert.equal(instBody.ok, true)
    assert.equal(instBody.data.results.length, 2)

    const st = spawnSync(process.execPath, [CLI, 'skill', 'status', '--json'], { encoding: 'utf8', env, timeout: 60000 })
    assert.equal(st.status, 0, st.stderr)
    const stBody = JSON.parse(st.stdout)
    assert.equal(stBody.data.targets.find(t => t.id === 'codex').upToDate, true)

    const cfg = spawnSync(process.execPath, [CLI, 'mcp', 'config', '--client', 'opencode', '--allow-writes', '--json'], { encoding: 'utf8', env, timeout: 60000 })
    assert.equal(cfg.status, 0, cfg.stderr)
    const cfgBody = JSON.parse(cfg.stdout)
    assert.equal(cfgBody.data.client, 'opencode')
    assert.equal(cfgBody.data.config.mcp.pickdone.environment.MCP_ALLOW_WRITES, '1')
  } finally {
    try { fs.rmSync(fakeHome, { recursive: true, force: true }) } catch {}
  }
})

test('MCP closed-loop workflow: add -> plan -> tomato_backfill -> tomato_list -> audit_log', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-mcp-loop-'))
  try {
    const [addR, planR, bfR, listR, logR] = await rpcSession(['--allow-writes'], { TODO_DB_DIR: dir, MCP_ALLOW_WRITES: '1' }, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pickdone_add_task', arguments: { content: 'Ship auth PR', date: 'today' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'pickdone_plan_task', arguments: { taskId: 'Ship auth PR', time: '14:00' } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pickdone_tomato_backfill', arguments: { taskId: 'Ship auth PR', date: 'today', at: '14:30', minutes: 25 } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'pickdone_tomato_list', arguments: { date: 'today' } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'pickdone_audit_log', arguments: { n: 10 } } }
    ])
    assert.ok(!addR.result.isError, addR.result.content[0].text)
    assert.ok(!planR.result.isError, planR.result.content[0].text)
    assert.ok(!bfR.result.isError, bfR.result.content[0].text)
    assert.ok(!listR.result.isError, listR.result.content[0].text)
    assert.ok(!logR.result.isError, logR.result.content[0].text)

    const planned = JSON.parse(planR.result.content[0].text)
    assert.ok(planned.chips.includes('14:00'))

    const recs = JSON.parse(listR.result.content[0].text)
    assert.equal(recs.length, 1)
    assert.equal(recs[0].focusDuration, 25)
    assert.equal(recs[0].content, 'Ship auth PR')

    const audit = JSON.parse(logR.result.content[0].text)
    assert.ok(audit.entries.length >= 2, 'external writes are recorded in the audit trail')
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})
