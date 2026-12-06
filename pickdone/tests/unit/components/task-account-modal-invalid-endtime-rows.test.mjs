/**
 * [W85 F1] TaskAccountModal ledger skips records without a usable endTime.
 *
 * The records computed used to pass rows with a missing/NaN endTime straight into the
 * `b.endTime - a.endTime` DESC sort (NaN comparisons → undefined order) and rendered them as
 * "Invalid Date" rows. They are now filtered out with the same `!endTs` caliber as metrics.js /
 * chartModels.js. The .vue script block is evaluated with the loadSFC harness family.
 *
 * Run: node --test tests/unit/components/task-account-modal-invalid-endtime-rows.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const dayjs = (await import('dayjs')).default
const { splitRecordStart } = await import('../../../renderer/js/utils/recordAnchor.js')

function loadSFC (rel, inject = {}) {
  const src = read(rel)
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, rel + ': <script> block not found')
  const code = m[1]
    .replace(/^\s*import\s+.*$\n?/gm, '')
    .replace(/export\s+default\s*\{/, 'return {')
  const names = Object.keys(inject)
  return new Function(...names, code)(...names.map(k => inject[k]))
}

const Comp = loadSFC('renderer/js/components/TaskAccountModal.vue', {
  dayjs,
  FMT: { date: 'YYYY-MM-DD', cnDate: 'MMM D' },
  splitRecordStart,
  FOCUS_MAX_MINUTES: 600,
  dialogA11y: {},
  roleButtonActivate: () => {}
})

const DAY0 = +dayjs().startOf('day')
const rec = (id, endTs, dur = 25) => ({ tomatoId: id, focusTaskId: 't1', endTime: endTs, focusDuration: dur, restDuration: 5, succeed: true })

function ctxWith (list) {
  // taskId is a computed on the component; outside Vue the computed must be reachable as a plain
  // property of the call context (records reads this.taskId), hence the getter.
  return {
    get taskId () { return 't1' },
    $store: {
      state: {
        ui: { accountTaskId: 't1' },
        todo: { todoList: [{ taskId: 't1' }] },
        tomato: { tomatoRecordList: list }
      }
    }
  }
}

test('rows without a usable endTime are dropped from the ledger (no NaN sort, no Invalid Date)', () => {
  const good1 = rec('g1', DAY0 + 20 * 3600 * 1000)
  const good2 = rec('g2', DAY0 + 10 * 3600 * 1000)
  const bad = [
    { tomatoId: 'b1', focusTaskId: 't1', endTime: undefined, focusDuration: 25 },
    { tomatoId: 'b2', focusTaskId: 't1', endTime: NaN, focusDuration: 25 },
    { tomatoId: 'b3', focusTaskId: 't1', endTime: 0, focusDuration: 25 }
  ]
  const records = Comp.computed.records.call(ctxWith([bad[0], good1, bad[1], good2, bad[2]]))
  assert.deepEqual(records.map(r => r.tomatoId), ['g1', 'g2'], 'invalid rows skipped, valid rows sorted DESC')
  assert.ok(records[0].endTime > records[1].endTime, 'DESC order intact (NaN poisoning removed)')
  for (const r of records) {
    assert.ok(Number.isFinite(new Date(r.endTime).getTime()), 'every rendered row has a real date')
    const label = Comp.methods.fmtDate.call({}, r)
    assert.ok(label && !String(label).includes('Invalid'), 'fmtDate renders a real date, never "Invalid Date"')
  }
  const totalCtx = ctxWith([good1, ...bad])
  const total = Comp.computed.records.call(totalCtx).filter(r => !r.abandoned).length // actualTotal caliber
  assert.equal(total, 1, 'total counts only usable rows')
})

test('valid rows of the task are untouched by the guard', () => {
  const good = rec('g1', DAY0 + 20 * 3600 * 1000)
  const records = Comp.computed.records.call(ctxWith([good]))
  assert.equal(records.length, 1)
  assert.equal(records[0].dur, 25)
  assert.equal(records[0].rest, 5)
})
