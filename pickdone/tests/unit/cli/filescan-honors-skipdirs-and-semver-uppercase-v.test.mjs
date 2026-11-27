/**
 * W89 F2 regression:
 *   1. [P3] lib-filescan accepted opts.skipDirs and never referenced it — the advertised knob is
 *      now honored (merged WITH the default pruning: extra dirs are added, defaults never re-admitted).
 *   2. [P3] lib-semver stripped only a lowercase v prefix — `V1.3.0` parsed as 0.0.0, so an update
 *      check against an uppercase-V tag wrongly reported up-to-date. Both cases now strip.
 *
 * Pure functions — no DB. No wXX naming, tiered under tests/unit/cli/.
 * Run: node --test tests/unit/cli/filescan-honors-skipdirs-and-semver-uppercase-v.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { listFiles } = require_('../../../cli/lib-filescan.cjs')
const compareVersions = require_('../../../cli/lib-semver.cjs')

function fixtureTree () {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'w89-f2-filescan-'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.mkdirSync(path.join(root, 'skipped'), { recursive: true })
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'a.js'), 'x')
  fs.writeFileSync(path.join(root, 'skipped', 'b.js'), 'x')
  fs.writeFileSync(path.join(root, 'node_modules', 'c.js'), 'x')
  return root
}

test('listFiles honors opts.skipDirs (extra dir pruned) without re-admitting defaults', () => {
  const root = fixtureTree()
  try {
    // baseline: skipped/ present, node_modules pruned by default
    const baseline = listFiles(root).map(f => path.relative(root, f)).sort()
    assert.deepEqual(baseline, ['skipped' + path.sep + 'b.js', 'src' + path.sep + 'a.js'].sort(), 'baseline: only defaults pruned')
    // with skipDirs: skipped/ also pruned
    const pruned = listFiles(root, { skipDirs: new Set(['skipped']) }).map(f => path.relative(root, f))
    assert.deepEqual(pruned, ['src' + path.sep + 'a.js'], 'skipDirs entry must be pruned')
    // defaults still enforced: a custom skipDirs list must not re-admit node_modules
    const partial = listFiles(root, { skipDirs: ['skipped'] })
    assert.ok(!partial.some(f => f.includes('node_modules')), 'custom skipDirs must merge with, not replace, the defaults')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('listFiles default path is unchanged (skipDirs default still applies)', () => {
  const root = fixtureTree()
  try {
    const files = listFiles(root)
    assert.ok(!files.some(f => f.includes('node_modules')), 'default pruning unchanged')
    assert.ok(files.some(f => f.endsWith('a.js')))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('semver parses an uppercase V prefix (V1.3.0 is NOT 0.0.0)', () => {
  assert.equal(compareVersions('V1.3.0', '1.2.0'), 1, 'V1.3.0 must be newer than 1.2.0 (was 0.0.0 before the fix)')
  assert.equal(compareVersions('V1.3.0', '1.3.0'), 0, 'V1.3.0 equals 1.3.0 (up-to-date check parity)')
  assert.equal(compareVersions('V1.3.0', '2.0.0'), -1)
  // lowercase behavior unchanged
  assert.equal(compareVersions('v1.3.0', '1.3.0'), 0)
  assert.equal(compareVersions('v0.4.0-beta.15', '0.4.0'), -1)
})
