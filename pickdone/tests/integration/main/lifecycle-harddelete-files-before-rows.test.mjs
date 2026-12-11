/* hardDelete removes the task's owned attachment files BEFORE the rows:
 * 'todo-db:call' hardDelete unlinks the owned attachment files before the bus commit lands.
 * The accepted residual is the inverse one, asserted here: when the commit throws, the files
 * are already gone (a file without its row is never left behind).
 * Harness: real temp DB (TODO_DB_DIR), command bus stubbed with a commitOp that throws,
 * electron stubbed through Module._load.
 * Run: node --test tests/integration/main/lifecycle-harddelete-files-before-rows.test.mjs */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)
const Module = require_('module')

process.env.TODO_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecycle-hd-order-'))

// The command bus is stubbed with a commitOp that THROWS — simulating the db-busy/constraint
// failure mid-pipeline. Asserting the file state at that throw point pins the ordering.
const busCalls = []
const stubs = {
  electron: {
    app: { getPath: () => process.env.TODO_DB_DIR, isPackaged: false },
    BrowserWindow: class {},
    Notification: class { show () {} },
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 800, height: 600 } }) }
  },
  '../audit': { recordAppOp () {}, recordCustom () {}, record () {}, setDirResolver () {} },
  '../scheduler': { needsCatchUp: () => false, scheduleOne () {}, reloadAll () {}, reminderInstances: () => [] },
  '../tomato-float': { isSelfSender: () => false, isFloatSender: () => false },
  '../command-bus': {
    onCommit () {},
    commandForOp (op) { return op === 'hardDelete' ? 'todo.hardDelete' : null },
    commitOp (op, params) { busCalls.push(op); throw new Error('simulated commit failure') },
    commit () { throw new Error('not used here') },
    resolve () { throw new Error('not used here') }
  }
}
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (stubs[request]) return stubs[request]
  return origLoad.call(this, request, parent, isMain)
}
process.on('exit', () => { Module._load = origLoad })

const todoHandlers = require_('../../../src/main/handlers/todo.js')

const MAIN = { webContents: { id: 'main' } }
const eMain = { sender: MAIN.webContents }
const api = todoHandlers({
  isLocked: () => false,
  isLockWindow: () => false,
  getMainWindow: () => MAIN,
  resyncDbWatch: () => null,
  broadcastTomatoRecordsChanged: () => {},
  broadcastTodosChanged: () => {},
  dbm: { call: () => null, isWriteOp: () => true, LEDGER_WRITE_OPS: new Set() },
  dbApi: () => ({}),
  attachDir: () => process.env.TODO_DB_DIR,
  notifySyncChange: () => {}
})

test('hardDelete unlinks owned attachment files BEFORE the bus commit (files survive no failed-commit orphaning)', () => {
  const f = 'task-hd-7_1700000000_pic.png'
  fs.writeFileSync(path.join(process.env.TODO_DB_DIR, f), 'private-bytes')

  assert.throws(() => api['todo-db:call'](eMain, 'hardDelete', 'task-hd-7'), /simulated commit failure/,
    'the commit failure must surface to the renderer')
  assert.equal(busCalls.length, 1, 'the bus commit was reached')
  assert.ok(!fs.existsSync(path.join(process.env.TODO_DB_DIR, f)),
    'owned file must already be gone when the commit throws (files-before-rows) — ' +
    'post-commit unlink leaves it orphaned with the row delete rolled back')
})
