/**
 * CalendarView.tbDrop chip undo & race serialization:
 * 1. Cross-day drop of a task with an existing chip on Monday (09:00) onto Tuesday (14:00):
 *    - syncChip serializes behind updateTodoFields' enqueueChipSync(rowChipSync), so no duplicate
 *      cal_* chip is created.
 *    - chipUndo records Monday (the actual pre-move day derived from dayPlans before the move,
 *      even though allPlans() entries lack a .day property), so Undo restores the chip to Monday
 *      09:00 instead of teleporting it back onto Tuesday.
 * 2. Fast Undo invoked while apply() / syncChip() is still in-flight waits for apply to settle
 *    and cleanly reverts the newly created chip instead of skipping revertChip().
 *
 * Run: node --test tests/unit/renderer/calendar-tbdrop-chip-undo-sync.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CAL_SFC = path.join(ROOT, 'renderer/js/views/CalendarView.vue')

if (!globalThis.Event) {
  globalThis.Event = class Event { constructor (type) { this.type = type } }
}
if (!globalThis.window.dispatchEvent) globalThis.window.dispatchEvent = () => true

const core = await import('../../../renderer/js/utils/core.js')
const { crossDayMovePatch, crossDayRevertPatch } = await import('../../../renderer/js/utils/crossDayMove.js')
const { localDayKey } = await import('../../../shared/date-key.mjs')
const { enqueueChipSync } = await import('../../../renderer/js/store/helpers/planChips.js')
const { tbSlotTs } = await import('../../../renderer/js/utils/calendarBuckets.js')
const { pollUntil } = await import('../../support/poll.mjs')
const { today0, dayStart, dayShift } = await import('../../../renderer/js/utils/todayBounds.js')

function loadCalendar (deps) {
  const src = readFileSync(CAL_SFC, 'utf8')
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, 'CalendarView.vue <script> block not found')
  const code = m[1]
    .replace(/^\s*import\s+.*$/gm, '')
    .replace(/\bas\s+any\b/g, '')
    .replace(/:\s*any(?=[\s,)\]=;])/g, '')
    .replace(/export\s+default\s*\{/, 'return {')
  const names = Object.keys(deps)
  const prelude = names.map(n => `const ${n} = deps[${JSON.stringify(n)}]`).join('\n')
  return new Function('deps', prelude + '\n' + code)(deps)
}

function makeFakeDayPlans (initialRows, { delayMs = 0 } = {}) {
  const rows = initialRows.map(r => ({ ...r }))
  const wait = () => delayMs ? new Promise(r => setTimeout(r, delayMs)) : Promise.resolve()
  return {
    rows,
    // Matches real dayPlans.allPlans(): entries carry ONLY { mm, id }, NO .day property.
    async allPlans () {
      await wait()
      const plans = {}
      for (const r of rows) {
        if (!plans[r.day]) plans[r.day] = {}
        if (!Array.isArray(plans[r.day][r.taskId])) plans[r.day][r.taskId] = []
        plans[r.day][r.taskId].push({ mm: r.mm, id: r.id })
      }
      return plans
    },
    async updateChip (id, day, mm) {
      await wait()
      const hit = rows.find(r => r.id === id)
      if (hit) { hit.day = day; hit.mm = mm }
      return hit
    },
    async addChips (chips) {
      await wait()
      for (const c of chips) rows.push({ ...c })
      return chips.map(c => c.id)
    },
    async removeChips (ids) {
      await wait()
      for (let i = rows.length - 1; i >= 0; i--) {
        if (ids.includes(rows[i].id)) rows.splice(i, 1)
      }
    },
    async moveTaskChips (taskId, fromDay, toDay) {
      await wait()
      if (!fromDay || !toDay || fromDay === toDay) return 0
      let n = 0
      for (const r of rows) {
        if (r.taskId === taskId && r.day === fromDay) { r.day = toDay; n++ }
      }
      return n
    }
  }
}

test('cross-day tbDrop serializes with rowChipSync (no duplicate cal_* chip) and Undo restores pre-move day', async () => {
  const monTs = new Date(2026, 4, 4, 0, 0, 0, 0).getTime() // 2026-05-04
  const tueTs = new Date(2026, 4, 5, 0, 0, 0, 0).getTime() // 2026-05-05
  const monKey = localDayKey(monTs)
  const tueKey = localDayKey(tueTs)

  const fakeDayPlans = makeFakeDayPlans([
    { id: 'chip_mon_1', taskId: 'tid_cal_1', day: monKey, mm: '09:00' }
  ], { delayMs: 8 })

  let capturedUndo = null
  const calDef = loadCalendar({
    dayjs: core.dayjs,
    safeSet: () => {},
    FMT: core.FMT,
    taskContextMenu: () => {},
    moveWithUndo: (vm, opts) => { capturedUndo = opts; opts.apply() },
    crossDayMovePatch,
    crossDayRevertPatch,
    dayPlans: fakeDayPlans,
    enqueueChipSync,
    localDayKey,
    ensureFullCalendar: () => Promise.resolve(),
    fmtMonth: () => '',
    fmtDate: d => d.format('YYYY-MM-DD'),
    fmtFull: () => '',
    wdLabel: () => '',
    buildCalendarOptions: () => ({}),
    weekGridStart: () => monTs,
    today0,
    dayStart,
    dayShift,
    buildTbBuckets: () => new Map(),
    tbBucketGet: () => [],
    tbSlotTs,
    indexById: () => new Map(),
    inCursorWindow: () => true,
    TB_HOURS: [],
    LUNAR: () => Promise.resolve({}),
    roleButtonActivate: fn => fn
  })

  const task = {
    taskId: 'tid_cal_1',
    taskContent: 'Move me',
    dayStart: monTs,
    todoTime: tbSlotTs(monTs, 9),
    complete: false
  }
  let storedRow = { ...task }

  const ctx = {
    tbDragTask: task,
    taskById: new Map([[task.taskId, task]]),
    $t: k => k,
    $store: {
      dispatch: async (action, { taskId, patch }) => {
        if (action !== 'todo/updateTodoFields') return
        const prevDay = storedRow.dayStart
        storedRow = { ...storedRow, ...patch }
        // Mirror real store/todo.js: un-awaited enqueueChipSync(rowChipSync)
        enqueueChipSync(taskId, async () => {
          const from = prevDay ? localDayKey(prevDay) : null
          const to = storedRow.dayStart ? localDayKey(storedRow.dayStart) : null
          if (from && to && from !== to) await fakeDayPlans.moveTaskChips(taskId, from, to)
        })
        return storedRow
      }
    }
  }

  await calDef.methods.tbDrop.call(ctx, tueTs, 14, null)
  assert.ok(capturedUndo, 'moveWithUndo registered apply/revert')
  // Wait for apply + serialized chip sync to finish: the end of the sync is observed, not guessed
  // with a fixed sleep (under load the 8ms steps of the fake take longer than any fixed wait).
  await pollUntil(() => fakeDayPlans.rows[0] && fakeDayPlans.rows[0].mm === '14:00', { label: 'the moved chip synced' })

  assert.equal(fakeDayPlans.rows.length, 1, 'no duplicate cal_* chip created during rowChipSync race')
  assert.deepEqual(fakeDayPlans.rows[0], {
    id: 'chip_mon_1',
    taskId: 'tid_cal_1',
    day: tueKey,
    mm: '14:00'
  }, 'existing chip moved to Tuesday 14:00')

  // Now Undo the move: chip must return to MONDAY 09:00 (not stay on Tuesday!)
  await capturedUndo.revert()
  assert.equal(fakeDayPlans.rows.length, 1)
  assert.deepEqual(fakeDayPlans.rows[0], {
    id: 'chip_mon_1',
    taskId: 'tid_cal_1',
    day: monKey,
    mm: '09:00'
  }, 'Undo restores chip to its actual pre-move day (Monday) and original time (09:00)')
})

test('fast Undo during in-flight tbDrop waits for apply/syncChip and removes newly created cal_* chip', async () => {
  const monTs = new Date(2026, 4, 4, 0, 0, 0, 0).getTime()
  const tueTs = new Date(2026, 4, 5, 0, 0, 0, 0).getTime()
  const fakeDayPlans = makeFakeDayPlans([], { delayMs: 12 })

  let capturedUndo = null
  const calDef = loadCalendar({
    dayjs: core.dayjs,
    safeSet: () => {},
    FMT: core.FMT,
    taskContextMenu: () => {},
    moveWithUndo: (vm, opts) => { capturedUndo = opts; opts.apply() },
    crossDayMovePatch,
    crossDayRevertPatch,
    dayPlans: fakeDayPlans,
    enqueueChipSync,
    localDayKey,
    ensureFullCalendar: () => Promise.resolve(),
    fmtMonth: () => '',
    fmtDate: d => d.format('YYYY-MM-DD'),
    fmtFull: () => '',
    wdLabel: () => '',
    buildCalendarOptions: () => ({}),
    weekGridStart: () => monTs,
    today0,
    dayStart,
    dayShift,
    buildTbBuckets: () => new Map(),
    tbBucketGet: () => [],
    tbSlotTs,
    indexById: () => new Map(),
    inCursorWindow: () => true,
    TB_HOURS: [],
    LUNAR: () => Promise.resolve({}),
    roleButtonActivate: fn => fn
  })

  const task = { taskId: 'tid_cal_2', taskContent: 'No prior chip', dayStart: monTs, todoTime: monTs, complete: false }
  const ctx = {
    tbDragTask: task,
    taskById: new Map([[task.taskId, task]]),
    $t: k => k,
    $store: {
      dispatch: async () => ({ ...task })
    }
  }

  await calDef.methods.tbDrop.call(ctx, tueTs, 11, null)
  // Trigger Undo IMMEDIATELY (0ms later), while apply's slow syncChip is still in-flight!
  await capturedUndo.revert()

  assert.equal(fakeDayPlans.rows.length, 0, 'fast Undo must wait for syncChip and remove the newly created cal_* chip')
})
