/**
 * W94 F3 — appendOplogPointers seeds its legacy-pointer batch inside ONE transaction.
 * The seed loop used to run one autocommit INSERT per row (every sibling multi-row
 * oplog write already used db.transaction), so a mid-batch failure left a partially
 * seeded oplog. Now the whole batch is atomic: a failure anywhere seeds nothing.
 * Behavior asserted through the db.call surface on a fresh temp-dir DB (d13 pattern —
 * never the real %APPDATA% profile).
 * Run: node --test tests/unit/main/oplog-pointer-seed-atomic.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')

function freshDevice (label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w94f3-oplog-' + label + '-'))
  db.init(dir)
  return dir
}

const pointerCount = () => (db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }) || []).length

test('a clean pointer batch seeds all rows (behavior unchanged by the transaction wrap)', () => {
  freshDevice('clean')
  const { seeded } = db.call('appendOplogPointers', [
    { entity: 'meta', id: 'w94-m1' },
    { entity: 'meta', id: 'w94-m2', ts: 5 },
    { entity: 'todo', id: 'w94-t1' }
  ])
  assert.equal(seeded, 3, 'every new pointer reports seeded')
  const ptrs = db.call('syncOplogSince', { sinceSeq: 0, limit: 10000 }) || []
  assert.equal(ptrs.length, 3)
  assert.equal(ptrs.find(r => r.entityId === 'w94-m2').ts, 5, 'explicit per-row ts honored (D13 fix 6 intact)')
  assert.equal(ptrs.find(r => r.entityId === 'w94-m1').ts, 1, 'meta epoch-oldest fallback intact')
})

test('a failure mid-batch seeds NOTHING — the seed loop is one atomic unit', () => {
  freshDevice('atomic')
  // a row with an undefined entity id makes better-sqlite3 reject the bind mid-loop;
  // before the transaction wrap the earlier rows were already autocommitted.
  assert.throws(() => db.call('appendOplogPointers', [
    { entity: 'meta', id: 'w94-good' },
    { entity: undefined, id: 'w94-bad' }
  ]), undefined, 'the mid-batch bind failure surfaces instead of being swallowed')
  assert.equal(pointerCount(), 0, 'no partial seed: the whole batch rolled back')
})

test('re-seeding an existing pointer stays a no-op (idempotence intact inside the transaction)', () => {
  freshDevice('idempotent')
  db.call('appendOplogPointers', [{ entity: 'meta', id: 'w94-dup' }])
  const before = pointerCount()
  const { seeded } = db.call('appendOplogPointers', [{ entity: 'meta', id: 'w94-dup' }])
  assert.equal(seeded, 0, 'the NOT EXISTS guard mints no duplicate')
  assert.equal(pointerCount(), before)
})
