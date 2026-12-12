/* Blob family ownership of the habits `savedAt` row:
 * shared/settings-families.mjs classifies `savedAt` (the habits persist stamp) as
 * habits-EXCLUSIVE, and db-sync-schema's HABITS_BLOB_OWNED set is DERIVED from
 * HABITS_EXCLUSIVE_FIELDS so the two classifications cannot drift. Otherwise the settings
 * mirror tombstones the row, the habits mirror resurrects it, and the pair churns oplog deltas
 * forever.
 * Asserted behavior (real db.init + the setMeta mirror bridge; the blob docs carry a _savedAt
 * watermark strictly FUTURE relative to the seeded rows, which puts the rows on the
 * "authored-over" side of the same causal gate the production mirror runs):
 *   1. the settings blob does NOT tombstone a habits-exclusive 'savedAt' row absent from its doc
 *   2. ownership still works: the settings blob DOES tombstone an absent settings-family row
 *   3. the habits mirror keeps its own 'savedAt' row alive across a whole-doc mirror write
 * Run: node --test tests/integration/main/settings-habits-family-mirror.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')

const freshDb = () => db.init(fs.mkdtempSync(path.join(os.tmpdir(), 'w87-habmirror-')))
// setMeta bridge accepts the [key, value] pair form through db.call's single-param door.
const setBlob = (key, doc) => db.call('setMeta', [key, JSON.stringify(doc)])
const rowOf = key => db.call('settingsRowsAll', {}).find(r => r.key === key)

test('the settings blob mirror never tombstones a habits-exclusive savedAt row (no resurrect/tombstone churn)', () => {
  freshDb()
  db.call('settingsRowPut', { key: 'savedAt', value: 'habits-stamp' })
  // Whole-doc settings mirror WITHOUT savedAt, watermark strictly after the row's stamp.
  setBlob('db.settingsState', { _savedAt: Date.now() + 60000, themeMode: 'dark' })
  const r = rowOf('savedAt')
  assert.ok(r, 'the savedAt row exists')
  assert.equal(r.deleted, false, 'the settings blob does not own the habits-exclusive savedAt row — no tombstone, no churn loop')
})

test('ownership still works: the settings blob tombstones an absent settings-family row', () => {
  freshDb()
  db.call('settingsRowPut', { key: 'themeMode', value: 'light' })
  setBlob('db.settingsState', { _savedAt: Date.now() + 60000, fontSize: 'large' })
  const r = rowOf('themeMode')
  assert.ok(r && r.deleted === true, 'a settings-family row absent from the doc is tombstoned (Sync-10 deletion mirror intact)')
})

test('the habits blob mirror keeps its savedAt stamp row alive', () => {
  freshDb()
  const stamp = Date.now()
  setBlob('db.habitsState', { _savedAt: stamp, habits: [], moments: [], savedAt: stamp })
  const r = rowOf('savedAt')
  assert.ok(r, 'the habits mirror merged its savedAt stamp into a settings_row')
  assert.equal(r.deleted, false, 'the habits-owned savedAt row stays live through the habits mirror')
})
