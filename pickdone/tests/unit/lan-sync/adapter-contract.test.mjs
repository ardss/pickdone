/**
 * Adapter-contract guard: the lan-sync-bootstrap localStore adapter implements every key the
 * engine requires — getRowsSince/applyRow/getCursor/setCursor/allRows/replaceAll (the list in the
 * shared/sync-core/engine.mjs header). A missing key makes engine.ingestSegment throw on every
 * pull, so both devices silently exchange zero rows while rounds still report success.
 * A second test fails when the engine header contract list and this guard drift apart.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.join(import.meta.dirname, '../../..')

test('lan-sync-bootstrap localStore adapter implements the full engine contract', () => {
  const REQUIRED = ['getRowsSince', 'applyRow', 'getCursor', 'setCursor', 'allRows', 'replaceAll']
  // adapter moved to its own module (structure-size ratchet split) — the contract guard follows the code
  const src = fs.readFileSync(path.join(ROOT, 'src/main/sync/egress.js'), 'utf8')
  const start = src.indexOf('function createLocalStoreAdapter')
  assert.ok(start >= 0, 'createLocalStoreAdapter not found')
  const next = src.indexOf('\nfunction ', start + 10)
  const body = src.slice(start, next > 0 ? next : undefined)
  for (const key of REQUIRED) {
    assert.ok(body.includes(key), 'adapter is missing contract method: ' + key)
  }
})

test('engine header contract list matches the guard (drift alarm)', () => {
  const engineSrc = fs.readFileSync(path.join(ROOT, 'shared/sync-core/engine.mjs'), 'utf8')
  assert.match(engineSrc, /getRowsSince\(seq\) -> rows/, 'contract header changed — update the adapter guard')
  assert.match(engineSrc, /applyRow\(row\)\s+-> boolean/, 'contract header changed — update the adapter guard')
})
