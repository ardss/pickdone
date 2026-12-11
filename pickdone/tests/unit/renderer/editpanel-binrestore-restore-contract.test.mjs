/**
 * EditPanel recycle-bin restore (components/editpanel/binRestore.js restoreFromBin), driven on
 * a fake component ctx (extracted-function style — the only existing coverage is source anchors
 * in the integration suite):
 *  - the no-task guard leaves everything cold (no flush, no dispatch);
 *  - the dirty-field flush rides the atomic todo/restoreFromRecycle patch (dayPatch), and the
 *    takeDirty field list + flush-before-take order is pinned;
 *  - the repeatId reaches the store ONLY for real repeat tasks — the legacy 'null' string
 *    sentinel goes as undefined ([w56 F1], single judgment through utils/confirm.js);
 *  - a failed dispatch keeps the item in the bin: error toast, NO success toast, NO hydrate, and
 *    the three consumed dirty flags are re-flagged ([w33 P2]).
 *
 * Run: node --test tests/unit/renderer/editpanel-binrestore-restore-contract.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'

/* confirm.js -> core.js resolves globals off window at load; the i18n guard degrades with a bare window */
globalThis.window = globalThis

const { restoreFromBin } = await import('../../../renderer/js/components/editpanel/binRestore.js')
const { isRepeatTask } = await import('../../../renderer/js/utils/confirm.js')

function binCtx ({ e, dispatchError = null } = {}) {
  const log = []
  const dirtyAtFlush = { subtasks: '[1]', imgs: '[]', files: '[]' }
  const ctx = {
    e,
    _save: {
      flushSave: async () => log.push('flush'),
      takeDirty: keys => { log.push('take:' + keys.join(',')); return dirtyAtFlush }
    },
    $store: {
      dispatch: async (action, payload) => {
        log.push('dispatch:' + action)
        if (dispatchError) throw dispatchError
        ctx.dispatchedPayload = payload
      }
    },
    dispatchedPayload: null,
    $t: k => k,
    toasts: [],
    $message: {
      success: m => ctx.toasts.push(['success', m]),
      error: m => ctx.toasts.push(['error', m])
    },
    hydrateCalls: [],
    hydrate: flag => ctx.hydrateCalls.push(flag),
    markDirtyCalls: [],
    markDirty: k => ctx.markDirtyCalls.push(k),
    log
  }
  return ctx
}

test('nothing happens without an edited task: no flush, no dispatch, no toast', async () => {
  for (const e of [null, undefined, {}, { taskId: null }]) {
    const ctx = binCtx({ e })
    await restoreFromBin(ctx)
    assert.deepEqual(ctx.log, [], `guard fired for e=${JSON.stringify(e)}`)
    assert.deepEqual(ctx.toasts, [])
    assert.deepEqual(ctx.hydrateCalls, [])
  }
})

test('a successful restore flushes first, rides restoreFromRecycle with dayPatch, then hydrates', async () => {
  const ctx = binCtx({ e: { taskId: 42, title: 'plain task' } })
  await restoreFromBin(ctx)
  assert.deepEqual(ctx.log, ['flush', 'take:subtasks,imgs,files', 'dispatch:todo/restoreFromRecycle'],
    'flushSave precedes takeDirty ([w20 P2]: the queued pending slot must be consumed)')
  assert.deepEqual(ctx.dispatchedPayload, {
    taskId: 42,
    repeatId: undefined,
    dayPatch: { subtasks: '[1]', imgs: '[]', files: '[]' }
  }, 'the consumed dirty fields ride the atomic restore patch')
  assert.deepEqual(ctx.toasts, [['success', 'statsJ.EditPanel.restoredMsg']])
  assert.deepEqual(ctx.hydrateCalls, [true])
  assert.deepEqual(ctx.markDirtyCalls, [], 'nothing to re-flag on success')
})

test('repeatId passes through only for a real repeat task', async () => {
  const repeat = binCtx({ e: { taskId: 7, repeatId: 'r42' } })
  await restoreFromBin(repeat)
  assert.equal(repeat.dispatchedPayload.repeatId, 'r42')
  assert.equal(isRepeatTask({ repeatId: 'r42' }), true, 'precondition: r42 is a live repeat id')

  const plain = binCtx({ e: { taskId: 8, repeatId: null } })
  await restoreFromBin(plain)
  assert.equal(plain.dispatchedPayload.repeatId, undefined,
    'a null repeatId must reach the store as undefined')

  const sentinel = binCtx({ e: { taskId: 9, repeatId: 'null' } })
  await restoreFromBin(sentinel)
  assert.equal(sentinel.dispatchedPayload.repeatId, undefined,
    'the legacy "null" string sentinel is truthy but NOT a repeat ([w56 F1])')
})

test('a failed restore keeps the item in the bin: error toast, re-flagged dirty fields, no hydrate', async () => {
  const ctx = binCtx({ e: { taskId: 42 }, dispatchError: new Error('REPEAT_TWIN_EXISTS') })
  await restoreFromBin(ctx)
  assert.deepEqual(ctx.toasts, [['error', 'statsC.RecycleBin.restoreFailedMsgREPEAT_TWIN_EXISTS']],
    'the failure surfaces the store error next to the restore-failed key — never a false success')
  assert.deepEqual(ctx.hydrateCalls, [], 'no hydrate after a failed restore')
  assert.deepEqual(ctx.markDirtyCalls, ['subtasks', 'imgs', 'files'],
    '[w33 P2] takeDirty consumed the flags; they are re-flagged so the edits still flush on retry')
  assert.deepEqual(ctx.toasts.filter(t => t[0] === 'success'), [], 'no success toast on failure')
})

test('a non-Error rejection still lands in the toast (the message itself is shown)', async () => {
  const ctx = binCtx({ e: { taskId: 42 }, dispatchError: 'string failure' })
  await restoreFromBin(ctx)
  assert.deepEqual(ctx.toasts, [['error', 'statsC.RecycleBin.restoreFailedMsgstring failure']])
})
