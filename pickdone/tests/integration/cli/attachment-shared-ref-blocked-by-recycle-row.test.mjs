/* removeAttachment shared-reference guard must scan recycle-bin rows too (cli/lib-attachments.cjs):
   a tombstoned task row still referencing the same local:// file key used to be invisible to the
   guard (live-only scan), so `attachment rm` unlinked the physical file — restoring the recycled
   task then showed a broken attachment. Same caliber as lib-tags.cjs rewriteTag, which already
   iterates live ∪ recycled rows. Isolated temp DB via TODO_DB_DIR.
   Run: node --test tests/integration/cli/attachment-shared-ref-blocked-by-recycle-row.test.mjs */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-attach-recycle-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
const core = require_('../../../src/main/core/todo-core.js')

db.init(process.env.TODO_DB_DIR)

let _seq = 0
function seed (over = {}) {
  const now = Date.now() + (_seq++)
  const t = {
    complete: false, createTime: now, delete: false,
    reminderTime: 0, reminderOffsets: [], reminderExtra: [], estimate: 0, difficulty: 0,
    repeatId: null, subtasks: null, image: null, files: null,
    categoryId: 0, updateTime: now, syncTime: 0,
    taskContent: '任务', taskDescribe: '',
    taskSort: 0, todoTime: 0, userId: 1, status: 'add', version: 0, ...over
  }
  if (!t.taskId) t.taskId = core.genTaskId(1, now)
  db.call('upsert', t)
  return db.call('getById', t.taskId)
}

test('removeAttachment: a recycle-bin row referencing the same key blocks the unlink (ATTACH_SHARED_REF)', () => {
  const shared = { url: 'local://shared.png', name: 'shared.png', size: 5 }
  const live = seed({ taskContent: 'keeper', image: JSON.stringify([shared]) })
  const ghost = seed({ taskContent: 'deleted twin', image: JSON.stringify([shared]) })
  // tombstone the twin row (recycle bin), same file key still referenced
  db.call('upsert', { ...ghost, delete: 1, updateTime: Date.now() })

  assert.throws(
    () => lib.removeAttachment(live.taskId, 'img', 1),
    e => e.code === 'ATTACH_SHARED_REF'
  )
  const after = db.call('getById', live.taskId)
  assert.equal(after.image, JSON.stringify([shared]), 'live row must stay untouched on refusal')
})

test('removeAttachment: with the recycle twin purged, the same removal succeeds', () => {
  const shared = { url: 'local://only-live.png', name: 'only-live.png', size: 6 }
  const live = seed({ taskContent: 'solo', image: JSON.stringify([shared]) })
  const out = lib.removeAttachment(live.taskId, 'img', 1)
  assert.equal(out.removed, 'only-live.png')
  assert.equal(db.call('getById', live.taskId).image, '[]')
})
