/**
 * The ui store's transient/dialog mutations and the inline-orphan undo closure — the slice no
 * other test drives:
 *   - setUpdateState: the updater badge mirror (ready/available set updateReady, everything else
 *     resets it)
 *   - setHoverTask: cross-highlight id, falsy normalizes to ''
 *   - openTomatoAbandon / closeTomatoAbandon / openTaskAccount: the tomato dialog + ledger
 *     posting-detail visibility flips
 *   - openSettingsAt / consumeSettingsTargetTab: the one-shot settings tab target (W8); a plain
 *     toggleSettings never touches it
 *   - the orphan-cleanup undo (the d21-A8 closure inside cleanupInlineCreated): clicking the undo
 *     link dispatches todo/restoreFromRecycle, success toasts on resolve, failure toasts honestly
 * Run: node --test tests/unit/renderer/store-ui-transient-mutations-orphan-undo.test.mjs
 */
import '../../support/shims.mjs'
import { test, afterEach } from 'vitest'
import assert from 'node:assert/strict'
import { trackPendingTimers } from '../../support/timers.mjs'

const timers = trackPendingTimers() // the orphan undo toast arms a real 5s timer
afterEach(() => timers.clearAll())

const Vuex = (await import('vuex')).default
const ui = (await import('../../../renderer/js/store/ui.js')).default

function makeStore ({ todoList = [], recycleList = [], todoImpl = {} } = {}) {
  const calls = { deleted: [], restored: [] }
  const store = new Vuex.createStore({
    modules: {
      ui,
      todo: {
        namespaced: true,
        state: () => ({ todoList, recycleList }),
        actions: {
          deleteTodo (_ctx, t) { if (todoImpl.deleteFails) return Promise.reject(todoImpl.deleteFails); calls.deleted.push(t && t.taskId); return Promise.resolve(true) },
          restoreFromRecycle (_ctx, p) { if (todoImpl.restoreRejects) return Promise.reject(todoImpl.restoreRejects); calls.restored.push(p); return Promise.resolve(true) },
          updateTodoFields (_ctx, p) { return Promise.resolve(true) }
        }
      }
    }
  })
  return { store, calls }
}

/* ---------- transient mutations ---------- */

test('setUpdateState mirrors the updater broadcasts into the badge flags', () => {
  const { store } = makeStore()
  store.commit('ui/setUpdateState', { status: 'ready' })
  assert.equal(store.state.ui.updateStatus, 'ready')
  assert.equal(store.state.ui.updateReady, true, 'ready flips the badge on')
  store.commit('ui/setUpdateState', { status: 'available' })
  assert.equal(store.state.ui.updateReady, true, 'available also counts as ready-to-install')
  store.commit('ui/setUpdateState', { status: 'downloading' })
  assert.equal(store.state.ui.updateReady, false, 'intermediate statuses reset the badge')
  store.commit('ui/setUpdateState', {})
  assert.equal(store.state.ui.updateStatus, 'idle', 'a missing status falls back to idle')
})

test('setHoverTask tracks the hovered id and normalizes falsy to ""', () => {
  const { store } = makeStore()
  assert.equal(store.state.ui.hoverTaskId, '')
  store.commit('ui/setHoverTask', 'tid_h1')
  assert.equal(store.state.ui.hoverTaskId, 'tid_h1')
  store.commit('ui/setHoverTask', null)
  assert.equal(store.state.ui.hoverTaskId, '', 'falsy clears the cross-highlight')
})

test('tomato abandon dialog + task account ledger visibility flips', () => {
  const { store } = makeStore()
  assert.equal(store.state.ui.tomatoAbandonVisible, false)
  store.commit('ui/openTomatoAbandon')
  assert.equal(store.state.ui.tomatoAbandonVisible, true, 'the abandon-focus dialog opens')
  store.commit('ui/closeTomatoAbandon')
  assert.equal(store.state.ui.tomatoAbandonVisible, false, 'closing hides it again')
  assert.equal(store.state.ui.accountTaskId, '')
  store.commit('ui/openTaskAccount', 'tid_p1')
  assert.equal(store.state.ui.accountTaskId, 'tid_p1', 'the ledger panel targets the task')
  store.commit('ui/openTaskAccount', null)
  assert.equal(store.state.ui.accountTaskId, '', 'a falsy id closes the ledger panel')
})

test('openSettingsAt aims a one-shot tab; plain toggles and consumption never fight it', () => {
  const { store } = makeStore()
  assert.equal(store.state.ui.settingsModalTargetTab, null)
  assert.equal(store.state.ui.showSettingsModal, false)
  store.commit('ui/openSettingsAt', 'sync')
  assert.equal(store.state.ui.settingsModalTargetTab, 'sync', 'the target tab is remembered for the mount')
  assert.equal(store.state.ui.showSettingsModal, true, 'the modal opens')
  store.commit('ui/toggleSettings', false) // user closes the modal without visiting the tab
  assert.equal(store.state.ui.settingsModalTargetTab, 'sync', 'a plain toggle never clears the target (W8 contract)')
  store.commit('ui/openSettingsAt', 'backup')
  assert.equal(store.state.ui.settingsModalTargetTab, 'backup', 'a later aimed open replaces the target')
  store.commit('ui/consumeSettingsTargetTab')
  assert.equal(store.state.ui.settingsModalTargetTab, null, 'the SettingsModal consumes the target on mount')
  store.commit('ui/openSettingsAt', '')
  assert.equal(store.state.ui.settingsModalTargetTab, null, 'an empty tab degrades to null (remembered-tab mode)')
  assert.equal(store.state.ui.showSettingsModal, true)
})

/* ---------- the orphan-cleanup undo closure ---------- */

// window.Vue.h stub with Vue's h(tag, propsOrChildren, children) shape; the 'a' undo links expose
// their onClick through props so the test can CLICK the toast's undo link like a user would
globalThis.window.Vue = { h: (tag, propsOrChildren, children) => (
  children === undefined ? { tag, props: null, children: propsOrChildren } : { tag, props: propsOrChildren, children }
) }

function messageStub () {
  const toasts = []
  const fn = opts => { toasts.push(opts); return { close () {} } }
  // the ElementPlus surface the cleanup closure uses directly: msg.success(...) / msg.error(...)
  const rec = type => message => { toasts.push({ type, message }) }
  fn.success = rec('success')
  fn.error = rec('error')
  fn.warning = rec('warning')
  fn.info = rec('info')
  fn.toasts = toasts
  fn.undoClick = () => {
    const last = toasts[toasts.length - 1]
    if (!last) throw new Error('no toast rendered')
    last.message.children[1].props.onClick()
  }
  return fn
}

async function cleanupOrphan (todoImpl = {}) {
  const elMessages = messageStub()
  const prevEP = globalThis.window.ElementPlus
  globalThis.window.ElementPlus = { ElMessage: elMessages }
  const prevFlush = globalThis.window.__editPanelFlushSave
  globalThis.window.__editPanelFlushSave = async () => true // the panel's save queue settled OK
  try {
    const { store, calls } = makeStore({ todoList: [{ taskId: 't-orphan', taskContent: '' }], todoImpl })
    store.commit('ui/openEdit', { taskId: 't-orphan', taskContent: '' })
    store.commit('ui/markInlineCreate', 't-orphan')
    await store.dispatch('ui/closeEditCleanup')
    return { store, calls, elMessages }
  } finally {
    globalThis.window.ElementPlus = prevEP
    if (prevFlush === undefined) delete globalThis.window.__editPanelFlushSave
    else globalThis.window.__editPanelFlushSave = prevFlush
  }
}

test('the orphan-undo link restores through todo/restoreFromRecycle and toasts success', async () => {
  const { store, calls, elMessages } = await cleanupOrphan()
  assert.deepEqual(calls.deleted, ['t-orphan'], 'the empty inline-created task was soft-deleted first')
  const toastsAfterDelete = elMessages.toasts.length
  // the delete landed: the task now lives in the recycle bin, exactly like a real soft delete
  store.state.todo.recycleList.push({ taskId: 't-orphan', taskContent: '' })
  elMessages.undoClick()
  await new Promise(r => setTimeout(r, 0)) // the restore dispatch is async
  assert.deepEqual(calls.restored, [{ taskId: 't-orphan' }], 'the undo restores via the shared recycle-bin path')
  const newToasts = elMessages.toasts.slice(toastsAfterDelete)
  assert.ok(newToasts.some(t => t.type === 'success'), 'a NEW success toast confirms the restore (not just the delete toast)')
})

test('a failed orphan-undo restore toasts the honest failure instead of success', async () => {
  const elMessages = messageStub()
  const prevEP = globalThis.window.ElementPlus
  globalThis.window.ElementPlus = { ElMessage: elMessages }
  const prevFlush = globalThis.window.__editPanelFlushSave
  globalThis.window.__editPanelFlushSave = async () => true
  const errs = []
  const prevErr = console.error
  console.error = m => errs.push(String(m))
  try {
    const store = new Vuex.createStore({
      modules: {
        ui,
        todo: {
          namespaced: true,
          state: () => ({ todoList: [{ taskId: 't-orphan', taskContent: '' }], recycleList: [{ taskId: 't-orphan' }] }),
          actions: {
            deleteTodo (_ctx, t) { return Promise.resolve(true) },
            restoreFromRecycle () { return Promise.reject(new Error('ipc down')) },
            updateTodoFields () { return Promise.resolve(true) }
          }
        }
      }
    })
    store.commit('ui/openEdit', { taskId: 't-orphan', taskContent: '' })
    store.commit('ui/markInlineCreate', 't-orphan')
    await store.dispatch('ui/closeEditCleanup')
    elMessages.undoClick()
    await new Promise(r => setTimeout(r, 0))
    assert.ok(elMessages.toasts.some(t => t.type === 'error' && String(t.message).includes('ipc down')),
      'the failed restore surfaces an error toast carrying the rejection reason (honest failure, d21-A8)')
    assert.ok(errs.some(m => m.includes('orphan-cleanup undo restore failed')), 'the rejection is logged, not swallowed silently')
  } finally {
    globalThis.window.ElementPlus = prevEP
    if (prevFlush === undefined) delete globalThis.window.__editPanelFlushSave
    else globalThis.window.__editPanelFlushSave = prevFlush
    console.error = prevErr
  }
})

test('an undo clicked after the task left the bin is a silent no-op (stale toast)', async () => {
  const { store, calls, elMessages } = await cleanupOrphan()
  // the task was purged from the bin while the toast was up: recycleList stays empty
  elMessages.undoClick()
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(calls.restored, [], 'no restore dispatch for a task that is not in the bin')
  assert.deepEqual(store.state.ui.inlineCreatedTaskId, '', 'the flag was consumed by the cleanup')
})
