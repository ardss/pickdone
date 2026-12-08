/** A corrupt reminderLastSeenAt watermark is a first run — no historical bombardment.
 *  reloadAll validates the persisted value like parseFiredEntries does: non-finite or <=0 ->
 *  firstRun=true, lastSeen=0 (no catch-up), so no historical reminder looks catchable. Only a
 *  REAL positive epoch-ms watermark drives catch-up.
 *  Run: node --test tests/unit/main/scheduler-corrupt-watermark-firstrun.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const require_ = createRequire(import.meta.url)

function loadWithStubs (relPath, stubs) {
  const resolved = require_.resolve(path.join(ROOT, relPath))
  delete require_.cache[resolved]
  const Module = require_('module')
  const origLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (stubs[request]) return stubs[request]
    return origLoad.call(this, request, parent, isMain)
  }
  try { return require_(resolved) } finally { Module._load = origLoad }
}
const silentLog = { info () {}, warn () {}, error () {} }

function loadScheduler () {
  return loadWithStubs('src/main/scheduler.js', {
    electron: { Notification: class { constructor () {} on () {} show () {} } },
    'electron-log': silentLog,
    './log-isolation': {},
    './i18n': { mt: k => k },
    './db.js': { call: () => null },
    './command-bus': { commit () {} },
    './window-ref': { getMainWindow: () => null },
    './sanitize': { stripDangerous: v => v },
    './notify-sound': { sound: null }
  })
}

function makeDb (watermark) {
  const past = Date.now() - 2000
  const setMetas = []
  return {
    past,
    setMetas,
    getMeta: k => (k === 'reminderLastSeenAt' ? watermark : null),
    setMeta: pair => { setMetas.push(pair) },
    queryTodos: () => [{ taskId: 'r1', taskContent: 't', taskDescribe: 'd', reminderTime: past, reminderOffsets: [], reminderExtra: [], reminderTime2: 0, createTime: 1000, updateTime: 1000 }]
  }
}

test('a corrupt (non-numeric) watermark is a first run — no historical bombardment', () => {
  const scheduler = loadScheduler()
  for (const corrupt of ['garbage', '', '12px', 'null', '0', '-5', 'NaN', 0, -1, Number.NaN]) {
    const db = makeDb(corrupt)
    const fired = []
    scheduler._clearStateForTest()
    scheduler.setFireForTest((todo, offset) => { fired.push(todo.taskId + ':' + (offset || 0)); return true })
    scheduler.reloadAll(db)
    assert.equal(fired.length, 0, `watermark ${JSON.stringify(corrupt)} must NOT catch up the historical reminder (red pre-fix: parseInt||0 landed lastSeen=0 with firstRun=false and the J7 arm fired it)`)
    assert.ok(db.setMetas.some(([k, v]) => k === 'reminderLastSeenAt' && Number(v) > 0), 'first run writes a fresh positive watermark')
  }
  scheduler._clearStateForTest()
})

test('a real positive watermark still drives the catch-up exactly once', () => {
  const scheduler = loadScheduler()
  const db = makeDb(null)
  const past = db.past
  // First call seeds the watermark through the firstRun write; re-read it for round 2.
  scheduler._clearStateForTest()
  const fired = []
  scheduler.setFireForTest((todo, offset) => { fired.push(todo.taskId + ':' + (offset || 0)); return true })
  scheduler.reloadAll(db)
  assert.equal(fired.length, 0, 'first run (absent watermark) never catches up')
  const stamped = db.setMetas.filter(([k]) => k === 'reminderLastSeenAt').map(([, v]) => Number(v))[0]
  assert.ok(stamped > 0, 'first run wrote a watermark')
  // Round 2: pretend the app closed across the reminder — watermark predates it, catch-up fires.
  db.getMeta = k => (k === 'reminderLastSeenAt' ? String(stamped - 5000) : null)
  db.queryTodos = () => [{ taskId: 'r2', taskContent: 't', taskDescribe: 'd', reminderTime: past, reminderOffsets: [], reminderExtra: [], createTime: 1000, updateTime: 1000 }]
  scheduler.reloadAll(db)
  assert.equal(fired.length, 1, 'a genuine missed reminder behind a valid watermark still catches up')
  scheduler._clearStateForTest()
})
