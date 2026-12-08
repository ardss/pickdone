/**
 * cli/check-hover-contrast.cjs: the negative self-test is opt-in via the --selftest CLI flag (the
 * ambient HOVER_CONTRAST_SELFTEST env var stays as a legacy alias) and runs BEFORE the verdict
 * lines - an ambient env var must not change a gate verdict, and a red self-test must not follow a
 * green line in the output. A plain run is green and prints no self-test line.
 * Spawns the gate in place against the real tree.
 * Run: node --test tests/live/cli/hover-contrast-selftest-flag.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const GATE = path.join(import.meta.dirname, '../../../cli/check-hover-contrast.cjs')
const REPO = path.join(import.meta.dirname, '../../..')

const run = (args, env = {}) =>
  spawnSync(process.execPath, [GATE, ...args], { cwd: REPO, env: { ...process.env, ...env }, encoding: 'utf8' })

test('plain run is green and prints no self-test line', () => {
  const r = run([])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /hover 对比度检查通过/)
  assert.doesNotMatch(r.stdout, /自测/, 'the self-test must not run without the flag or env')
})

test('--selftest runs the negative self-test before the verdict line', () => {
  const r = run(['--selftest'])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /自测：坏规则被正确检出/)
  // order: the self-test line must come BEFORE the green pass line in the output
  const selfIdx = r.stdout.indexOf('自测：坏规则被正确检出')
  const passIdx = r.stdout.indexOf('hover 对比度检查通过')
  assert.ok(selfIdx >= 0 && passIdx >= 0 && selfIdx < passIdx, 'self-test must precede the pass line, got: ' + r.stdout)
})

test('legacy env alias still triggers the self-test (w26 golden contract)', () => {
  const r = run([], { HOVER_CONTRAST_SELFTEST: '1' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /自测：坏规则被正确检出/)
})
