/**
 * Pins settingsRowsMaxUpdated, the settings watermark used by the external-write watcher's
 * 500ms poll (forwardTomatoCmd, src/main/index.js): one MAX aggregate with the same value as a full
 * settings_rows scan, and zero per-row JSON.parse.
 * - settingsRowsMaxUpdated === max over settingsRowsAll on an empty and on a populated table.
 * - Tombstones count (deleted rows, same as the row loop).
 * - The aggregate path performs zero per-row JSON.parse (counted inside db.call).
 * Isolation: fresh temp DB via TODO_DB_DIR / TODO_USER_DATA_DIR; the real %APPDATA% is never touched.
 * this file runs in the Vitest unit suite (npm test); run directly:
 * node --test test/db-settings-max-updated.test.js
 */
import { test } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const assert = require('node:assert/strict')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')

process.env.TODO_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-maxupd-'))
process.env.TODO_USER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-maxupd-ud-'))

const db = require('../../../src/main/db.js')
db.init(fs.mkdtempSync(path.join(os.tmpdir(), 'settings-maxupd-db-')))

// Behavior-preservation probe: counts JSON.parse calls made inside a db.call (the aggregate
// path must do none — the old rowsAll path parsed every row).
function withParseCounter (fn) {
  const orig = JSON.parse
  let count = 0
  JSON.parse = (...a) => { count++; return orig(...a) }
  try { return { result: fn(), count } } finally { JSON.parse = orig }
}

const rowsMax = () => db.call('settingsRowsAll').reduce((m, r) => Math.max(m, Number(r.updatedAt) || 0), 0)

test('settingsRowsMaxUpdated === max over settingsRowsAll (empty table)', () => {
  assert.equal(db.call('settingsRowsMaxUpdated'), 0)
  assert.equal(db.call('settingsRowsMaxUpdated'), rowsMax())
})

test('settingsRowsMaxUpdated === max over settingsRowsAll (populated table)', () => {
  db.call('settingsRowPut', { key: 'a.b', value: { x: { deep: [1, 2, 3] } } })
  db.call('settingsRowPut', { key: 'c.d', value: 'plain' })
  const max = db.call('settingsRowsMaxUpdated')
  assert.ok(max > 0, 'precondition: rows exist with real timestamps')
  assert.equal(max, rowsMax(), 'THE FIX: the aggregate equals the scanned max (same output)')
})

test('settingsRowsMaxUpdated includes tombstones (deleted rows count)', () => {
  db.call('settingsRowPut', { key: 'gone.field', value: 1 })
  const before = db.call('settingsRowsMaxUpdated')
  db.call('settingsRowDelete', { key: 'gone.field' })
  const after = db.call('settingsRowsMaxUpdated')
  assert.ok(after >= before, 'a tombstone is a state change the watermark must see')
  assert.equal(after, rowsMax())
})

test('the aggregate path performs zero per-row JSON.parse (fewer calls, identical output)', () => {
  const agg = withParseCounter(() => db.call('settingsRowsMaxUpdated'))
  assert.equal(agg.count, 0, 'THE FIX: MAX aggregate does not JSON.parse rows')
  const scan = withParseCounter(() => rowsMax())
  assert.ok(scan.count > 0, 'precondition: the old rowsAll path did parse per row')
  assert.equal(agg.result, scan.result)
})
