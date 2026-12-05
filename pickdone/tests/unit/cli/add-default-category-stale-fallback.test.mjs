/* W85-F2: a settings.newTodoCategoryId pointing at a DELETED category used to make every `add`
 * throw CATEGORY_NOT_FOUND / AMBIGUOUS_MATCH — the whole add failed although the renderer tolerates
 * the same situation by falling back to "unset". The default path now degrades to categoryId 0 with
 * a stderr warning; an EXPLICIT --category argument still throws (the user asked for that category).
 * Run: node --test tests/unit/cli/add-default-category-stale-fallback.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-stalecat-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')

db.init(process.env.TODO_DB_DIR)

function captureStderr (fn) {
  const chunks = []
  const orig = process.stderr.write
  process.stderr.write = s => { chunks.push(String(s)); return true }
  try { return { result: fn(), output: chunks.join('') } } finally { process.stderr.write = orig }
}

test('add: a healthy default category still resolves onto the new task', () => {
  lib.addCategory('W85LiveCat')
  const cid = lib.resolveCategory('W85LiveCat')
  lib.settingsSet('newTodoCategoryId', cid)
  const t = lib.addTodo({ content: 'W85 healthy default' })
  assert.equal(t.categoryId, cid)
})

test('add: a stale default (deleted category) degrades to 0 with a stderr warning', () => {
  lib.addCategory('W85DoomedCat')
  const cid = lib.resolveCategory('W85DoomedCat')
  lib.settingsSet('newTodoCategoryId', cid)
  lib.deleteCategory(cid)
  const { result, output } = captureStderr(() => lib.addTodo({ content: 'W85 stale default' }))
  assert.ok(result, 'add succeeds despite the stale default')
  assert.equal(result.categoryId, 0, 'task lands in the unset category')
  assert.match(output, /no longer resolves/)
})

test('add: an explicit --category that does not resolve still throws', () => {
  assert.throws(
    () => lib.addTodo({ content: 'W85 explicit miss', category: 'W85NoSuchCategory' }),
    e => e.code === 'CATEGORY_NOT_FOUND'
  )
})
