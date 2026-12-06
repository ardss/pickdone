/**
 * Regression (W95 maintenance wave) — the coverage summary's failCount stays AUTHORITATIVE
 * after a flake-retry replacement. When the retry pass fails (no absorption), run-all sets
 * r = retry and the coverage summary used to count not-ok lines on the retry TAP alone —
 * which only saw the retried files. pass1's kept red blocks OUTSIDE the retried set
 * (unlocated failures in shared helpers / severed interleaved blocks) vanished from
 * failCount, so a genuinely red run could write failCount:0 and the coverage ratchet would
 * treat the summary as reusable-from-green.
 *   ① unit: countRedsAcrossCorpora (tests/lib/tap-blocks.mjs) counts pass1's kept unlocated
 *     red + the retried file's retry red — the discriminator the raw stdout regex missed.
 *   ② e2e: a real sandbox run with a retried-and-still-red file writes a coverage summary
 *     whose failCount is > 0 (the ratchet's reuse guard), never a fake 0.
 * Run: node --test tests/unit/cli/run-all-flake-retry-red-failcount.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { splitTapBlocks, countRedsAcrossCorpora } from '../../lib/tap-blocks.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PICKDONE = path.resolve(HERE, '..', '..', '..')
const RUN_ALL = path.join(PICKDONE, 'tests', 'run-all.mjs')

const FAILING = 'import test from "node:test"\nimport assert from "node:assert/strict"\ntest("deterministic red", () => { assert.equal(1, 2) })\n'

// —— ① the cross-corpus red counter (REAL-shaped TAP, splitTapBlocks-parsed) ——

const pass1Tap = [
  'TAP version 13',
  '# Subtest: helper-suite.test.mjs',
  'not ok 1 - helper-suite.test.mjs', // kept red: NO location line (unattributable helper failure)
  '  ---',
  '  duration_ms: 5',
  "  failureType: 'testCodeFailure'",
  '  ...',
  '# Subtest: retried-a.test.mjs',
  'not ok 2 - retried-a.test.mjs',
  "  location: 'C:\\\\repo\\\\tests\\\\unit\\\\retried-a.test.mjs:1:1'",
  '  ---',
  '  duration_ms: 6',
  '  ...',
  '1..2',
  '# fail 2',
].join('\n')

const retryTap = [
  'TAP version 13',
  '# Subtest: retried-a.test.mjs',
  'not ok 1 - retried-a.test.mjs',
  "  location: 'C:\\\\repo\\\\tests\\\\unit\\\\retried-a.test.mjs:1:1'",
  '  ---',
  '  duration_ms: 7',
  '  ...',
  '1..1',
  '# fail 1',
].join('\n')

test('cross-corpus red count keeps pass1 reds outside the retried set AND the retry reds', () => {
  const p1 = splitTapBlocks(pass1Tap)
  const rt = splitTapBlocks(retryTap)
  const retriedSet = new Set(['C:\\repo\\tests\\unit\\retried-a.test.mjs'])
  const locate = block => {
    const m = /(?:^|\n)\s*location: '?([^'\r\n]+)'?/.exec(block.join('\n'))
    return m ? m[1].replace(/\\\\/g, '\\').replace(/:\d+:\d+$/, '') : null
  }
  const reds = countRedsAcrossCorpora(p1.blocks, rt.blocks, retriedSet, locate)
  assert.equal(reds, 2, `kept unlocated pass1 red (1) + retry red (1) must both count, got ${reds}`)
  // the pre-fix computation — raw count on the retry stream alone — saw only 1: pin the gap.
  const retryOnly = (retryTap.match(/^not ok /gm) || []).length
  assert.equal(retryOnly, 1, 'the retry stream alone under-counts (this gap is the defect)')
})

test('located pass1 blocks of RETRIED files do not double-count (retry verdict wins)', () => {
  const p1 = splitTapBlocks(pass1Tap)
  const rt = splitTapBlocks(retryTap)
  const retriedSet = new Set(['C:\\repo\\tests\\unit\\retried-a.test.mjs'])
  const locate = block => {
    const m = /(?:^|\n)\s*location: '?([^'\r\n]+)'?/.exec(block.join('\n'))
    return m ? m[1].replace(/\\\\/g, '\\').replace(/:\d+:\d+$/, '') : null
  }
  // pass1 holds retried-a's red block too; it must NOT add on top of the retry red.
  // (helper-suite's kept unlocated red excluded here => only the retry's red counts.)
  const withoutKeptHelper = p1.blocks.filter(b => !/helper-suite/.test(b.join('\n')))
  assert.equal(countRedsAcrossCorpora(withoutKeptHelper, rt.blocks, retriedSet, locate), 1,
    'the retried file contributes its retry red ONCE, not once per pass')
  assert.equal(countRedsAcrossCorpora(p1.blocks, rt.blocks, retriedSet, locate), 2)
  assert.equal(countRedsAcrossCorpora([], rt.blocks, retriedSet, locate), 1)
})

// —— ② end-to-end: the retry-red branch writes a coverage summary with failCount > 0 ——

test('a retried-and-still-red run persists a coverage summary whose failCount is NOT zero', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-all-red-failcount-'))
  const spec = path.join(dir, 'tests', 'unit', 'cli', 'deterministic-red.test.mjs')
  fs.mkdirSync(path.dirname(spec), { recursive: true })
  fs.writeFileSync(spec, FAILING)
  const env = { ...process.env, GATE_META_APP_ROOT: dir, TEST_CONCURRENCY: '1' }
  for (const k of Object.keys(env)) if (k === 'NODE_TEST_CONTEXT') delete env[k]
  const r = spawnSync(process.execPath, [RUN_ALL, '--experimental-test-coverage'], {
    cwd: dir, encoding: 'utf8', timeout: 240000, env,
  })
  assert.equal(r.status, 1, `a twice-failing file must stay red, stderr=${r.stderr}`)
  assert.match(r.stderr, /flake-retry pass on just those files/, 'the retry pass must have run')
  const summaryPath = path.join(dir, '.artifacts', 'coverage-summary.json')
  assert.ok(fs.existsSync(summaryPath), 'coverage summary must be written even on a red run')
  const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'))
  assert.ok(summary.failCount > 0, `a genuinely red run must never write failCount:0 (got ${JSON.stringify(summary)})`)
})
