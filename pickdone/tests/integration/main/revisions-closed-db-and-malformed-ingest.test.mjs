import { test } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const createRevisions = require('../../../src/main/db/revisions.cjs')
const db = require('../../../src/main/db')

test('revisions backfillUnrecorded: null or closed DB handle returns disabled without throwing', () => {
  const revNull = createRevisions({ getDb: () => null })
  assert.deepEqual(revNull.backfillUnrecorded('todo'), { backfilled: 0, disabled: true })

  const revClosed = createRevisions({
    getDb: () => ({
      open: false,
      prepare () { throw new Error('must not prepare on closed db') }
    })
  })
  assert.deepEqual(revClosed.backfillUnrecorded('todo'), { backfilled: 0, disabled: true })
})

test('revisions ingestRemote: malformed logical/payloadHash degrade instead of throwing NOT NULL', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-rev-malformed-'))
  try {
    process.env.TODO_DB_DIR = dir
    db.init(dir)
    const revisions = db.__revisionsForTests

    const res = revisions.ingestRemote([
      {
        envelope: {
          revisionId: 'rev-nan-logical',
          entity: 'todo',
          entityId: 't-malformed-1',
          authorDeviceId: 'peer-1',
          hlc: { physical: 1700000000000, logical: Number.NaN, nodeId: 'peer-1' },
          parents: [],
          payloadHash: undefined,
          payload: { taskId: 't-malformed-1', title: 'ok' }
        },
        isCurrent: true
      },
      {
        envelope: {
          revisionId: 'rev-missing-logical-and-hash',
          entity: 'todo',
          entityId: 't-malformed-2',
          authorDeviceId: 'peer-1',
          hlc: { physical: 1700000000001 },
          parents: [],
          payloadHash: null,
          payload: { taskId: 't-malformed-2', title: 'ok2' }
        },
        isCurrent: false
      }
    ])

    assert.equal(res.ingested, 2)
    assert.deepEqual(res.knownIds, [])

    const list1 = db.call('revisionsList', { entityId: 't-malformed-1' })
    assert.equal(list1.length, 1)
    assert.equal(list1[0].hlc.physical, 1700000000000)
    assert.equal(list1[0].hlc.logical, 0)
    assert.equal(list1[0].payloadHash, '')

    const list2 = db.call('revisionsList', { entityId: 't-malformed-2' })
    assert.equal(list2.length, 1)
    assert.equal(list2[0].hlc.physical, 1700000000001)
    assert.equal(list2[0].hlc.logical, 0)
    assert.equal(list2[0].payloadHash, '')
  } finally {
    try { db.close() } catch {}
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
