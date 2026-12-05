/**
 * Regression (2026-11-25 W84-F4, LOW): cli/check-test-summary.cjs spawned tests/run-all.mjs
 * with stdio ['ignore', fd, fd] — the runner's stderr shared the TAP file's fd, so any
 * late-arriving stderr line (e.g. one shaped `# fail 0`) landed INSIDE the tap file where
 * parseSummary reads the verdict: a forged summary channel. The spawn now sends the
 * runner's stderr to fd 2 (diagnostics) so the TAP file carries stdout only.
 * Observable behavior: a NODE_OPTIONS --require shim makes ONLY the run-all process write
 * `# fail 0` to stderr and die (the gate process itself is unaffected; argv-conditional).
 * Then:
 *   - the gate must still exit nonzero (a dead runner is a real red, never a fake green)
 *   - the injected `# fail 0` must appear on the gate's stderr (diagnostics channel)
 *   - the retained TAP file must NOT contain the injected line (TAP purity)
 * Run: node --test tests/unit/cli/summary-gate-runner-stderr-stays-out-of-tap.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const APP_ROOT = path.join(import.meta.dirname, '../../..')
const GATE = path.join(APP_ROOT, 'cli', 'check-test-summary.cjs')
const FAKE_LINE = '# fail 0'
let shimDir = null
let tapFiles = []

const fakeLineFromRunnerShim = () => {
  shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'summary-tap-stderr-shim-'))
  // Fires only when the shim is loaded by a process whose argv[1] IS the run-all runner,
  // so the gate itself (and this test) boot cleanly while the runner dies loudly on stderr.
  const shim = [
    'if (process.argv[1] && /tests[\\\\/]run-all\\.mjs$/.test(String(process.argv[1]))) {',
    `  process.stderr.write(${JSON.stringify(FAKE_LINE + '\n')})`,
    '  process.exit(7)',
    '}',
  ].join('\n') + '\n'
  const p = path.join(shimDir, 'only-runner-dies.cjs')
  fs.writeFileSync(p, shim)
  return p
}

const tapsOfPid = pid =>
  fs.readdirSync(os.tmpdir())
    .filter(f => f.startsWith(`check-test-summary-${pid}-`))
    .map(f => path.join(os.tmpdir(), f))

afterEach(() => {
  for (const f of tapFiles.splice(0)) { try { fs.unlinkSync(f) } catch { /* already gone */ } }
  if (shimDir) { try { fs.rmSync(shimDir, { recursive: true, force: true }) } catch { /* next run cleans */ } shimDir = null }
})

test('runner stderr (fake summary line) reaches diagnostics but never the TAP file', () => {
  const shim = fakeLineFromRunnerShim()
  const r = spawnSync(process.execPath, [GATE, '--core', '--max-files=1'], {
    cwd: APP_ROOT,
    env: { ...process.env, NODE_OPTIONS: `--require=${shim}` },
    encoding: 'utf8',
    timeout: 120000,
  })
  assert.notEqual(r.status, 0, 'a dead runner must be a real red, not a forged green: ' + (r.stdout || '') + (r.stderr || ''))
  assert.match(r.stderr || '', /^# fail 0$/m, 'the fake stderr line must surface on the diagnostics channel')
  tapFiles = tapsOfPid(r.pid)
  assert.ok(tapFiles.length >= 1, 'the failure path retains the TAP file for forensics')
  for (const tap of tapFiles) {
    const content = fs.readFileSync(tap, 'utf8')
    assert.ok(!content.includes(FAKE_LINE), 'the stderr-injected fake summary line must NOT land in the TAP file: ' + tap)
  }
})
