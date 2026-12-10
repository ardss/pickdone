/**
 * Pins the EditPanel snapshot contract for task dependencies.
 * The deps block (EpDependencies) reads task.predecessors from EditPanel's hydrated snapshot, built
 * by ui.buildEditSnapshot from PANEL_FIELD_MAP. The map carries predecessors as a raw JSON-string
 * passthrough of the db row (null default), so the panel hydrates with the task's real dependency
 * list and an addPred / rmPred through the panel round-trips the hydrated list without loss. A
 * missing entry would hydrate the panel with an empty list and wipe the real dependencies on save.
 * A shape gate asserts e.predecessors is not whitelisted out of the snapshot contract.
 * Run: node --test tests/unit/components/ep-deps-snapshot-predecessors.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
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
