/**
 * Regression (2026-11-24 W81-F4, P3): cli/check-test-summary.cjs's DEFERRED branch
 * (run-all --max-files budget exceeded) used to process.exit(0) BEFORE the success-path
 * unlink of its temporary TAP file — every deferred commit-gate run leaked a full TAP
 * into %TEMP% (check-test-summary-<pid>-<ts>.tap). The branch now unlinks before exit,
 * same hygiene contract as the green path (tmp TAP is kept ONLY on the failure path).
 * Observable behavior: a deferred gate run exits 0, announces the deferral, and leaves
 * NO new check-test-summary-*.tap behind in the OS temp dir.
 * Run: node --test tests/unit/cli/check-test-summary-deferred-cleans-tmp-tap.test.mjs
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

const tmpTapSnapshot = () =>
  new Set(fs.readdirSync(os.tmpdir()).filter(n => /^check-test-summary-\d+-\d+\.tap$/.test(n)))

test('DEFERRED gate run exits 0 and leaves no temporary TAP file in %TEMP%', () => {
  const before = tmpTapSnapshot()
  // --max-files=1 makes run-all defer the (always >1-file) pool loudly and exit 0; the gate
  // must recognize the DEFERRED marker, clean up its tmp TAP, and exit 0.
  const p = spawnSync(process.execPath, [CHECK_SUMMARY, '--max-files=1'], {
    cwd: PICKDONE, encoding: 'utf8', timeout: 300000,
  })
  assert.equal(p.status, 0, `deferred run must exit 0, stderr=${p.stderr}`)
  assert.match(p.stdout, /未跑单测/, 'the deferral must be announced loudly (never a silent skip)')
  const leaked = [...tmpTapSnapshot()].filter(n => !before.has(n))
  assert.deepEqual(leaked, [], `DEFERRED run must not leak its tmp TAP file(s): ${leaked.join(', ')}`)
})
