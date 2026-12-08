/*
 * Unit tests for src/main/db-category-ops.js — the category write bottleneck every channel
 * (renderer, CLI, sync apply, import, recovery restore) passes through. Pins: identical
 * upsert no-op (no fake oplog delta per boot), tombstone stamping (delete/delete row shapes,
 * already-stamped rows keep their stamp), the empty/blankish-name guards (a degraded writer must
 * never blank a row or create nameless junk), the structure guards refusing cycles /
 * non-folder parents / nested folders at write time, the tombstone exemption from those guards,
 * the userId exclusion from the identical compare, the deterministic (sort, id) read order, and
 * the remote category-tombstone filter cascade (per-victim stamped backups + victim-stamped deletes).
 * The db handle is an in-memory fake implementing the exact prepared statements used.
 * Run: node --test tests/unit/main/category-ops-bottleneck.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const catOps = require('../../../src/main/db-category-ops.js')

/** In-memory categories table + filter meta table implementing the module's SQL surface. */
function fakeDb () {
  const rows = [] // category rows
  const meta = new Map() // catFiltersBak.* keys
  const filterDeletes = []
  const filters = [
    { id: 'f1', name: 'work view', conds: { catId: 9101 }, sort: 1 },
    { id: 'f2', name: 'life view', conds: { catId: 9103 }, sort: 2 },
    { id: 'f3', name: 'no-cat view', conds: {}, sort: 3 }
  ]
  const findById = id => rows.find(r => String(r.id) === String(id))
  return {
    rows,
    meta,
    filterDeletes,
    filters,
    writes: 0,
    call (op, p) {
      if (op === 'filterList') return filters
      if (op === 'setMeta') { meta.set(p[0], p[1]); return }
      if (op === 'filterDelete') { filterDeletes.push(p); return }
      throw new Error('unexpected call ' + op)
    },
    prepare (sql) {
      if (sql.startsWith('SELECT * FROM categories WHERE id')) {
        return { get: id => { const r = findById(id); return r ? { ...r } : undefined } }
      }
      if (sql.startsWith('SELECT id, isFolder, deleted, parentId FROM categories')) {
        return { get: id => { const r = findById(id); return r ? { ...r } : undefined } }
      }
      if (sql.startsWith('SELECT * FROM categories WHERE deleted = 0')) {
        return { all: () => rows.filter(r => !r.deleted).sort((a, b) => (a.sort - b.sort) || (a.id - b.id)).map(r => ({ ...r })) }
      }
      if (sql.startsWith('INSERT INTO categories')) {
        return { run: r => {
          const cur = findById(r.id)
          if (cur) Object.assign(cur, r)
          else rows.push({ ...r })
          this.writes++
        } }
      }
      throw new Error('unexpected sql ' + sql.slice(0, 40))
    }
  }
}

const cat = over => Object.assign({ id: 9101, userId: 1, name: '工作', color: '#4076C4', createdAt: 100, sort: 1, isFolder: false, parentId: 0, delete: false }, over)

test('upsertCategory inserts a new row, tombstone deletedAt stays 0 for live rows', () => {
  const db = fakeDb()
  assert.equal(catOps.upsertCategory(db, cat()), true, 'first insert reports a change')
  assert.equal(db.rows.length, 1)
  assert.equal(db.rows[0].deleted, 0)
  assert.equal(db.rows[0].deletedAt, 0)
  assert.equal(catOps.upsertCategory(db, cat()), false, 'the identical re-upsert is a no-op (H2: no per-boot delta storm)')
  assert.equal(db.writes, 1, 'no second write happened')
})

test('userId is excluded from the identical compare (W51 F2): a peer echo with its own account id converges', () => {
  const db = fakeDb()
  catOps.upsertCategory(db, cat({ userId: 111 }))
  assert.equal(catOps.upsertCategory(db, cat({ userId: 222 })), false, 'a userId-only difference is not a change and writes nothing')
})

test('tombstones are stamped at delete time; re-tombstoning keeps the original stamp', () => {
  const db = fakeDb()
  catOps.upsertCategory(db, cat({ delete: true, deletedAt: 555 }))
  assert.equal(db.rows[0].deleted, 1)
  assert.equal(db.rows[0].deletedAt, 555, 'an explicit deletedAt is preserved verbatim')
  catOps.upsertCategory(db, cat({ delete: true, deletedAt: 999 }))
  assert.equal(db.rows[0].deletedAt, 999, 'an explicit deletedAt is the sync-path authority and lands verbatim')
  catOps.upsertCategory(db, cat({ delete: true }))
  assert.equal(db.rows[0].deletedAt, 999, 'a stamp-less re-tombstone keeps the existing stamp (never re-stamped)')
  const db2 = fakeDb()
  const before = Date.now()
  catOps.upsertCategory(db2, cat({ delete: true })) // renderer shape
  assert.ok(db2.rows[0].deletedAt >= before, 'a stamp-less tombstone gets now() (V1-F5)')
  const db3 = fakeDb()
  catOps.upsertCategory(db3, cat({ deleted: 1 })) // row shape (CLI / sync apply)
  assert.equal(db3.rows[0].deleted, 1, 'P2: the row-shape deleted flag is normalized too')
  assert.ok(db3.rows[0].deletedAt > 0)
})

test('blank-name writes are refused at the choke point; updates never blank a good name', () => {
  const db = fakeDb()
  catOps.upsertCategory(db, cat())
  assert.equal(catOps.upsertCategory(db, cat({ name: '   ' })), false, '(b) an update never writes a blank name over a good one')
  assert.equal(db.rows[0].name, '工作')
  assert.equal(catOps.upsertCategory(db, cat({ name: '\u200B' })), false, 'D25 W1: zero-width spellings count as blank')
  const fresh = fakeDb()
  assert.equal(catOps.upsertCategory(fresh, cat({ name: '' })), false, '(a) an INSERT with no name is refused entirely')
  assert.equal(fresh.rows.length, 0, 'no junk row written')
  // Degraded color/createdAt fall back to the existing row instead of blanking it.
  catOps.upsertCategory(db, cat({ color: '', createdAt: 0 }))
  assert.equal(db.rows[0].color, '#4076C4')
  assert.equal(db.rows[0].createdAt, 100)
  // Tombstones are exempt from the blank-name gates: a stripped inbound tombstone lands.
  const tb = fakeDb()
  assert.equal(catOps.upsertCategory(tb, cat({ delete: true, name: '' })), true)
  assert.equal(tb.rows[0].deleted, 1)
})

test('Structure guards refuse cycles, non-folder parents and nested folders at the write bottleneck', () => {
  const db = fakeDb()
  catOps.upsertCategory(db, cat({ id: 1, name: 'folder A', isFolder: true }))
  catOps.upsertCategory(db, cat({ id: 2, name: 'plain cat', parentId: 1 }))
  // nested folder: folders are roots only
  catOps.lastCategoryGuardError = null
  assert.equal(catOps.upsertCategory(db, cat({ id: 3, name: 'nested folder', isFolder: true, parentId: 1 })), false)
  assert.equal(catOps.lastCategoryGuardError.code, 'CATEGORY_NESTED_FOLDER')
  // non-folder parent
  assert.equal(catOps.upsertCategory(db, cat({ id: 4, name: 'under a cat', parentId: 2 })), false)
  assert.equal(catOps.lastCategoryGuardError.code, 'CATEGORY_NOT_FOLDER')
  // self cycle
  assert.equal(catOps.upsertCategory(db, cat({ id: 5, name: 'self', parentId: 5 })), false)
  assert.equal(catOps.lastCategoryGuardError.code, 'CATEGORY_CYCLE')
  // deleted parent
  catOps.upsertCategory(db, cat({ id: 6, name: 'doomed folder', isFolder: true }))
  catOps.upsertCategory(db, cat({ id: 6, delete: true }))
  assert.equal(catOps.upsertCategory(db, cat({ id: 7, name: 'under tombstone', parentId: 6 })), false)
  assert.equal(catOps.lastCategoryGuardError.code, 'CATEGORY_NOT_FOUND')
  assert.equal(catOps.lastCategoryGuardError, catOps.lastCategoryGuardError)
  catOps.upsertCategory(db, cat({ id: 8, name: 'clean' }))
  assert.equal(catOps.lastCategoryGuardError, null, 'a successful write clears the guard error')
})

test('tombstones are exempt from the structure guards (an inbound tombstone may carry stale structure)', () => {
  const db = fakeDb()
  catOps.upsertCategory(db, cat({ id: 1, name: 'f', isFolder: true }))
  // A tombstoned "nested folder" write must land: deleting via sync must not be refused.
  assert.equal(catOps.upsertCategory(db, cat({ id: 2, name: 'stale structure', isFolder: true, parentId: 1, delete: true })), true)
  assert.equal(db.rows.find(r => r.id === 2).deleted, 1)
})

test('getAllCategories reads live rows in (sort, id) order mapped to the app shape', () => {
  const db = fakeDb()
  catOps.upsertCategory(db, cat({ id: 30, name: 'b', sort: 2 }))
  catOps.upsertCategory(db, cat({ id: 10, name: 'a', sort: 2 })) // equal sort: id tie-breaks (W63-F2)
  catOps.upsertCategory(db, cat({ id: 20, name: 'early', sort: 1 }))
  catOps.upsertCategory(db, cat({ id: 40, name: 'dead', sort: 0, delete: true }))
  const all = catOps.getAllCategories(db)
  assert.deepEqual(all.map(c => c.categoryId), [20, 10, 30], 'deleted rows are excluded; equal sorts tie-break by id')
  const first = all[0]
  assert.deepEqual(
    { categoryId: first.categoryId, categoryName: first.categoryName, folderIs: first.folderIs, delete: first.delete },
    { categoryId: 20, categoryName: 'early', folderIs: false, delete: false })
})

test('purgeFiltersForCategoryVictims backs up per victim and tombstones with the victim delete stamp', () => {
  const db = fakeDb()
  const writes = []
  const removed = catOps.purgeFiltersForCategoryVictims(db, [9101, 9103], 12345, (op, p) => writes.push([op, p]))
  assert.equal(removed, 2, 'f1 (catId 9101) and f2 (catId 9103) die; f3 has no catId')
  assert.equal(db.filterDeletes.length, 0, 'the custom write door is used instead of db.call')
  assert.equal(writes.filter(([op]) => op === 'filterDelete').length, 2)
  const metaSets = writes.filter(([op]) => op === 'setMeta')
  assert.equal(metaSets.length, 2, 'W37: ONE backup key PER victim')
  const bak1 = JSON.parse(metaSets[0][1][1])
  assert.equal(metaSets[0][1][0], 'catFiltersBak.12345.9101', 'the key is stamped with the victim tombstone stamp')
  assert.deepEqual(bak1.map(f => f.id), ['f1'], 'each backup holds ONLY its own victim filters')
  const del = writes.find(([op]) => op === 'filterDelete')
  assert.deepEqual(del[1], ['f1', { deletedAt: 12345, updatedAt: 12345 }], 'W39 F2: the victim delete stamp rides the cascade (no forged local clock)')
})

test('purgeFiltersForCategoryVictims: no victims -> 0; zero stamp -> now-stamped backup keys; per-filter write failures are skipped', () => {
  const db = fakeDb()
  assert.equal(catOps.purgeFiltersForCategoryVictims(db, [42], 0, (op, p) => {}), 0, 'no filter references the victim')
  const before = Date.now()
  let nowWritten = null
  catOps.purgeFiltersForCategoryVictims(db, [9101], 0, (op, p) => { if (op === 'setMeta') nowWritten = p[0] })
  assert.match(nowWritten, /^catFiltersBak\.\d+\.9101$/, 'W36: a 0-stamp tombstone lands in the GC-bounded stamped family')
  const stamp = Number(nowWritten.split('.')[1])
  assert.ok(stamp >= before, 'the stamp is the current time')
  // A failing filterDelete skips that filter and keeps cascading.
  let n = 0
  const removed = catOps.purgeFiltersForCategoryVictims(db, [9101, 9103], 7, (op, p) => {
    if (op === 'filterDelete' && n++ === 0) throw new Error('bus hiccup')
  })
  assert.equal(removed, 1, 'the first delete failed, the second still landed')
})
