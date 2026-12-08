/**
 * Gate and test-infrastructure detector pins:
 *   1. tests/lib/css-top-level-rules.mjs countTopLevel: escaped quotes inside CSS strings do not
 *      close the quote scan early;
 *   2. check-hover-contrast: the main loop normalizes var(--brand) spellings (selftest green);
 *   3. check-command-bus --selftest passes with the underscore/digit op-id caliber;
 *   4. run-interactions-gated decodes appCwd via fileURLToPath and installs spawn error handlers;
 *   5. check-cache-stamp is fail-closed on broken git (the git probe precedes all other git calls);
 *   6. check-file-size --update-baseline persists atomically (clean JSON, zero tmp leftovers).
 * Run: node --test tests/unit/cli/gate-detectors-css-strings-varnorm-op-caliber-fail-closed-atomic-baseline.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { countTopLevel } from '../../lib/css-top-level-rules.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PICKDONE = path.resolve(HERE, '..', '..', '..')
const CLI = f => path.join(PICKDONE, 'cli', f)
const runGate = (file, args = [], env = {}) =>
  spawnSync(process.execPath, [CLI(file), ...args], { cwd: PICKDONE, encoding: 'utf8', timeout: 120000, env: { ...process.env, ...env } })

test('countTopLevel: escaped quotes inside strings no longer close the scan early', () => {
  // File-text shape: content:"say \"hi\"" — the escaped \" must NOT terminate the string scan.
  const dbl = '.a::after { content: "say \\"hi\\"" }\n.b { color: red }\n'
  assert.equal(countTopLevel(dbl), 2)
  // Single-quote variant: content:'it\'s'
  const sgl = ".a::before { content: 'it\\'s' }\n.b {}\n"
  assert.equal(countTopLevel(sgl), 2)
  // Regression guard: comment containing a quote must still be skipped entirely
  assert.equal(countTopLevel('/* "nope */ .c { color: red }\n'), 1)
  // Nested braces and unbalanced-at-EOF strings must not crash / miscount
  assert.equal(countTopLevel('@media x { .d { color: red } }\n'), 1)
  // Unterminated string swallows the rest of the file (no further top-level `{` after it)
  assert.equal(countTopLevel('.e { content: "unterminated'), 1)
})

test('hover-contrast gate: main loop normalizes var(--brand) spellings (selftest green)', () => {
  const r = runGate('check-hover-contrast.cjs', [], { HOVER_CONTRAST_SELFTEST: '1' })
  assert.equal(r.status, 0, 'selftest run failed: ' + r.stderr)
  assert.match(r.stdout, /负向验证通过/)
  // The mixed-spelling sample (var(--brand) vs var(--brand, #0f9d8f)) rides the shared predicate
  assert.match(r.stdout, /坏规则被正确检出/)
})

test('command-bus gate selftest (incl. underscore/digit op caliber anchor) passes', () => {
  const r = runGate('check-command-bus.cjs', ['--selftest'])
  assert.equal(r.status, 0, 'selftest failed: ' + r.stderr)
  assert.match(r.stdout, /self-test passed/)
})

test('run-interactions-gated: appCwd via fileURLToPath (decoded) + spawn error handlers', () => {
  const src = fs.readFileSync(path.join(PICKDONE, 'tests', 'run-interactions-gated.mjs'), 'utf8')
  assert.match(src, /fileURLToPath\(import\.meta\.url\)/)
  assert.doesNotMatch(src, /\.pathname\.replace\(/) // the percent-encoded form must be gone
  assert.match(src, /child\.on\('error'[\s\S]{0,40}res\(1\)/) // run() spawn settles on error
  // Decoding sanity: a path with a space + non-ASCII must round-trip through fileURLToPath
  // (percent-encoding fully consumed). Exact backslash form is a win32 drive-letter translation.
  const p = 'K:\\dir with space\\子目录\\tests'
  const url = 'file:///' + encodeURI(p.replace(/\\/g, '/'))
  const decoded = fileURLToPath(url)
  assert.ok(!/%/.test(decoded) && decoded.includes('dir with space') && decoded.includes('子目录'),
    'percent-encoding must be consumed: ' + decoded)
  if (process.platform === 'win32') assert.equal(decoded, p)
})

test('cache-stamp gate is fail-closed on broken git (probe now precedes all other git calls)', () => {
  const bogusGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w26-nogit-'))
  const r = runGate('check-cache-stamp.js', [], { GIT_DIR: bogusGitDir, GIT_WORK_TREE: bogusGitDir })
  fs.rmSync(bogusGitDir, { recursive: true, force: true })
  assert.equal(r.status, 1, 'gate must red, not fake-green: ' + r.stdout)
  assert.match(r.stderr, /拒绝假绿/)
  assert.doesNotMatch(r.stderr, /execFileSync|ENOENT|throw/i) // fail-closed message, not a raw crash
})

test('file-size --update-baseline persists atomically (clean JSON, zero tmp leftovers)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'w26-fsize-'))
  const baseline = path.join(root, 'structure-baseline.json')
  fs.writeFileSync(path.join(root, 'tiny.js'), 'const a = 1\n')
  const r = spawnSync(process.execPath, [CLI('check-file-size.cjs'), '--update-baseline'], {
    cwd: PICKDONE, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, GATE_ROOT: root, GATE_BASELINE: baseline }
  })
  assert.equal(r.status, 0, 'update-baseline failed: ' + r.stderr)
  const doc = JSON.parse(fs.readFileSync(baseline, 'utf8')) // must be a clean, parseable doc
  assert.ok('commitments' in doc)
  const leftovers = fs.readdirSync(root).filter(f => f.includes('.tmp-'))
  assert.deepEqual(leftovers, [], 'tmp write file must be renamed away, not left behind')
  fs.rmSync(root, { recursive: true, force: true })
})
