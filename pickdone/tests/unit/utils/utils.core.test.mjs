// Consolidated unit suite (utils, 8 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import __u0_dayjs from "dayjs"
import { crossDayMovePatch as __u0_crossDayMovePatch, crossDayRevertPatch as __u0_crossDayRevertPatch } from "../../../renderer/js/utils/crossDayMove.js"
import { buildDepthBuckets as __u1_buildDepthBuckets, barycenterOrder as __u1_barycenterOrder, placeLanes as __u1_placeLanes, buildWirePaths as __u1_buildWirePaths } from "../../../renderer/js/components/dep-view/layout.js"
import { createSaveQueue as __u2_createSaveQueue } from "../../../renderer/js/utils/editSave.js"
import { PANEL_FIELD_MAP as __u3_PANEL_FIELD_MAP, FINGERPRINT_PANEL_KEYS as __u3_FINGERPRINT_PANEL_KEYS, listFieldDigest as __u3_listFieldDigest, contentFingerprint as __u3_contentFingerprint, shouldRefreshRemote as __u3_shouldRefreshRemote, taskAbsentIn as __u3_taskAbsentIn } from "../../../renderer/js/utils/editPanelRemoteSync.js"
import { createSaveQueue as __u4_createSaveQueue } from "../../../renderer/js/utils/editSave.js"
import { $elOf as __u5_$elOf } from "../../../renderer/js/utils/el.js"
import { encodeQrMatrix as __u6_encodeQrMatrix, qrToSvg as __u6_qrToSvg } from "../../../renderer/js/utils/qrSvg.js"
import { installSyncEventToasts as __u7_installSyncEventToasts } from "../../../renderer/js/utils/syncDegradedToast.js"

describe("cross-day-move", () => {
  const dayjs = __u0_dayjs
  const crossDayMovePatch = __u0_crossDayMovePatch
  const crossDayRevertPatch = __u0_crossDayRevertPatch
  const require_ = createRequire(import.meta.url)

  const startOfDay = ts => +dayjs(ts).startOf('day')
  const at = (dateStr, h, m = 0) => +dayjs(dateStr).hour(h).minute(m).second(0).millisecond(0)

  test('time-of-day translation: 14:30 schedule and 08:00 reminder survive the move onto the new day', () => {
    const newDay = at('2026-09-24', 0)
    const oldDay = at('2026-09-10', 0)
    const patch = crossDayMovePatch(
      { dayStart: oldDay, todoTime: at('2026-09-10', 14, 30), reminderTime: at('2026-09-10', 8), reminderExtra: [at('2026-09-10', 9), at('2026-09-11', 18)] },
      newDay, startOfDay)
    assert.deepEqual(patch, {
      dayStart: newDay,
      todoTime: at('2026-09-24', 14, 30),
      reminderTime: at('2026-09-24', 8),
      reminderExtra: [at('2026-09-24', 9), at('2026-09-11', 18)] // extra anchored to another day stays untouched
    })
    // revert restores exactly the touched fields with the original values
    const revert = crossDayRevertPatch(
      { dayStart: oldDay, todoTime: at('2026-09-10', 14, 30), reminderTime: at('2026-09-10', 8), reminderExtra: [at('2026-09-10', 9), at('2026-09-11', 18)] },
      patch)
    assert.deepEqual(revert, {
      dayStart: oldDay,
      todoTime: at('2026-09-10', 14, 30),
      reminderTime: at('2026-09-10', 8),
      reminderExtra: [at('2026-09-10', 9), at('2026-09-11', 18)]
    })
  })

  test('cross-month / cross-year move keeps time-of-day across the calendar boundary', () => {
    // Mar 31 -> Apr 1: naive "same day offset" arithmetic would drift on DST zones; the
    // startOfDay-anchored subtraction must land exactly at 00:00 + time-of-day
    const newDay = at('2026-04-01', 0)
    const oldDay = at('2026-03-31', 0)
    const patch = crossDayMovePatch(
      { dayStart: oldDay, todoTime: at('2026-03-31', 23, 5), reminderTime: at('2026-03-31', 0, 1), reminderExtra: [at('2026-03-31', 12)] },
      newDay, startOfDay)
    assert.equal(patch.todoTime, at('2026-04-01', 23, 5))
    assert.equal(patch.reminderTime, at('2026-04-01', 0, 1))
    assert.deepEqual(patch.reminderExtra, [at('2026-04-01', 12)])
  })

  test('no time / misaligned times: fields not anchored to the old day are omitted from the patch', () => {
    const newDay = at('2026-09-24', 0)
    const oldDay = at('2026-09-10', 0)
    // plain dated task: no todoTime / reminders at all -> the task is day-anchored on the new day
    assert.deepEqual(crossDayMovePatch({ dayStart: oldDay }, newDay, startOfDay), { dayStart: newDay, todoTime: newDay })
    // todoTime on a DIFFERENT day than dayStart (F2-P3: third-day anchor drift) -> re-anchored to
    // the new day with its time-of-day kept, so the DB scheduledDay derivation can't snap it back
    assert.deepEqual(crossDayMovePatch({ dayStart: oldDay, todoTime: at('2026-09-05', 10), reminderTime: at('2026-09-01', 9) }, newDay, startOfDay), { dayStart: newDay, todoTime: at('2026-09-24', 10) })
    // revert of a marker-only patch restores dayStart only
    assert.deepEqual(crossDayRevertPatch({ dayStart: oldDay, todoTime: 0 }, { dayStart: newDay }), { dayStart: oldDay })
  })

  test('restore-to-today: a no-time task moves to a new day as ALL-DAY (todoTime = newDay), so the DB scheduledDay derivation agrees', () => {
    // RecycleBinView.restore(patchToToday) on an undated/no-time row: the old dayStart-only patch
    // said "restored to today" in memory while db-rows.js todoToRow unconditionally wrote
    // scheduledDay = 0 for todoTime = 0 — the row silently fell back to the inbox on the next
    // re-hydration (getAll). Day-anchoring (todoTime = newDay, the all-day marker shape
    // calendarBuckets already understands) keeps memory and DB in agreement.
    const today = at('2026-10-08', 0)
    const patch = crossDayMovePatch({ taskId: 'nd1', dayStart: 0, todoTime: 0 }, today, startOfDay)
    assert.equal(patch.dayStart, today)
    assert.equal(patch.todoTime, today, 'todoTime is day-anchored to the new day, not left at 0')
    // the store/todo.js chip-sync gate (patch.todoTime !== undefined) now fires naturally
    assert.ok('todoTime' in patch, 'chip-sync gate is satisfied by the patch itself')
    // revert restores the original no-time shape exactly
    const revert = crossDayRevertPatch({ taskId: 'nd1', dayStart: 0, todoTime: 0 }, patch)
    assert.deepEqual(revert, { dayStart: 0, todoTime: 0 })
  })

  test('restore-to-today: the day-anchored no-time patch derives scheduledDay = newDay via todoToRow', () => {
    // db-rows.js todoToRow is CJS — pull it through createRequire and prove the row mapper now
    // agrees with the memory patch (scheduledDay was the divergence surface).
    const { todoToRow } = require_('../../../src/main/db-rows.js')
    const today = at('2026-10-08', 0)
    const row = todoToRow({ taskId: 'nd2', dayStart: today, todoTime: today })
    assert.equal(row.scheduledDay, today, 'scheduledDay derives to the restored day, not 0')
  })

  test('third-day anchor: todoTime keeps its time-of-day and re-anchors to the new day', () => {
    const newDay = at('2026-10-18', 0)
    const oldDay = at('2026-10-10', 0)
    const patch = crossDayMovePatch({ dayStart: oldDay, todoTime: at('2026-10-01', 10, 30) }, newDay, startOfDay)
    assert.deepEqual(patch, {
      dayStart: newDay,
      todoTime: at('2026-10-18', 10, 30),
    }, 'todoTime day now matches dayStart (memory and DB agree)')
    // revert restores exactly the touched fields
    const revert = crossDayRevertPatch({ dayStart: oldDay, todoTime: at('2026-10-01', 10, 30) }, patch)
    assert.deepEqual(revert, { dayStart: oldDay, todoTime: at('2026-10-01', 10, 30) })
  })

  test('third-day anchor + store caliber: the re-anchored patch survives the dayStart re-derivation from todoTime', () => {
    // store/todo.js:312 re-derives dayStart from todoTime on every todoTime-bearing write
    // (`merged.dayStart = merged.todoTime ? +dayjs(merged.todoTime).startOf('day') : 0`), and the
    // chip-sync gate at :217 buckets by the same effectiveDay — a dayStart-only patch on a
    // third-day-anchored todoTime therefore reverts (or lands in the stale bucket) on the next
    // write/restart. After the fix, todoTime's own day IS the new day, so the re-derivation agrees.
    const newDay = at('2026-10-18', 0)
    const oldDay = at('2026-10-10', 0)
    // BEFORE (old dayStart-only behavior, reproduced inline): re-derivation snaps back to the third day
    const oldPatch = { dayStart: newDay } // todoTime stays 2026-10-01 10:30
    const drifted = Object.assign({ dayStart: oldDay, todoTime: at('2026-10-01', 10, 30) }, oldPatch)
    const before = +dayjs(drifted.todoTime).startOf('day')
    assert.equal(before, at('2026-10-01', 0), 'reproduces the bug: re-derived dayStart snaps to the stale todoTime day')
    const patch = crossDayMovePatch({ dayStart: oldDay, todoTime: at('2026-10-01', 10, 30) }, newDay, startOfDay)
    const after = +dayjs(patch.todoTime).startOf('day')
    assert.equal(after, newDay, 'after the fix the re-derived dayStart is the new day')
  })
})

describe("dep-layout", () => {
  const buildDepthBuckets = __u1_buildDepthBuckets
  const barycenterOrder = __u1_barycenterOrder
  const placeLanes = __u1_placeLanes
  const buildWirePaths = __u1_buildWirePaths
  const task = id => ({ taskId: id })

  test('buildDepthBuckets buckets tasks by longest prerequisite chain', () => {
    // a <- b <- c; d standalone. Bucket membership keeps the input list order.
    const predsOf = t => ({ a: [], b: ['a'], c: ['b'], d: [] }[t.taskId] || [])
    const buckets = buildDepthBuckets([task('d'), task('c'), task('b'), task('a')], predsOf)
    assert.deepEqual(buckets.map(l => l.map(t => t.taskId)), [['d', 'a'], ['b'], ['c']],
      'column i holds tasks whose longest in-scope chain has length i')
  })

  test('buildDepthBuckets is cycle-safe: a malformed chain degrades instead of hanging', () => {
    const predsOf = t => ({ a: ['b'], b: ['a'] }[t.taskId] || [])
    const buckets = buildDepthBuckets([task('a'), task('b')], predsOf)
    assert.equal(buckets.length >= 1, true, 'both tasks land somewhere finite')
    assert.ok(buckets.flat().length === 2)
  })

  test('barycenterOrder pulls a card toward the average row of its placed neighbours', () => {
    // Lane 0: a on row 0, b on row 1. Lane 1: x, y (both depend on b only).
    // Forward pass: y has no placed preds -> stays; x avg(b)=1 ... both have no preds except:
    const predsOf = { a: [], b: [], x: ['a'], y: ['a', 'b'] }
    const order = barycenterOrder([['a', 'b'], ['y', 'x']], predsOf)
    assert.deepEqual(order[1], ['x', 'y'], 'x (avg pred row 0) sorts before y (avg 0.5)')
  })

  test('barycenterOrder keeps neighbour-less cards stable and puts them last within a lane', () => {
    const predsOf = { a: [], b: [], x: ['a'], free: [] }
    const order = barycenterOrder([['a', 'b'], ['free', 'x']], predsOf)
    assert.deepEqual(order[1], ['x', 'free'], 'the card with no placed neighbours keeps its index but sorts after placed-neighbour cards')
  })

  test('placeLanes stacks by measured height and centers shorter lanes vertically', () => {
    // Lane 0: two cards of 100px -> lane height 100+20+100 = 220
    // Lane 1: one card of 100px -> lane height 100; offset = (220-100)/2 = 60
    const map = placeLanes([['t0', 't1'], ['t2']], { t0: 100, t1: 100, t2: 100 })
    assert.deepEqual(map.t0, { x: 24, y: 20 })
    assert.equal(map.t1.y, 140, 'stack = previous y + h + gap(20)')
    assert.equal(map.t2.x, 24 + 236 + 24, 'lane column x')
    assert.equal(map.t2.y, 20 + 60, 'the shorter lane is centered against the tallest lane')
    assert.ok(!('h' in map.t0), 'the internal height field is stripped from the result')
  })

  test('placeLanes falls back to 84px for an unmeasured card', () => {
    const map = placeLanes([['a', 'b']], {})
    assert.equal(map.a.y, 20)
    assert.equal(map.b.y, 20 + 84 + 20, 'the default card height stacks the second card')
  })

  test('buildWirePaths draws one bezier per in-scope prerequisite, from right edge to left edge', () => {
    const wrect = { left: 100, top: 50 }
    const posByTid = {
      a: { left: 10, top: 20, right: 110, height: 40 }, // wire start: (110-100, 20-50+40/2) = (10, -10)
      c: { left: 300, top: 100, right: 400, height: 60 }, // wire start: (300, 80); end at t's left midpoint (400, 170)
      t: { left: 500, top: 200, right: 600, height: 40 } // end: (400, 170)
    }
    const wires = buildWirePaths(posByTid, wrect, [{ taskId: 't', predecessors: 'a,c' }, { taskId: 'ghost', predecessors: 'a' }], p => p.split(','))
    assert.equal(wires.length, 2, 'a task without a placed endpoint contributes nothing')
    // wire a->t: dx = max(24, |400-10|/2) = 195 -> control points collapse to x=205
    assert.equal(wires[0].d, 'M10,-10 C205,-10 205,170 400,170')
    // wire c->t: dx = max(24, |400-300|/2) = 50; c's midpoint y = 100-50+60/2 = 80
    assert.equal(wires[1].d, 'M300,80 C350,80 350,170 400,170')
  })

  test('buildWirePaths skips prerequisites that are out of scope', () => {
    const posByTid = { t: { left: 500, top: 200, right: 600, height: 40 } }
    const wires = buildWirePaths(posByTid, { left: 0, top: 0 }, [{ taskId: 't', predecessors: 'gone' }], p => p.split(','))
    assert.deepEqual(wires, [])
  })
})

describe("edit-save", () => {
  const createSaveQueue = __u2_createSaveQueue
  /** Store stub: fails dispatches for the given taskIds (every time), records every write. */
  function makeStore (failTaskIds) {
    const writes = []
    const store = {
      async dispatch (type, payload) {
        if (type !== 'todo/updateTodoFields') return null
        writes.push(payload)
        if (failTaskIds.has(payload.taskId)) throw new Error('write failed: ' + payload.taskId)
        return payload
      }
    }
    return { writes, store }
  }

  /** Lazy dirty-field collector, mirroring EditPanel's dirtyPatchFor. */
  const dirtyPatchFor = k => ({ [k]: 'dirty-' + k })
  const flush = (ms = 450) => new Promise(r => setTimeout(r, ms))

  // ------------------------- enqueue-time task alignment -------------------------------

  test('debounce callback commits the queued patch to its enqueue-time task; switched dirty fields go to the current task', async () => {
    const calls = []
    const store = { async dispatch (type, payload) { calls.push(payload) } }
    let current = 'a'
    const q = createSaveQueue(store, {
      getTaskId: () => current,
      debounceMs: 5,
      dirtyPatchFor: k => ({ subtasks: { subtasks: '["x"]' } }[k])
    })
    q.boot()
    q.queueSave({ title: 'A' }) // enqueued while task 'a' is open
    current = 'b' // task switched inside the debounce window
    q.markDirty('subtasks')
    await new Promise(r => setTimeout(r, 30))
    assert.deepEqual(calls, [
      { taskId: 'a', patch: { title: 'A' } }, // queued patch -> its enqueue-time task only
      { taskId: 'b', patch: { subtasks: '["x"]' } } // dirty fields -> the CURRENT task
    ], 'no cross-task contamination, queued patch never dropped')
  })

  test('queued patch survives the current taskId going null mid-debounce', async () => {
    const calls = []
    const store = { async dispatch (type, payload) { calls.push(payload) } }
    let current = 'a'
    const q = createSaveQueue(store, { getTaskId: () => current, debounceMs: 5, dirtyPatchFor: () => ({}) })
    q.boot()
    q.queueSave({ title: 'A' })
    current = null // panel closed before the debounce fired
    await new Promise(r => setTimeout(r, 30))
    assert.deepEqual(calls, [{ taskId: 'a', patch: { title: 'A' } }], 'queued patch still commits to its enqueue-time task')
  })

  // ------------- partial batch failure -----------------------

  test('succeeded entries are never replayed after a batch failure (no stale LWW write)', async () => {
    let current = 'A'
    const { writes, store } = makeStore(new Set(['cur']))
    const q = createSaveQueue(store, { getTaskId: () => current, dirtyPatchFor, onFail: () => {} })
    q.boot()
    // One debounce batch, three enqueue-time tasks: A and B persist, then the dirty-field
    // dispatch for the CURRENT task ('cur') throws into the outer catch.
    current = 'A'
    q.queueSave({ title: 'A-title' })
    current = 'B'
    q.queueSave({ title: 'B-title' })
    current = 'cur'
    q.markDirty('desc')
    q.queueSave({}) // restarts the timer; all three entries share one callback batch
    await flush()
    assert.ok(writes.some(w => w.taskId === 'A' && w.patch.title === 'A-title'), 'A landed in batch 1')
    assert.ok(writes.some(w => w.taskId === 'B' && w.patch.title === 'B-title'), 'B landed in batch 1')

    // The requeued retry (any later queueSave flushes the pending slots): task A's slot must hold
    // ONLY fresh patches. Pre-fix the outer catch requeued ALL entries, so A's stale
    // { title: 'A-title' } was replayed and would LWW-overwrite another window's newer title.
    current = 'A'
    q.queueSave({ note: 'retry-trigger' })
    await flush()
    const aTitleWrites = writes.filter(w => w.taskId === 'A' && 'title' in w.patch)
    assert.equal(aTitleWrites.length, 1,
      'already-persisted A title must be written EXACTLY ONCE — a second write is the stale replay')
  })

  test('drained dirty keys are dropped on a task switch (stale-owner guard) — never dispatched onto the new task', async () => {
    let current = 'cur'
    const { writes, store } = makeStore(new Set(['A']))
    const q = createSaveQueue(store, { getTaskId: () => current, dirtyPatchFor, onFail: () => {} })
    q.boot()
    current = 'cur'
    q.markDirty('desc')
    q.queueSave({ immediate: 1 })
    current = 'A' // switch inside the debounce window
    q.queueSave({})
    await flush()
    // [contract update — w46 F1 stale-owner guard] the dirty('desc') flag is owned by 'cur'; the
    // old code drained it at fire time and dispatched it onto 'A' via dirtyPatchFor — which reads
    // the CURRENT panel lists — misattributing cur's edit onto A (and then "restoring" it on
    // A's failure). The guard now DROPS stale flags at drain: nothing carrying 'desc' may reach
    // task A, and no phantom retry resurrects it later.
    assert.ok(writes.some(w => w.taskId === 'cur' && w.patch.immediate === 1), 'cur entry landed')
    assert.ok(!writes.some(w => w.taskId === 'A' && 'desc' in w.patch), 'no cross-task desc dispatch onto A')
    current = 'cur'
    q.queueSave({})
    await flush()
    assert.equal(writes.filter(w => w.taskId === 'cur' && 'desc' in w.patch).length, 0, 'the dropped flag is not resurrected by a later queueSave')
  })

  test('fully-successful batch performs no restore/requeue (failedEntries empty path intact)', async () => {
    let current = 'A'
    const { writes, store } = makeStore(new Set())
    let fails = 0
    const q = createSaveQueue(store, { getTaskId: () => current, dirtyPatchFor, onFail: () => { fails++ } })
    q.boot()
    current = 'A'
    q.queueSave({ title: 'A' })
    current = 'B'
    q.queueSave({ title: 'B' })
    await flush()
    assert.equal(fails, 0)
    assert.equal(writes.filter(w => w.taskId === 'A').length, 1)
    assert.equal(writes.filter(w => w.taskId === 'B').length, 1)
  })
})

describe("editpanel-remote-sync", () => {
  const PANEL_FIELD_MAP = __u3_PANEL_FIELD_MAP
  const FINGERPRINT_PANEL_KEYS = __u3_FINGERPRINT_PANEL_KEYS
  const listFieldDigest = __u3_listFieldDigest
  const contentFingerprint = __u3_contentFingerprint
  const shouldRefreshRemote = __u3_shouldRefreshRemote
  const taskAbsentIn = __u3_taskAbsentIn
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
})

describe("editsave-requeue-preserves-newer", () => {
  const createSaveQueue = __u4_createSaveQueue
  function deferred () {
    let resolve, reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
  }

  test('requeue after failed debounce dispatch keeps newer pending edit on top of older failed patch', async () => {
    const writes = []
    const firstInFlight = deferred()
    let callIndex = 0
    const store = {
      dispatch (type, payload) {
        writes.push(payload)
        callIndex += 1
        if (callIndex === 1) return firstInFlight.promise
        return Promise.resolve(payload)
      }
    }
    const q = createSaveQueue(store, {
      getTaskId: () => 'tid_1',
      debounceMs: 10,
      dirtyPatchFor: () => ({}),
      onFail: () => {}
    })
    q.boot()

    // Older edit ("v1") enters debounce and starts dispatching
    q.queueSave({ taskContent: 'v1', taskDescribe: 'desc-v1' })
    await new Promise(r => setTimeout(r, 25))
    assert.equal(writes.length, 1, 'first dispatch is now in-flight')

    // While v1 is still in-flight, user edits title to "v2" (queued in pending)
    q.queueSave({ taskContent: 'v2' })

    // Now the older in-flight dispatch fails -> requeue merges failed v1 with pending v2
    firstInFlight.reject(new Error('transient io error'))
    await new Promise(r => setTimeout(r, 30))

    assert.equal(writes.length, 2, 'retry dispatch fired after debounce')
    assert.equal(writes[1].taskId, 'tid_1')
    assert.equal(writes[1].patch.taskContent, 'v2', 'newer pending edit v2 must NOT be overwritten by older failed v1')
    assert.equal(writes[1].patch.taskDescribe, 'desc-v1', 'non-conflicting field from failed patch survives for retry')
  })

  test('requeue after failed flushSave keeps newer pending edit on top of older failed patch', async () => {
    const writes = []
    const firstInFlight = deferred()
    let callIndex = 0
    const store = {
      dispatch (type, payload) {
        writes.push(payload)
        callIndex += 1
        if (callIndex === 1) return firstInFlight.promise
        return Promise.resolve(payload)
      }
    }
    const q = createSaveQueue(store, {
      getTaskId: () => 'tid_2',
      debounceMs: 500,
      dirtyPatchFor: () => ({}),
      onFail: () => {}
    })
    q.boot()

    q.queueSave({ taskContent: 'v1', priority: 2 })
    const flushPromise = q.flushSave()
    assert.equal(writes.length, 1)

    // User enters a newer edit while flushSave's dispatch is in-flight
    q.queueSave({ taskContent: 'v2' })

    // Older flush fails -> requeues
    firstInFlight.reject(new Error('disk busy'))
    const settled = await flushPromise
    assert.deepEqual(settled, [false])

    // Next flush must carry v2 (newer) + priority: 2 (non-conflicting from failed patch)
    const retry = await q.flushSave()
    assert.deepEqual(retry, [true])
    assert.equal(writes.length, 2)
    assert.deepEqual(writes[1].patch, { taskContent: 'v2', priority: 2 })
  })

  test('discardPending clears pending patch, debounce timer, dirty flags, and dirty owner', async () => {
    const writes = []
    const current = 'tid_a'
    const store = {
      dispatch (type, payload) {
        writes.push(payload)
        return Promise.resolve(payload)
      }
    }
    const q = createSaveQueue(store, {
      getTaskId: () => current,
      debounceMs: 15,
      dirtyPatchFor: k => ({ [k]: 'val-' + k })
    })
    q.boot()

    q.queueSave({ taskContent: 'draft-a' })
    q.markDirty('subtasks')
    q.discardPending()

    await q.flushSave()
    await new Promise(r => setTimeout(r, 35))
    assert.equal(writes.length, 0, 'discardPending suppresses both immediate flush and debounced timer')
  })
})

describe("el-of", () => {
  const $elOf = __u5_$elOf
  // Class contract: any component ref resolving to a host Element must go through
  // $elOf — it returns the element itself for element nodes, the parent element for
  // comment/text nodes ($el may be a comment under Element Plus), and null when the
  // ref renders nothing usable. Callers may then querySelector without a typeof guard.

  test('$elOf returns the element for an element-node $el', () => {
    const el = { nodeType: 1, querySelector: () => 'input' }
    assert.equal($elOf({ $el: el }), el)
  })

  test('$elOf falls back to parentElement for a comment/text node', () => {
    const parent = { querySelector: () => 'input' }
    assert.equal($elOf({ $el: { nodeType: 8, parentElement: parent } }), parent)
    assert.equal($elOf({ $el: { nodeType: 3, parentElement: parent } }), parent)
  })

  test('$elOf returns null for unusable refs', () => {
    assert.equal($elOf(undefined), null)
    assert.equal($elOf(null), null)
    assert.equal($elOf({}), null)
    assert.equal($elOf({ $el: null }), null)
    assert.equal($elOf({ $el: { nodeType: 8, parentElement: null } }), null)
  })
})

describe("qr-svg-renderer", () => {
  const encodeQrMatrix = __u6_encodeQrMatrix
  const qrToSvg = __u6_qrToSvg
  const countDark = m => m.reduce((n, row) => n + Array.from(row).filter(v => v === 1).length, 0)

  test('version 1 payload yields a 21x21 matrix with standard finder pattern geometry', () => {
    const m = encodeQrMatrix('PICKDONE')
    assert.ok(m, 'short ASCII payload encodes')
    assert.equal(m.length, 21, 'version 1 symbol is 21 modules wide')
    assert.ok(m.every(row => row.length === 21), 'matrix is square')
    // Finder pattern top-left: 7x7 with dark border ring, light inner ring, dark 3x3 center.
    assert.equal(m[0][0], 1)
    assert.equal(m[0][6], 1)
    assert.equal(m[6][0], 1)
    assert.equal(m[6][6], 1, 'finder border corners are dark')
    assert.equal(m[1][1], 0, 'finder inner ring is light')
    assert.equal(m[3][3], 1, 'finder center block is dark')
    assert.equal(m[2][3], 1, 'finder center is a solid 3x3 dark block')
    assert.equal(m[3][2], 1)
    // One-module light separator around the finder: row 7 / col 7 stay light.
    assert.equal(m[7][0], 0, 'separator below the top-left finder is light')
    assert.equal(m[0][7], 0, 'separator right of the top-left finder is light')
    // The same geometry mirrors onto the other two corners.
    assert.equal(m[0][20], 1)
    assert.equal(m[0][14], 1, 'separator column inside the top-right finder')
    assert.equal(m[20][0], 1)
    assert.equal(m[14][0], 1)
  })

  test('timing patterns alternate along row 6 and column 6, and the dark module is fixed', () => {
    const m = encodeQrMatrix('https://pair.example/download')
    const size = m.length
    assert.equal(m[size - 8][8], 1, 'the dark module at (size-8, 8) is always dark')
    for (let i = 8; i < size - 8; i++) {
      assert.equal(m[6][i], i % 2 === 0 ? 1 : 0, `timing row 6 alternates at column ${i}`)
      assert.equal(m[i][6], i % 2 === 0 ? 1 : 0, `timing column 6 alternates at row ${i}`)
    }
  })

  test('matrix values are binary and encoding is deterministic', () => {
    const a = encodeQrMatrix('deterministic-input')
    const b = encodeQrMatrix('deterministic-input')
    assert.deepEqual(a, b, 'same input encodes to the identical matrix (no random masking)')
    for (const row of a) for (const v of row) assert.ok(v === 0 || v === 1, 'modules are strictly binary')
    const c = encodeQrMatrix('deterministic-inpuu')
    assert.notDeepEqual(a, c, 'different payloads produce different matrices')
  })

  test('symbol size grows with payload byte length per the ECC-L capacity table', () => {
    // v1 holds 19 data codewords (16 payload bytes); v3 holds 55 (53 payload bytes), so
    // 40 ASCII bytes land on v3 (29x29) and 60 on v4 (80 codewords) -> 33x33; 100 bytes
    // need v5 (108 data codewords) -> 37x37.
    assert.equal(encodeQrMatrix('a'.repeat(10)).length, 21, '10 bytes stay on version 1')
    assert.equal(encodeQrMatrix('a'.repeat(40)).length, 29, '40 bytes land on version 3')
    assert.equal(encodeQrMatrix('a'.repeat(60)).length, 33, '60 bytes land on version 4')
    assert.equal(encodeQrMatrix('a'.repeat(100)).length, 37, '100 bytes land on version 5')
  })

  test('UTF-8 multi-byte characters count by bytes, not code points', () => {
    // 60 CJK characters are 180 UTF-8 bytes -> a larger version than 60 ASCII bytes.
    const cjk = encodeQrMatrix('拾'.repeat(60))
    const ascii = encodeQrMatrix('a'.repeat(60))
    assert.ok(cjk.length > ascii.length, '60 CJK chars (180 bytes) need a bigger symbol than 60 ASCII')
  })

  test('payloads beyond the version 10 capacity return null and qrToSvg degrades to an empty string', () => {
    // v10-L holds 274 data codewords minus 3 overhead bytes -> 271 payload bytes max.
    assert.equal(encodeQrMatrix('a'.repeat(271)).length, 57, 'the largest encodable payload still encodes (v10)')
    assert.equal(encodeQrMatrix('a'.repeat(280)), null, 'over-capacity payload refuses to encode')
    assert.equal(encodeQrMatrix('a'.repeat(5000)), null)
    assert.equal(qrToSvg('a'.repeat(5000)), '', 'renderer emits no SVG for an unencodable payload')
  })

  test('version info bits are placed symmetrically for versions >= 7', () => {
    // 153 ASCII bytes exactly fill version 7 (v6 caps at 153 data codewords minus overhead,
    // so 153 bytes overflow v6) -> size 45, version info present.
    const m = encodeQrMatrix('a'.repeat(153))
    const size = m.length
    assert.equal(size, 45, '160 bytes land on version 7')
    // Version info occupies an 3x6 block at the top-right and its mirror at the bottom-left,
    // written as (r, c) and (c, r) with the same bit -> the two blocks must match cell-wise.
    for (let r = 0; r < 6; r++) {
      for (let c = size - 11; c < size - 8; c++) {
        assert.equal(m[r][c], m[c][r], `version info cell (${r},${c}) mirrors (${c},${r})`)
      }
    }
  })

  test('qrToSvg renders a square SVG with a 4-module quiet zone and one path segment per dark module', () => {
    const text = 'PAIR:198.51.100.7:5175'
    const m = encodeQrMatrix(text)
    const svg = qrToSvg(text)
    assert.equal(typeof svg, 'string')
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), 'svg root with namespace')
    assert.ok(svg.endsWith('</svg>'), 'svg closes')
    assert.ok(svg.includes('width="184"'), 'default pixel size is 184')
    assert.ok(svg.includes('height="184"'))
    const dim = m.length + 8 // 4-module quiet zone on each side
    assert.ok(svg.includes(`viewBox="0 0 ${dim} ${dim}"`), 'viewBox covers the symbol plus quiet zone')
    assert.ok(svg.includes('shape-rendering="crispEdges"'))
    assert.ok(svg.includes('role="img"') && svg.includes('aria-label="QR Code"'))
    assert.ok(svg.includes('fill="#ffffff"'), 'white background rect for scanners')
    const segments = svg.match(/M\d+,\d+h1v1h-1z/g) || []
    assert.equal(segments.length, countDark(m), 'one path segment per dark module, no more')
    assert.ok(segments.length > 100, 'a real payload produces a dense symbol')
  })

  test('qrToSvg honours an explicit pixel size', () => {
    const svg = qrToSvg('size-check', 320)
    assert.ok(svg.includes('width="320"') && svg.includes('height="320"'))
  })
})

describe("sync-degraded-toast", () => {
  const installSyncEventToasts = __u7_installSyncEventToasts
  const i18n = { global: { t: key => key } }

  function harness () {
    const events = []
    const toasts = []
    const EP = { ElMessage: {} }
    const toast = opts => { toasts.push(opts); return { close () {} } }
    installSyncEventToasts({ onSyncEvent: fn => events.push(fn), i18n, toast, EP })
    const fire = evt => events.forEach(fn => fn(evt))
    return { toasts, fire }
  }

  test('event before EP is ready must NOT consume the one-shot alarm', () => {
    const events = []
    const toasts = []
    let epReady = false
    const EP = { get ElMessage () { return epReady ? {} : null } }
    const toast = opts => { toasts.push(opts); return { close () {} } }
    installSyncEventToasts({ onSyncEvent: fn => events.push(fn), i18n, toast, EP })
    const fire = evt => events.forEach(fn => fn(evt))

    fire({ type: 'sync-degraded' }) // EP not ready: no toast, and the alarm must stay unconsumed
    assert.equal(toasts.length, 0)
    epReady = true
    fire({ type: 'sync-degraded' }) // pre-fix: suppressed here ("already shown"), user never warned
    assert.equal(toasts.length, 1, 'the degraded toast must fire once EP is available')
    fire({ type: 'sync-degraded' }) // one-shot per type: still capped afterwards
    assert.equal(toasts.length, 1)
  })

  test('one toast per type still holds once actually shown', () => {
    const h = harness()
    h.fire({ type: 'oplog-append-failed' })
    h.fire({ type: 'flush-quarantined' }) // different key: its own one-shot
    assert.equal(h.toasts.length, 2)
    h.fire({ type: 'oplog-append-failed' })
    h.fire({ type: 'flush-quarantined' })
    assert.equal(h.toasts.length, 2)
  })

  test('unrelated event types never toast (the conflict listener owns sync-conflict)', () => {
    const h = harness()
    h.fire({ type: 'something-else' })
    h.fire(null)
    assert.equal(h.toasts.length, 0)
  })
})
