/*
 * Unit tests for src/main/attachment-ownership.js — the electron-free attachment filename
 * ownership rules shared by the main process and the CLI.
 * Covers: the `${taskId}_${timestamp}_...` ownership test (a task id that is a PREFIX of
 * another id must not claim the other task's files), the pre-delete file collection, and the
 * shared-reference guard that keeps files still referenced by surviving rows (including
 * recycle-bin tombstones) out of batch deletes.
 * Run: node --test tests/unit/main/attachment-ownership-filenames.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { ownsAttachmentFile, collectOwnedAttachmentFiles, filterSharedAttachmentFiles } = require('../../../src/main/attachment-ownership.js')

test('ownsAttachmentFile requires the id prefix and an all-digit timestamp segment', () => {
  assert.equal(ownsAttachmentFile('7_1730000000000_notes.png', '7'), true, 'well-formed owned file')
  assert.equal(ownsAttachmentFile('7_1730000000000_notes.png', 7), true, 'numeric id is stringified')
  // A task id that is a PREFIX of another id must not claim the other task's files.
  assert.equal(ownsAttachmentFile('a_b_1730000000000.png', 'a'), false, '"b" is not a digit timestamp')
  assert.equal(ownsAttachmentFile('a_1730000000000_x.png', 'a'), true)
  assert.equal(ownsAttachmentFile('ab_1730000000000_x.png', 'a'), false, 'file does not start with "a_"')
  assert.equal(ownsAttachmentFile('7_173x_repo.txt', '7'), false, 'non-digit timestamp segment fails')
  assert.equal(ownsAttachmentFile('7_logo.png', '7'), false, 'missing timestamp segment fails')
  assert.equal(ownsAttachmentFile('', '7'), false)
  assert.equal(ownsAttachmentFile('7_1730000000000.png', ''), false, 'empty id owns nothing')
  assert.equal(ownsAttachmentFile('somefile.png', '7'), false, 'unprefixed file is foreign')
})

test('collectOwnedAttachmentFiles lists only the files owned by the given task id', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'att-own-'))
  try {
    fs.writeFileSync(path.join(dir, '7_1730000000000_a.png'), 'x')
    fs.writeFileSync(path.join(dir, '7_1730000000111_b.png'), 'x')
    fs.writeFileSync(path.join(dir, '7_1730000000222.png'), 'x') // id + timestamp but no name segment: not a saveAttachment product
    fs.writeFileSync(path.join(dir, '77_1730000000000_c.png'), 'x') // another task id that starts with 7
    fs.writeFileSync(path.join(dir, '7_manual.png'), 'x') // malformed name, no timestamp
    fs.writeFileSync(path.join(dir, 'unrelated.txt'), 'x')
    const owned = collectOwnedAttachmentFiles(() => dir, '7').sort()
    assert.deepEqual(owned, ['7_1730000000000_a.png', '7_1730000000111_b.png'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('filterSharedAttachmentFiles keeps every candidate when the row fetch failed (rows=null fail-open)', () => {
  const files = ['7_1_a.png', '8_2_b.png']
  assert.deepEqual(filterSharedAttachmentFiles(files, { rows: null }), files, 'fail-open keeps all candidates')
  assert.deepEqual(filterSharedAttachmentFiles(files, {}), files)
  assert.deepEqual(filterSharedAttachmentFiles(files, { rows: [] }), files, 'no rows at all -> nothing referenced')
})

test('filterSharedAttachmentFiles drops files still referenced by surviving rows', () => {
  const files = ['7_1_shared.png', '9_3_mine.png']
  const rows = [
    { taskId: 8, image: JSON.stringify([{ url: 'local://7_1_shared.png' }]), files: '[]' }
  ]
  const kept = filterSharedAttachmentFiles(files, { rows, excludeIds: [7] })
  assert.deepEqual(kept, ['9_3_mine.png'], 'the file referenced by task 8 survives, the unreferenced one goes')
})

test('filterSharedAttachmentFiles ignores rows belonging to the tasks being deleted', () => {
  const files = ['7_1_a.png']
  const rows = [
    // Task 7 itself is in excludeIds (it is about to die): its reference must NOT keep the file.
    { taskId: 7, files: JSON.stringify([{ url: 'local://7_1_a.png' }]) }
  ]
  const kept = filterSharedAttachmentFiles(files, { rows, excludeIds: ['7'] })
  assert.deepEqual(kept, ['7_1_a.png'], 'own references from dying rows do not protect the file (no surviving rows -> every candidate stays deletable)')
})

test('filterSharedAttachmentFiles treats recycle-bin tombstones as live references', () => {
  const files = ['7_1_a.png']
  const rows = [
    { taskId: 8, deleted: 1, image: JSON.stringify([{ url: 'local://7_1_a.png' }]) }
  ]
  const kept = filterSharedAttachmentFiles(files, { rows, excludeIds: [7] })
  assert.deepEqual(kept, [], 'a tombstoned row is one restore click away -> its reference protects the file')
})

test('filterSharedAttachmentFiles decodes local:// url forms and tolerates junk rows', () => {
  const files = ['7_1_a b.png', '7_2_c.png']
  const rows = [
    { taskId: 8, files: JSON.stringify([{ url: 'local:///7_1_a%20b.png' }]) },
    { taskId: 9, image: 'not-json at all' },
    { taskId: 10, files: JSON.stringify('not-an-array') },
    null,
    { taskId: 12, files: JSON.stringify([{ url: 'local://7_2_c.png' }]) },
    { taskId: 11, image: JSON.stringify([{ url: 'https://elsewhere/example.png' }]) }
  ]
  const kept = filterSharedAttachmentFiles(files, { rows, excludeIds: [7] })
  assert.deepEqual(kept, [], 'url-encoded path form resolves to the same basename and blocks the delete; non-local urls never match')
})

test('filterSharedAttachmentFiles accepts a single filename instead of a list', () => {
  const rows = [{ taskId: 8, image: JSON.stringify([{ url: 'local://7_1_a.png' }]) }]
  assert.deepEqual(filterSharedAttachmentFiles('7_1_a.png', { rows }), [], 'single referenced file string is filtered too')
  assert.deepEqual(filterSharedAttachmentFiles('9_2_b.png', { rows }), ['9_2_b.png'])
})
