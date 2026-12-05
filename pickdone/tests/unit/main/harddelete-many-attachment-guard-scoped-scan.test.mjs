/** W95 FC — the hardDeleteMany W30 shared-reference guard must scan rowsWithLocalAttachmentRefs,
 *  not materialize the whole todos table via getAll({deleted:null}). The single-row path was
 *  W62-F2-narrowed to exactly this: filterSharedAttachmentFiles' keyOfUrl returns null for any
 *  row without a local:// key, so skipping non-attachment rows is outcome-equivalent for the
 *  guard without loading every row on a batch purge. (db:purge-recycle-bin keeps its full read —
 *  its row set is load-bearing for id derivation, not just the guard.)
 * Observed at the ctx.dbm seam (D3 dependency injection): the batch guard must consult the
 * attachment-scoped read and must NOT consult getAll, while the guard's OUTCOME is unchanged
 * (a file referenced by a surviving attachment row is kept; an exclusively-owned file is unlinked).
 * Run: node --test tests/unit/main/harddelete-many-attachment-guard-scoped-scan.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)
const Module = require_('module')

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'w95-hdm-guard-'))
process.env.TODO_DB_DIR = DIR

const stubs = {
  electron: {
    app: { getPath: () => DIR, isPackaged: false },
    BrowserWindow: class {},
    Notification: class { show () {} },
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 800, height: 600 } }) }
  },
  '../audit': { recordAppOp () {}, recordCustom () {}, record () {}, setDirResolver () {} },
  '../scheduler': { needsCatchUp: () => false, scheduleOne () {}, reloadAll () {}, reminderInstances: () => [], pruneFired () {} },
  '../tomato-float': { isSelfSender: () => false, isFloatSender: () => false },
  '../command-bus': {
    onCommit () {},
    commandForOp () { return null }, // hardDeleteMany rides the plain dbm.call path in this test
    commitOp () { throw new Error('not used here') },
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

const db = require_('../../../src/main/db.js')
const todoHandlers = require_('../../../src/main/handlers/todo.js')
db.init(DIR)

const opsCalled = []
const dbm = {
  call (op, params) { opsCalled.push(op); return db.call(op, params) },
  isWriteOp: op => db.isWriteOp(op),
  LEDGER_WRITE_OPS: db.LEDGER_WRITE_OPS,
  suppressLedgerHook: () => db.suppressLedgerHook()
}

const MAIN = { webContents: { id: 'main' } }
const eMain = { sender: MAIN.webContents }
const api = todoHandlers({
  isLocked: () => false,
  isLockWindow: () => false,
  getMainWindow: () => MAIN,
  resyncDbWatch: () => null,
  broadcastTomatoRecordsChanged: () => {},
  broadcastTodosChanged: () => {},
  dbm,
  dbApi: () => ({}),
  attachDir: () => DIR,
  notifySyncChange: () => {}
})

test('hardDeleteMany guard uses the attachment-scoped scan and keeps its shared-ref outcome', () => {
  // Attachment refs ride the image/files columns as a JSON array of {url} items (the shape
  // filterSharedAttachmentFiles' keyOfUrl scan expects).
  const sharedRef = JSON.stringify([{ url: 'local://scanA_170000000001_shared.png' }])
  db.call('upsert', { taskId: 'scanA', taskContent: 'doomed row', image: sharedRef })
  db.call('upsert', { taskId: 'scanB', taskContent: 'survivor row', image: sharedRef })
  fs.writeFileSync(path.join(DIR, 'scanA_170000000001_shared.png'), 'shared-bytes')
  fs.writeFileSync(path.join(DIR, 'scanA_170000000002_private.png'), 'private-bytes')

  opsCalled.length = 0
  const deleted = api['todo-db:call'](eMain, 'hardDeleteMany', ['scanA'])
  assert.deepEqual(deleted, ['scanA'])

  assert.ok(opsCalled.includes('rowsWithLocalAttachmentRefs'),
    'the batch guard must consult the attachment-ref-scoped read (W62-F2 parity)')
  assert.ok(!opsCalled.includes('getAll'),
    'red before the fix: the batch guard materialized the whole todos table via getAll({deleted:null})')

  assert.ok(fs.existsSync(path.join(DIR, 'scanA_170000000001_shared.png')),
    'the file still referenced by surviving row scanB must survive the guard (outcome unchanged)')
  assert.ok(!fs.existsSync(path.join(DIR, 'scanA_170000000002_private.png')),
    'the exclusively-owned file must still be unlinked (outcome unchanged)')
})
