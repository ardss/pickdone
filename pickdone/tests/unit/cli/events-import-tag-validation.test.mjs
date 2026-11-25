/** W84-F2 fix 3: events-import tags used to be concatenated into the task desc without any
 *  legality check — a tag containing a TAG terminator ('a b', 'x,y') can never be extracted again
 *  by TAG_RE and becomes a ghost tag (sidebar counts it, no task reachable). Illegal names now
 *  reject the event row into `failed` (same tolerance contract as other BAD_EVENT rejections);
 *  legal tags import normally with `#`-prefixed normalization.
 *  Run: node --test tests/unit/cli/events-import-tag-validation.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-import-tags-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')

db.init(process.env.TODO_DB_DIR)

test('import: an event whose tag contains a separator is rejected row-level into failed', async () => {
  const res = await lib.importEvents([
    { date: '2026-11-20', start: '09:00', end: '10:00', title: 'W84ghost', tags: ['a b'] }
  ])
  assert.equal(res.created, 0)
  assert.equal(res.failed.length, 1)
  assert.match(res.failed[0].error, /invalid tag/)
  // nothing partial was written — no task with that title exists
  assert.equal(lib.listTodos({ keyword: 'w84ghost' }).length, 0)
})

test('import: legal tags (with optional leading #) import into the task desc', async () => {
  const res = await lib.importEvents([
    { date: '2026-11-20', start: '11:00', end: '12:00', title: 'W84tagok', tags: ['work', '#urgent'] }
  ])
  assert.equal(res.created, 1)
  assert.equal(res.failed.length, 0)
  const t = lib.listTodos({ keyword: 'w84tagok' })[0]
  assert.ok(t.taskDescribe.includes('#work') && t.taskDescribe.includes('#urgent'))
})
