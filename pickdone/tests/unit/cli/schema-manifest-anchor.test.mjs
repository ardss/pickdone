/**
 * W79-F3 regression pin: cli/check-schema-manifests.cjs must anchor the REAL migrations module
 * (src/main/db/migrations.js), not the src/main/db-migrations.js re-export shim. When the
 * migrations chain moved into the db/ domain directory, the gate kept text-scanning the 2-line
 * shim, matched zero `ALTER TABLE todos ADD COLUMN`, and the migrations⊆SCHEMA check passed
 * vacuously (fake green).
 *
 * Pins (behavior, not source-regex on the gate itself):
 *   1. the gate's anchor path resolves to a file that actually carries the migrations chain;
 *   2. the gate's extraction over that real file matches the on-disk grep reality;
 *   3. a column added to migrations but missing from SCHEMA is detected (fail-closed extraction).
 * Run: node --test tests/unit/cli/schema-manifest-anchor.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const gate = require(path.join(ROOT, 'cli', 'check-schema-manifests.cjs'))

test('schema-manifest gate anchors the real migrations module (not the re-export shim)', () => {
  const anchored = fs.readFileSync(gate.MIGRATIONS_JS, 'utf8')
  assert.ok(anchored.includes('ALTER TABLE todos ADD COLUMN'),
    'gate anchor must resolve to the real migrations chain — a re-export shim contains no DDL (vacuous green)')
  // and the anchor must NOT be the shim itself
  assert.ok(!/module\.exports\s*=\s*require\(/.test(anchored), 'gate anchor resolved to a re-export shim')
})

test('gate extraction of ADD COLUMN names matches on-disk grep reality of db/migrations.js', () => {
  const src = fs.readFileSync(gate.MIGRATIONS_JS, 'utf8')
  // ground truth: independent extraction via plain matchAll, same as a grep of the real file
  const truth = [...new Set([...src.matchAll(/ALTER TABLE todos ADD COLUMN (\w+)/g)].map(m => m[1]))]
  assert.ok(truth.length > 0, 'fixture sanity: the real migrations file carries ADD COLUMN statements')
  assert.deepEqual(gate.migrationAddCols(src), truth,
    'gate extraction over the real migrations file must reproduce the on-disk statement set')
  // cross-check with an actual grep process (independent of the gate's own regex wiring)
  const grepCount = Number(execFileSync('grep', ['-c', 'ALTER TABLE todos ADD COLUMN', gate.MIGRATIONS_JS], { encoding: 'utf8' }).trim())
  assert.equal(grepCount, truth.length, 'grep reality and extraction count must agree')
})

test('gate extraction dedupes and detects a migration column absent from SCHEMA (fail-closed shape)', () => {
  const fake = 'ALTER TABLE todos ADD COLUMN anchorProbeOne TEXT\nALTER TABLE todos ADD COLUMN anchorProbeOne TEXT\nALTER TABLE todos ADD COLUMN anchorProbeTwo TEXT'
  assert.deepEqual(gate.migrationAddCols(fake), ['anchorProbeOne', 'anchorProbeTwo'])
  // a probe column missing from the SCHEMA CREATE TABLE is exactly what the gate flags
  const { schemaTodosCols } = gate
  const dbSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'db-schema.js'), 'utf8')
  const schemaCols = schemaTodosCols(dbSrc)
  const leaked = gate.migrationAddCols(fake).filter(c => !schemaCols.includes(c))
  assert.deepEqual(leaked, ['anchorProbeOne', 'anchorProbeTwo'])
})
