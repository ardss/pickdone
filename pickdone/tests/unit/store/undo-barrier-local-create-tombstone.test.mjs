/**
 * [W92 F1] Per-row tombstone gate across a history barrier: the whole-step epoch boolean made an
 * undo that crosses a preserveHistory reload barrier (stale epoch-0 baseline) skip the soft-delete
 * tombstone for a task the user created locally AFTER the reload — historyRestore hid the row in
 * memory only, and the next broadcast reload (or restart) resurrected it and re-synced it to peers.
 * Observable behavior: undoing to a stale-epoch snapshot must tombstone ids absent from the newest
 * barrier snapshot's id set (provably local, not peer-created) while peer-delivered ids stay
 * protected (Round-5 P0 intent).
 * Run: node --test tests/unit/store/undo-barrier-local-create-tombstone.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  historyPush, historyBarrierCore, historyUndoPop, historyRedoPush,
  persistSnapshotDiffCore, undoStep
} from '../../../renderer/js/store/helpers/undo.js'

const snapOf = s => JSON.stringify({ todoList: s.todoList, recycleList: s.recycleList })

function makeState (rows) {
  return {
    todoList: rows, recycleList: [],
    undoStack: [], redoStack: [],
    _histBytes: 0, _histRedoBytes: 0, _histLastPushAt: 0, _histEpoch: 0
  }
}

/** Wire undoStep to a real (pure-function) state object with a persist collector — no Vuex. */
function makeCtx (s, persisted) {
  return {
    state: s,
    commit (m, p) {
      if (m === 'historyUndoPop') historyUndoPop(s)
      else if (m === 'historyRedoPush') historyRedoPush(s, p)
      else if (m === 'historyRestore') { s.todoList = p.todoList; s.recycleList = p.recycleList }
      else if (m === 'historyPushKeepRedo') { s.undoStack.push(p) }
    },
    dispatch (action, payload) {
      if (action === 'persistSnapshotDiff') {
        return persistSnapshotDiffCore({ commit: () => {} }, payload, row => persisted.push(row))
      }
      return Promise.resolve()
    }
  }
}

test('undo across a barrier still tombstones a locally created task (stale baseline, id absent from the barrier snapshot)', async () => {
  const A1 = { taskId: 'A', taskContent: 'a v1', updateTime: 1000, version: 1, delete: false }
  const s = makeState([JSON.parse(JSON.stringify(A1))])
  // 1. Stale pre-reload baseline (epoch 0): snapshot of the A-only table
  historyPush(s, snapOf(s))

  // 2. Peer creates B; LAN-sync reloads with preserveHistory → barrier (epoch 1, barrier ids {A, B})
  const B = { taskId: 'B', taskContent: 'peer task', updateTime: 2000, version: 3, delete: false }
  s.todoList = [JSON.parse(JSON.stringify(A1)), B]
  historyBarrierCore(s)
  assert.equal(s._histEpoch, 1)
  assert.ok(s._histBarrierIds.has('A') && s._histBarrierIds.has('B'), 'the barrier records the post-reload id set')

  // 3. User creates C locally AFTER the reload, with no surviving pre-create undo step (the
  //    400ms merge-window skip swallows it) — C exists only in the live table, not in any snapshot.
  const C = { taskId: 'C', taskContent: 'my new task', updateTime: 3000, version: 1, delete: false }
  s.todoList = [JSON.parse(JSON.stringify(A1)), JSON.parse(JSON.stringify(B)), C]

  // 4. Undo crosses the barrier: pops the stale epoch-0 entry. C is absent from the stale
  //    baseline AND absent from the barrier id set → the tombstone must fire.
  const persisted = []
  const ctx = makeCtx(s, persisted)
  const r = await undoStep(ctx, ctx)
  assert.ok(r && r.ok)
  const tombstone = persisted.find(row => row.taskId === 'C')
  assert.ok(tombstone && tombstone.delete === true && tombstone.status === 'delete',
    'the locally created (post-reload) task gets its propagating soft-delete tombstone even on a stale-epoch undo')
  assert.ok(s.todoList.some(t => t.taskId === 'A'), 'the stale baseline restores A in memory (undo still works)')
  assert.equal(s.todoList.some(t => t.taskId === 'B'), true, 'the peer-created row stays live in the table')
  assert.ok(!persisted.some(row => row.taskId === 'B'), 'the peer-created row is never written by the stale undo')
  assert.equal(s.todoList.some(t => t.taskId === 'C'), false, 'C is durably gone, not just hidden in memory')
})

test('undo across a barrier still skips peer-delivered ids (Round-5 P0 protection intact)', async () => {
  const A1 = { taskId: 'A', taskContent: 'a v1', updateTime: 1000, version: 1, delete: false }
  const s = makeState([JSON.parse(JSON.stringify(A1))])
  historyPush(s, snapOf(s))
  const B = { taskId: 'B', taskContent: 'peer task', updateTime: 2000, version: 3, delete: false }
  s.todoList = [JSON.parse(JSON.stringify(A1)), B]
  historyBarrierCore(s)
  // No post-reload pushes: undo immediately pops the stale epoch-0 baseline (B present in the
  // barrier id set → protected even though the baseline never saw it).
  const persisted = []
  const ctx = makeCtx(s, persisted)
  await undoStep(ctx, ctx)
  assert.equal(persisted.find(row => row.taskId === 'B'), undefined,
    'a peer-delivered id seen by the barrier snapshot stays protected on a stale-epoch undo')
})

test('persistSnapshotDiffCore without barrierIds keeps the plain allowDeletes gate (call-shape compatible)', async () => {
  const from = { todoList: [{ taskId: 'X', updateTime: 2, dayStart: 0 }], recycleList: [] }
  const to = { todoList: [], recycleList: [] }
  const writes = []
  await persistSnapshotDiffCore({ commit: () => {} }, { from, to, allowDeletes: false }, r => writes.push(r))
  assert.equal(writes.length, 0, 'no barrier context + stale epoch = no tombstone (old contract)')
})
