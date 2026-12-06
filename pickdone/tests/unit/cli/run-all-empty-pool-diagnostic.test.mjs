/**
 * W91 F2 regression: run-all's empty-pool diagnostic must describe the REAL discovery scope —
 * the extension set (*.test.mjs / *.test.js / *.test.cjs, per TEST_EXTS) and both discovery
 * roots (tests/ plus the sibling pickdone/test/ dir, per SIBLING_DIR). The old message named
 * only `*.test.mjs under tests/`, sending agents hunting nonexistent files in the wrong place.
 *
 * Run: node --test tests/unit/cli/run-all-empty-pool-diagnostic.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..', '..', '..')
const RUN_ALL = path.join(ROOT, 'tests', 'run-all.mjs')

test('empty pool diagnostic names all three extensions and both discovery roots', () => {
  // GATE_META_APP_ROOT is run-all's documented meta-test injection point: anchor discovery at a
  // sandbox fixture whose tests//test/ dirs are empty → the pool is empty → the diagnostic fires.
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'w91-f2-run-all-empty-'))
  fs.mkdirSync(path.join(fixture, 'tests'), { recursive: true })
  fs.mkdirSync(path.join(fixture, 'test'), { recursive: true })
  const r = spawnSync(process.execPath, [RUN_ALL], {
    env: { ...process.env, GATE_META_APP_ROOT: fixture },
    encoding: 'utf8',
    timeout: 120000,
  })
  assert.notEqual(r.status, 0, 'an empty pool must exit non-zero')
  const out = (r.stderr || '') + (r.stdout || '')
  assert.match(out, /\.test\.mjs/)
  assert.match(out, /\.test\.js/)
  assert.match(out, /\.test\.cjs/)
  assert.match(out, /tests\//, 'diagnostic must name the tests/ root')
  assert.match(out, /test\//, 'diagnostic must name the sibling test/ root')
})
