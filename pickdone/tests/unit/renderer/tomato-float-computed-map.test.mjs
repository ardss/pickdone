/**
 * TomatoFloatPage's extracted computed map (views/tomatoFloatComputed.js) — every derived value
 * the float window renders, called per-computed on a fake component instance exactly the way
 * Vue evaluates them (chained computeds like knobIcon/ringPct/phaseText read sibling results
 * that the test derives through the real map, not through hand-copied flags).
 *
 * Pinned behavior: phase flags, the J3 stop glyph, the abandon-confirm forward clock, the
 * [w19] null-remaining ring guard, the [W72-F1] beads overflow marker, noise chip list,
 * task pool slice/truncation ([D14-A7]/[W9]).
 *
 * Run: node --test tests/unit/renderer/tomato-float-computed-map.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'

/* the taskPool fallback reads window.dayjs — alias window to globalThis so the test can stub it */
globalThis.window = globalThis

const { tomatoFloatComputed } = await import('../../../renderer/js/views/tomatoFloatComputed.js')
const { NOISES } = await import('../../../renderer/js/utils/mediaRegistry.js')

const KEYS = []
const $t = (k, p) => { KEYS.push([k, p]); return k }

/** A fake instance: plain fields + $t + the store slice the map reads. */
function inst ({ st = null, remaining = null, now = Date.now(), abandoning = false, running = null, settings = {}, todo = {} } = {}) {
  return {
    st, remaining, now, abandoning,
    $t,
    $store: {
      getters: { 'tomatoAnnounce/primaryRunning': running },
      state: { settings, todo }
    }
  }
}

/* derive the sibling computeds through the REAL map, mirroring Vue's evaluation order */
function withDerived (ctx) {
  ctx.working = tomatoFloatComputed.working.call(ctx)
  ctx.resting = tomatoFloatComputed.resting.call(ctx)
  ctx.isIdle = tomatoFloatComputed.isIdle.call(ctx)
  ctx.focusedMinText = tomatoFloatComputed.focusedMinText.call(ctx)
  return ctx
}

test('working/resting/isIdle read st.status; a null st is all-false', () => {
  const map = tomatoFloatComputed
  assert.equal(map.working.call({ st: { status: 'startTomatoTime' } }), true)
  assert.equal(map.working.call({ st: { status: 'startRestTime' } }), false)
  assert.equal(map.resting.call({ st: { status: 'startRestTime' } }), true)
  assert.equal(map.resting.call({ st: { status: 'startTomatoTime' } }), false)
  assert.equal(map.isIdle.call({ st: { status: 'default' } }), true)
  assert.equal(map.isIdle.call({ st: { status: 'startTomatoTime' } }), false)
  const none = { st: null }
  assert.equal(map.working.call(none), false)
  assert.equal(map.resting.call(none), false)
  assert.equal(map.isIdle.call(none), false)
  assert.equal(map.canPickTask.call({ st: null, isIdle: false }), false)
  assert.equal(map.canPickTask.call({ isIdle: true }), true, 'ready = footer is "start now"')
})

test('remoteRun/remoteClock read the live announce getter through the store', () => {
  // freeze the clock for the exact remainder (remainSecOfAnnounce defaults to Date.now())
  const realNow = Date.now
  const NOW = 1700000000000
  Date.now = () => NOW
  try {
    const v = { status: 'running', startedAt: NOW - 65000, plannedSec: 3600 } // 65s into 60min
    const ctx = inst({ st: { status: 'default' }, running: v })
    assert.equal(tomatoFloatComputed.remoteRun.call(ctx), v)
    assert.equal(tomatoFloatComputed.remoteClock.call(ctx), '58:55',
      '3535s remaining renders as the remote mm:ss clock')
    const idle = inst({ running: { status: 'idle' } })
    assert.equal(tomatoFloatComputed.remoteClock.call(idle), '00:00',
      'a non-running announce has no remainder (remainSecOfAnnounce = 0)')
  } finally {
    Date.now = realNow
  }
})

test('clock shows --:-- before the first tick and mm:ss afterwards', () => {
  const map = tomatoFloatComputed
  assert.equal(map.clock.call({ remaining: null }), '--:--')
  assert.equal(map.clock.call({ remaining: 65 }), '01:05')
  assert.equal(map.clock.call({ remaining: 0 }), '00:00')
})

test('knobIcon: a running phase wears the stop glyph, idle wears the start glyph (J3)', () => {
  const map = tomatoFloatComputed
  const working = withDerived(inst({ st: { status: 'startTomatoTime' } }))
  assert.equal(map.knobIcon.call(working), '■')
  const resting = withDerived(inst({ st: { status: 'startRestTime' } }))
  assert.equal(map.knobIcon.call(resting), '■')
  const ready = withDerived(inst({ st: { status: 'default' } }))
  assert.equal(map.knobIcon.call(ready), '▶')
})

test('focusedMinText counts focused minutes; not-working or unstarted reads 0', () => {
  const map = tomatoFloatComputed
  const now = Date.now()
  assert.equal(map.focusedMinText.call({ st: { startedAt: now - 125000 }, working: true }), '2')
  assert.equal(map.focusedMinText.call({ st: { startedAt: now }, working: true }), '0', 'just started = 0')
  assert.equal(map.focusedMinText.call({ st: { startedAt: 0 }, working: true }), '0')
  assert.equal(map.focusedMinText.call({ st: { startedAt: now - 60000 }, working: false }), '0')
})

test('displayClock: the abandon confirm forward-counts the focused time, otherwise the countdown shows', () => {
  const map = tomatoFloatComputed
  const now = Date.now()
  const abandoning = withDerived({ st: { status: 'startTomatoTime', startedAt: now - 65000 }, now, abandoning: true, clock: '23:00' })
  assert.equal(map.displayClock.call(abandoning), '01:05', 'forward "focused for" clock')
  const normal = withDerived({ st: { status: 'startTomatoTime', startedAt: now - 65000 }, now, abandoning: false, clock: '23:00' })
  assert.equal(map.displayClock.call(normal), '23:00')
  const abandonNotWorking = withDerived({ st: { status: 'default' }, now, abandoning: true, working: false, clock: '--:--' })
  assert.equal(map.displayClock.call(abandonNotWorking), '--:--')
})

test('phaseText picks the right copy for confirm/focus/rest/ready', () => {
  const map = tomatoFloatComputed
  const confirm = withDerived(inst({ st: { status: 'startTomatoTime', startedAt: Date.now() - 120000 }, abandoning: true }))
  KEYS.length = 0
  assert.equal(map.phaseText.call(confirm), 'statsB.TomatoFloatPage.focusMinShort')
  assert.deepEqual(KEYS, [['statsB.TomatoFloatPage.focusMinShort', { n: '2' }]],
    'the confirm copy interpolates the live focused minutes')
  const focus = withDerived(inst({ st: { status: 'startTomatoTime' } }))
  assert.equal(map.phaseText.call(focus), 'statsP.TomatoFloatPage.phaseFocus')
  const rest = withDerived(inst({ st: { status: 'startRestTime' } }))
  assert.equal(map.phaseText.call(rest), 'statsP.TomatoFloatPage.phaseRest')
  const ready = withDerived(inst({ st: { status: 'default' } }))
  assert.equal(map.phaseText.call(ready), 'statsP.TomatoFloatPage.phaseReady')
})

test('ringPct: remaining/total ratio per phase, clamped 0..100, null-remaining reads full ([w19])', () => {
  const map = tomatoFloatComputed
  assert.equal(map.ringPct.call({ remaining: null }), 100, 'first-frame null guard: a starting pomodoro never flashes 0%')
  const working = withDerived(inst({ st: { status: 'startTomatoTime', tomatoTime: 25 }, remaining: 750 }))
  assert.equal(map.ringPct.call(working), 50, '750s of a 25min tomato = 50%')
  const over = withDerived(inst({ st: { status: 'startTomatoTime', tomatoTime: 25 }, remaining: 5000 }))
  assert.equal(map.ringPct.call(over), 100)
  const under = withDerived(inst({ st: { status: 'startTomatoTime', tomatoTime: 25 }, remaining: -10 }))
  assert.equal(map.ringPct.call(under), 0)
  const resting = withDerived(inst({ st: { status: 'startRestTime', restTime: 5 }, remaining: 150 }))
  assert.equal(map.ringPct.call(resting), 50, 'rest ring shares the remaining/total formula')
  const restingDefault = withDerived(inst({ st: { status: 'startRestTime' }, remaining: 150 }))
  assert.equal(map.ringPct.call(restingDefault), 50, 'restTime defaults to 5min')
  const ready = withDerived(inst({ st: { status: 'default' }, remaining: 300 }))
  assert.equal(map.ringPct.call(ready), 100, 'ready phase draws the full ring')
  const missing = withDerived(inst({ st: null, remaining: 300 }))
  assert.equal(map.ringPct.call(missing), 100, 'a null st with a remaining value still draws full ([w19] guard family)')
})

test('beadsDone/beadsTotal/beadsOverflow: the cap and the [W72-F1] overflow marker', () => {
  const map = tomatoFloatComputed
  const done = map.beadsDone.call({ st: { todayTomatoCount: 3 }, beadsTotal: 8 })
  assert.equal(done, 3)
  assert.equal(map.beadsDone.call({ st: { todayTomatoCount: 99 }, beadsTotal: 8 }), 8, 'done never overflows the cap')
  assert.equal(map.beadsDone.call({ st: null, beadsTotal: 8 }), 0)
  assert.equal(map.beadsTotal.call(inst({ settings: { dailyTomatoTarget: 5 } })), 5)
  assert.equal(map.beadsTotal.call(inst({ settings: { dailyTomatoTarget: 99 } })), 12, 'layout cap at 12')
  assert.equal(map.beadsTotal.call(inst({ settings: { dailyTomatoTarget: 0 } })), 8, 'a falsy target falls back to the default before any clamping')
  assert.equal(map.beadsTotal.call(inst({ settings: { dailyTomatoTarget: 0.5 } })), 1, 'a fractional target floors the ring at 1')
  assert.equal(map.beadsTotal.call(inst({ settings: { dailyTomatoTarget: 'junk' } })), 8, 'non-numeric falls back to 8')
  assert.equal(map.beadsTotal.call(inst({ settings: null })), 8, 'missing settings falls back to 8')
  const overflow = inst({ st: { todayTomatoCount: 12 }, settings: { dailyTomatoTarget: 20 } })
  overflow.beadsTotal = map.beadsTotal.call(overflow)
  assert.equal(map.beadsOverflow.call(overflow), '12+', 'a target above the cap with a full cap row shows 12+')
  const notFull = inst({ st: { todayTomatoCount: 11 }, settings: { dailyTomatoTarget: 20 } })
  notFull.beadsTotal = map.beadsTotal.call(notFull)
  assert.equal(map.beadsOverflow.call(notFull), '', 'an uncapped target not yet reached shows nothing')
  const cappedTarget = inst({ st: { todayTomatoCount: 8 }, settings: { dailyTomatoTarget: 8 } })
  cappedTarget.beadsTotal = map.beadsTotal.call(cappedTarget)
  assert.equal(map.beadsOverflow.call(cappedTarget), '', 'a target within the cap never shows the marker')
  const noSt = inst({ settings: { dailyTomatoTarget: 20 } })
  noSt.beadsTotal = map.beadsTotal.call(noSt)
  assert.equal(map.beadsOverflow.call(noSt), '')
})

test('attachName reads the attached todo content; nothing attached reads empty', () => {
  const map = tomatoFloatComputed
  assert.equal(map.attachName.call({ st: { attachTodo: { taskContent: 'write report' } } }), 'write report')
  assert.equal(map.attachName.call({ st: { attachTodo: null } }), '')
  assert.equal(map.attachName.call({ st: null }), '')
})

test('noiseChips: the none chip first, then every registry noise through $t; noiseCurrent reads settings', () => {
  const ctx = inst({ settings: { whiteNoiseAudio: 'rain' } })
  const chips = tomatoFloatComputed.noiseChips.call(ctx)
  assert.equal(chips.length, NOISES.length + 1)
  assert.deepEqual(chips[0], { id: '', label: 'statsB.TomatoFloatPage.noiseNone' })
  assert.deepEqual(chips.slice(1).map(c => c.id), NOISES.map(n => n.id))
  assert.deepEqual(chips.slice(1).map(c => c.label), NOISES.map(n => n.labelKey), '$t is identity here')
  assert.equal(tomatoFloatComputed.noiseCurrent.call(ctx), 'rain')
  assert.equal(tomatoFloatComputed.noiseCurrent.call(inst({ settings: {} })), '', 'no noise selected = the none chip id')
})

test('taskPool: the view slice wins; the fallback filters by the store todayTimestamp and drops dead rows', () => {
  const TODAY = 1700000000000 - (1700000000000 % 86400000)
  const mk = (id, extra = {}) => ({ taskId: id, delete: false, complete: false, dayStart: TODAY, ...extra })
  const viaViews = inst({ todo: { views: { todayTodoList: [mk('v1'), mk('v2', { complete: true })] }, todoList: [mk('f1')] } })
  assert.deepEqual(tomatoFloatComputed.taskPool.call(viaViews).map(t => t.taskId), ['v1'],
    'todayTodoList is the pool; completed rows still drop')
  const fallback = inst({
    todo: {
      views: {},
      todayTimestamp: TODAY,
      todoList: [mk('ok'), mk('gone', { dayStart: TODAY - 86400000 }), mk('done', { complete: true }), mk('del', { delete: true }), null]
    }
  })
  assert.deepEqual(tomatoFloatComputed.taskPool.call(fallback).map(t => t.taskId), ['ok'],
    'fallback pool = not deleted, dayStart === store today, not complete')
})

test('taskPool: without a store todayTimestamp the window.dayjs wall clock backs the fallback', () => {
  const REAL = globalThis.window.dayjs
  const FIXED = 1700000000000 - (1700000000000 % 86400000)
  globalThis.window.dayjs = () => ({ startOf: () => ({ valueOf: () => FIXED }) })
  try {
    const ctx = inst({ todo: { views: {}, todoList: [{ taskId: 'w', delete: false, complete: false, dayStart: FIXED }] } })
    assert.deepEqual(tomatoFloatComputed.taskPool.call(ctx).map(t => t.taskId), ['w'],
      'the [W90 F1] wall-clock fallback keeps the pool alive before the store boots')
  } finally {
    globalThis.window.dayjs = REAL // restored (possibly undefined): the product guards with `window.dayjs ?`
  }
})

test('tasks caps the pool at 30 and tasksTruncated flags the overflow ([D14-A7]/[W9])', () => {
  const pool = Array.from({ length: 31 }, (_, i) => ({ taskId: i }))
  const ctx = { taskPool: pool }
  assert.equal(tomatoFloatComputed.tasks.call(ctx).length, 30)
  assert.equal(tomatoFloatComputed.tasksTruncated.call(ctx), true)
  const exact = { taskPool: pool.slice(0, 30) }
  assert.equal(tomatoFloatComputed.tasksTruncated.call(exact), false, 'exactly 30 items is not truncated')
})
