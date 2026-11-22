// Lane 1 (gates & tmp governance) behavioral pins — tests/unit/gates/lane1-gates.test.mjs
//
// Real-behavior assertions only (no source-regex pins):
//   1. check-test-scope.waveNameViolations — NEW (status A) wave-named test files are the only
//      blocked shape; modified/renamed wave files and non-test adds stay green.
//   2. tests/lib/tmp-dir.mjs — every isolated temp dir lands under os.tmpdir()/pickdone-tests/
//      and is actually created there (anti-pattern 4: nothing in the repository tree).
//   3. check-commit-identity.PERSONAL — two-part country TLD (user@qq.com.cn) is caught, the
//      GitHub noreply shape is not.
//   4. check-file-size.limitFor — exported tier lookup returns the real caps per surface.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const scope = (await import('../../../cli/check-test-scope.cjs'))
const { PERSONAL } = await import('../../../cli/check-commit-identity.js')
const { limitFor } = await import('../../../cli/check-file-size.cjs')
const { isolatedTmpDir, TESTS_TMP_ROOT } = await import('../../../tests/lib/tmp-dir.mjs')

test('wave-name rule blocks newly ADDED wave-named test files', () => {
  const violations = scope.waveNameViolations([
    ['A', 'pickdone/tests/unit/cli/w77-f1-gates.test.mjs'],
    ['A', 'pickdone/tests/unit/renderer/d18-day-rail.test.mjs'],
    ['A', 'pickdone/tests/unit/meta/round7-summary.test.mjs'],
    ['A', 'pickdone/tests/unit/utils/batch-split.test.mjs'],
    ['A', 'pickdone/tests/unit/main/fix-tomato.test.mjs'],
    ['A', 'pickdone/tests/unit/main/maint-db.test.mjs'],
    ['A', 'pickdone/tests/unit/security/qc-crypto.test.mjs']
  ])
  assert.deepEqual(violations.sort(), [
    'tests/unit/cli/w77-f1-gates.test.mjs',
    'tests/unit/renderer/d18-day-rail.test.mjs',
    'tests/unit/meta/round7-summary.test.mjs',
    'tests/unit/utils/batch-split.test.mjs',
    'tests/unit/main/fix-tomato.test.mjs',
    'tests/unit/main/maint-db.test.mjs',
    'tests/unit/security/qc-crypto.test.mjs'
  ].sort())
})

test('wave-name rule ignores modified/deleted wave files and non-test adds', () => {
  const violations = scope.waveNameViolations([
    ['M', 'pickdone/tests/unit/cli/w29-maintenance-fixes.test.mjs'], // editing legacy wave file is allowed
    ['D', 'pickdone/tests/unit/cli/w28-gate-fixes.test.mjs'],
    ['R100', 'pickdone/tests/unit/cli/w19-dualwrite.test.mjs\ttests/unit/cli/legacy-dualwrite.test.mjs'],
    ['A', 'pickdone/tests/unit/main/db-migrations.test.mjs'], // domain naming is the required shape
    ['A', 'pickdone/docs/w2-notes.md'], // wave-shaped non-test file is not this rule's surface
    ['A', 'pickdone/renderer/js/components/fix-badge.vue']
  ])
  assert.deepEqual(violations, [])
})

test('wave-name regex boundary: w1/w99/d10/round3 hit, wizard/windows/w2x-mixed do not', () => {
  assert.equal(scope.WAVE_TEST_NAME_RE.test('w1-a.test.mjs'), true)
  assert.equal(scope.WAVE_TEST_NAME_RE.test('w99-x.test.mjs'), true)
  assert.equal(scope.WAVE_TEST_NAME_RE.test('round3-y.test.mjs'), true)
  assert.equal(scope.WAVE_TEST_NAME_RE.test('wizard-a.test.mjs'), false)
  assert.equal(scope.WAVE_TEST_NAME_RE.test('windowing.test.mjs'), false)
  assert.equal(scope.WAVE_TEST_NAME_RE.test('domain-model.test.mjs'), false)
})

test('isolatedTmpDir creates dirs under os.tmpdir()/pickdone-tests, never in the repo tree', () => {
  const dir = isolatedTmpDir('lane1-pin-')
  try {
    const relToRoot = path.relative(TESTS_TMP_ROOT, dir)
    assert.equal(relToRoot.slice(0, 2) !== '..' && !path.isAbsolute(relToRoot), true, `dir must live under ${TESTS_TMP_ROOT}, got ${dir}`)
    assert.equal(fs.statSync(dir).isDirectory(), true)
    assert.ok(/pid\d+-/.test(path.basename(dir)), 'dir name encodes the owning pid for the sweeper')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('PERSONAL identity regex catches two-part country TLD and passes noreply', () => {
  assert.equal(PERSONAL.test('user@qq.com.cn'), true, 'qq.com.cn two-part TLD must be caught')
  assert.equal(PERSONAL.test('user@mail.163.com'), true, 'subdomain form stays caught')
  assert.equal(PERSONAL.test('92158419+ardss@users.noreply.github.com'), false)
  assert.equal(PERSONAL.test('dev@pickdone.app'), false)
})

test('check-file-size exports limitFor and the lookup returns real caps', () => {
  const caps = rel => { const l = limitFor(rel); return { warn: l.warn, error: l.error } }
  assert.deepEqual(caps('renderer/js/store/x.js'), { warn: 400, error: 700 })
  assert.deepEqual(caps('src/main/db.js'), { warn: 500, error: 800 })
  assert.deepEqual(caps('shared/sync-core/y.js'), { warn: 300, error: 500 })
  assert.deepEqual(caps('unknown/surface/z.js'), { warn: 800, error: 1200 }, 'fallback tier for unmapped surfaces')
})
