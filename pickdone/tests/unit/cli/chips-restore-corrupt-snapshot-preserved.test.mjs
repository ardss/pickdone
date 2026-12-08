/**
 * chipsRestoreSnapshot (cli/lib-chips.cjs): a corrupt snapshot blob (invalid JSON, or valid JSON
 * that is not an array) is PRESERVED and reported loudly with a warning naming the task - never
 * deleted, because it is the only copy of the chips. A healthy snapshot restores the rows and
 * clears the one-shot meta; an explicitly empty array consumes the meta.
 * Isolated temp DB via TODO_DB_DIR; never touches real data.
 * Run: node --test tests/unit/cli/chips-restore-corrupt-snapshot-preserved.test.mjs
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-chips-snap-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')

db.init(process.env.TODO_DB_DIR)

const keyOf = id => 'planChipsSnapshot:' + id
const metaOf = id => db.call('getMeta', keyOf(id))
const planRowsOf = id => db.call('planAll', []).filter(r => r.taskId === id)

test('restore skips a non-JSON blob: snapshot kept, warning emitted, nothing restored', () => {
  const blob = '{not json at all'
  db.call('setMeta', [keyOf('snap-bad-json'), blob])
  const captured = []
  const origErr = console.error
  console.error = (...a) => captured.push(a.join(' '))
  let out
  try { out = lib.chipsRestoreSnapshot('snap-bad-json') } finally { console.error = origErr }
  assert.equal(out, 0, 'no rows restored')
  assert.equal(metaOf('snap-bad-json'), blob, 'corrupt snapshot must NOT be deleted')
  assert.ok(captured.some(line => /snapshot/i.test(line) && /snap-bad-json/.test(line)), 'warning must name the task')
  assert.equal(planRowsOf('snap-bad-json').length, 0)
})

test('restore skips a valid-JSON non-array blob: snapshot kept, warning emitted', () => {
  const blob = JSON.stringify({ oops: 'object not array' })
  db.call('setMeta', [keyOf('snap-not-array'), blob])
  const captured = []
  const origErr = console.error
  console.error = (...a) => captured.push(a.join(' '))
  let out
  try { out = lib.chipsRestoreSnapshot('snap-not-array') } finally { console.error = origErr }
  assert.equal(out, 0, 'no rows restored')
  assert.equal(metaOf('snap-not-array'), blob, 'non-array snapshot must NOT be deleted')
  assert.ok(captured.some(line => /snapshot/i.test(line) && /snap-not-array/.test(line)), 'warning must name the task')
})

test('a healthy snapshot restores the chips and clears the one-shot meta', () => {
  const rows = [
    { taskId: 'snap-good', day: '2026-01-02', mm: '09:00', updatedAt: 1 },
    { taskId: 'snap-good', day: '2026-01-02', mm: '11:30', updatedAt: 1 }
  ]
  db.call('setMeta', [keyOf('snap-good'), JSON.stringify(rows)])
  const out = lib.chipsRestoreSnapshot('snap-good')
  assert.equal(out, 2)
  const restored = planRowsOf('snap-good').map(r => r.mm).sort()
  assert.deepEqual(restored, ['09:00', '11:30'])
  assert.ok(restored.every(() => planRowsOf('snap-good').every(r => r.updatedAt > 1)), 'rows are re-stamped fresh')
  assert.equal(metaOf('snap-good'), null, 'one-shot meta consumed after a successful restore')
})

test('an explicitly empty array snapshot consumes the meta and restores nothing', () => {
  db.call('setMeta', [keyOf('snap-empty'), '[]'])
  const out = lib.chipsRestoreSnapshot('snap-empty')
  assert.equal(out, 0)
  assert.equal(metaOf('snap-empty'), null, 'empty-array snapshot is a confirmed-empty case: meta may go')
})
