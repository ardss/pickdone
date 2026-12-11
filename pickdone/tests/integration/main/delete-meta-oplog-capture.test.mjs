/* deleteMeta is change-captured: it is a write op with an oplog case, so meta deletions
   propagate to other devices (one meta delta row per delete, string and array arg forms).
   Harness: real db on a fresh temp dir.
   Run: node --test tests/integration/main/delete-meta-oplog-capture.test.mjs */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')

db.init(fs.mkdtempSync(path.join(os.tmpdir(), 'h2-deletemeta-')))

test('deleteMeta is a write op and logs one meta delta row (string and array arg forms)', () => {
  assert.equal(db.isWriteOp('deleteMeta'), true, 'deleteMeta must be in WRITE_OPS')
  const before = db.call('syncOplogSince', { sinceSeq: 0 })
  const lastSeq = before.length ? before[before.length - 1].seq : 0

  db.call('setMeta', ['h2_dm_key', 'v1'])
  db.call('deleteMeta', 'h2_dm_key')
  assert.equal(db.call('getMeta', 'h2_dm_key'), null)

  const rows = db.call('syncOplogSince', { sinceSeq: lastSeq })
  assert.deepEqual(rows.map(r => r.entity), ['meta', 'meta'])
  assert.equal(rows[1].entityId, 'h2_dm_key')

  // array arg form (renderer's dbCall('deleteMeta', [k]) passes one array)
  db.call('setMeta', ['h2_dm_key2', 'v'])
  db.call('deleteMeta', ['h2_dm_key2'])
  const tail = db.call('syncOplogSince', { sinceSeq: rows[1].seq })
  assert.equal(tail[1].entityId, 'h2_dm_key2', 'array arg form must log the key, not the array')
})
