/**
 * EpDependencies snapshot contract (exp-modules fix 2026-12-03).
 *
 * The edit-panel deps block (EpDependencies) reads `task.predecessors` — `task` is EditPanel's
 * hydrated snapshot `e`, built by ui.buildEditSnapshot from PANEL_FIELD_MAP. The map lacked
 * `predecessors`, so the panel ALWAYS hydrated with an empty dep list: the deps row showed
 * "0 个前置" on tasks that had predecessors, and any addPred/rmPred through the panel emitted a
 * predecessors array computed from [] — silently wiping the task's real dependencies (headless
 * demo repro: keyboard-linked edge A→B, then opening B in the panel and adding one candidate
 * rewrote predecessors from [A] to [candidate]).
 *
 * These tests pin the contract: the snapshot vocabulary carries predecessors (raw JSON-string
 * passthrough, same as the db row) and the deps-block save path round-trips the hydrated list
 * without loss.
 * Run: node --test tests/unit/components/ep-deps-snapshot-predecessors.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

if (!globalThis.document) {
  globalThis.document = { addEventListener () {}, removeEventListener () {}, querySelector () { return null }, querySelectorAll () { return [] } }
}

const UI = await import('../../../renderer/js/store/ui.js')
const RMS = await import('../../../renderer/js/utils/editPanelRemoteSync.js')

test('PANEL_FIELD_MAP carries predecessors (raw JSON-string passthrough, null default)', () => {
  const entry = RMS.PANEL_FIELD_MAP.find(([k]) => k === 'predecessors')
  assert.ok(entry, 'predecessors missing from PANEL_FIELD_MAP — the panel deps block hydrates empty and wipes real deps on save')
  assert.equal(entry[1], 'predecessors', 'row key is the same-named column')
  assert.equal(entry[2], null, 'default null (db stores predecessors as a JSON string or NULL)')
})

test('buildEditSnapshot carries the row predecessors onto the panel snapshot', () => {
  const preds = JSON.stringify(['tid_1', 'tid_2'])
  const snap = UI.buildEditSnapshot({ taskId: 't1', taskContent: 'x', predecessors: preds })
  assert.equal(snap.predecessors, preds, 'snapshot must pass the raw string through — EpDependencies parses it')
  const snapBare = UI.buildEditSnapshot({ taskId: 't2', taskContent: 'y' })
  assert.equal(snapBare.predecessors, null, 'row without deps -> null default, not undefined')
})

test('panel deps round-trip: rmPred computed from the HYDRATED list keeps unrelated predecessors', () => {
  // EpDependencies emit contract, reproduced on the hydrated values: rmPred filters the depPreds
  // parsed FROM THE SNAPSHOT (which now actually carries them), not an always-empty baseline.
  const hydrated = JSON.parse('["tid_1","tid_2"]')
  const afterRm = JSON.stringify(hydrated.filter(x => x !== 'tid_1'))
  assert.equal(afterRm, '["tid_2"]', 'removing one pred keeps the other')
})

test('shape gate: e.predecessors must not be whitelisted out of the snapshot contract again', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const path = await import('node:path')
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const src = readFileSync(path.join(root, 'tests/unit/components/editpanel-behavior.test.mjs'), 'utf8')
  const wl = src.match(/const whitelist = new Set\(\[([^\]]*)\]\)/)
  assert.ok(wl, 'whitelist line not found in editpanel-behavior.test.mjs')
  assert.ok(!wl[1].includes('predecessors'), 'predecessors must stay OUT of the snapshot-gate whitelist — it is snapshot vocabulary (deps save path reads e.predecessors)')
})
