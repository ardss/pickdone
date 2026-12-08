/**
 * Setting a repeat rule from the edit panel stamps the open task:
 *  1) RepeatModal.generate stamps the TEMPLATE task with the group repeatId (the template IS the
 *     series' first instance — effectiveDates excludes its own day);
 *  2) repeatId is part of FINGERPRINT_FIELDS, so the panel's inbound-change guard classifies the
 *     stamp as a change and re-hydrates (the repeat row shows 规则/删除 instead of 设置重复).
 * Run: node --test tests/unit/renderer/repeat-template-stamped-and-panel-rehydrate.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

test('generate stamps the template task with the group repeatId', () => {
  const src = read('renderer/js/components/RepeatModal.vue')
  assert.match(src,
    /todo\/updateTodoFields', \{ taskId: tpl\.taskId, patch: \{ repeatId \} \}/,
    'template task must join the repeat group it anchors')
})

test('repeatId is part of the panel fingerprint so the open panel re-hydrates on the stamp', async () => {
  const src = read('renderer/js/utils/editPanelRemoteSync.js')
  assert.match(src, /\['repeatId', 'repeatId'\]/, 'fingerprint vocabulary includes repeatId')
  const mod = await import('file://' + path.join(ROOT, 'renderer/js/utils/editPanelRemoteSync.js').replace(/\\/g, '/'))
  assert.ok(mod.FINGERPRINT_PANEL_KEYS.includes('repeatId'),
    'exported key set (shape-consistency contract) includes repeatId')
})

test('end-to-end verdict — a row stamped with repeatId is "changed" vs a baseline without it', async () => {
  const mod = await import('file://' + path.join(ROOT, 'renderer/js/utils/editPanelRemoteSync.js').replace(/\\/g, '/'))
  const base = { title: 't', desc: '', dateTs: 1000, remindTs: 0, priority: 0, important: 0, categoryId: 0, repeatId: null }
  const baseFingerprint = mod.contentFingerprint(base)
  assert.equal(
    mod.shouldRefreshRemote({ baseFingerprint, baseUpdateTime: 1, row: { title: 't', taskContent: 't', todoTime: 1000, reminderTime: 0, priority: 0, important: 0, categoryId: 0, repeatId: 'repeat_x1', updateTime: 2 } }),
    'changed',
    'panel must classify the template stamp as a material change and re-hydrate')
  assert.equal(
    mod.shouldRefreshRemote({ baseFingerprint, baseUpdateTime: 1, row: { title: 't', taskContent: 't', todoTime: 1000, reminderTime: 0, priority: 0, important: 0, categoryId: 0, repeatId: null, updateTime: 2 } }),
    'none',
    'unrelated updates without a repeatId change stay non-material')
})
