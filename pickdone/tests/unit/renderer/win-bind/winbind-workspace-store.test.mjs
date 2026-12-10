/**
 * Vuex module `winbind` — one task, many entries (a task's window workspace).
 *
 * Rules:
 *  1. refresh builds per-task arrays and drops entries of unknown tasks.
 *  2. releaseOutside adds another entry to the same task instead of replacing it; a full store is
 *     an error toast and nothing is added.
 *  3. activate without entryId opens the whole workspace and reports the reopened pages; with
 *     entryId it opens that one entry only; a partly failed workspace is a warning, a missing
 *     window an error.
 *  4. unbind with entryId removes one entry and leaves the rest.
 *  5. Mutations: ADD replaces the same id, UPDATE appends an unseen entry, REMOVE of an empty
 *     task is a no-op.
 *  6. Feature off (no winBind keys on the bridge): every action is a silent no-op.
 *
 * The REAL module is driven with a hand-rolled action context and a stubbed window.todoAPI
 * (same seam as winbind-store.test.mjs).
 * Run: node --test --test-force-exit tests/unit/renderer/win-bind/winbind-workspace-store.test.mjs
 */

import '../../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'

const mod = (await import('../../../../renderer/js/store/winbind.js')).default

/* Same shim workaround as winbind-store.test.mjs: flat shard keys resolve to the raw key, so
 * point i18n.global.t at the real flat zh lexicon (the store holds the same module instance). */
{
  const i18nMod = await import('../../../../renderer/js/i18n/index.js')
  i18nMod.default.global.t = (k, p) => {
    let s = String(i18nMod.lookupMessage(k, 'zh-CN') || k)
    if (p) for (const [key, v] of Object.entries(p)) s = s.replaceAll('{' + key + '}', String(v))
    return s
  }
}

const PAGE = { processName: 'msedge', title: 'Docs', url: 'https://example.com/docs', tabTitle: 'Docs' }
const APP = { processName: 'notepad', title: 'notes.txt - Notepad' }
const entry = (id, ref) => ({ id, ref })

function makeCtx ({ todoList = [] } = {}) {
  const state = mod.state()
  const ctx = {
    state,
    rootState: { todo: { todoList } },
    commit (type, payload) {
      const fn = mod.mutations[type]
      if (fn) fn(state, payload)
    }
  }
  ctx.dispatch = async (type, payload) => (mod.actions[type] ? mod.actions[type](ctx, payload) : undefined)
  return ctx
}

const ipc = []
const toasts = []
function stubApi (impl = {}) {
  ipc.length = 0; toasts.length = 0
  const rec = (name, dflt) => async (...a) => {
    ipc.push([name, ...a])
    return (impl[name] || dflt)(...a)
  }
  globalThis.window.todoAPI = {
    winBindIdentify: rec('identify', async () => null),
    winBindBind: rec('bind', async () => null),
    winBindActivate: rec('activate', async () => null),
    winBindUnbind: rec('unbind', async () => null),
    winBindList: rec('list', async () => ({ bindings: [] }))
  }
  globalThis.window.appUI = {
    $message: {
      success: m => toasts.push(['success', m]),
      error: m => toasts.push(['error', m]),
      info: m => toasts.push(['info', m]),
      warning: m => toasts.push(['warning', m])
    }
  }
}
const setTodo = ref => ({ window: ref })

test('refresh builds per-task arrays and drops entries of unknown tasks', async () => {
  stubApi({
    list: async () => ({
      bindings: [
        { id: 'a', taskId: 'T1', ref: PAGE },
        { id: 'b', taskId: 'T1', ref: APP },
        { id: 'c', taskId: 'T2', ref: PAGE },
        { id: 'd', taskId: 'GONE', ref: APP },
        { id: '', taskId: 'T1', ref: PAGE }
      ]
    })
  })
  const ctx = makeCtx({ todoList: [{ taskId: 'T1' }, { taskId: 'T2' }] })
  assert.equal(await ctx.dispatch('refresh'), true)
  assert.equal(ctx.state.bindings.T1.length, 2)
  assert.equal(ctx.state.bindings.T1[1].ref.processName, 'notepad')
  assert.equal(ctx.state.bindings.GONE, undefined)
  assert.deepEqual(Object.keys(ctx.state.bindings).sort(), ['T1', 'T2'])
})

test('releaseOutside adds a second entry to the same task instead of replacing it', async () => {
  stubApi({
    identify: async () => setTodo(APP),
    bind: async () => ({ ok: true, binding: { id: 'a', ref: APP } })
  })
  const ctx = makeCtx()
  await ctx.dispatch('releaseOutside', { taskId: 'T1' })
  stubApi({
    identify: async () => setTodo(PAGE),
    bind: async () => ({ ok: true, binding: { id: 'b', ref: PAGE } })
  })
  await ctx.dispatch('releaseOutside', { taskId: 'T1' })
  assert.deepEqual(ctx.state.bindings.T1.map(x => x.id), ['a', 'b'])
  assert.equal(ctx.state.identifying, null)
})

test('releaseOutside: a full store is an error toast, nothing added', async () => {
  stubApi({ identify: async () => setTodo(APP), bind: async () => ({ ok: false, reason: 'STORE_ERROR' }) })
  const ctx = makeCtx()
  await ctx.dispatch('releaseOutside', { taskId: 'T1' })
  assert.equal(ctx.state.bindings.T1, undefined)
  assert.equal(ctx.state.lastFeedback.kind, 'bind-failed')
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0][0], 'error')
})

test('activate without entryId opens the whole workspace and reports the reopened pages', async () => {
  stubApi({
    activate: async () => ({
      ok: true, entries: 3, failed: 0,
      results: [{ ok: true, via: 'PAGE_SHOWING' }, { ok: true, via: 'URL_OPENED' }, { ok: true, via: 'HWND' }]
    })
  })
  const ctx = makeCtx()
  await ctx.dispatch('activate', { taskId: 'T1' })
  assert.deepEqual(ipc, [['activate', 'T1', undefined]])
  assert.equal(ctx.state.lastFeedback.kind, 'activated')
  assert.match(toasts[0][1], /3/)
  assert.doesNotMatch(toasts[0][1], /statsJ\./)
  assert.equal(ctx.state.activating, null)
})

test('activate with entryId opens that one entry only', async () => {
  stubApi({ activate: async () => ({ ok: true, via: 'TAB_SELECTED' }) })
  const ctx = makeCtx()
  await ctx.dispatch('activate', { taskId: 'T1', entryId: 'b' })
  assert.deepEqual(ipc, [['activate', 'T1', 'b']])
  assert.equal(toasts[0][0], 'success')
  // a legacy bare task id still works
  await ctx.dispatch('activate', 'T1')
  assert.deepEqual(ipc[1], ['activate', 'T1', undefined])
})

test('activate: partly failed workspace is a warning, a missing window an error', async () => {
  stubApi({ activate: async () => ({ ok: false, reason: 'SOME_FAILED', entries: 3, failed: 1, results: [] }) })
  const ctx = makeCtx()
  await ctx.dispatch('activate', { taskId: 'T1' })
  assert.deepEqual(toasts, [['warning', '工作区有 1/3 项没能打开']])
  assert.equal(ctx.state.lastFeedback.reason, 'SOME_FAILED')
  toasts.length = 0
  stubApi({ activate: async () => ({ ok: false, reason: 'NOT_FOUND' }) })
  await ctx.dispatch('activate', { taskId: 'T1' })
  assert.deepEqual(toasts.map(x => x[0]), ['error'])
  assert.equal(ctx.state.activating, null)
})

test('unbind with entryId removes one entry and leaves the rest', async () => {
  stubApi({ unbind: async () => ({ ok: true }) })
  const ctx = makeCtx()
  ctx.commit('ADD_BINDING', { taskId: 'T1', entry: entry('a', APP) })
  ctx.commit('ADD_BINDING', { taskId: 'T1', entry: entry('b', PAGE) })
  await ctx.dispatch('unbind', { taskId: 'T1', entryId: 'a' })
  assert.deepEqual(ipc, [['unbind', 'T1', 'a']])
  assert.deepEqual(ctx.state.bindings.T1.map(x => x.id), ['b'])
  // whole workspace: the task key disappears, not an empty array
  await ctx.dispatch('unbind', { taskId: 'T1' })
  assert.deepEqual(ipc[1], ['unbind', 'T1', undefined])
  assert.deepEqual(ctx.state.bindings, {})
})

test('mutations: ADD replaces the same id, UPDATE appends an unseen entry, REMOVE of an empty task is a no-op', () => {
  const ctx = makeCtx()
  ctx.commit('ADD_BINDING', { taskId: 'T1', entry: entry('a', { processName: 'msedge' }) })
  ctx.commit('ADD_BINDING', { taskId: 'T1', entry: entry('a', PAGE) })
  assert.deepEqual(ctx.state.bindings.T1, [entry('a', PAGE)])
  ctx.commit('UPDATE_BINDING', { taskId: 'T1', entry: entry('b', APP) })
  assert.deepEqual(ctx.state.bindings.T1.map(x => x.id), ['a', 'b'])
  ctx.commit('REMOVE_BINDING', { taskId: 'T9', entryId: 'zz' })
  assert.deepEqual(ctx.state.bindings.T1.map(x => x.id), ['a', 'b'])
})

test('feature off (no winBind keys on the bridge): every action is a silent no-op', async () => {
  globalThis.window.todoAPI = {}
  const ctx = makeCtx()
  ctx.commit('ADD_BINDING', { taskId: 'T1', entry: entry('a', PAGE) })
  await ctx.dispatch('releaseOutside', { taskId: 'T1' })
  await ctx.dispatch('activate', { taskId: 'T1' })
  await ctx.dispatch('unbind', { taskId: 'T1' })
  assert.deepEqual(ctx.state.bindings.T1.map(x => x.id), ['a'])
  assert.equal(ctx.state.lastFeedback, null)
})
