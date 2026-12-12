/**
 * DayRail.onDrop routes task rescheduling through crossDayMovePatch so reminders anchored to the
 * old day re-anchor onto the dropped day instead of staying orphaned on an expired day. An
 * unscheduled task gets dayStart + todoTime without invented reminders.
 * Run: node --test tests/unit/renderer/dayrail-drop-crossday-reminders.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const dayjs = (await import('dayjs')).default
const { crossDayMovePatch } = await import('../../../renderer/js/utils/crossDayMove.js')
const { today0, dayShift, dayStart } = await import('../../../renderer/js/utils/todayBounds.js')
const { localDayKey } = await import('../../../shared/date-key.mjs')
const plansUtil = await import('../../../renderer/js/components/day-rail/plans.js')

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

const DayRail = loadSFC('renderer/js/components/DayRail.vue', {
  dayStart,
  FMT: { date: 'YYYY-MM-DD' },
  dayjs,
  FOCUS_INPUT_MAX_MINUTES: 600,
  localDayKey,
  toggleCompleteWithUndo: () => {},
  removeWithUndo: () => {},
  taskContextMenu: () => {},
  overlapsTaskDayRecord: () => false,
  dayPlans: {
    addChips: () => Promise.resolve([]),
    updateChip: () => Promise.resolve()
  },
  dayPlannedLoad: () => 0,
  loadLevel: () => '',
  getEstimate: () => 1,
  mmToHHmm: () => '00:00',
  today0,
  dayShift,
  crossDayMovePatch,
  roleButtonActivate: fn => fn,
  broadcastHoverTask: () => {},
  migratePlansShape: plansUtil.migratePlansShape,
  collectUsedPlanIds: plansUtil.collectUsedPlanIds,
  bucketPlansByHour: plansUtil.bucketPlansByHour,
  applyDropToPlans: plansUtil.applyDropToPlans,
  collectPruneKeepKeys: plansUtil.collectPruneKeepKeys,
  prunePlansInPlace: plansUtil.prunePlansInPlace,
  V1_CSS: '',
  minToDate: () => null,
  dateToMin: () => 0,
  hhmmToMin: () => 0,
  railMinuteFromRect: () => 0,
  entryCardTimestamps: () => ({ startTs: 0, endTs: 0 }),
  buildEditDraft: () => null,
  buildCreateDraft: () => null,
  buildCreatedRecord: () => ({}),
  entryCandidates: () => [],
  buildRailSegs: () => [],
  watchRailWidth: () => () => {}
})

function dropEvent (taskId) {
  return {
    preventDefault () {},
    dataTransfer: { getData: k => (k === 'text/plain' ? taskId : '') }
  }
}

test('DayRail.onDrop re-anchors old-day reminderTime and reminderExtra onto the dropped day', () => {
  const yesterday = new Date(2026, 4, 3, 0, 0, 0, 0).getTime()
  const today = new Date(2026, 4, 4, 0, 0, 0, 0).getTime()
  const nextWeek = new Date(2026, 4, 10, 10, 0, 0, 0).getTime()

  const yest0830 = new Date(2026, 4, 3, 8, 30, 0, 0).getTime()
  const yest0800 = new Date(2026, 4, 3, 8, 0, 0, 0).getTime()
  const today0830 = new Date(2026, 4, 4, 8, 30, 0, 0).getTime()
  const today0800 = new Date(2026, 4, 4, 8, 0, 0, 0).getTime()
  const today1400 = new Date(2026, 4, 4, 14, 0, 0, 0).getTime()

  const task = {
    taskId: 'tid_overdue_1',
    taskContent: 'Overdue with reminders',
    dayStart: yesterday,
    todoTime: new Date(2026, 4, 3, 9, 0, 0, 0).getTime(),
    reminderTime: yest0830,
    reminderExtra: [yest0800, nextWeek],
    complete: false
  }
  const dispatches = []
  const ctx = {
    today: '2026-05-04',
    plans: {},
    dragOverHour: 14,
    _dragPlan: null,
    taskById: new Map([[task.taskId, task]]),
    hourLabel: DayRail.methods.hourLabel,
    reportPlanFail: () => {},
    _onPlansChanged: () => {},
    $store: {
      dispatch: (type, payload) => { dispatches.push({ type, payload }); return Promise.resolve() }
    }
  }

  DayRail.methods.onDrop.call(ctx, 14, dropEvent(task.taskId))

  assert.equal(dispatches.length, 1)
  assert.equal(dispatches[0].type, 'todo/updateTodoFields')
  const { patch } = dispatches[0].payload
  assert.equal(patch.dayStart, today, 'dayStart moved to dropped day')
  assert.equal(patch.todoTime, today1400, 'todoTime set to dropped hour slot 14:00')
  assert.equal(patch.reminderTime, today0830, 'main reminder re-anchored to dropped day keeping 08:30 wall clock')
  assert.deepEqual(patch.reminderExtra, [today0800, nextWeek], 'old-day extra reminder re-anchored; unrelated future reminder preserved')
  assert.equal(patch.status, 'update')
})

test('DayRail.onDrop on an unscheduled task sets dayStart and todoTime without inventing reminders', () => {
  const today = new Date(2026, 4, 4, 0, 0, 0, 0).getTime()
  const today1000 = new Date(2026, 4, 4, 10, 0, 0, 0).getTime()
  const task = {
    taskId: 'tid_inbox_1',
    taskContent: 'Inbox task',
    dayStart: 0,
    todoTime: 0,
    reminderTime: 0,
    reminderExtra: [],
    complete: false
  }
  const dispatches = []
  const ctx = {
    today: '2026-05-04',
    plans: {},
    dragOverHour: 10,
    _dragPlan: null,
    taskById: new Map([[task.taskId, task]]),
    hourLabel: DayRail.methods.hourLabel,
    reportPlanFail: () => {},
    _onPlansChanged: () => {},
    $store: {
      dispatch: (type, payload) => { dispatches.push({ type, payload }); return Promise.resolve() }
    }
  }

  DayRail.methods.onDrop.call(ctx, 10, dropEvent(task.taskId))

  assert.equal(dispatches.length, 1)
  const { patch } = dispatches[0].payload
  assert.equal(patch.dayStart, today)
  assert.equal(patch.todoTime, today1000)
  assert.equal('reminderTime' in patch, false, 'no phantom reminderTime added')
  assert.equal('reminderExtra' in patch, false, 'no phantom reminderExtra added')
})
