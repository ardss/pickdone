/**
 * Regression (2026-11-25 W82-F4, HIGH/MEDIUM): cli/check-test-summary.cjs recognized the
 * run-all `# DEFERRED N files (max M)` marker with a whole-stream `/m` regex scan. Any test
 * whose console.log printed a marker-shaped line could therefore bypass the ENTIRE gate
 * (fail/skip ratchet included) with exit 0 — the same injection hole the summary lines
 * (`# fail 0` etc.) already closed via "anchor to the LAST TAP plan line". The DEFERRED
 * marker now shares that contract: authoritative only in the terminal summary region —
 * after the last plan line when one exists, else the last few lines (a real deferred run
 * prints the marker and exits BEFORE any plan line exists).
 * Observable behavior (offline TAP-file mode, no tests spawned):
 *   - a composed TAP whose body injects a fake DEFERRED line but whose real summary has
 *     fail > 0 must exit 1 (no bypass);
 *   - a real deferred stream (marker as the only stdout line, no plan) must exit 0 with
 *     the loud deferral notice;
 *   - a composed TAP with a fake DEFERRED line and a GREEN real summary exits 0 through the
 *     normal summary path (not the deferred path).
 * Run: node --test tests/unit/cli/test-summary-deferred-anchor.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PICKDONE = path.resolve(HERE, '..', '..', '..')
const CHECK_SUMMARY = path.join(PICKDONE, 'cli', 'check-test-summary.cjs')
const { parseDeferred } = await import('file://' + CHECK_SUMMARY.split(path.sep).join('/'))

const withTap = (body, fn) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'deferred-anchor-')), 'stream.tap')
  fs.writeFileSync(f, body)
  try { return fn(f) } finally { try { fs.rmSync(path.dirname(f), { recursive: true, force: true }) } catch { /* tmp */ } }
}

const COMPOSED_GREEN = [
  'TAP version 13',
  '# pass 1',
  'ok 1 - some test',
  '1..1',
  '# pass 1',
  '# fail 0',
  '# skip 0',
  '# cancelled 0',
].join('\n')

test('a fake DEFERRED line mid-stream cannot bypass a failing real summary', () => {
  // Realistic injection: a test's console.log prints a marker-shaped line during execution —
  // it lands BEFORE the final composed plan/summary (that summary is always the stream tail).
  const body = COMPOSED_GREEN.replace('# fail 0', '# fail 1')
    + '\nnot ok 1 - real failure\n# DEFERRED 99 files (max 1)\n'
  withTap(body, f => {
    const p = spawnSync(process.execPath, [CHECK_SUMMARY, f], { cwd: PICKDONE, encoding: 'utf8' })
    assert.equal(p.status, 1, 'an injected DEFERRED line must never mask a failing summary')
    assert.match((p.stderr || '') + (p.stdout || ''), /# fail = 1/)
  })
})

test('a fake DEFERRED line BEFORE the last plan is ignored even with a green summary', () => {
  const body = [
    '# DEFERRED 99 files (max 1)',
    ...COMPOSED_GREEN.split('\n'),
  ].join('\n')
  withTap(body, f => {
    const p = spawnSync(process.execPath, [CHECK_SUMMARY, f], { cwd: PICKDONE, encoding: 'utf8' })
    assert.equal(p.status, 0, 'green summary must pass')
    assert.doesNotMatch(p.stdout, /未跑单测/, 'must be judged by the summary, not the injected marker')
    assert.match(p.stdout, /# pass 1/)
  })
})

test('a real deferred stream (marker at stream end, no plan) is recognized', () => {
  withTap('# DEFERRED 99 files (max 1)\n', f => {
    const p = spawnSync(process.execPath, [CHECK_SUMMARY, f], { cwd: PICKDONE, encoding: 'utf8' })
    assert.equal(p.status, 0, 'deferred run exits 0')
    assert.match(p.stdout, /未跑单测/, 'deferral must be announced loudly')
    assert.match(p.stdout, /99 files|99 个文件|受影响池 99/)
  })
})

test('parseDeferred: plan-less streams only, marker must sit in the terminal region', () => {
  const lines = Array.from({ length: 50 }, (_, i) => `ok ${i + 1}`)
  const mid = '# DEFERRED 7 files (max 5)'
  // plan-less stream: marker in the tail window is recognized
  const d = parseDeferred([...lines.slice(0, 46), mid, '', '', '', ''].join('\n'))
  assert.deepEqual(d, { files: 7, max: 5 }, 'marker in the tail window (no plan) is recognized')
  assert.equal(parseDeferred([mid, ...lines].join('\n')), null,
    'marker buried outside the tail window of a plan-less stream is ignored')
  // ANY plan line in the stream voids the deferral entirely (run-all never emits both)
  const withPlan = shape => ['TAP version 13', ...shape, 'ok 1', '1..1', '# fail 0'].join('\n')
  assert.equal(parseDeferred(withPlan([mid])), null, 'plan + marker (before plan) is never a deferral')
  assert.equal(parseDeferred(withPlan([]) + '\n' + mid), null, 'plan + marker (after plan) is never a deferral')
})
