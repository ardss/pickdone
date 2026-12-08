/*
 * Unit tests for renderer/js/utils/editPanelRemoteSync.js — the EditPanel remote-update guard:
 * the single-source panel snapshot vocabulary (PANEL_FIELD_MAP), the stable content
 * fingerprint over core + list-style fields (shape-normalized digest tolerant of BOTH
 * vocabularies: parsed arrays on the panel side, raw JSON strings on the store row side), the
 * material-change verdict (own-save echo and updateTime-identical rows are 'none'), and the
 * verified-absence check that keeps the auto-close guard from slamming the panel during a
 * store reload. Dependency-free pure module.
 * Run: node --test tests/unit/utils/editpanel-remote-sync.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PANEL_FIELD_MAP, FINGERPRINT_PANEL_KEYS, listFieldDigest, contentFingerprint, shouldRefreshRemote, taskAbsentIn } from '../../../renderer/js/utils/editPanelRemoteSync.js'

const panelRow = over => ({
  title: 'Task', desc: 'hello', dateTs: 1000, remindTs: 0, priority: 0, important: 0,
  categoryId: 0, repeatId: null, deadlineTs: 0, ...over
})
const rawRow = over => ({
  taskContent: 'Task', taskDescribe: 'hello', todoTime: 1000, reminderTime: 0, priority: 0,
  important: 0, categoryId: 0, repeatId: null, deadlineTs: 0, updateTime: 5, ...over
})

test('the snapshot vocabulary is single-source: every fingerprint key rides PANEL_FIELD_MAP', () => {
  for (const key of FINGERPRINT_PANEL_KEYS) {
    assert.ok(PANEL_FIELD_MAP.some(([panelKey]) => panelKey === key), `fingerprint key ${key} must exist in PANEL_FIELD_MAP`)
  }
  const mapKeys = PANEL_FIELD_MAP.map(([k]) => k)
  assert.ok(mapKeys.includes('deadlineTs') && mapKeys.includes('priority') && mapKeys.includes('predecessors'),
    'the round-6/P0/exp-modules fields stay in the vocabulary')
})

test('contentFingerprint reads BOTH vocabularies: panel snapshot keys and raw store-row keys', () => {
  const fromPanel = contentFingerprint(panelRow({}))
  const fromRow = contentFingerprint(rawRow({}))
  assert.equal(fromPanel, fromRow, 'an identical task fingerprints identically in either shape')
  assert.ok(fromPanel.includes('title=Task'))
  assert.notEqual(contentFingerprint(panelRow({ title: 'Other' })), fromPanel)
})

test('missing fields normalize to the snapshot defaults, so pristine rows fingerprint as the panel default', () => {
  // A browser-shim row without priority/important: the row is treated as priority 0 (the
  // snapshot default), not fingerprinted as an empty field.
  const bare = { taskContent: 'T', taskDescribe: '', todoTime: 0 }
  const panelDefault = contentFingerprint(panelRow({ title: 'T', desc: '', dateTs: 0 }))
  assert.equal(contentFingerprint(bare), panelDefault, 'P1 2026-10-01: pristine re-hydrates are not peer edits')
  assert.equal(contentFingerprint(null), '')
  assert.equal(contentFingerprint('nope'), '')
})

test('list-style fields digest shape-normalized: parsed arrays and raw JSON strings agree', () => {
  const arr = [{ text: 'sub', checked: false }]
  assert.equal(listFieldDigest(arr), listFieldDigest(JSON.stringify(arr)), 'panel array === row JSON string')
  assert.equal(listFieldDigest(undefined), '')
  assert.equal(listFieldDigest(null), '')
  assert.equal(listFieldDigest(''), '')
  assert.equal(listFieldDigest('[]'), '', 'an empty list digest is empty')
  assert.equal(listFieldDigest([]), '')
  assert.equal(listFieldDigest('not json'), 'raw:not json', 'unparseable non-empty strings digest raw')
  assert.equal(listFieldDigest({ b: 1, a: 2 }), listFieldDigest({ a: 2, b: 1 }), 'object keys sort (legacy key order differences match)')
})

test('a peer edit that only touches subtasks/attachments/reminders is a material change', () => {
  const base = contentFingerprint(panelRow({ sublist: [{ text: 'a', checked: false }] }))
  const inbound = rawRow({ updateTime: 6, subtasks: JSON.stringify([{ text: 'a', checked: true }]) })
  assert.equal(shouldRefreshRemote({ baseFingerprint: base, baseUpdateTime: 5, row: inbound }), 'changed',
    'the subtask checkbox flip changes the digest even with all 9 core fields equal')
})

test('shouldRefreshRemote verdicts: no row, same updateTime, own-save echo, and real peer edits', () => {
  const base = contentFingerprint(panelRow({}))
  assert.equal(shouldRefreshRemote({ baseFingerprint: base, baseUpdateTime: 5, row: null }), 'none')
  assert.equal(shouldRefreshRemote({ baseFingerprint: base, baseUpdateTime: 5, row: 'str' }), 'none')
  assert.equal(shouldRefreshRemote({ baseFingerprint: base, baseUpdateTime: 5, row: rawRow({ updateTime: 5 }) }), 'none',
    'identical updateTime short-circuits')
  assert.equal(shouldRefreshRemote({ baseFingerprint: base, baseUpdateTime: 5, row: rawRow({ updateTime: 6 }) }), 'none',
    'the own-save echo (same content, new stamp) is not a peer edit')
  assert.equal(shouldRefreshRemote({ baseFingerprint: base, baseUpdateTime: 5, row: rawRow({ updateTime: 6, taskContent: 'Peer edit' }) }), 'changed')
  assert.equal(shouldRefreshRemote({ baseFingerprint: base, baseUpdateTime: 5, row: rawRow({ updateTime: 6, deadlineTs: 777 }) }), 'changed',
    'w33 P2: a deadline-only peer edit is material')
  assert.equal(shouldRefreshRemote({ baseFingerprint: base, baseUpdateTime: 5, row: rawRow({ updateTime: 6, repeatId: 'rp1' }) }), 'changed',
    'J3 P2: a repeatId stamp is material')
})

test('taskAbsentIn requires BOTH lists readable and checks the recycle bin too', () => {
  assert.equal(taskAbsentIn({ todoList: [{ taskId: 1 }], recycleList: [] }, 1), false, 'present in the active list')
  assert.equal(taskAbsentIn({ todoList: [], recycleList: [{ taskId: 1 }] }, 1), false, 'present in the recycle bin')
  assert.equal(taskAbsentIn({ todoList: [{ taskId: 2 }], recycleList: [{ taskId: 3 }] }, 1), true, 'verifiably absent')
  assert.equal(taskAbsentIn({ todoList: null, recycleList: [] }, 1), false, 'unreadable lists -> treated as present (guard never closes the panel)')
  assert.equal(taskAbsentIn(null, 1), false)
  assert.equal(taskAbsentIn({ todoList: [], recycleList: [] }, null), false, 'no taskId -> not an absence verdict')
})
