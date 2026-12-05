/* W93 F4 regression — cli/pickdone.js `skill` / `mcp` dispatch read the subcommand from raw
 * argv[1] instead of the parsed positionals (opts._[0]):
 *   - `pickdone skill --json status` USAGE-failed (argv[1] was '--json');
 *   - `pickdone mcp --json config` MISSED the config branch and STARTED THE BLOCKING stdio
 *     server, hanging the caller forever.
 * Also: --allow-writes must parse as a boolean flag (`--allow-writes false` must be false,
 * `--allow-writes config` must not swallow 'config' as the flag's value), and buildMcpConfig
 * must reject unknown --client values with USAGE instead of silently falling back to 'claude'.
 * Run: node --test tests/unit/cli/skill-mcp-subcommand-from-parsed-positionals.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const PICKDONE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CLI = path.join(PICKDONE_ROOT, 'cli', 'pickdone.js')
const require = createRequire(import.meta.url)

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-mcp-dispatch-'))
const env = { ...process.env, TODO_DB_DIR: sandbox, USERPROFILE: sandbox, HOME: sandbox }

function runCli (args, { timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, cwd: PICKDONE_ROOT, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`CLI TIMED OUT (${timeoutMs}ms) — likely started the blocking stdio server. stdout so far: ${out || '(empty)'}`))
    }, timeoutMs)
    child.stdout.on('data', d => { out += d.toString() })
    child.stderr.on('data', d => { err += d.toString() })
    child.on('exit', code => { clearTimeout(timer); resolve({ code, out, err }) })
  })
}

test('skill --json status dispatches the status subcommand even with flags BEFORE it', async () => {
  const r = await runCli(['skill', '--json', 'status'])
  assert.equal(r.code, 0, 'exit 0, stderr: ' + r.err)
  const envelope = JSON.parse(r.out.trim()) // --json stdout is exactly one pretty-printed envelope
  assert.equal(envelope.ok, true)
  assert.ok(Array.isArray(envelope.data.targets), 'skill status payload carries targets')
})

test('mcp --json config returns the config envelope and EXITS (never starts the blocking server)', async () => {
  const r = await runCli(['mcp', '--json', 'config'])
  assert.equal(r.code, 0, 'exit 0, stderr: ' + r.err)
  const envelope = JSON.parse(r.out.trim())
  assert.equal(envelope.ok, true)
  assert.ok(envelope.data.config || envelope.data.toml, 'mcp config payload present')
})

test('mcp config --client windsurf fails with USAGE — unknown clients are rejected, not silently defaulted', async () => {
  const r = await runCli(['mcp', 'config', '--client', 'windsurf'])
  assert.equal(r.code, 1, 'non-zero exit for an unknown client')
  const envelope = JSON.parse(r.err.trim()) // fail() writes exactly one envelope to stderr
  assert.equal(envelope.error, 'USAGE')
  assert.match(envelope.message, /unknown MCP client/)
})

test('buildMcpConfig keeps every KNOWN client (no regression in the rejection set)', () => {
  const libAi = require(path.join(PICKDONE_ROOT, 'cli', 'lib-ai.cjs'))
  for (const c of ['claude', 'cursor', 'zcode', 'opencode', 'codex']) {
    const cfg = libAi.buildMcpConfig({ client: c })
    assert.equal(cfg.client, c)
  }
  assert.throws(() => libAi.buildMcpConfig({ client: 'windsurf' }), e => e.code === 'USAGE')
})

test('parseArgs treats --allow-writes as a boolean flag (eq/space parity, no positional swallowing)', () => {
  const { parseArgs } = require(path.join(PICKDONE_ROOT, 'cli', 'cli-entry-helpers.cjs'))
  assert.equal(parseArgs(['--allow-writes=false'])['allow-writes'], false)
  assert.equal(parseArgs(['--allow-writes', 'false', 'status'])['allow-writes'], false)
  assert.deepEqual(parseArgs(['--allow-writes', 'config'])._, ['config'], "'config' stays a positional")
  assert.equal(parseArgs(['--allow-writes'])['allow-writes'], true)
})
