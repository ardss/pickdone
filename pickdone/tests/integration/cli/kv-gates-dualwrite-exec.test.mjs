/**
 * The dual-write governance gate (cli/check-dualwrite.cjs) is EXECUTED by the unit suite, so the
 * invariant holds under any suite invocation regardless of hook bypass:
 *   - green run: every localStorage write point is registered, no rotting ledger entries;
 *   - negative self-test (DUALWRITE_SELFTEST=1): an injected fake write point turns the gate red.
 * Run: node --test tests/live/cli/kv-gates-dualwrite-exec.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const GATE = path.join(ROOT, 'cli', 'check-dualwrite.cjs')

// The gate runs here so the governance invariant holds under any suite invocation regardless
// of hook bypass. cli/check.mjs keeps its fast-feedback stage; that duplication is feedback,
// not enforcement.

test('dualwrite gate executes green: every LS write point registered, no rotting ledger entries', () => {
  const r = spawnSync(process.execPath, [GATE], { timeout: 180000, encoding: 'utf8' })
  assert.equal(r.status, 0, `check-dualwrite.cjs must exit 0 (unregistered write points / rotting entries):\n${r.stdout}\n${r.stderr}`)
})

test('dualwrite gate negative self-test: injected fake write point turns the gate red (not an always-green gate)', () => {
  const r = spawnSync(process.execPath, [GATE], { timeout: 180000, encoding: 'utf8', env: { ...process.env, DUALWRITE_SELFTEST: '1' } })
  assert.equal(r.status, 0, `DUALWRITE_SELFTEST run must exit 0 (fake write point caught):\n${r.stdout}\n${r.stderr}`)
  assert.match(String(r.stdout) + String(r.stderr), /selftest|自测/i, 'self-test run must report the negative self-test result')
})
