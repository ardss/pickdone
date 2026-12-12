/**
 * `list --view` pushes the view's conds (dateMode/category/done) into the query and raises the
 * fetch cap, so a library larger than the default row cap returns EVERY matching task (as the
 * App's FilterView does) instead of losing rows; a user --limit still narrows the result after
 * filtering.
 * Isolated temp DB via TODO_DB_DIR; never touches real data.
 * Run: node --test tests/live/cli/list-view-fetch-pushes-conds-into-query.test.mjs
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'module'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-view-cap-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
const dayjs = require_('dayjs')

db.init(process.env.TODO_DB_DIR)

// fileURLToPath, not new URL(...).pathname — see cli-app-parity-category-project-docs-reminder-backfill-settings-guards.test.mjs (UNC worktree → K:\K\...).
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const today0 = +dayjs().startOf('day')

let seq = 0
function seedTask (over = {}) {
  const now = Date.now() + (seq++)
  const t = {
    complete: false, createTime: now, delete: false,
    reminderTime: 0, reminderOffsets: [], estimate: 0, difficulty: 0,
    repeatId: null, subtasks: null, image: null, files: null,
    categoryId: 0, updateTime: now, syncTime: 0,
    taskContent: 'cap task', taskDescribe: '',
    taskSort: 0, userId: 1, status: 'add', version: 0,
    todoTime: today0, dayStart: today0, ...over
  }
  db.call('upsert', t)
  return t
}
const overdue0 = today0 - 2 * 86400000

test('viewFetchOpts pushes dateMode/category/done into the fetch and raises the cap', () => {
  const o = lib.viewFetchOpts({ dateMode: 'today', catId: 7 })
  assert.equal(o.range, 'today')
  assert.equal(o.noDate, false)
  assert.equal(o.done, false)
  assert.equal(o.category, 7)
  // D19-DOM2 (#11) re-anchor: the view fetch ceiling was raised 500 → 5000 (views/projects can
  // hold more matching tasks than the old cap; the App's FilterView shows all of them)
  assert.equal(o.limit, 5000)
  assert.equal(lib.viewFetchOpts({ dateMode: 'none' }).noDate, true)
  assert.equal(lib.viewFetchOpts({ dateMode: 'all' }).range, null)
  assert.equal(lib.viewFetchOpts({}).category, null)
})

test('list --view returns every matching task beyond the old 200-row cap (210 seeded)', () => {
  for (let i = 0; i < 210; i++) seedTask({ taskId: 'tid_cap_' + i, taskContent: 'cap ' + i, todoTime: overdue0, dayStart: overdue0 })
  seedTask({ taskId: 'tid_cap_done', taskContent: 'cap done', todoTime: overdue0, dayStart: overdue0, complete: true }) // view is undone-only
  lib.viewAdd('capview', { overdue: true })
  const out = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'cli', 'pickdone.js'), 'list', '--view', 'capview', '--json'], {
    encoding: 'utf8', env: { ...process.env, TODO_DB_DIR: process.env.TODO_DB_DIR }, timeout: 120000
  }))
  assert.equal(out.ok, true)
  const ids = out.data.map(t => t.taskId)
  assert.equal(ids.length, 210, 'all 210 undone today tasks must come back, cap or not')
  for (const probe of ['tid_cap_0', 'tid_cap_209']) assert.ok(ids.includes(probe), probe + ' must not be truncated away')
  assert.ok(!ids.includes('tid_cap_done'), 'completed tasks stay excluded')
})

test('user --limit still narrows a --view result after filtering', () => {
  const out = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'cli', 'pickdone.js'), 'list', '--view', 'capview', '--json', '--limit', '5'], {
    encoding: 'utf8', env: { ...process.env, TODO_DB_DIR: process.env.TODO_DB_DIR }, timeout: 120000
  }))
  assert.equal(out.data.length, 5)
})
