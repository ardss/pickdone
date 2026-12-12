// Consolidated unit suite (main, 25 pure modules).
import { afterEach, beforeEach, describe, test } from 'vitest'
import assert from "node:assert/strict"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { join as __u2_join } from "node:path"
import { selectPrunes as __u9_selectPrunes } from "../../../src/main/autoBackup.js"
import { createRequire as __u10_createRequire } from "module"
import { ANCHORS as __u10_ANCHORS, REPO_ROOT as __u10_REPO_ROOT } from "../../support/source-anchors.mjs"
import { readAnchorSet as __u11_readAnchorSet } from "../../support/source-anchors.mjs"
import { createRequire as __u12_createRequire } from "module"
import { createRequire as __u15_createRequire } from "module"
import { createRequire as __u16_createRequire } from "module"
import { readFileSync as __u22_readFileSync } from "node:fs"
import { join as __u22_join } from "node:path"
import { createRequire as __u23_createRequire } from "module"

describe("app-audit-trail", () => {
  const require = createRequire(import.meta.url)
  const appAudit = require('../../../src/main/audit.js')

  let tmpDir = ''

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-audit-test-'))
    appAudit.setDirResolver(() => tmpDir)
  })

  afterEach(() => {
    appAudit.resetForTests()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function readLines () {
    appAudit.flushNow() // F-B7: entries are buffered and flushed async in production — drain before asserting
    const file = path.join(tmpDir, 'cli-audit.jsonl')
    if (!fs.existsSync(file)) return []
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  }

  /** Timestamped rotation archives (cli-audit.jsonl.<ms>), sorted oldest → newest */
  function archiveNames () {
    const prefix = 'cli-audit.jsonl.'
    return fs.readdirSync(tmpDir)
      .filter(n => n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length)))
      .sort((a, b) => Number(a.slice(prefix.length)) - Number(b.slice(prefix.length)))
  }

  function readArchiveFirstTarget (name) {
    const lines = fs.readFileSync(path.join(tmpDir, name), 'utf8').split('\n').filter(Boolean)
    return JSON.parse(lines[0]).targets[0].taskId
  }

  test('auditFile resolves inside the injected directory with the CLI file name', () => {
    const file = appAudit.auditFile()
    assert.equal(path.dirname(file), tmpDir)
    assert.equal(path.basename(file), 'cli-audit.jsonl')
  })

  test('recordAppOp appends a valid JSONL line with the exact CLI schema fields', () => {
    appAudit.recordAppOp('hardDelete', 'task-1')
    const lines = readLines()
    assert.equal(lines.length, 1)
    const e = lines[0]
    assert.equal(typeof e.ts, 'number')
    assert.match(e.time, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    assert.equal(e.actor, 'app')
    assert.equal(e.action, 'purge')
    assert.deepEqual(e.argv, ['hardDelete'])
    assert.deepEqual(e.targets, [{ taskId: 'task-1' }])
    assert.deepEqual(e.changes, [])
    assert.equal('note' in e, false) // note omitted unless set, same as cli/audit.js
  })

  test('read ops and unknown ops leave no line (shouldAudit filters at the decision point)', () => {
    appAudit.recordAppOp('getAll', {})
    appAudit.recordAppOp('queryTodos', { deleted: 0 })
    appAudit.recordAppOp('getMeta', 'todosVersion')
    appAudit.recordAppOp('getById', 't1')
    appAudit.recordAppOp('getAllCategories')
    appAudit.recordAppOp('filterList')
    appAudit.recordAppOp('countAll')
    appAudit.recordAppOp('planAll')
    appAudit.recordAppOp('tomatoAll')
    appAudit.recordAppOp('notARealOp', {})
    assert.equal(readLines().length, 0)
    for (const op of ['getById', 'getAll', 'queryTodos', 'getMeta', 'getAllCategories', 'filterList', 'countAll', 'countSeedTodos', 'planAll', 'tomatoAll']) {
      assert.equal(appAudit.shouldAudit(op, {}), false, op)
    }
    assert.equal(appAudit.shouldAudit('upsert', { taskId: 't' }), true)
    assert.equal(appAudit.shouldAudit('noSuchOp', {}), false)
  })

  test('db.settingsState mirror blob is skipped; other meta keys are kept and refined', () => {
    appAudit.recordAppOp('setMeta', ['db.settingsState', JSON.stringify({ theme: 'dark' })])
    assert.equal(appAudit.shouldAudit('setMeta', ['db.settingsState', '{}']), false)
    assert.equal(readLines().length, 0)

    appAudit.recordAppOp('setMeta', ['repeatRule:r1', JSON.stringify({ mode: 'daily' })])
    appAudit.recordAppOp('setMeta', ['repeatRule:r2', ''])
    appAudit.recordAppOp('setMeta', ['projectDeadline:c1', '1757500000000'])
    appAudit.recordAppOp('setMeta', ['userTags', JSON.stringify(['a'])])
    appAudit.recordAppOp('deleteMeta', ['planChipsSnapshot:t9'])

    const lines = readLines()
    assert.deepEqual(lines.map(l => l.action), ['repeat.on', 'repeat.off', 'project.deadline', 'meta.set', 'meta.rm'])
    assert.equal(lines[0].note, 'meta key repeatRule:r1')
    assert.equal(lines[4].note, 'meta key removed: planChipsSnapshot:t9')
    assert.deepEqual(lines[3].targets, [])
  })

  test('upsert refinement via the pre-write row: add/done/undo/delete/restore/subtask/edit', () => {
    const T = 'task-1'
    appAudit.recordAppOp('upsert', { taskId: T, taskContent: 'new', status: 'add' }, { before: null })
    appAudit.recordAppOp('upsert', { taskId: T, taskContent: 'x', complete: true, updateTime: 2 }, { before: { taskId: T, taskContent: 'x', complete: false, updateTime: 1 } })
    appAudit.recordAppOp('upsert', { taskId: T, taskContent: 'x', complete: false, updateTime: 3 }, { before: { taskId: T, taskContent: 'x', complete: true, updateTime: 2 } })
    appAudit.recordAppOp('upsert', { taskId: T, taskContent: 'x', delete: false, status: 'update', updateTime: 4 }, { before: { taskId: T, taskContent: 'x', delete: 1, updateTime: 3 } })
    appAudit.recordAppOp('upsert', { taskId: T, taskContent: 'x', delete: 1, deletedAt: 9, status: 'delete', updateTime: 5 }, { before: { taskId: T, taskContent: 'x', delete: 0, updateTime: 4 } })
    appAudit.recordAppOp('upsert', { taskId: T, taskContent: 'x', subtasks: '[{"text":"a"}]', updateTime: 6 }, { before: { taskId: T, taskContent: 'x', subtasks: '[]', updateTime: 5 } })
    appAudit.recordAppOp('upsert', { taskId: T, taskContent: 'renamed', updateTime: 7 }, { before: { taskId: T, taskContent: 'x', updateTime: 6 } })
    appAudit.recordAppOp('upsert', { taskId: T, taskContent: 'y', status: 'update', updateTime: 8 }, { before: null })

    const actions = readLines().map(l => l.action)
    assert.deepEqual(actions, ['add', 'done', 'undo', 'restore', 'delete', 'subtask', 'edit', 'edit'])
  })

  test('upsert changes carry a filtered semantic snapshot of before/after', () => {
    appAudit.recordAppOp(
      'upsert',
      { taskId: 't2', taskContent: 'after', complete: true, image: 'HUGE_BLOB', updateTime: 2 },
      { before: { taskId: 't2', taskContent: 'before', complete: false, image: 'HUGE_BLOB', updateTime: 1 } }
    )
    const [e] = readLines()
    assert.equal(e.action, 'done')
    assert.equal(e.changes.length, 1)
    assert.equal(e.changes[0].taskId, 't2')
    assert.equal(e.changes[0].before.taskContent, 'before')
    assert.equal(e.changes[0].after.taskContent, 'after')
    assert.equal('image' in e.changes[0].before, false) // large fields excluded, same as cli/audit.js SNAPSHOT_FIELDS
  })

  test('upsertMany maps to add/delete only when every row agrees, else edit', () => {
    appAudit.recordAppOp('upsertMany', [{ taskId: 'a', status: 'add' }, { taskId: 'b', status: 'add' }])
    appAudit.recordAppOp('upsertMany', [{ taskId: 'c', delete: 1, status: 'delete' }, { taskId: 'd', delete: 1 }])
    appAudit.recordAppOp('upsertMany', [{ taskId: 'e', status: 'add' }, { taskId: 'f', status: 'update' }])
    const actions = readLines().map(l => l.action)
    assert.deepEqual(actions, ['add', 'delete', 'edit'])
  })

  test('plan chip ops map into the CLI plan.* vocabulary', () => {
    appAudit.recordAppOp('planAddMany', [{ taskId: 't1', day: '2026-09-10', mm: '09:00' }])
    appAudit.recordAppOp('planUpdateChip', { id: 7, day: '2026-09-10', mm: '10:00' })
    appAudit.recordAppOp('planMoveTask', { taskId: 't1', fromDay: '2026-09-10', toDay: '2026-09-11' })
    appAudit.recordAppOp('planRemoveIds', [3, 4])
    appAudit.recordAppOp('planDeleteTask', 't1')
    appAudit.recordAppOp('planDeleteTaskDay', { taskId: 't1', day: '2026-09-11' })
    appAudit.recordAppOp('planPrune', { keepDays: ['2026-09-10'] }, { result: 2 })
    const lines = readLines()
    assert.deepEqual(lines.map(l => l.action), ['plan.set', 'plan.set', 'plan.move', 'plan.remove', 'plan.remove', 'plan.remove', 'plan.prune'])
    assert.equal(lines[2].note, '2026-09-10 → 2026-09-11')
    assert.equal(lines[2].targets[0].taskId, 't1')
    assert.equal(lines[6].note, 'pruned 2 chip row(s)')
  })

  test('tomato ledger and bumpSnow ops map into the CLI tomato.* vocabulary with best-effort targets', () => {
    appAudit.recordAppOp('bumpSnow', { taskId: 't1', minutes: 25 })
    appAudit.recordAppOp('tomatoAppendMany', [{ tomatoId: 'k1', focusTaskId: 't1', endTime: 1 }, { tomatoId: 'k2', endTime: 2 }])
    appAudit.recordAppOp('tomatoUpdateById', { tomatoId: 'k1', patch: { focusTaskId: 't9' } })
    appAudit.recordAppOp('tomatoRemoveByIds', ['k1', 'k2'])
    appAudit.recordAppOp('tomatoMigrateFromMeta', undefined, { result: 5 })
    const lines = readLines()
    assert.deepEqual(lines.map(l => l.action), ['tomato.bump', 'tomato.append', 'tomato.update', 'tomato.remove', 'tomato.migrate'])
    assert.deepEqual(lines[0].targets, [{ taskId: 't1' }])
    assert.equal(lines[0].note, '+25min focus credit')
    assert.deepEqual(lines[1].targets, [{ taskId: 't1' }, { taskId: 'k2' }])
    assert.deepEqual(lines[3].targets, [{ taskId: 'k1' }, { taskId: 'k2' }])
    assert.equal(lines[4].note, 'migrated 5 ledger row(s) from meta blob')
  })

  test('category and filter ops keep the CLI target conventions', () => {
    appAudit.recordAppOp('upsertCategory', { id: 'c1', name: 'Work', color: '#000' })
    appAudit.recordAppOp('filterUpsert', { name: 'Urgent', conds: {} }, { result: 3 })
    appAudit.recordAppOp('filterDelete', 3)
    appAudit.recordAppOp('hardDeleteMany', ['a', 'b'])
    const lines = readLines()
    assert.deepEqual(lines.map(l => l.action), ['category.upsert', 'view.add', 'view.rm', 'purge'])
    assert.deepEqual(lines[0].targets, [{ taskId: 'cat:c1', content: 'Work' }])
    assert.deepEqual(lines[1].targets, [{ taskId: 'filter:3', content: 'Urgent' }])
    assert.deepEqual(lines[2].targets, [{ taskId: 'filter:3' }])
    assert.deepEqual(lines[3].targets, [{ taskId: 'a' }, { taskId: 'b' }])
  })

  test('rotation triggers at the injected tiny threshold and rolls to a timestamped archive', () => {
    appAudit.setMaxBytes(1) // any content exceeds 1 byte
    appAudit.recordAppOp('hardDelete', 'first') // no file yet → appended directly
    appAudit.flushNow() // F-B7: drain the buffer (production flushes async / at quit)
    assert.equal(readLines().length, 1)
    assert.equal(archiveNames().length, 0)

    appAudit.recordAppOp('hardDelete', 'second') // size > threshold → roll, then append
    appAudit.flushNow()
    let archives = archiveNames()
    assert.equal(archives.length, 1)
    assert.equal(readArchiveFirstTarget(archives[0]), 'first') // the rolled file holds the old content
    assert.equal(readLines()[0].targets[0].taskId, 'second')
    assert.equal(readLines().length, 1)

    // Dual-writer regression (2026-09-10 P2): a later rotation must NOT destroy the previous archive.
    // The old fixed `.1` target unlinked it here — the 5MB archive the other process had just renamed.
    appAudit.recordAppOp('hardDelete', 'third')
    appAudit.flushNow()
    archives = archiveNames()
    assert.equal(archives.length, 2)
    assert.equal(readArchiveFirstTarget(archives[0]), 'first')
    assert.equal(readArchiveFirstTarget(archives[1]), 'second')
    assert.equal(readLines().length, 1)
  })

  test('rotation pruning keeps at most the 4 newest timestamped archives', () => {
    appAudit.setMaxBytes(1)
    for (const label of ['a', 'b', 'c', 'd', 'e', 'f']) { appAudit.recordAppOp('hardDelete', label); appAudit.flushNow() }
    // 6 appends → 5 rotations (every append after the first sees size > 1 byte) → pruned to 4
    const archives = archiveNames()
    assert.equal(archives.length, 4)
    // the two oldest rotations ('a', 'b') were pruned; the newest four survive in order
    assert.deepEqual(archives.map(readArchiveFirstTarget), ['b', 'c', 'd', 'e'])
    assert.equal(readLines()[0].targets[0].taskId, 'f')
  })

  test('audit is best-effort: garbage args never throw and never corrupt the trail', () => {
    assert.doesNotThrow(() => appAudit.recordAppOp('upsert', null))
    assert.doesNotThrow(() => appAudit.recordAppOp('upsert', { taskId: 't1' }, { before: 'garbage-string' }))
    assert.doesNotThrow(() => appAudit.recordAppOp('setMeta', undefined))
    assert.doesNotThrow(() => appAudit.recordAppOp('setMeta', [42, 'x']))
    assert.doesNotThrow(() => appAudit.recordAppOp('hardDeleteMany', 'not-an-array'))
    assert.doesNotThrow(() => appAudit.recordAppOp('tomatoAppendMany', { not: 'an array' }))
    assert.doesNotThrow(() => appAudit.recordAppOp(null, null))
    assert.equal(appAudit.actionFor('upsert', 'garbage', null), 'edit')
    assert.equal(appAudit.actionFor('upsert', null, { taskId: 't' }), 'edit')
    assert.deepEqual(appAudit.actionFor('unknownOp', {}, null), 'edit')
    const good = readLines().filter(l => l.targets.length)
    assert.ok(good.length >= 1) // the valid hardDeleteMany-adjacent calls that parse still landed safely or were dropped whole
  })
})

describe("att-chunk-duplicate-index-not-double-counted", () => {
  const require_ = createRequire(import.meta.url)
  const { createAttachmentPuller } = require_('../../../src/main/lan-sync/att-transfer.js')

  const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex')

  /** Build a puller with a memory disk layer (no electron, no real fs). */
  function makePuller ({ id, store, maxFileBytes }) {
    const puller = createAttachmentPuller({
      maxFileBytes,
      maxBytes: maxFileBytes * 4,
      send: () => true,
      getKeys: () => [id],
      deps: {
        exists: key => store.has(key),
        writeAtomic: (key, buf) => { store.set(key, buf); return key },
      },
    })
    assert.equal(puller.maybeStart(() => {}, () => {}), true, 'att-req goes out for the missing key')
    return puller
  }

  test('re-sent att-chunk (same index) does not double-count received bytes — transfer completes and hashes fine', () => {
    const id = 'retransmit.png'
    const store = new Map()
    const data = Buffer.concat([
      Buffer.from('chunk-zero-bytes-payload'),
      Buffer.from('chunk-one-payload-tail'),
    ])
    const puller = makePuller({ id, store, maxFileBytes: 1 << 20 })
    puller.onMessage({ type: 'att-meta', id, size: data.length, hash: sha256(data) })
    const chunk0 = data.subarray(0, 12)
    const chunk1 = data.subarray(12)
    puller.onMessage({ type: 'att-chunk', id, index: 0, data: chunk0.toString('base64'), final: false })
    // Peer retransmits index 0 BEFORE the final chunk — the historical poison: received went
    // past size and the ceiling fired a spurious protocol error on the FINAL chunk below.
    puller.onMessage({ type: 'att-chunk', id, index: 0, data: chunk0.toString('base64'), final: false })
    puller.onMessage({ type: 'att-chunk', id, index: 1, data: chunk1.toString('base64'), final: true })
    assert.ok(store.has(id), 'attachment assembled and written despite the duplicate chunk')
    assert.ok(store.get(id).equals(data), 'assembled bytes match the sender content (hash-equivalent)')
  })

  test('a genuinely oversize chunk stream still trips the declared-size protocol error', () => {
    const id = 'oversize.png'
    const store = new Map()
    const size = 16
    const puller = makePuller({ id, store, maxFileBytes: 1 << 20 })
    puller.onMessage({ type: 'att-meta', id, size, hash: sha256(Buffer.alloc(size)) })
    puller.onMessage({ type: 'att-chunk', id, index: 0, data: Buffer.alloc(10, 1).toString('base64'), final: false })
    // 10 + 10 > 16: distinct content (not a retransmit) must still be rejected hard.
    puller.onMessage({ type: 'att-chunk', id, index: 1, data: Buffer.alloc(10, 2).toString('base64'), final: false })
    assert.ok(!store.has(id), 'overflowing transfer writes nothing')
  })

  test('duplicate chunk with LARGER payload replaces the stored bytes without inflating the meter', () => {
    const id = 'replace.png'
    const store = new Map()
    const data = Buffer.from('final-content-replaces-earlier-shorter-chunk')
    const puller = makePuller({ id, store, maxFileBytes: 1 << 20 })
    puller.onMessage({ type: 'att-meta', id, size: data.length, hash: sha256(data) })
    // First send of index 0 is SHORTER than the retransmission (mid-transfer truncation repaired
    // by the peer): overwrite must track the NEW length, not the old one.
    puller.onMessage({ type: 'att-chunk', id, index: 0, data: data.subarray(0, 5).toString('base64'), final: false })
    puller.onMessage({ type: 'att-chunk', id, index: 0, data: data.subarray(0, 20).toString('base64'), final: false })
    puller.onMessage({ type: 'att-chunk', id, index: 1, data: data.subarray(20).toString('base64'), final: true })
    assert.ok(store.has(id), 'repaired transfer completes')
    assert.ok(store.get(id).equals(data), 'the replacement payload won the assembly')
  })
})

describe("attachment-id-identity", () => {
  const join = __u2_join
  const require = createRequire(import.meta.url)
  const ROOT = fileURLToPath(new URL('../../../', import.meta.url)) // pickdone/

  const M = require(join(ROOT, 'src/main/attachment-migrate.js'))
  const attachments = require(join(ROOT, 'src/main/attachments.js'))

  /** Deterministic id factory injected into the migration so ids are assertable. */
  const makeIdFactory = () => { let n = 0; return () => 'att-id-' + (++n) }

  const legacyUrl = name => 'local://' + encodeURIComponent(name) // host form (no third slash)

  test('migration: chinese case-twin rows — each entry gets a unique attachmentId; ambiguous twins stay missing', () => {
    // Disk holds BOTH case twins — the reverse-lookup cannot disambiguate a lowercased host key.
    const diskNames = ['中文.png', '中文.PNG']
    const rows = {
      r1: { id: 'r1', image: JSON.stringify([{ name: '中文.png', url: legacyUrl('中文.png') }]), files: '[]' },
      r2: { id: 'r2', image: JSON.stringify([{ name: '中文.PNG', url: legacyUrl('中文.PNG') }]), files: '[]' }
    }
    const ids = makeIdFactory() // one factory across rows, mirroring the boot entry
    const out1 = M.migrateRowAttachments(rows.r1, { diskNames, idFactory: ids })
    const out2 = M.migrateRowAttachments(rows.r2, { diskNames, idFactory: ids })

    const e1 = JSON.parse(out1.image)[0]
    const e2 = JSON.parse(out2.image)[0]
    assert.ok(e1.attachmentId, 'row r1 entry carries an attachmentId after migration')
    assert.ok(e2.attachmentId, 'row r2 entry carries an attachmentId after migration')
    assert.notEqual(e1.attachmentId, e2.attachmentId, 'the twin entries must get DISTINCT ids')
    assert.equal(e1.missing, true, 'ambiguous twin stays missing (W17 doctrine unchanged)')
    assert.equal(e2.missing, true, 'ambiguous twin stays missing (W17 doctrine unchanged)')
  })

  test('findKeyRefs: hits by attachmentId and does NOT hit the case-twin (the case twin is never hit)', () => {
    const mk = (taskId, attId, url) => ({ taskId, image: JSON.stringify([{ url, attachmentId: attId, missing: true }]), files: '[]' })
    const r1 = mk('r1', 'att-id-1', legacyUrl('中文.png'))
    const r2 = mk('r2', 'att-id-2', legacyUrl('中文.PNG'))

    // By id: exactly its own row — the twin is never dragged in.
    assert.deepEqual(attachments.findKeyRefs('att-id-1', [r1, r2]), [{ taskId: 'r1', field: 'image' }])
    assert.deepEqual(attachments.findKeyRefs('att-id-2', [r1, r2]), [{ taskId: 'r2', field: 'image' }])

    // By basename (what both legacy urls decode to): the old code hit BOTH rows here.
    const hits = attachments.findKeyRefs('中文.png', [r1, r2])
    assert.equal(hits.length, 0, 'a missing-marked id-carrying entry is not counted by basename — the twin误伤 is gone')
  })

  test('findKeyRefs: legacy entries (no id) keep exact-basename matching; resolved id-carrying entries keep the shared-ref guard', () => {
    // Legacy rows without attachmentId: basename rules unchanged (F2 contract).
    const legacyA = { taskId: 'a', image: JSON.stringify([{ url: 'local:///a.png' }]), files: '[]' }
    const legacyB = { taskId: 'b', files: JSON.stringify([{ url: 'local:///' + encodeURIComponent('a.png') }]), image: '[]' }
    assert.equal(attachments.findKeyRefs('a.png', [legacyA, legacyB]).length, 2, 'legacy basename refs still counted')

    // Cleanly-resolved entries carry ids but still basename-match: two rows sharing one
    // real file must both guard its unlink (the original F2 bug).
    const sharedUrl = 'local:///' + encodeURIComponent('shared.png')
    const rowA = { taskId: 'a', image: JSON.stringify([{ url: sharedUrl, attachmentId: 'att-id-x' }]), files: '[]' }
    const rowB = { taskId: 'b', image: JSON.stringify([{ url: sharedUrl, attachmentId: 'att-id-y' }]), files: '[]' }
    assert.equal(attachments.findKeyRefs('shared.png', [rowA, rowB]).length, 2, 'resolved shared ref still guarded by basename')
    assert.deepEqual(attachments.findKeyRefs('att-id-x', [rowA, rowB]), [{ taskId: 'a', field: 'image' }],
      'by id, only its own row is counted — the other row sharing the file is not误伤')
  })

  test('migration idempotency: ids are stable — a second pass rewrites nothing and mints no new ids', () => {
    const diskNames = ['中文.png', '中文.PNG']
    let n = 0
    const idFactory = () => 'att-id-' + (++n)
    const row = { id: 'r1', image: JSON.stringify([{ name: 'x', url: legacyUrl('中文.png') }]), files: '[]' }
    const first = M.migrateRowAttachments(row, { diskNames, idFactory })
    assert.equal(n, 1, 'one id minted on the first pass')
    const persisted = { id: 'r1', image: first.image, files: first.files }
    const second = M.migrateRowAttachments(persisted, { diskNames, idFactory })
    assert.equal(second.changed, false, 'second pass is a no-op')
    assert.equal(n, 1, 'no new id minted on the second pass')
    assert.equal(JSON.parse(second.image)[0].attachmentId, 'att-id-1', 'the first-pass id is preserved verbatim')
  })
})

describe("attachment-ownership-filenames", () => {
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
})

describe("attachments-dtmp-residue-sweep", () => {
  const require = createRequire(import.meta.url)

  // W25: the third crash-residue shape. attachments' own spool tmp is `x.att-tmp-<ts>-<rand>`, but
  // saveAttachment writes it THROUGH durable-fs, whose atomic tmp spelling is
  // `<name>.<pid>.<ms>.<seq>.dtmp` — a crash between spool-open and rename leaves
  // `x.att-tmp-<ts>-<rand>.<pid>.<ms>.<seq>.dtmp`, which matched neither the D19 `.att-tmp-\d+-\d+$`
  // residue regex (ends in .dtmp) nor the W16 0-byte phantom class (non-zero size): never swept,
  // permanently quota-counted — every crash shrank the 64MB/200-file budget by one residue.

  test('durable-fs composite dtmp residue is swept after 24h and excluded from quota', () => {
    const att = require('../../../src/main/attachments.js')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-dtmp-'))
    const now = Date.now()
    const old = new Date(now - 25 * 60 * 60 * 1000)
    const mk = (name, content, mtime) => {
      const p = path.join(dir, name)
      fs.writeFileSync(p, content)
      if (mtime) fs.utimesSync(p, mtime, mtime)
      return p
    }
    // the crash shape: attachments tmp spool + durable-fs composite suffix, non-zero bytes, old
    const residue = mk('t1_100_x.att-tmp-1698739200000-123456.4242.1698739200123.7.dtmp', 'partial-payload', old)
    // young composite dtmp may be a concurrent durable write: never touched
    const young = mk('t1_101_y.att-tmp-1698739200000-234567.4242.1698739200456.8.dtmp', 'in-flight', new Date(now - 60 * 1000))
    // real attachment survives
    const real = mk('t1_102_real.png', 'bytes', old)

    const removed = att.sweepTmpResidue(dir, { now, fsMod: fs })
    assert.equal(removed, 1, 'old composite dtmp residue swept, young one untouched')
    assert.equal(fs.existsSync(residue), false)
    assert.equal(fs.existsSync(young), true, 'young in-flight durable spool must survive')
    assert.equal(fs.existsSync(real), true)

    // even before sweeping, the residue class must not count toward the 64MB/200-file budget
    const usage = att.dirUsage(dir)
    assert.equal(usage.count, 1, 'only the real attachment counts (residue + young spool excluded)')
    assert.equal(usage.bytes, 'bytes'.length)
  })

  test('a legal attachment name never collides with the durable dtmp shape', () => {
    const att = require('../../../src/main/attachments.js')
    // minted keys are <prefix>_<ts>_<suffix>.<allowed-ext>; `dtmp` is not an allowed extension, so
    // the classifier can never eat a real attachment. Spot-check the predicate directly:
    assert.equal(att.isCrashTmpResidue('t1_100_real.png'), false)
    assert.equal(att.isCrashTmpResidue('aliases.json'), false)
    assert.equal(att.isCrashTmpResidue('t1_100_x.att-tmp-1698739200000-123456.4242.1698739200123.7.dtmp'), true)
  })
})

describe("audit-ensuredir-retry", () => {
  const require = createRequire(import.meta.url)
  const audit = require('../../../src/main/audit.js')

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w20-audit-'))
  // A plain file: any mkdirSync(recursive) BELOW it fails with ENOTDIR regardless of platform.
  const blocker = path.join(tmp, 'blocker-file')
  fs.writeFileSync(blocker, 'x')
  const deadDir = path.join(blocker, 'audit-never')
  const goodDir = path.join(tmp, 'audit-ok')

  test('transient mkdir failure does not permanently kill the audit stream', () => {
    audit.resetForTests()
    // 1) flush against the un-mkdir-able dir — must not throw (fire-and-forget) and must not write
    audit.setDirResolver(() => deadDir)
    audit.recordCustom('w20.dead', { k: 1 })
    assert.doesNotThrow(() => audit.flushNow())
    assert.equal(fs.existsSync(deadDir), false, 'nothing written under the dead dir')

    // 2) repoint to a healthy dir — the trail must RECOVER (mkdir retried, line lands)
    audit.setDirResolver(() => goodDir)
    audit.recordCustom('w20.alive', { k: 2 })
    audit.flushNow()
    const file = path.join(goodDir, 'cli-audit.jsonl')
    assert.ok(fs.existsSync(file), 'audit file created after recovery')
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
    assert.ok(lines.some(l => l.includes('w20.alive')), 'recovery line landed on disk')
  })

  test('source pin: dirReady is only set inside the try (success) path', async () => {
    const src = fs.promises ? await fs.promises.readFile(
      new URL('../../../src/main/audit.js', import.meta.url), 'utf8') : ''
    const fn = src.match(/function ensureDir \(\) \{[\s\S]*?\n\}/)[0]
    assert.ok(/try \{[\s\S]*dirReady = true[\s\S]*\} catch/.test(fn),
      'dirReady = true must live inside the try block')
    assert.doesNotMatch(fn, /catch[\s\S]*\}[\s\S]*dirReady = true/,
      'no dirReady = true may follow the catch block')
    audit.resetForTests()
  })
})

describe("audit-queued-chunk-fold-fidelity", () => {
  const require_ = createRequire(import.meta.url)
  const FLUSH_DELAY_MS = 100
  const audit = require_('../../../src/main/audit.js')

  function makeDir () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-fold-'))
    audit.setDirResolver(() => dir)
    return dir
  }

  const noopLines = dir => fs.readFileSync(path.join(dir, 'cli-audit.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map(JSON.parse)
    .filter(e => e.action === 'thing.repeat')

  test('an identical noop appended after the queued flush lands as its own line — no fold into the frozen chunk', async () => {
    const dir = makeDir()
    try {
      audit.recordCustom('thing.repeat', ['x'], ['c1'], [], 'note A')
      // Let the FLUSH_DELAY_MS timer drain the buffer: flushAsync seals lastNoop, freezes the
      // chunk text into inFlight, and the pump writes it on its setImmediate tick.
      await new Promise(resolve => setTimeout(resolve, FLUSH_DELAY_MS * 3))
      // Queue-window append: identical (action + argv + targets) noop after the drain boundary.
      audit.recordCustom('thing.repeat', ['x'], ['c1'], [], 'note A')
      await new Promise(resolve => setTimeout(resolve, FLUSH_DELAY_MS * 3))
      audit.flushNow()
      const lines = noopLines(dir)
      assert.equal(lines.length, 2, 'each flush window lands its own line (no cross-window fold)')
      for (const line of lines) {
        assert.equal(line.repeat, 1, 'no line may claim repeats that were folded into frozen text')
        assert.equal(line.note, 'note A', 'the frozen chunk note must not be rewritten by a later fold')
      }
    } finally { audit.resetForTests(); fs.rmSync(dir, { recursive: true, force: true }) }
  })

  test('identical noops WITHIN one flush window still fold into one line with an honest repeat count', async () => {
    const dir = makeDir()
    try {
      audit.recordCustom('thing.repeat', ['x'], ['c1'], [], 'note A')
      audit.recordCustom('thing.repeat', ['x'], ['c1'], [], 'note A')
      audit.recordCustom('thing.repeat', ['x'], ['c1'], [], 'note A')
      await new Promise(resolve => setTimeout(resolve, FLUSH_DELAY_MS * 3))
      audit.flushNow()
      const lines = noopLines(dir)
      assert.equal(lines.length, 1, 'same-window identical records fold into one line')
      assert.equal(lines[0].repeat, 3, 'the fold count reaches disk')
      assert.ok(String(lines[0].note).includes('×3'), 'the ×N note lands')
    } finally { audit.resetForTests(); fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

describe("audit-rotate-variable-width-suffix-order", () => {
  const require_ = createRequire(import.meta.url)
  const { pruneArchives } = require_('../../../shared/audit-rotate.cjs')

  function makeDirWith (names) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-rotate-order-'))
    for (const n of names) fs.writeFileSync(path.join(dir, n), 'x')
    return dir
  }

  function survivorAfterPrune (names, keep = 1) {
    const dir = makeDirWith(names)
    try {
      pruneArchives(path.join(dir, 'cli-audit.jsonl'), keep)
      return fs.readdirSync(dir).sort()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  test('a later-ms archive with a SHORTER suffix survives over an older long-suffix one', () => {
    // old ms + wide pid + seq = 25-digit suffix; later ms + narrow pid = 16-digit suffix.
    // Whole-suffix length ordering kept the 25-digit (OLDER) archive and deleted the real newest.
    const olderLong = 'cli-audit.jsonl.1760000000000999999999991'
    const newerShort = 'cli-audit.jsonl.1760000000009121'
    const left = survivorAfterPrune([olderLong, newerShort])
    assert.deepEqual(left, [newerShort], 'prune keeps the later-ms archive, not the longer suffix')
  })

  test('same-ms archives order by pid value, independent of pid digit width', () => {
    const MS = '1760000000000'
    // same ms: pid 12345678901 (10 digits, larger value) vs pid 987654321 (9 digits, smaller
    // value but LONGER total suffix under whole-suffix lex). The larger pid is the later write.
    const laterWrite = `cli-audit.jsonl.${MS}123456789011`
    const earlierWrite = `cli-audit.jsonl.${MS}9876543211`
    const left = survivorAfterPrune([laterWrite, earlierWrite])
    assert.deepEqual(left, [laterWrite], 'larger pid value (later writer) survives')
  })

  test('regular rotations still keep the newest keep entries (no regression)', () => {
    const left = survivorAfterPrune([
      'cli-audit.jsonl.17600000000001111',
      'cli-audit.jsonl.17600000000011111',
      'cli-audit.jsonl.17600000000021111'
    ], 2)
    assert.deepEqual(left.sort(), [
      'cli-audit.jsonl.17600000000011111',
      'cli-audit.jsonl.17600000000021111'
    ], 'oldest of three pruned, newest two kept')
  })
})

describe("backup-attachment-manifest", () => {
  const require_ = createRequire(import.meta.url)
  const backupHandlers = require_('../../../src/main/handlers/backup.js')
  const dbRecovery = require_('../../../src/main/dbRecovery.cjs')

  const { buildAttachmentManifest, writeAttachmentSidecar, attachmentSidecarNameFor } = backupHandlers
  const { missingAttachmentsAfterRestore, localAttachmentKeysFromTodoRows, restoreSegmentsFromCriticalBackup, attachmentManifestPathFor } = dbRecovery

  /** Tiny in-memory fs stub for the pure helpers. */
  function fakeFs (files) {
    return {
      readdirSync: () => Object.keys(files),
      statSync: p => ({ size: files[path.basename(String(p))] ?? 5 }),
      existsSync: p => path.basename(String(p)) in files,
      readFileSync: () => { throw new Error('nope') },
      unlinkSync: () => {},
    }
  }

  test('buildAttachmentManifest lists files with sizes, skipping bookkeeping/tmp/noise', () => {
    const fm = fakeFs({ 'a.png': 100, 'b.pdf': 200, 'aliases.json': 3, 'noise-custom.mp3': 4, 'x.att-tmp-1-2': 5 })
    const m = buildAttachmentManifest('dir', fm)
    assert.ok(m, 'manifest built')
    assert.deepEqual(m.entries.map(e => e.key), ['a.png', 'b.pdf'], 'aliases.json / noise-custom.* / .att-tmp-* excluded, deterministic sort')
    assert.equal(m.entries.find(e => e.key === 'a.png').size, 100)
  })

  test('manifest is DETERMINISTIC: no timestamp field (the C7 dedup contract depends on it)', () => {
    const fm = fakeFs({ 'a.png': 100 })
    const m1 = buildAttachmentManifest('dir', fm)
    const m2 = buildAttachmentManifest('dir', fm)
    assert.deepEqual(m1, m2, 'two runs over the same dir produce byte-stable manifests')
    assert.ok(!('generatedAt' in m1), 'no timestamp field — every manifest-mutating payload design was rejected for exactly this reason')
  })

  test('writeAttachmentSidecar writes att-manifest-<snapshot> next to the snapshot (OUTSIDE the ^(auto|evt)- namespace)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'att-sidecar-'))
    try {
      fs.writeFileSync(path.join(dir, 'a.png'), 'x')
      assert.equal(writeAttachmentSidecar(fs, dir, 'auto-20261018-101010.json', dir), true)
      const side = path.join(dir, attachmentSidecarNameFor('auto-20261018-101010.json'))
      assert.ok(!/^(auto|evt)-/.test(path.basename(side)), 'sidecar must not enter the restore namespace')
      assert.ok(fs.existsSync(side))
      const m = JSON.parse(fs.readFileSync(side, 'utf8'))
      assert.deepEqual(m.entries, [{ key: 'a.png', size: 1 }])
      assert.equal(attachmentManifestPathFor('/x/backup.json'), path.join('/x', 'att-manifest-backup.json'))
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
  })

  test('writeAttachmentSidecar never throws on an unavailable files dir (best-effort by contract)', () => {
    assert.doesNotThrow(() => writeAttachmentSidecar(fs, os.tmpdir(), 'whatever.json', null))
  })

  test('missingAttachmentsAfterRestore reports missing keys from an (embedded-shape) manifest', () => {
    const raw = { backup: { attachments: { entries: [{ key: 'have.png', size: 1 }, { key: 'gone.pdf', size: 1 }] } } }
    const r = missingAttachmentsAfterRestore(raw, 'dir', fakeFs({ 'have.png': 1 }))
    assert.equal(r.checked, 2)
    assert.deepEqual(r.missing, ['gone.pdf'])
  })

  test('missingAttachmentsAfterRestore derives local:// keys from todoState rows for old backups (no manifest)', () => {
    const rows = {
      todoList: [
        { taskId: 't1', image: JSON.stringify([{ url: 'local://' + encodeURIComponent('img x.png') }]) },
        { taskId: 't2', files: JSON.stringify([{ url: 'local://doc.pdf' }]) },
      ],
      recycleList: [],
    }
    const raw = { backup: { todoState: JSON.stringify(rows) } }
    assert.deepEqual(localAttachmentKeysFromTodoRows(raw).sort(), ['doc.pdf', 'img x.png'])
    const r = missingAttachmentsAfterRestore(raw, 'dir', fakeFs({ 'doc.pdf': 1 }))
    assert.equal(r.checked, 2)
    assert.deepEqual(r.missing, ['img x.png'])
    assert.equal(missingAttachmentsAfterRestore(raw, null, fakeFs({})), null, 'no filesDir → report skipped (null)')
  })

  test('restoreSegmentsFromCriticalBackup reads the sidecar manifest + surfaces result.missingAttachments, without touching proved', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'att-restore-'))
    try {
      const filesDir = path.join(dir, 'files')
      fs.mkdirSync(filesDir)
      fs.mkdirSync(path.join(dir, 'backups'), { recursive: true })
      const todoState = JSON.stringify({ todoList: [{ taskId: 't1', files: JSON.stringify([{ url: 'local://gone.pdf' }]) }] })
      fs.writeFileSync(path.join(dir, 'backups', 'critical-state-backup.json'), JSON.stringify({ backup: { todoState } }))
      // sidecar manifest inventory: gone.pdf present in the dump, missing on this disk
      fs.writeFileSync(path.join(dir, 'backups', attachmentSidecarNameFor('critical-state-backup.json')),
        JSON.stringify({ entries: [{ key: 'gone.pdf', size: 3 }, { key: 'also-gone.png', size: 1 }] }))
      const res = restoreSegmentsFromCriticalBackup(dir, rows => rows.length, null, null, { filesDir })
      assert.equal(res.tasks, 1)
      assert.deepEqual(res.missingAttachments.sort(), ['also-gone.png', 'gone.pdf'], 'the sidecar inventory drives the missing report')
      assert.equal(res.proved, true, 'the attachment report NEVER degrades the restore-proof gate')
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
  })
})

describe("backup-autojunk-fallback", () => {
  const selectPrunes = __u9_selectPrunes
  test('unparseable auto- prefixed junk is pruned; parseable autos keep tier treatment', () => {
    const good = 'auto-20261101-120000.json'
    const dupSuffix = 'auto-20261102-120000-dup1.json' // parseable (suffix group) — tiered, not junk
    const junk = 'auto-garbage-name.json'
    const evtJunk = 'evt--20261101-120000.json' // historical evt junk, W34 case
    const prunes = selectPrunes([good, dupSuffix, junk, evtJunk], { recent: 10, dailyDays: 14, weeklyWeeks: 8, eventKeep: 10 })
    assert.ok(prunes.includes(junk), 'auto- junk that RE_AUTO cannot parse gets pruned')
    assert.ok(prunes.includes(evtJunk), 'evt- junk still pruned (W34 fallback intact)')
    assert.ok(!prunes.includes(good), 'parseable auto stays in the recent-N keep')
    assert.ok(!prunes.includes(dupSuffix), 'parseable dup-suffixed auto keeps its tier treatment')
  })

  test('a directory of only junk names is fully pruned (unbounded accumulation fixed)', () => {
    const junk = ['auto-x.json', 'auto-.json', 'auto-2026110-120000.json']
    const prunes = selectPrunes(junk)
    for (const n of junk) assert.ok(prunes.includes(n), `${n} pruned`)
  })
})

describe("backup-dedup-compares-newest-snapshot", () => {
  const createRequire = __u10_createRequire
  const ANCHORS = __u10_ANCHORS
  const REPO_ROOT = __u10_REPO_ROOT
  const require_ = createRequire(import.meta.url)
  const fixUtil = require_('../../../src/main/fix-util.js')
  const backupSrcPath = fs.existsSync(path.join(REPO_ROOT, ANCHORS.handlersBackup))
    ? path.join(REPO_ROOT, ANCHORS.handlersBackup)
    : path.join(REPO_ROOT, ANCHORS.mainIndex)
  const indexSrc = fs.readFileSync(backupSrcPath, 'utf8')
  test('sortBackupNamesNewestFirst puts the newest snapshot first (dedup twin = index 0)', () => {
    const sorted = fixUtil.sortBackupNamesNewestFirst([
      'auto-20260908-100000.json', 'auto-20260910-090000.json', 'evt-meet-20260909-120000.json'
    ])
    assert.equal(sorted[0], 'auto-20260910-090000.json')
    assert.equal(sorted[sorted.length - 1], 'auto-20260908-100000.json')
  })
  test('backup dedup compares against the newest SAME-TAG twin, never the tail (oldest)', () => {
    const block = indexSrc.slice(
      indexSrc.indexOf('sortBackupNamesNewestFirst(fs.readdirSync(dir)'),
      indexSrc.indexOf('Atomic write: temp file + rename')
    )
    // D11 finding 17: the twin is the newest file of the SAME tag prefix (newestSameTag) — a bare
    // existing[0] compared across tags, letting an evt-* twin suppress an auto-* snapshot whose
    // content point then vanished with the evt tier's rotation. The 2026-09-10 contract (newest,
    // never the tail) is preserved within the tag.
    assert.ok(block.includes('newestSameTag(existing, tag)'), 'dedup must read the newest same-tag twin')
    assert.ok(!block.includes('existing[existing.length - 1]'), 'the tail comparison must stay gone')
    assert.ok(!block.includes("existing[0]"), 'the bare cross-tag existing[0] comparison must stay gone')
  })
})

describe("backup-dump-required-segments", () => {
  const readAnchorSet = __u11_readAnchorSet
  const HERE = path.dirname(fileURLToPath(import.meta.url))
  const read = p => fs.readFileSync(path.join(HERE, '../../..', p), 'utf8')
  const REQUIRED_SEGMENTS = ['settingsState', 'todoState', 'tomatoRecords', 'categoryState', 'habitsState', 'planState', 'filterState']
  const dumpSrc = () => read('renderer/js/store/helpers/todoBackup.js')
  test('backup dump 单一来源含全部必含段', () => {
    const src = dumpSrc()
    const m = src.match(/function buildBackupDump[\s\S]*?\n\}/)
    assert.ok(m, 'todoBackup.js 必须定义 buildBackupDump(三处备份的唯一来源)')
    const body = m[0]
    for (const seg of REQUIRED_SEGMENTS) {
      assert.ok(body.includes(seg + ':'), `buildBackupDump 缺少段: ${seg}——新增 store 段必须进备份,否则灾备恢复静默丢数据`)
    }
  })
  test('三处备份动作全部走 buildBackupDump,不允许手写 dump 拷贝', () => {
    const src = dumpSrc()
    for (const action of ['writeEventBackup', 'writeAutoBackup', 'writeCriticalBackup']) {
      assert.ok(src.includes('buildBackupDump(rootState, state'), `${action} 必须调用 buildBackupDump 单一来源`)
    }
    // settingsState 的手写序列化在全文件只允许出现一次(buildBackupDump 内部)
    const n = (src.match(/settingsState:/g) || []).length
    assert.equal(n, 1, `settingsState 序列化出现 ${n} 次(应仅 buildBackupDump 1 次)——备份 dump 又被手写拷贝了`)
  })
  test('两套恢复路径消费必含段(写入面↔消费面对账)', () => {
    const uiRestore = read('renderer/js/components/settings/SettingsDataTab.vue') // W5 wave 1: data tab (restore paths) extracted from SettingsModal.vue
    // D6-F14: the UI restore must also consume the chips + saved-filters segments
    for (const seg of ['settingsState', 'categoryState', 'habitsState', 'todoState', 'tomatoRecords', 'planState', 'filterState']) {
      assert.ok(uiRestore.includes('b.' + seg), `SettingsModal UI 恢复未消费备份段 ${seg}——恢复后该数据会"消失"`)
    }
    // db-recovery-restore split (2026-10-24): the consumed-segment registry lives in the
    // restore family module — scan orchestrator + family concatenated.
    const mainRecovery = readAnchorSet('dbRecoveryFamily')
    for (const seg of ['todoState', 'categoryState', 'tomatoRecords']) {
      assert.ok(mainRecovery.includes(seg), `dbRecovery 启动灾备未消费备份段 ${seg}`)
    }
  })
})

describe("backup-filename-uniqueness", () => {
  const createRequire = __u12_createRequire
  const ROOT = path.resolve(import.meta.dirname, '../../..')
  const require_ = createRequire(import.meta.url)
  const backup = require_(path.join(ROOT, 'src/main/handlers/backup.js'))
  const fixUtil = require_(path.join(ROOT, 'src/main/fix-util.js'))

  const stampOf = ms => {
    const d = new Date(ms)
    const p = n => String(n).padStart(2, '0')
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
  }

  test('a taken snapshot name resolves to a -dup suffix, never a future-dated stamp', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw6-snapname-'))
    try {
      const base = Date.now()
      const stamp = stampOf(base)
      fs.writeFileSync(path.join(dir, `evt-purge-${stamp}.json`), '{}')
      const name = backup.uniqueSnapshotName(fs.existsSync.bind(fs), dir, 'evt-purge-', stamp, base)
      assert.equal(name, `evt-purge-${stamp}-dup1.json`, 'the collision resolves to the -dup1 suffix (not a +1s future stamp)')
      assert.ok(!/\.json$/.test(name.replace(/-dup\d+\.json$/, '.json')) || !name.includes(stampOf(base + 1000)), 'no future stamp minted')
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
  })

  test('same-second collisions chain -dup1, -dup2, ...; a free name is returned untouched', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw6-snapname-'))
    try {
      const base = Date.now()
      const stamp = stampOf(base)
      fs.writeFileSync(path.join(dir, `auto-${stamp}.json`), '1')
      fs.writeFileSync(path.join(dir, `auto-${stamp}-dup1.json`), '2')
      assert.equal(backup.uniqueSnapshotName(fs.existsSync.bind(fs), dir, 'auto-', stamp, base), `auto-${stamp}-dup2.json`, 'collisions chain through the dup space')
      const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw6-snapname-'))
      try {
        assert.equal(backup.uniqueSnapshotName(fs.existsSync.bind(fs), emptyDir, 'auto-', stamp, base), `auto-${stamp}.json`, 'no collision → the original name is untouched (behavior unchanged in the common case)')
      } finally { fs.rmSync(emptyDir, { recursive: true, force: true, maxRetries: 3 }) }
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
  })

  test('a -dup name never shadows a real timestamped snapshot in the GFS sort', () => {
    const base = Date.now()
    const stamp = stampOf(base)
    const dup = `auto-${stamp}-dup1.json`
    const later = `auto-${stampOf(base + 5000)}.json`
    // W10 update: backupNameTs now parses the dup's BASE stamp (autoBackup.nameToTs parity); the
    // dup→0 ranking is autoBackup.rankTs's pruning-layer semantic and stays there. The dup still
    // sorts below a later snapshot — it can never be mistaken for the newest twin in dedup
    // (newestSameTag) nor shielded in retention.
    assert.equal(fixUtil.backupNameTs(dup), fixUtil.backupNameTs(`auto-${stamp}.json`), 'dup parses to its base stamp')
    assert.equal(fixUtil.sortBackupNamesNewestFirst([dup, later])[0], later)
  })

  test('an exhausted 900-dup-name space returns null (never an already-taken name)', () => {
    const alwaysTaken = () => true
    assert.equal(backup.uniqueSnapshotName(alwaysTaken, 'C:\\dir', 'auto-', '20260925-120000', 1e12), null,
      'exhaustion must return null so the caller can report failure instead of silently overwriting an existing snapshot')
  })
})

describe("backup-name-timestamp-and-relocate-notice", () => {
  const require_ = createRequire(import.meta.url)
  const { backupNameTs, sortBackupNamesNewestFirst } = require_('../../../src/main/fix-util.js')

  /* ---- fix 1: suffixed backup names parse to their base stamp ---- */

  // W11 (2026-10-26): backupNameTs now parses stamps as LOCAL time, mirroring autoBackup.nameToTs —
  // filename stamps are local time, so the pin switches from Date.UTC to the local-time constructor.
  const BASE = new Date(2026, 9, 26, 12, 34, 56).getTime()

  test('auto-…-dup<n>.json parses to its base stamp', () => {
    assert.equal(backupNameTs('auto-20261026-123456.json'), BASE)
    assert.equal(backupNameTs('auto-20261026-123456-dup2.json'), BASE)
    assert.equal(backupNameTs('auto-20261026-123456-dup11.json'), BASE)
  })

  test('evt-<reason>-…-<epochMs>.json parses to its base stamp', () => {
    assert.equal(backupNameTs('evt-cli-20261026-123456.json'), BASE)
    assert.equal(backupNameTs('evt-pre-sync-20261026-123456-1791014096000.json'), BASE)
    assert.equal(backupNameTs('evt-pre-import-20261026-123456-1791014096543.json'), BASE)
  })

  test('junk / malformed names still parse to 0', () => {
    assert.equal(backupNameTs('garbage.json'), 0)
    assert.equal(backupNameTs('auto-20261026.json'), 0)
    assert.equal(backupNameTs('auto-20261026-123456-.json'), 0) // empty suffix must not match
  })

  test('suffixed names sort newest-first (restore list + dedup twin selection)', () => {
    const names = [
      'evt-pre-sync-20261026-123456-1791014096000.json',
      'auto-20261026-123456-dup2.json',
      'auto-20261026-130000.json', // later same-day plain auto → newest
      'auto-20261025-010101.json' // previous day → oldest
    ]
    assert.deepEqual(sortBackupNamesNewestFirst(names), [
      'auto-20261026-130000.json',
      'evt-pre-sync-20261026-123456-1791014096000.json',
      'auto-20261026-123456-dup2.json',
      'auto-20261025-010101.json'
    ])
  })

  /* ---- fix 2: light source-contract on the data:relocate success notice ---- */

  test('system.js data:relocate uses showMessageBoxSync before the relaunch timer', () => {
    const src = fs.readFileSync(require_.resolve('../../../src/main/handlers/system.js'), 'utf8')
    const syncIdx = src.indexOf('showMessageBoxSync')
    const timerIdx = src.indexOf('app.relaunch')
    assert.ok(syncIdx !== -1, 'success notice must use dialog.showMessageBoxSync (sync dialog closes on OK)')
    assert.ok(src.indexOf('dialog.showMessageBox({ type: \'info\', title: i18n.mt(\'dataLocDoneTitle\')') === -1,
      'the old async showMessageBox notice (destroyed by the relaunch timer after 400ms) must be gone')
    assert.ok(syncIdx < timerIdx, 'the sync notice must be issued BEFORE the relaunch timer is scheduled')
  })
})

describe("bridge-alias-row-put-preserves-rich-fields", () => {
  const require_ = createRequire(import.meta.url)
  const { todoToRow } = require_('../../../src/main/db-rows.js')

  // A canonical STORAGE-shape row as it arrives from taskFromDto (dto.mjs) over the bridge:
  // id/content keys, plus the rich persisted columns the mobile client pushed.
  function canonicalRow (extra = {}) {
    return {
      id: 'task-bridge-1',
      userId: null,
      content: 'bridge task',
      description: 'desc',
      complete: 0,
      completedAt: 0,
      scheduledAt: 1700000000000,
      scheduledDay: 1700000000000,
      remindAt: 1700000000000 - 600000,
      deadlineTs: 1790000000000,
      createdAt: 1699000000000,
      updatedAt: 1700000000000,
      syncTime: 1700000000000,
      deleted: 0,
      deletedAt: 0,
      categoryId: 3,
      version: 7,
      syncAuthor: 'device-a',
      priority: 2,
      sort: 42,
      status: 'update',
      focusMinutes: 25,
      difficulty: 1,
      important: 1,
      urgent: 0,
      recurGroupId: 'recur-9',
      subtasks: JSON.stringify([{ id: 's1', text: 'sub' }]),
      predecessors: JSON.stringify(['task-0']),
      imageUrls: JSON.stringify(['img.png']),
      fileAttach: JSON.stringify(['a.pdf']),
      reminders: JSON.stringify({ o: [-30], x: [1700000000000 - 900000] }),
      tz: 'Asia/Shanghai',
      ...extra
    }
  }

  test('bridge alias put: rich persisted columns survive todoToRow (no silent defaulting)', () => {
    const row = todoToRow(canonicalRow())
    assert.equal(row.subtasks, JSON.stringify([{ id: 's1', text: 'sub' }]), 'subtasks kept')
    assert.equal(row.predecessors, JSON.stringify(['task-0']), 'predecessors kept')
    assert.equal(row.reminders, JSON.stringify({ o: [-30], x: [1700000000000 - 900000] }), 'packed reminders kept verbatim')
    assert.equal(row.priority, 2, 'priority kept')
    assert.equal(row.sort, 42, 'sort kept')
    assert.equal(row.status, 'update', 'status kept')
    assert.equal(row.focusMinutes, 25, 'focus minutes (estimate) kept')
    assert.equal(row.difficulty, 1, 'difficulty kept')
    assert.equal(row.important, 1, 'important kept')
    assert.equal(row.urgent, 0, 'urgent kept')
    assert.equal(row.recurGroupId, 'recur-9', 'recurrence group kept')
    assert.equal(row.imageUrls, JSON.stringify(['img.png']), 'image urls kept')
    assert.equal(row.fileAttach, JSON.stringify(['a.pdf']), 'file attachments kept')
    assert.equal(row.tz, 'Asia/Shanghai', 'origin timezone kept')
    assert.equal(row.syncTime, 1700000000000, 'syncTime kept')
  })

  test('bridge alias put: canonical scalar columns still map (no regression to the pre-alias shape)', () => {
    const row = todoToRow(canonicalRow())
    assert.equal(row.id, 'task-bridge-1')
    assert.equal(row.content, 'bridge task')
    assert.equal(row.description, 'desc')
    assert.equal(row.scheduledAt, 1700000000000)
    assert.equal(row.remindAt, 1700000000000 - 600000)
    assert.equal(row.categoryId, 3)
    assert.equal(row.version, 7)
    assert.equal(row.syncAuthor, 'device-a')
    assert.equal(row.deadlineTs, 1790000000000)
  })

  test('bridge alias put: tombstone + handoff passthrough stays intact alongside the rich columns', () => {
    const row = todoToRow(canonicalRow({ deleted: 1, deletedAt: 1700000099999, handoffTo: 'dev-b', handoffAckedAt: 555 }))
    assert.equal(row.deleted, 1)
    assert.equal(row.deletedAt, 1700000099999)
    assert.equal(row.updatedAt, 1700000000000, 'canonical updatedAt (the winner stamp) is preserved on a tombstone row')
    assert.equal(row.handoffTo, 'dev-b')
    assert.equal(row.handoffAckedAt, 555)
  })
})

describe("bus-future-stamp-clamp", () => {
  const createRequire = __u15_createRequire
  const require_ = createRequire(import.meta.url)
  const root = require_.resolve('../../../package.json')
  const path = require_('path')
  const busMod = require_('../../../src/main/command-bus.js')
  const syncApply = require_('../../../src/main/sync-apply.js')

  const FUTURE = 4102444800000 // 2100-01-01 — far beyond any legit clock skew
  const SKEW = busMod.STAMP_SKEW_MS

  function makeBus () {
    const calls = []
    const bus = busMod.createBus((op, params) => { calls.push({ op, params }); return { ok: true } })
    return { bus, calls }
  }

  test('a forged future updateTime on todo.put is clamped (real age field, not updatedAt)', () => {
    const { bus, calls } = makeBus()
    bus.commit('todo', 'put', { taskId: 'x', updateTime: FUTURE })
    assert.equal(calls[0].op, 'upsert')
    assert.ok(Math.abs(calls[0].params.updateTime - Date.now()) < 5000,
      'future updateTime clamped to ~now, got ' + calls[0].params.updateTime)
    assert.notEqual(calls[0].params.updateTime, FUTURE)
    // input never mutated in place
  })

  test('a forged future patch.updatedAt on tomato.updateById is clamped (nested patch)', () => {
    const { bus, calls } = makeBus()
    bus.commit('tomato', 'updateById', { tomatoId: 't1', patch: { endTime: '2100-01-01 00:00:00', updatedAt: FUTURE } })
    assert.equal(calls[0].op, 'tomatoUpdateById')
    assert.ok(Math.abs(calls[0].params.patch.updatedAt - Date.now()) < 5000,
      'patch.updatedAt clamped to ~now, got ' + calls[0].params.patch.updatedAt)
    assert.equal(calls[0].params.tomatoId, 't1', 'rest of the payload preserved')
  })

  test('an in-window explicit stamp still survives verbatim on both shapes', () => {
    const { bus, calls } = makeBus()
    const peerAge = Date.now() + SKEW - 60000 // legit clock drift, inside the skew window
    bus.commit('todo', 'put', { taskId: 'a', updateTime: peerAge })
    assert.equal(calls[0].params.updateTime, peerAge)
    bus.commit('tomato', 'updateById', { tomatoId: 'b', patch: { updatedAt: peerAge } })
    assert.equal(calls[1].params.patch.updatedAt, peerAge)
  })

  test('todo.putMany array rows can no longer smuggle future stamps past the bus', () => {
    const { bus, calls } = makeBus()
    bus.commit('todo', 'putMany', [{ taskId: 'y', updateTime: FUTURE }, { taskId: 'z', updateTime: 1234567890123 }])
    assert.equal(calls[0].op, 'upsertMany')
    assert.ok(Math.abs(calls[0].params[0].updateTime - Date.now()) < 5000, 'row 0 future stamp clamped')
    assert.equal(calls[0].params[1].updateTime, 1234567890123, 'row 1 legit age preserved')
  })

  test('todo.commitBatch { rows } envelope rows are clamped, not the envelope', () => {
    const { bus, calls } = makeBus()
    bus.commit('todo', 'commitBatch', { rows: [{ taskId: 'w', updateTime: FUTURE }], version: 7 })
    assert.equal(calls[0].op, 'commitSyncBatch')
    assert.equal(calls[0].params.version, 7)
    assert.ok(Math.abs(calls[0].params.rows[0].updateTime - Date.now()) < 5000, 'envelope row clamped')
    assert.equal(calls[0].params.updateTime, undefined, 'envelope itself never stamped')
  })

  test('clampSkew normalizes a future data.updatedAt (raw-row data shapes)', () => {
    const now = Date.now()
    const row = {
      entity: 'tomato', id: 'r1', updatedAt: now + SKEW + 1000, deletedAt: 0,
      data: { tomatoId: 'r1', endTime: 'x', updatedAt: now + SKEW + 1000 }
    }
    const out = syncApply.clampSkew(row)
    assert.ok(Math.abs(out.updatedAt - Date.now()) < 5000, 'comparison key clamped')
    assert.ok(Math.abs(out.data.updatedAt - Date.now()) < 5000,
      'data.updatedAt clamped — the flush path persists it verbatim (tomatoAppendMany)')
    assert.equal(row.data.updatedAt, now + SKEW + 1000, 'input row never mutated in place')
  })

  test('clampSkew leaves in-window data.updatedAt verbatim (non-skew path intact)', () => {
    const age = 1234567890123
    const out = syncApply.clampSkew({ entity: 'plan', id: 'p1', updatedAt: age, deletedAt: 0, data: { id: 'p1', updatedAt: age } })
    assert.equal(out.updatedAt, age)
    assert.equal(out.data.updatedAt, age)
  })

  test('preserveStamp never MINTS a stamp but a forged future age is STILL clamped (documented contract)', () => {
    const { bus, calls } = makeBus()
    bus.commit('setting', 'put', { key: 'k', value: 'v' }, { preserveStamp: true })
    assert.equal(calls[0].params.updatedAt, undefined, 'no fresh stamp minted')
    bus.commit('setting', 'put', { key: 'k2', value: 'v', updatedAt: FUTURE }, { preserveStamp: true })
    assert.ok(Math.abs(calls[1].params.updatedAt - Date.now()) < 5000, 'future stamp clamped even under preserveStamp')
  })

  test('manifest drift guard: todo commands declare updateTime, the column todoToRow actually binds', () => {
    const manifest = require_(path.dirname(root) + '/src/main/command-manifest.js')
    for (const key of ['todo.put', 'todo.putMany', 'todo.commitBatch', 'todo.bump']) {
      assert.equal(manifest.COMMANDS[key].lwwField, 'updateTime', key + ' lwwField')
    }
  })
})

describe("bus-stamp-clamp-and-key-classification", () => {
  const createRequire = __u16_createRequire
  const require_ = createRequire(import.meta.url)
  const busMod = require_('../../../src/main/command-bus.js')
  const { classifyCommitKey } = require_('../../../src/main/handlers/shared.js')

  const META_ROW = { entity: 'meta', verb: 'put', lwwField: 'updatedAt', op: 'setMeta' }
  const SKEW = busMod.STAMP_SKEW_MS

  test('a forged year-2100 explicit stamp is clamped to local now', () => {
    const b = busMod.createBus(() => ({}))
    const forged = { key: 'k', value: 'v', updatedAt: 4102444800000 } // 2100-01-01
    const out = b.stampPayload(META_ROW, forged)
    assert.notEqual(out.updatedAt, 4102444800000, 'future stamp must not survive verbatim')
    assert.ok(Math.abs(out.updatedAt - Date.now()) < 5000, 'clamped to ~now, got ' + out.updatedAt)
    assert.equal(out.key, 'k', 'other payload fields preserved')
    assert.equal(forged.updatedAt, 4102444800000, 'input payload never mutated in place')
  })

  test('a stamp just past the skew boundary is clamped; just inside is preserved', () => {
    const b = busMod.createBus(() => ({}))
    const over = b.stampPayload(META_ROW, { key: 'k', updatedAt: Date.now() + SKEW + 1000 })
    assert.ok(over.updatedAt <= Date.now() + 5000, 'beyond skew → clamped')
    // Flake fix (2026-10-09): Date.now() was evaluated twice — the stamp input frozen at T1
    // was compared against an expectation computed at T2; a 1ms tick between the lines reds
    // the strict equality. Freeze ONE t and build both the input and the expectation from it.
    const t = Date.now()
    const under = b.stampPayload(META_ROW, { key: 'k', updatedAt: t + SKEW - 60000 })
    assert.equal(under.updatedAt, t + SKEW - 60000, 'within skew (legit clock drift) → verbatim')
  })

  test('preserveStamp stays verbatim for field-less payloads (main-process sync-apply path)', () => {
    const b = busMod.createBus(() => ({}))
    const p = { key: 'k', value: 'v' }
    assert.equal(b.stampPayload(META_ROW, p, { preserveStamp: true }), p, 'never touched')
    const stamped = b.stampPayload(META_ROW, { key: 'k', value: 'v' })
    assert.ok(stamped.updatedAt > 0, 'without preserveStamp the bus stamps')
  })

  test('classifyCommitKey handles all payload shapes (row / row-list / pair-array / string)', () => {
    // single row object (meta.put / setting.put)
    assert.equal(classifyCommitKey({ key: 'userKey', value: 1 }), 'userKey')
    // row-list (setting.putMany): the OLD inline ternary took payload[0] — the whole row OBJECT —
    // as "the key", which is never local → machine-local writes kicked sync rounds
    assert.equal(classifyCommitKey([{ key: 'sync.foo', value: 1 }, { key: 'x' }]), 'sync.foo')
    assert.equal(classifyCommitKey([]), undefined)
    // pair arrays (setMeta ['k','v']): payload[0] IS the key
    assert.equal(classifyCommitKey(['sync.watermark', 'v']), 'sync.watermark')
    // bare string payload (meta.delete 'someKey'): old code saw undefined → sync round for local keys
    assert.equal(classifyCommitKey('_cliStamp'), '_cliStamp')
    assert.equal(classifyCommitKey(null), undefined)
    assert.equal(classifyCommitKey(42), undefined)
  })
})

describe("capture-port-sentinel", () => {
  const require = createRequire(import.meta.url)
  const { announceCapturePort, wireCaptureDoor } = require('../../../src/main/capture-port-sentinel.js')
  const CONTRACT = require('../../../src/main/capture-endpoint/contract.cjs')

  function makeLog () {
    const lines = { error: [], warn: [], info: [] }
    return {
      lines,
      error: m => lines.error.push(String(m)),
      warn: m => lines.warn.push(String(m)),
      info: m => lines.info.push(String(m))
    }
  }

  test('the capture contract port is 7789 (the extension posts to it by default)', () => {
    assert.equal(CONTRACT.CAPTURE_PORT, 7789)
  })

  test('a door on the contract port is not a conflict: nothing is announced', () => {
    const log = makeLog()
    let notifications = 0
    const r = announceCapturePort(CONTRACT.CAPTURE_PORT, { log, showNotification: () => { notifications++; return true } })
    assert.deepEqual(r, { conflict: false, notified: false })
    assert.equal(notifications, 0)
    assert.deepEqual(log.lines.error, [])
  })

  test('a moved port announces on the error log and through the OS notification', () => {
    const log = makeLog()
    const seen = []
    const r = announceCapturePort(7790, { log, showNotification: (title, body) => { seen.push({ title, body }); return true } })
    assert.deepEqual(r, { conflict: true, notified: true })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].title, 'PickDone capture port conflict')
    assert.ok(seen[0].body.includes('Port 7789 was busy'), 'the body names the busy contract port')
    assert.ok(seen[0].body.includes('moved to 7790'), 'the body names the live port')
    assert.ok(seen[0].body.includes('Settings'), 'the body points at the remediation path')
    assert.ok(log.lines.error[0].includes('PORT CONFLICT'), 'the error log line is present (journey/CI pin)')
    assert.ok(log.lines.error[0].includes('7789') && log.lines.error[0].includes('7790'))
  })

  test('a failed OS notification degrades to warned-false, the error log still fires', () => {
    const log = makeLog()
    const r = announceCapturePort(7791, { log, showNotification: () => false })
    assert.deepEqual(r, { conflict: true, notified: false })
    assert.equal(log.lines.error.length, 1, 'the log channel is independent of the notification')
  })

  test('wireCaptureDoor pins the bound port in the log and hands it to the sentinel', () => {
    const log = makeLog()
    const doors = []
    const door = { ready: Promise.resolve(7790) }
    wireCaptureDoor(door, log)
    doors.push(door)
    return door.ready.then(() => new Promise(r => setTimeout(r, 5))).then(() => {
      assert.ok(log.lines.info[0].includes('listening on 127.0.0.1:7790'), 'the bound port is pinned in the log')
      assert.ok(log.lines.error.length >= 0) // 7790 != 7789 -> the sentinel also announced
      assert.ok(log.lines.error[0] && log.lines.error[0].includes('PORT CONFLICT'))
    })
  })

  test('wireCaptureDoor without a door, or with a never-binding door, never rejects', async () => {
    const log = makeLog()
    wireCaptureDoor(null, log)
    wireCaptureDoor({}, log) // no .ready
    const door = { ready: Promise.reject(new Error('EACCES')) }
    wireCaptureDoor(door, log)
    await new Promise(r => setTimeout(r, 5))
    assert.ok(log.lines.error.some(l => l.includes('never bound')), 'a failed bind is an error log, not an unhandled rejection')
  })
})

describe("category-ops-bottleneck", () => {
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
})

describe("cli-slot-poison-parity", () => {
  const require = createRequire(import.meta.url)
  const { tryForwardTomatoCmd } = require('../../../src/main/fix-util.js')
  const { CLI_SLOT_ABANDON_TTL_MS, seedSlotWatermark, isStaleSlotCmd } = require('../../../src/main/cli-slot-policy.js')
  const { createExternalDbWatch } = require('../../../src/main/external-db-watch.js')
  const { createSyncCmdHandler } = require('../../../src/main/cli-sync-channel.js')

  const NOW = Date.now()

  /* ---------- 1. tomato poisoned slot: consume+clear, no infinite retry ---------- */

  function mockWin () {
    const sent = []
    return { sent, win: { webContents: { send: (ch, cmd) => sent.push({ ch, cmd }) } } }
  }

  test('tomato poison: unparseable payload triggers clearCmd(null, raw) + poisoned:true, no send', () => {
    const { sent, win } = mockWin()
    const POISON = '{"seq":9,"action":"start" ' // truncated JSON — parse always fails
    const clears = []
    const st = tryForwardTomatoCmd({
      raw: POISON,
      lastTomatoCmdRaw: null, lastTomatoSeq: 8,
      getMainWindow: () => win, isLocked: () => false,
      clearCmd: (cmd, raw) => clears.push([cmd, raw]),
      now: NOW,
    })
    assert.equal(st.sent, false, 'nothing to send')
    assert.equal(st.poisoned, true, 'caller is told the slot was poisoned (warn surface)')
    assert.equal(st.lastTomatoSeq, 8, 'seq watermark untouched — nothing consumable was in the payload')
    assert.equal(sent.length, 0)
    assert.deepEqual(clears, [[null, POISON]], 'clearCmd(null, raw): the caller compare-and-deletes by exact raw value')
  })

  test('tomato poison: slot cleanup via raw compare — a newer valid command is never eaten', () => {
    // fake meta slot: poisoned raw still present → delete; a NEWER command already landed → keep
    const POISON = 'not-json-at-all'
    const NEWER = JSON.stringify({ seq: 10, at: NOW - 1000, action: 'stop' })
    const run = (slotNow) => {
      let deleted = false
      tryForwardTomatoCmd({
        raw: POISON, lastTomatoCmdRaw: null, lastTomatoSeq: 8,
        getMainWindow: () => null, // irrelevant for the poison path
        clearCmd: (cmd, raw) => { if (slotNow === raw) deleted = true },
        now: NOW,
      })
      return deleted
    }
    assert.equal(run(POISON), true, 'slot still holds the poisoned payload → cleared')
    assert.equal(run(NEWER), false, 'slot was overwritten by a newer command → cleanup must not eat it')
  })

  test('tomato poison: next poll with the slot cleared is a no-op (no retry loop)', () => {
    const POISON = '{"broken'
    let raw = POISON
    const st1 = tryForwardTomatoCmd({
      raw, lastTomatoCmdRaw: null, lastTomatoSeq: 0,
      clearCmd: (cmd, r) => { if (r === raw) raw = null }, // caller-side compare-and-delete
    })
    assert.equal(st1.poisoned, true)
    // next poll: raw is null → early untouched return, JSON.parse never re-attempted
    const st2 = tryForwardTomatoCmd({ raw, lastTomatoCmdRaw: null, lastTomatoSeq: 0 })
    assert.equal(st2.poisoned, false)
    assert.equal(st2.sent, false)
    assert.equal(raw, null, 'slot was cleared — the next poll cannot re-attempt the same parse')
  })

  /* ---------- 2. settings hot-sync: one-shot degrade on a corrupted blob ---------- */

  function fakeWatchDeps ({ meta, warnCount }) {
    const fs = require('fs')
    const realWatchFile = fs.watchFile
    let onChange = null
    fs.watchFile = (f, opts, cb) => { onChange = cb }
    fs.unwatchFile = () => {}
    const origStatSync = fs.statSync
    fs.statSync = () => ({ mtimeMs: 1000 }) // constant → stableRead agrees, mtime never "changes"
    const deps = {
      app: { getPath: () => '/tmp/fake-ud' },
      log: { info: () => {}, warn: (...a) => { warnCount.count++ } },
      dbm: { call: (op, k) => meta.has(k) ? meta.get(k) : null },
      fixUtil: require('../../../src/main/fix-util.js'),
      extWatchGate: { canPoll: () => true },
      nextWatchBaseline: (prev) => prev,
      scheduler: { reloadAll: () => {} },
      getMainWindow: () => null,
      isLocked: () => false,
      dbApi: () => ({}),
      broadcastTodosChanged: () => {},
      broadcastTomatoRecordsChanged: () => {},
      BrowserWindow: { getAllWindows: () => [] },
    }
    const w = createExternalDbWatch(deps)
    w.watchDbForExternalWrites()
    fs.watchFile = realWatchFile
    // statSync stays patched until restore() — readWatchMtime runs inside each tick against the
    // fake path; restoring early would make every tick a null read (onChange early-returns).
    return { tick: () => onChange(), restore: () => { fs.statSync = origStatSync } }
  }

  test('settings poison: corrupt blob warns ONCE, degrades, recovers after the CLI rewrites it', () => {
    const warnCount = { count: 0 }
    const meta = new Map([['db.settingsState', '{corrupt-blob']])
    const { tick, restore } = fakeWatchDeps({ meta, warnCount })
    tick() // arms baseline (forwardTomatoCmd runs → settings section parses → poison)
    assert.equal(warnCount.count, 1, 'exactly one degrade warn for the poisoned blob')
    tick()
    tick()
    assert.equal(warnCount.count, 1, 'repeated polls on the SAME payload do not re-warn (one-shot degrade)')
    // CLI rewrites the blob → parsing resumes, no new warn
    meta.set('db.settingsState', JSON.stringify({ _savedAt: NOW }))
    tick()
    assert.equal(warnCount.count, 1, 'recovered: valid blob parses, no warn')
    // a DIFFERENT corrupted payload warns again (per-distinct-payload policy)
    meta.set('db.settingsState', '{corrupt-two')
    tick()
    assert.equal(warnCount.count, 2, 'a new distinct poisoned payload surfaces once again')
    restore()
  })

  test('settings poison: healthy path still advances the watermark (no false degrade)', () => {
    const warnCount = { count: 0 }
    const meta = new Map([['db.settingsState', JSON.stringify({ _savedAt: 500 })]])
    const { tick, restore } = fakeWatchDeps({ meta, warnCount })
    tick()
    tick()
    assert.equal(warnCount.count, 0)
    restore()
  })

  /* ---------- 3. isStaleSlotCmd: one predicate, three consumers, identical verdicts ---------- */

  test('isStaleSlotCmd: exported and matches the previous hand-copied expression', () => {
    assert.equal(isStaleSlotCmd({ at: NOW - CLI_SLOT_ABANDON_TTL_MS - 1 }, NOW), true, 'stale stamped → abandon')
    assert.equal(isStaleSlotCmd({ at: NOW - 1000 }, NOW), false, 'fresh stamped → execute')
    assert.equal(isStaleSlotCmd({}, NOW), false, 'no stamp → execute-once (never guessed stale)')
    assert.equal(isStaleSlotCmd(null, NOW), false, 'null-safe')
  })

  test('the three consumers agree on the same slot state (no drift)', () => {
    const staleRaw = JSON.stringify({ seq: 5, at: NOW - CLI_SLOT_ABANDON_TTL_MS - 5, action: 'start' })
    const freshRaw = JSON.stringify({ seq: 5, at: NOW - 5, action: 'status' })
    for (const [label, raw] of [['stale', staleRaw], ['fresh', freshRaw]]) {
      const stale = isStaleSlotCmd(JSON.parse(raw), NOW)
      // seed path (tomato/sync share seedSlotWatermark)
      const abandoned = []
      const wm = seedSlotWatermark({ counter: 5, slotRaw: raw, now: NOW, onAbandon: q => abandoned.push(q.seq) })
      // runtime tomato path
      const { win } = mockWin()
      const st = tryForwardTomatoCmd({ raw, lastTomatoCmdRaw: null, lastTomatoSeq: 4, getMainWindow: () => win, isLocked: () => false, now: NOW })
      // runtime sync path
      const receipts = []
      const ch = createSyncCmdHandler({
        dispatch: () => { receipts.push('exec'); return {} }, setMeta: () => {},
        log: { warn: () => {} },
      })
      ch.forward(raw)
      if (stale) {
        assert.equal(wm, 5, label + ': seed keeps counter')
        assert.deepEqual(abandoned, [5], label + ': seed abandons')
        assert.equal(st.abandoned, true, label + ': tomato runtime abandons')
        assert.equal(st.sent, false, label + ': tomato runtime does not send')
        assert.equal(receipts.length, 0, label + ': sync runtime does not execute')
      } else {
        assert.equal(wm, 4, label + ': fresh seed → counter-1 execute-once')
        assert.deepEqual(abandoned, [], label + ': fresh seed does not abandon')
        assert.equal(st.sent, true, label + ': fresh tomato sends')
        return new Promise(r => setTimeout(r, 20)).then(() => {
          assert.deepEqual(receipts, ['exec'], label + ': fresh sync executes once')
        })
      }
    }
  })
})

describe("cli-slot-policy-and-egress-hydration", () => {
  const require = createRequire(import.meta.url)
  const { tryForwardTomatoCmd } = require('../../../src/main/fix-util.js')
  const { CLI_SLOT_ABANDON_TTL_MS, seedSlotWatermark } = require('../../../src/main/cli-slot-policy.js')
  const { seedTomatoWatermark: seedTomatoViaWatch } = require('../../../src/main/external-db-watch.js')
  const { createSyncCmdHandler } = require('../../../src/main/cli-sync-channel.js')
  const oplogFactory = require('../../../src/main/db-oplog.js')
  const { __test: boot } = require('../../../src/main/lan-sync-bootstrap.js')
  const { hydrateRow, createHydrationCache } = require('../../../src/main/sync-apply-hydrate.js')

  const NOW = Date.now()

  /* ---------- 1. runtime TTL abandon in tryForwardTomatoCmd ---------- */

  function mockWin () {
    const sent = []
    return { sent, win: { webContents: { send: (ch, cmd) => sent.push({ ch, cmd }) } } }
  }

  test('runtime forward: stale stamped command is abandoned — not sent, seq consumed, slot cleared', () => {
    const { sent, win } = mockWin()
    const cleared = []
    const st = tryForwardTomatoCmd({
      raw: JSON.stringify({ seq: 7, at: NOW - CLI_SLOT_ABANDON_TTL_MS - 1000, action: 'unpair-like' }),
      lastTomatoCmdRaw: null, lastTomatoSeq: 6,
      getMainWindow: () => win, isLocked: () => false,
      clearCmd: cmd => cleared.push(cmd.seq),
      now: NOW,
    })
    assert.equal(st.sent, false, 'stale command must NOT be forwarded')
    assert.equal(st.abandoned, true, 'reported as abandoned')
    assert.equal(sent.length, 0, 'renderer never sees the stale command')
    assert.equal(st.lastTomatoSeq, 7, 'seq IS consumed — no retry loop every poll')
    assert.equal(st.lastTomatoCmdRaw, JSON.stringify({ seq: 7, at: NOW - CLI_SLOT_ABANDON_TTL_MS - 1000, action: 'unpair-like' }), 'raw consumed')
    assert.deepEqual(cleared, [7], 'caller compare-and-delete still runs so the slot cannot replay')
  })

  test('runtime forward: fresh command still executes; no-at stamp keeps execute-once', () => {
    const { sent, win } = mockWin()
    const fresh = tryForwardTomatoCmd({
      raw: JSON.stringify({ seq: 7, at: NOW - 1000, action: 'start' }),
      lastTomatoCmdRaw: null, lastTomatoSeq: 6,
      getMainWindow: () => win, isLocked: () => false,
      now: NOW,
    })
    assert.equal(fresh.sent, true)
    assert.equal(fresh.abandoned, false)
    assert.equal(sent[0].cmd.action, 'start')

    const { sent: sent2, win: win2 } = mockWin()
    const legacy = tryForwardTomatoCmd({
      raw: JSON.stringify({ seq: 8, action: 'stop' }), // no `at` (foreign/legacy writer)
      lastTomatoCmdRaw: null, lastTomatoSeq: 7,
      getMainWindow: () => win2, isLocked: () => false,
      now: NOW,
    })
    assert.equal(legacy.sent, true, 'unstampable slot is not guessed stale — same policy as the seed')
    assert.equal(sent2[0].cmd.action, 'stop')
  })

  /* ---------- 2. shared slot policy (no duplicated TTL logic) ---------- */

  test('shared policy: single TTL constant backs seed + runtime paths', () => {
    assert.equal(typeof CLI_SLOT_ABANDON_TTL_MS, 'number')
    assert.equal(CLI_SLOT_ABANDON_TTL_MS, 60 * 1000)
  })

  function fakeMeta (initial = {}) {
    const store = new Map(Object.entries(initial))
    const deleted = []
    return {
      store, deleted,
      getMeta: k => (store.has(k) ? store.get(k) : null),
      deleteMeta: k => { deleted.push(k); store.delete(k) },
    }
  }

  test('shared policy: tomato seed and sync channel behave IDENTICALLY for the same slot state', () => {
    const stale = { cliTomatoSeq: '5', cliTomatoCmd: JSON.stringify({ seq: 5, at: NOW - CLI_SLOT_ABANDON_TTL_MS - 1, action: 'start' }) }
    const m1 = fakeMeta(stale)
    assert.equal(seedTomatoViaWatch(m1), 5, 'tomato seed: stale → counter stands')
    assert.deepEqual(m1.deleted, ['cliTomatoCmd'], 'tomato seed: stale slot compare-and-deleted')

    const fresh = { cliSyncSeq: '3', cliSyncCmd: JSON.stringify({ seq: 3, at: NOW - 1000, action: 'status' }) }
    const m2 = fakeMeta(fresh)
    const dispatchLog = []
    const ch = createSyncCmdHandler({
      dispatch: op => { dispatchLog.push(op); return {} }, setMeta: () => {},
      getMeta: m2.getMeta, deleteMeta: m2.deleteMeta, log: { warn: () => {} },
    })
    ch.forward(m2.getMeta('cliSyncCmd'))
    return new Promise(r => setTimeout(r, 20)).then(() => {
      assert.deepEqual(dispatchLog, ['syncGetStatus'], 'sync channel: fresh → execute-once preserved')
      assert.deepEqual(m2.deleted, ['cliSyncCmd'], 'sync channel: handled slot cleared')
    })
  })

  test('shared policy: seedSlotWatermark pure unit — abandon callback, fresh counter-1, malformed slot', () => {
    const abandoned = []
    // stale → counter stands + onAbandon called with the queued cmd
    assert.equal(seedSlotWatermark({
      counter: 5, slotRaw: JSON.stringify({ seq: 5, at: 1 }), now: 2 * CLI_SLOT_ABANDON_TTL_MS, onAbandon: q => abandoned.push(q.seq),
    }), 5)
    assert.deepEqual(abandoned, [5])
    // fresh → counter-1 (execute-once), no abandon
    assert.equal(seedSlotWatermark({ counter: 5, slotRaw: JSON.stringify({ seq: 5, at: 2 * CLI_SLOT_ABANDON_TTL_MS }), now: 2 * CLI_SLOT_ABANDON_TTL_MS }), 4)
    assert.deepEqual(abandoned, [5])
    // no slot / malformed / seq<counter → counter
    assert.equal(seedSlotWatermark({ counter: 9, slotRaw: null, now: 0 }), 9)
    assert.equal(seedSlotWatermark({ counter: 9, slotRaw: '{oops', now: 0 }), 9)
    assert.equal(seedSlotWatermark({ counter: 9, slotRaw: JSON.stringify({ seq: 3, at: 1 }), now: 9999 }), 9)
  })

  /* ---------- 3. tomatoMigrateFromMeta result-aware capture ---------- */

  const oplog = oplogFactory({ getDb: () => { throw new Error('getDb must not be needed for migrate capture') }, log: { warn: () => {} } })

  test('tomatoMigrateFromMeta: result 0 (steady state) emits NO phantom gc pointer', () => {
    assert.deepEqual(oplog.oplogEntriesFor('tomatoMigrateFromMeta', undefined, 0), [],
      'every CLI command runs the migrate check via open(); result 0 must not write a sync pointer')
  })

  test('tomatoMigrateFromMeta: a real migration (result > 0) still emits the gc marker', () => {
    const rows = oplog.oplogEntriesFor('tomatoMigrateFromMeta', undefined, 3)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].entity, 'tomato')
    assert.equal(rows[0].entityId, '*gc*')
  })

  /* ---------- 4. hydrateRow failure is distinguishable from a legitimate skip ---------- */

  const EMPTY_TABLES = {
    getAll: () => [], settingsRowsAll: () => [], tomatoAll: () => [],
    categoriesAllRows: () => [], planTombstones: () => [], filterTombstones: () => [],
    planAll: () => [], filterList: () => [],
  }

  test('hydrateRow: DB read failure RETHROWS with pointer context (no longer collapsed to null)', () => {
    const state = { db: { call (op) { if (op === 'getAll') throw new Error('db locked'); return [] } } }
    assert.throws(
      () => hydrateRow(state, { entity: 'todo', entityId: 't1', seq: 4, ts: 9 }, createHydrationCache(state)),
      e => e.message === 'db locked' && e.egressHydration && e.egressHydration.entity === 'todo' &&
           e.egressHydration.id === 't1' && e.egressHydration.seq === 4,
    )
  })

  test('hydrateRow: legitimate skips still return null (gc marker, unknown entity); unknown todo → tombstone (not an error)', () => {
    const state = { db: { call: () => [] } }
    const cache = createHydrationCache(state)
    assert.equal(hydrateRow(state, { entity: 'tomato', entityId: '*gc*', seq: 1, ts: 2 }, cache), null)
    assert.equal(hydrateRow(state, { entity: 'nonentity', entityId: 'x', seq: 1, ts: 2 }, cache), null)
    const tomb = hydrateRow(state, { entity: 'todo', entityId: 'unknown', seq: 1, ts: 2 }, cache)
    assert.equal(tomb.deleted, true, 'unknown-id todo hydrates as a legit tombstone — distinct from a thrown read failure')
  })

  test('getRowsSince: a failing pointer is counted into the egress report; the delta TRUNCATES at the failed seq (S2)', () => {
    let failOnes = 0 // fail only the FIRST getAll read, so exactly one pointer hits the bad read
    const state = {
      db: {
        call (op, p) {
          if (op === 'syncOplogSince') {
            return [
              { entity: 'todo', entityId: 'bad', seq: 1, ts: 5 },
              { entity: 'todo', entityId: 'ok', seq: 2, ts: 6 },
            ]
          }
          if (op === 'getAll') {
            if (failOnes++ === 0) throw new Error('hydr read boom')
            return [{ taskId: 'bad', updateTime: 5, delete: 0, deletedAt: 0 }, { taskId: 'ok', updateTime: 6, delete: 0, deletedAt: 0 }]
          }
          return EMPTY_TABLES[op] ? EMPTY_TABLES[op](p) : []
        },
      },
    }
    boot.setState(state)
    const out = boot.getRowsSince(0)
    // S2 contract: the failure is visible AND the delta truncates at the failed seq — the healthy
    // row at seq 2 is NOT pushed, because no segment may claim a toSeq covering the failed seq
    // (the receiver acks seg.toSeq at face value and the sender advances its watermark to the ack).
    assert.equal(state.egressHydrationFailures.length, 1, 'exactly one pointer counted as failed')
    const f = state.egressHydrationFailures[0]
    assert.equal(f.entity, 'todo')
    assert.match(f.error, /hydr read boom/)
    assert.equal(out && out.incompleteAtSeq, 1, 'the adapter reports the truncation point incompleteAtSeq=1')
    assert.equal(out.rows.length, 0, 'rows at/past the failed seq are never packed into a segment')
    // recovery: with the read healthy, a subsequent pass reports zero failures and pushes both
    const rows2 = boot.getRowsSince(0)
    assert.ok(Array.isArray(rows2), 'a clean pass returns plain rows again')
    assert.equal(rows2.length, 2)
    assert.deepEqual(state.egressHydrationFailures, [], 'report resets on a clean pass')
  })

  test('getRowsSince: a failure AFTER healthy rows keeps only the rows strictly BELOW the truncation point', () => {
    // Mid-window failure: the todo hydration cache makes getAll one call per pass, so the failing
    // pointer is a TOMATO at seq 2 (its tomatoAll read throws once) between healthy todos.
    let tomatoCalls = 0
    const state = {
      db: {
        call (op, p) {
          if (op === 'syncOplogSince') {
            return [
              { entity: 'todo', entityId: 'a', seq: 1, ts: 5 },
              { entity: 'tomato', entityId: 'tb', seq: 2, ts: 6 },
              { entity: 'todo', entityId: 'c', seq: 3, ts: 7 },
            ]
          }
          if (op === 'getAll') {
            return [{ taskId: 'a', updateTime: 5, delete: 0, deletedAt: 0 }, { taskId: 'c', updateTime: 7, delete: 0, deletedAt: 0 }]
          }
          if (op === 'tomatoAll') {
            if (tomatoCalls++ === 0) throw new Error('hydr read boom 2')
            return []
          }
          return EMPTY_TABLES[op] ? EMPTY_TABLES[op](p) : []
        },
      },
    }
    boot.setState(state)
    const out = boot.getRowsSince(0)
    assert.equal(out.incompleteAtSeq, 2, 'the first failed seq is the truncation point')
    assert.equal(out.rows.length, 1, 'only rows strictly below the failed seq are pushed')
    assert.equal(out.rows[0].id, 'a')
    assert.equal(state.egressHydrationFailures.length, 1)
  })
})

describe("cli-slot-ttl-and-flush-ack-containment", () => {
  const require = createRequire(import.meta.url)
  const { seedTomatoWatermark, CLI_SLOT_ABANDON_TTL_MS } = require('../../../src/main/external-db-watch.js')
  const { createSyncCmdHandler } = require('../../../src/main/cli-sync-channel.js')
  const { createQuitAckTracker, awaitFlushAcks, POLL_MS } = require('../../../src/main/quit-ack.js')

  const NOW = Date.now()

  function fakeMeta (initial = {}) {
    const store = new Map(Object.entries(initial))
    const deleted = []
    return {
      store,
      deleted,
      getMeta: k => (store.has(k) ? store.get(k) : null),
      setMeta: (k, v) => store.set(k, v),
      deleteMeta: k => { deleted.push(k); store.delete(k) },
    }
  }

  test('tomato seed: fresh queued command at the counter still executes once (counter-1 seed kept)', () => {
    const m = fakeMeta({
      cliTomatoSeq: '5',
      cliTomatoCmd: JSON.stringify({ seq: 5, at: NOW - 1000, action: 'start' }),
    })
    const seed = seedTomatoWatermark(m)
    assert.equal(seed, 4, 'fresh queued command seeds counter-1 so the forward path executes it once')
    assert.deepEqual(m.deleted, [], 'fresh command slot is NOT deleted')
  })

  test('tomato seed: stale queued command is abandoned — counter watermark stands and the slot is deleted', () => {
    const m = fakeMeta({
      cliTomatoSeq: '5',
      cliTomatoCmd: JSON.stringify({ seq: 5, at: NOW - CLI_SLOT_ABANDON_TTL_MS - 1000, action: 'start' }),
    })
    const seed = seedTomatoWatermark(m)
    assert.equal(seed, 5, 'abandoned command must NOT seed counter-1 (would replay it)')
    assert.deepEqual(m.deleted, ['cliTomatoCmd'], 'abandoned slot is released')
  })

  test('tomato seed: abandonment is compare-and-delete — a newer command in the slot survives', () => {
    const m = fakeMeta({
      cliTomatoSeq: '5',
      cliTomatoCmd: JSON.stringify({ seq: 6, at: NOW, action: 'stop' }),
    })
    const seed = seedTomatoWatermark(m)
    assert.equal(seed, 5, 'seq 6 > counter is left to the normal forward path')
    assert.deepEqual(m.deleted, [], 'newer command never eaten by the seed cleanup')
  })

  test('tomato seed: no queued slot / malformed slot → plain counter watermark', () => {
    assert.equal(seedTomatoWatermark(fakeMeta({ cliTomatoSeq: '9' })), 9)
    assert.equal(seedTomatoWatermark(fakeMeta({
      cliTomatoSeq: '9',
      cliTomatoCmd: '{not json',
    })), 9)
    assert.equal(seedTomatoWatermark(fakeMeta()), 0)
  })

  test('tomato seed: slot WITHOUT an at stamp keeps execute-once (only CLI-stamped stale slots are abandoned)', () => {
    const m = fakeMeta({
      cliTomatoSeq: '5',
      cliTomatoCmd: JSON.stringify({ seq: 5, action: 'start' }), // no `at`
    })
    assert.equal(seedTomatoWatermark(m), 4, 'unstampable slot is not guessed stale — crash-recovery preserved')
    assert.deepEqual(m.deleted, [])
  })

  test('sync channel: stale queued command at the counter is not handled and its slot is cleared', async () => {
    const m = fakeMeta({
      cliSyncSeq: '3',
      cliSyncCmd: JSON.stringify({ seq: 3, at: NOW - CLI_SLOT_ABANDON_TTL_MS - 1000, action: 'unpair' }),
    })
    const dispatchLog = []
    const ch = createSyncCmdHandler({
      dispatch: (op) => { dispatchLog.push(op); return {} },
      setMeta: () => {},
      getMeta: m.getMeta,
      deleteMeta: m.deleteMeta,
      log: { warn: () => {} },
    })
    ch.forward(m.getMeta('cliSyncCmd'))
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual(dispatchLog, [], 'abandoned unpair must NOT execute (secret rotation with nobody home)')
    assert.deepEqual(m.deleted, ['cliSyncCmd'], 'abandoned slot released so it cannot seed counter-1 again')
    // a genuinely new command still flows
    m.setMeta('cliSyncCmd', JSON.stringify({ seq: 4, at: Date.now(), action: 'status' }))
    ch.forward(m.getMeta('cliSyncCmd'))
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual(dispatchLog, ['syncGetStatus'], 'fresh commands unaffected by the TTL')
  })

  test('sync channel: fresh queued command at the counter still executes once after restart', async () => {
    const m = fakeMeta({
      cliSyncSeq: '3',
      cliSyncCmd: JSON.stringify({ seq: 3, at: NOW - 1000, action: 'status' }),
    })
    const dispatchLog = []
    const ch = createSyncCmdHandler({
      dispatch: (op) => { dispatchLog.push(op); return {} },
      setMeta: () => {},
      getMeta: m.getMeta,
      deleteMeta: m.deleteMeta,
      log: { warn: () => {} },
    })
    ch.forward(m.getMeta('cliSyncCmd'))
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual(dispatchLog, ['syncGetStatus'], 'crash-between-write-and-handle still gets execute-once')
    assert.deepEqual(m.deleted, ['cliSyncCmd'], 'handled slot cleared by clearHandledSlot')
  })

  test('awaitFlushAcks: a throwing flushMain is contained — no uncaughtException, onDone still runs', async () => {
    const tracker = createQuitAckTracker()
    tracker.beginRound(0, tracker.nextToken()) // zero live windows → immediate fast path
    let done = false
    awaitFlushAcks({
      tracker,
      capMs: 100,
      pollMs: 5,
      flushMain: () => { throw new Error('flush exploded mid-teardown') },
      onDone: () => { done = true },
    })
    await new Promise(r => setTimeout(r, POLL_MS + 30))
    assert.equal(done, true, 'teardown continues after flushMain throws')
  })

  test('awaitFlushAcks: happy path unchanged — flushMain called exactly once on allAcked', async () => {
    const tracker = createQuitAckTracker()
    const token = tracker.nextToken()
    tracker.beginRound(1, token)
    let calls = 0
    awaitFlushAcks({ tracker, capMs: 500, pollMs: 5, flushMain: () => { calls++ } })
    await new Promise(r => setTimeout(r, 10))
    tracker.ack(token, 1)
    await new Promise(r => setTimeout(r, 30))
    assert.equal(calls, 1)
  })
})

describe("close-behavior", () => {
  const readFileSync = __u22_readFileSync
  const join = __u22_join
  const require = createRequire(import.meta.url)
  const { isCloseToTray, shouldShowTrayNotice, closeIntent } = require('../../../src/main/close-behavior.js')
  const srcRoot = join(fileURLToPath(import.meta.url), '..', '..', '..', '..')

  test('isCloseToTray: default (missing key) means tray-minimize', () => {
    assert.equal(isCloseToTray({}), true)
    assert.equal(isCloseToTray({ closeActionMinimize: true }), true)
    assert.equal(isCloseToTray(null), true) // unreadable config must not turn X into a quit
    assert.equal(isCloseToTray({ closeActionMinimize: false }), false)
  })

  test('shouldShowTrayNotice: fires once, only on the tray path', () => {
    assert.equal(shouldShowTrayNotice({}), true) // first close-to-tray
    assert.equal(shouldShowTrayNotice({ closeTrayNotified: true }), false) // never repeats
    assert.equal(shouldShowTrayNotice({ closeActionMinimize: false, closeTrayNotified: false }), false) // quitting, not tray
    assert.equal(shouldShowTrayNotice({ closeActionMinimize: false, closeTrayNotified: true }), false)
  })

  test('closeIntent: quit already in flight → the window closes for real', () => {
    assert.equal(closeIntent({ quitByUser: true, closeToTray: true }), 'close')
    assert.equal(closeIntent({ quitByUser: true, closeToTray: false }), 'close')
  })

  test('closeIntent: tray mode (default) hides — 0.1.0 behavior unchanged', () => {
    assert.equal(closeIntent({ quitByUser: false, closeToTray: true }), 'hide')
  })

  test('closeIntent: exit mode routes X through the user-quit chain (F1)', () => {
    // The onboarding step-4 / Settings→General promise is "X quits the app"; the pre-F1
    // else-branch destroyed the window while window-all-closed stayed resident instead.
    assert.equal(closeIntent({ quitByUser: false, closeToTray: false }), 'quit')
  })

  test('windows.js preventDefaults BEFORE requestUserQuit, and index.js passes the chain', () => {
    const winSrc = readFileSync(join(srcRoot, 'src', 'main', 'windows.js'), 'utf8')
    // Strip line comments before ordering assertions: a prose mention of requestUserQuit() in a
    // comment (the LIVE-VERIFIED note) must not fake an earlier call site (2026-10-22 anchor fix).
    const winCode = winSrc.replace(/\/\/.*$/gm, '')
    assert.ok(winCode.includes('closeBehavior.closeIntent('), 'close handler consults closeIntent')
    const quitIdx = winCode.indexOf("intent === 'quit'")
    const pdIdx = winCode.indexOf('e.preventDefault()', quitIdx)
    const rqIdx = winCode.indexOf('requestUserQuit()', quitIdx)
    assert.ok(quitIdx !== -1 && pdIdx !== -1 && rqIdx !== -1, 'quit branch present in the close handler')
    assert.ok(pdIdx < rqIdx, 'preventDefault precedes the quit chain call (window survives the confirm)')
    const idxSrc = readFileSync(join(srcRoot, 'src', 'main', 'index.js'), 'utf8')
    assert.ok(/requestUserQuit:\s*quitFromTray/.test(idxSrc), 'index.js wires requestUserQuit to the guarded quitFromTray chain')
  })

  test('taskbar thumbar fallback no longer borrows the tray QUIT label', () => {
    const tbSrc = readFileSync(join(srcRoot, 'src', 'main', 'tomato-taskbar.js'), 'utf8')
    assert.ok(!tbSrc.includes("mt('trayQuit')"), 'thumbar tooltip must not reuse the tray-quit (app exit) vocabulary')
    assert.ok(tbSrc.includes('thumbarGiveUpFocus') && tbSrc.includes('thumbarGiveUpRest'), 'phase-aware give-up fallback in place')
  })
})

describe("config-proto-pollution-and-local-key-mirror", () => {
  const createRequire = __u23_createRequire
  const require_ = createRequire(import.meta.url)

  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'd6-sec-proto-'))

  // F9: config-store with a temp config dir (no electron needed — __setConfigDir)
  const configStore = require_('../../../src/main/config-store.js')
  configStore.__setConfigDir(TMP)

  test('writeConfig drops an own __proto__ patch key instead of polluting Object.prototype', () => {
    // JSON.parse creates __proto__ as an OWN data property (the pollution vector); object literals cannot
    const patch = JSON.parse('{"__proto__":{"polluted":"yes"},"appLocale":"en","constructor":{"prototype":{"x":1}}}')
    const c = configStore.writeConfig(patch)
    assert.equal(c.appLocale, 'en', 'legit keys still land')
    assert.equal(({}).polluted, undefined, 'Object.prototype must stay clean')
    assert.equal(({}).x, undefined, 'constructor.prototype vector must stay clean')
    assert.equal(configStore.readConfig().polluted, undefined, 'nothing persisted under a polluted prototype')
    assert.equal(configStore.readConfig().appLocale, 'en')
    // own __proto__ must not survive as a data key in the JSON either
    const onDisk = JSON.parse(fs.readFileSync(path.join(TMP, 'config.json'), 'utf8'))
    assert.equal(Object.getOwnPropertyNames(onDisk).includes('__proto__'), false)
  })

  test('writeConfig still merges over existing state (regression guard for the safe merge)', () => {
    configStore.writeConfig({ d6extra: 'v1' })
    assert.equal(configStore.readConfig().d6extra, 'v1')
    assert.equal(configStore.readConfig().appLocale, 'en', 'earlier keys survive the merge')
    assert.ok(configStore.readConfig().shortcutKeySettings, 'defaults fill still intact')
  })

  // F9: the notify-settings-updated IPC route (renderer-controlled patch object)
  const settingsHandlers = require_('../../../src/main/handlers/settings.js')
  test('notify-settings-updated sanitizes a __proto__-bearing renderer patch before writeConfig', () => {
    const written = []
    const MAINWC = { id: 'main' }
    const api = settingsHandlers({
      readConfig: () => ({ shortcutKeySettings: {} }),
      writeConfig: patch => { written.push(patch); return { shortcutKeySettings: {} } },
      app: { setLoginItemSettings () {} },
      getMainWindow: () => ({ webContents: MAINWC, isDestroyed: () => false }),
      applyShortcuts () {},
      rebuildTrayMenu () {},
      getTray: null
    })
    const patch = JSON.parse('{"__proto__":{"polluted":"yes"},"securityLockPassword":"x","theme":"dark"}')
    api['notify-settings-updated']({ sender: MAINWC }, patch)
    assert.equal(written.length, 1)
    // 2026-09-22 main-ipc-1: the dangerous-key strip became PER-SENDER. The main window legitimately
    // writes the security keys through this channel (SettingsModal.saveLockPassword rides
    // settings/update), so the blanket strip is narrowed to auxiliary (float) senders — which is
    // also where the P2 threat lived ({enableSecurityLock:false} from a trapped float silently
    // killed the lock). The __proto__ de-fanging is unchanged for EVERY sender.
    let clean = written[0]
    assert.equal(({}).polluted, undefined, 'Object.prototype must stay clean')
    assert.equal(clean.theme, 'dark', 'legit keys still land')
    assert.equal(clean.securityLockPassword, 'x', 'main window keeps the lock-password write surface (settings-page save)')
    // impersonate the float sender (the handler checks tomatoFloat.isSelfSender at call time)
    const tomatoFloat = require_('../../../src/main/tomato-float.js')
    const realSelf = tomatoFloat.isSelfSender
    tomatoFloat.isSelfSender = () => true
    try { api['notify-settings-updated']({ sender: { id: 'float' } }, patch) } finally { tomatoFloat.isSelfSender = realSelf }
    clean = written[1]
    assert.equal('securityLockPassword' in clean, false, 'security keys still stripped for auxiliary (float) senders')
    assert.equal(({}).polluted, undefined, 'prototype stays clean for auxiliary senders too')
  })

  // F10: manifest mirror vs sync-apply authoritative filters
  const manifest = require_('../../../src/main/command-manifest.js')
  const syncApply = require_('../../../src/main/sync-apply.js')
  const gate = require_('../../../cli/check-command-bus.cjs')

  test('gate checkLocalKeyMirror passes for the real manifest vs real sync-apply filters', () => {
    const problems = []
    assert.equal(gate.checkLocalKeyMirror(m => problems.push(m), syncApply), true)
    assert.deepEqual(problems, [])
    // direct comparison over the gate corpus too (belt and braces)
    for (const k of gate.MIRROR_KEY_CORPUS) {
      assert.equal(
        !!manifest.isMachineLocalMetaKey(k), !!syncApply.isMachineLocalMetaKey(k),
        `meta key "${k}" classified differently by manifest mirror vs sync-apply`)
      assert.equal(
        !!manifest.isMachineLocalSettingKey(k), !!syncApply.isMachineLocalSettingKey(k),
        `setting key "${k}" classified differently by manifest mirror vs sync-apply`)
    }
  })

  test('the migration keys the round-3 sync-apply fix added are LOCAL in BOTH filters', () => {
    for (const k of ['schemaVersion', 'dayPlanState', 'dayPlanState.bak']) {
      assert.equal(syncApply.isMachineLocalMetaKey(k), true, `sync-apply must block "${k}"`)
      assert.equal(manifest.isMachineLocalMetaKey(k), true, `manifest mirror must agree on "${k}"`)
    }
  })

  test('checkLocalKeyMirror REPORTS drift when a filter diverges (gate negative self-test)', () => {
    const problems = []
    const badMod = { isMachineLocalMetaKey: k => k === 'schemaVersion' ? false : syncApply.isMachineLocalMetaKey(k), isMachineLocalSettingKey: syncApply.isMachineLocalSettingKey }
    assert.equal(gate.checkLocalKeyMirror(m => problems.push(m), badMod), false)
    assert.ok(problems.some(p => p.includes('schemaVersion')), 'drift on a corpus key is reported')
    // a diverging mirror on a NON-corpus key stays invisible to the corpus check (documents scope)
    assert.equal(typeof badMod.isMachineLocalMetaKey, 'function')
  })
})

describe("config-store-lock-timeout-no-quarantine", () => {
  const require_ = createRequire(import.meta.url)
  const cfg = require_('../../../src/main/config-store.js')

  test('sustained EBUSY on a healthy config.json does NOT quarantine it — write gate only', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd14-c3-'))
    cfg.__setConfigDir(dir)
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ locale: 'zh', winBounds: { width: 800 } }), 'utf8')
    const origRead = fs.readFileSync
    fs.readFileSync = (p, enc) => {
      if (String(p).endsWith('config.json')) {
        const e = new Error('EBUSY: resource busy'); e.code = 'EBUSY'
        throw e
      }
      return origRead(p, enc)
    }
    try {
      const c = cfg.readConfig()
      assert.deepEqual(Object.keys(c), ['shortcutKeySettings'], 'defaults returned for the session')
      assert.ok(!fs.existsSync(path.join(dir, 'config.json.bad')), 'a lock TIMEOUT is not corruption: the healthy file was never renamed aside (red before the fix: quarantined after ~150ms)')
      assert.ok(fs.existsSync(path.join(dir, 'config.json')), 'config.json still in place')
      assert.equal(cfg.isReadFailed(), true, 'writes gated off so the on-disk config cannot be clobbered')
      // a later successful read clears the gate and reads the INTACT config
      fs.readFileSync = origRead
      const c2 = cfg.readConfig()
      assert.equal(c2.locale, 'zh', 'real config survives the sustained lock')
      assert.equal(cfg.isReadFailed(), false)
    } finally { fs.readFileSync = origRead }
  })
})
