/*
 * Unit tests for src/main/db/recovery-attachments.cjs — attachment-loss visibility across
 * the JSON-restore chain: key derivation from a snapshot's todoState rows, the sidecar
 * manifest contract, the missing-files report against a (faked) files dir, and the
 * never-blocking restore entry. Pure Node; the fs module is injected per call.
 * Run: node --test tests/unit/main/recovery-attachments-report.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
const require = createRequire(import.meta.url)
const createAttachmentLoss = require('../../../src/main/db/recovery-attachments.cjs')

const parseSegment = (v) => (v == null ? null : v)
const logWarn = () => {}
const make = (over = {}) => createAttachmentLoss({ parseSegment, logWarn, criticalBackupPath: ud => path.join(ud, 'critical-state-backup.json'), ...over })

const rowWith = fields => ({ image: fields.image ? JSON.stringify(fields.image) : undefined, files: fields.files ? JSON.stringify(fields.files) : undefined })

const snapshot = rows => ({ backup: { todoState: { todoList: rows, recycleList: [] } } })

test('localAttachmentKeysFromTodoRows collects deduped basenames from todoList + recycleList', () => {
  const att = make()
  const raw = snapshot([
    rowWith({ image: [{ url: 'local://7_1_a.png' }] }),
    rowWith({ files: [{ url: 'local://sub/dir/8_2_b.pdf' }, { url: 'local://7_1_a.png' }] })
  ])
  raw.backup.todoState.recycleList = [rowWith({ image: [{ url: 'local:///9_3_c%20d.png' }] })]
  assert.deepEqual(att.localAttachmentKeysFromTodoRows(raw), ['7_1_a.png', '8_2_b.pdf', '9_3_c d.png'], 'path parts are stripped to the basename and %xx decoded')
})

test('localAttachmentKeysFromTodoRows ignores non-local urls, junk rows and a missing todoState segment', () => {
  const att = make()
  const raw = snapshot([
    rowWith({ image: [{ url: 'https://elsewhere/x.png' }, { url: 'not-a-string' }, null] }),
    { image: 'not-json', files: JSON.stringify('not-an-array') },
    null
  ])
  assert.deepEqual(att.localAttachmentKeysFromTodoRows(raw), [])
  const att2 = make({ parseSegment: () => null }) // restore gate refused the segment
  assert.deepEqual(att2.localAttachmentKeysFromTodoRows(snapshot([rowWith({ image: [{ url: 'local://a.png' }] })])), [])
  assert.deepEqual(att2.localAttachmentKeysFromTodoRows(null), [])
})

test('missingAttachmentsAfterRestore returns null without a filesDir and reports checked vs missing', () => {
  const att = make()
  assert.equal(att.missingAttachmentsAfterRestore(snapshot([]), null), null, 'no files dir -> report skipped')
  assert.equal(att.missingAttachmentsAfterRestore(snapshot([]), 42), null)
  const raw = snapshot([rowWith({ image: [{ url: 'local://have.png' }, { url: 'local://gone.png' }] })])
  const fsMod = { existsSync: p => path.basename(String(p)) === 'have.png' }
  const rep = att.missingAttachmentsAfterRestore(raw, 'C:/files', fsMod)
  assert.equal(rep.checked, 2)
  assert.deepEqual(rep.missing, ['gone.png'])
})

test('missingAttachmentsAfterRestore prefers the snapshot manifest entries when present', () => {
  const att = make()
  const raw = { backup: { attachments: { entries: [{ key: 'dir/m-manifest.png' }, { key: '' }, { url: 'not-a-key' }] }, todoState: { todoList: [rowWith({ image: [{ url: 'local://from-rows.png' }] })] } } }
  const fsMod = { existsSync: () => false }
  const rep = att.missingAttachmentsAfterRestore(raw, 'C:/files', fsMod)
  assert.deepEqual(rep.missing, ['m-manifest.png'], 'the dump inventory wins; empty keys are dropped; rows are not consulted')
})

test('missingAttachmentsAfterRestore maps an existsSync throw to missing and survives a broken raw', () => {
  const att = make()
  const fsMod = { existsSync: () => { throw new Error('permission denied') } }
  const rep = att.missingAttachmentsAfterRestore(snapshot([rowWith({ image: [{ url: 'local://x.png' }] })]), 'C:/files', fsMod)
  assert.deepEqual(rep, { checked: 1, missing: ['x.png'] })
  assert.deepEqual(att.missingAttachmentsAfterRestore({ backup: { todoState: 'not-a-segment-shape' } }, 'C:/files', { existsSync: () => true }), { checked: 0, missing: [] })
})

test('attachmentManifestPathFor places att-manifest-<base> beside the backup file', () => {
  const att = make()
  const p = att.attachmentManifestPathFor('C:/ud/backups/snap-2026.json')
  assert.equal(path.basename(p), 'att-manifest-snap-2026.json')
  assert.equal(path.basename(path.dirname(p)), 'backups')
  assert.equal(att.attachmentManifestPathFor(''), path.join('.', 'att-manifest-'))
})

test('readAttachmentManifestSidecar reads the sidecar JSON and nulls out on absence or corruption', () => {
  const att = make()
  const realFs = { readFileSync: (p) => { if (String(p).endsWith('att-manifest-good.json')) return '{"entries":[]}'; throw new Error('no file') } }
  assert.deepEqual(att.readAttachmentManifestSidecar('C:/x/att-manifest-good.json', realFs), { entries: [] })
  assert.equal(att.readAttachmentManifestSidecar('C:/x/missing.json', realFs), null)
  const bad = { readFileSync: () => '{not json' }
  assert.equal(att.readAttachmentManifestSidecar('C:/x/att-manifest-bad.json', bad), null)
})

test('reportMissingAfterRestore prefers the critical backup sidecar and mutates the result with a capped log', () => {
  const warns = []
  const fs = require('node:fs')
  const os = require('node:os')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'att-report-'))
  try {
    const filesDir = path.join(dir, 'files')
    fs.mkdirSync(filesDir)
    fs.writeFileSync(path.join(filesDir, 'have.png'), 'x')
    const backupPath = path.join(dir, 'critical-state-backup.json')
    fs.writeFileSync(path.join(dir, 'att-manifest-critical-state-backup.json'),
      JSON.stringify({ entries: [{ key: 'miss-1.png' }, { key: 'have.png' }] }))
    const att = make({ logWarn: m => warns.push(m), criticalBackupPath: () => backupPath })
    const raw = snapshot([rowWith({ image: [{ url: 'local://from-raw.png' }] })])
    const result = {}
    att.reportMissingAfterRestore(result, raw, dir, filesDir)
    assert.deepEqual(result.missingAttachments, ['miss-1.png'], 'the sidecar inventory wins over raw-row derivation; only truly absent files are reported')
    assert.equal(warns.length, 1)
    assert.ok(warns[0].includes('1/2 attachment file(s)'))

    // More than five missing files: the log head is capped with an ellipsis, the result is complete.
    warns.length = 0
    const big = { entries: [] }
    for (let i = 0; i < 7; i++) big.entries.push({ key: `m${i}.png` })
    fs.writeFileSync(path.join(dir, 'att-manifest-critical-state-backup.json'), JSON.stringify(big))
    const result2 = {}
    att.reportMissingAfterRestore(result2, raw, dir, filesDir)
    assert.equal(result2.missingAttachments.length, 7)
    assert.ok(warns[0].includes(', …'), 'the head is capped at five plus an ellipsis')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('reportMissingAfterRestore never throws and never touches a clean restore', () => {
  const warns = []
  const fs = require('node:fs')
  const os = require('node:os')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'att-clean-'))
  try {
    const filesDir = path.join(dir, 'files')
    fs.mkdirSync(filesDir)
    fs.writeFileSync(path.join(filesDir, 'present.png'), 'x')
    const att = make({ logWarn: m => warns.push(m) }) // no sidecar file anywhere
    const result = {}
    att.reportMissingAfterRestore(result, snapshot([rowWith({ image: [{ url: 'local://present.png' }] })]), dir, filesDir)
    assert.equal(result.missingAttachments, undefined, 'nothing missing -> no mutation, no log')
    assert.equal(warns.length, 0)
    const attBoom = make({ criticalBackupPath: () => { throw new Error('path exploded') } })
    attBoom.reportMissingAfterRestore({}, snapshot([]), dir, filesDir)
    attBoom.reportMissingAfterRestore(null, null, null, null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
