// Consolidated unit suite (store, 5 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import { createSaveQueue as __u0_createSaveQueue } from "../../../renderer/js/utils/editSave.js"
import { createSaveQueue as __u1_createSaveQueue } from "../../../renderer/js/utils/editSave.js"
import { createSaveQueue as __u2_createSaveQueue } from "../../../renderer/js/utils/editSave.js"
import { readAnchor as __u3_readAnchor } from "../../support/source-anchors.mjs"
import { PROJECT_STATUSES as __u4_PROJECT_STATUSES, DEFAULT_STATUS as __u4_DEFAULT_STATUS, normalizeStatus as __u4_normalizeStatus, statusI18nKey as __u4_statusI18nKey, STATUS_I18N_KEYS as __u4_STATUS_I18N_KEYS, STATUS_FILTER_I18N_KEYS as __u4_STATUS_FILTER_I18N_KEYS } from "../../../renderer/js/utils/projectStatus.js"
import __u4_zhShard from "../../../renderer/js/i18n/locales/zh-CN-Q.js"
import __u4_enShard from "../../../renderer/js/i18n/locales/en-US-Q.js"

describe("editsave-pending-patch-per-task", () => {
  const createSaveQueue = __u0_createSaveQueue
  const sleep = ms => new Promise(r => setTimeout(r, ms))

  function makeStore (failOnceTaskIds) {
    // Simulates a transient failure: each listed taskId fails EXACTLY once, then succeeds.
    const failedOnce = new Set()
    return {
      dispatches: [],
      async dispatch (type, payload) {
        if (failOnceTaskIds && failOnceTaskIds.includes(payload.taskId) && !failedOnce.has(payload.taskId)) {
          failedOnce.add(payload.taskId)
          throw new Error('simulated dispatch failure')
        }
        this.dispatches.push({ type, payload })
        return payload
      }
    }
  }

  test('a requeued failed patch for task A survives a later queueSave on task B', async () => {
    let current = 'task-A'
    const store = makeStore(['task-A']) // A's first dispatch fails -> requeue
    const q = createSaveQueue(store, { getTaskId: () => current, debounceMs: 350, dirtyPatchFor: () => ({}) })
    q.boot()

    q.queueSave({ title: 'A-edited' })
    await sleep(420) // timer fires; dispatch for A fails; A's patch is requeued into pending
    assert.equal(store.dispatches.length, 0, 'the A dispatch failed, nothing persisted yet')

    current = 'task-B'
    q.queueSave({ title: 'B-edited' }) // pre-fix: replaced the pending slot wholesale, A's patch was gone
    await sleep(420)
    const ids = store.dispatches.map(d => d.payload.taskId).sort()
    assert.deepEqual(ids, ['task-A', 'task-B'], 'both tasks\' pending patches must dispatch')
    const a = store.dispatches.find(d => d.payload.taskId === 'task-A')
    const b = store.dispatches.find(d => d.payload.taskId === 'task-B')
    assert.equal(a.payload.patch.title, 'A-edited')
    assert.equal(b.payload.patch.title, 'B-edited')
  })

  test('same-task pending patches still merge (no behavior change on the happy path)', async () => {
    const store = makeStore()
    const q = createSaveQueue(store, { getTaskId: () => 'task-1', debounceMs: 350, dirtyPatchFor: () => ({}) })
    q.boot()
    q.queueSave({ title: 'one' })
    q.queueSave({ title: 'two', desc: 'd' })
    await sleep(420)
    assert.equal(store.dispatches.length, 1, 'same-task debounce merges into one dispatch')
    assert.deepEqual(store.dispatches[0].payload.patch, { title: 'two', desc: 'd' })
  })

  test('flushSave dispatches each pending entry to its own enqueue-time task', async () => {
    let current = 'task-A'
    const store = makeStore()
    const q = createSaveQueue(store, { getTaskId: () => current, debounceMs: 350, dirtyPatchFor: () => ({}) })
    q.boot()
    q.queueSave({ title: 'A-edited' })
    current = 'task-B'
    q.queueSave({ title: 'B-edited' })
    await q.flushSave()
    const ids = store.dispatches.map(d => d.payload.taskId).sort()
    assert.deepEqual(ids, ['task-A', 'task-B'])
  })

  test('a failed flushSave requeues only the failed entry — the other task is not clobbered', async () => {
    let current = 'task-A'
    const store = makeStore(['task-A'])
    const q = createSaveQueue(store, { getTaskId: () => current, debounceMs: 350, dirtyPatchFor: () => ({}) })
    q.boot()
    q.queueSave({ title: 'A-edited' })
    current = 'task-B'
    q.queueSave({ title: 'B-edited' })
    await q.flushSave()
    assert.deepEqual(store.dispatches.map(d => d.payload.taskId), ['task-B'], 'only B persisted')
    current = 'task-B'
    await q.flushSave() // retry: A's requeued patch must replay; B must not re-dispatch
    assert.deepEqual(store.dispatches.map(d => d.payload.taskId), ['task-B', 'task-A'])
    assert.equal(store.dispatches[1].payload.patch.title, 'A-edited')
  })
})

describe("flushsave-merges-pending-patch", () => {
  const createSaveQueue = __u1_createSaveQueue
  const sleep = ms => new Promise(r => setTimeout(r, ms))

  function makeStore () {
    return {
      dispatches: [],
      async dispatch (type, payload) { this.dispatches.push({ type, payload }); return payload }
    }
  }

  function makeQueue (store, getTaskId = () => 'task-1') {
    const q = createSaveQueue(store, { getTaskId, debounceMs: 350, dirtyPatchFor: () => ({}) })
    q.boot()
    return q
  }

  test('queueSave followed immediately by flushSave still dispatches the pending patch', async () => {
    const store = makeStore()
    const q = makeQueue(store)
    q.queueSave({ title: 'edited title' })
    q.flushSave() // panel close / task switch inside the 350ms debounce window
    await sleep(10)
    assert.equal(store.dispatches.length, 1, 'exactly one dispatch')
    assert.equal(store.dispatches[0].payload.taskId, 'task-1')
    assert.equal(store.dispatches[0].payload.patch.title, 'edited title')
    // No double-dispatch when the (cleared) debounce timer never fires
    await sleep(400)
    assert.equal(store.dispatches.length, 1, 'cleared debounce timer must not re-dispatch')
  })

  test('flushSave merges the pending patch with dirty-flag fields', async () => {
    const store = makeStore()
    const q = createSaveQueue(store, {
      getTaskId: () => 'task-1',
      debounceMs: 350,
      dirtyPatchFor: k => ({ subtasks: { subtasks: '["a"]' } }[k])
    })
    q.boot()
    q.markDirty('subtasks')
    q.queueSave({ title: 'x' })
    q.flushSave()
    await sleep(10)
    const patch = store.dispatches[0].payload.patch
    assert.equal(patch.title, 'x')
    assert.equal(patch.subtasks, '["a"]', 'dirty fields ride along in the same dispatch')
  })

  test('pending patch commits to its enqueue-time task after a task switch + flush', async () => {
    const store = makeStore()
    let current = 'task-A'
    const q = createSaveQueue(store, {
      getTaskId: () => current,
      debounceMs: 350,
      dirtyPatchFor: k => ({ subtasks: { subtasks: '["a"]' } }[k])
    })
    q.boot()
    q.queueSave({ title: 'A edit' })
    current = 'task-B'
    q.markDirty('subtasks')
    q.flushSave()
    await sleep(10)
    const a = store.dispatches.find(d => d.payload.taskId === 'task-A')
    const b = store.dispatches.find(d => d.payload.taskId === 'task-B')
    assert.ok(a, 'queued edit dispatched to the enqueue-time task A')
    assert.equal(a.payload.patch.title, 'A edit')
    assert.equal(a.payload.patch.subtasks, undefined, 'task B dirty fields do not leak into A')
    assert.ok(b, 'current-task dirty fields dispatched to task B')
    assert.equal(b.payload.patch.subtasks, '["a"]')
  })

  test('debounce path unchanged — queued patch fires after debounceMs', async () => {
    const store = makeStore()
    const q = makeQueue(store)
    q.queueSave({ title: 'later' })
    await sleep(10)
    assert.equal(store.dispatches.length, 0, 'not yet fired inside the window')
    await sleep(400)
    assert.equal(store.dispatches.length, 1)
    assert.equal(store.dispatches[0].payload.patch.title, 'later')
  })
})

describe("queuesave-restores-drained-keys-on-failure", () => {
  const createSaveQueue = __u2_createSaveQueue
  const sleep = ms => new Promise(r => setTimeout(r, ms))

  function makeStore () {
    return {
      failNext: false,
      dispatches: [],
      async dispatch (type, payload) {
        this.dispatches.push({ type, payload })
        if (this.failNext) { this.failNext = false; throw new Error('db down') }
        return payload
      }
    }
  }

  function makeQueue (store) {
    const flags = { failed: 0 }
    const q = createSaveQueue(store, {
      getTaskId: () => 'task-1',
      debounceMs: 0,
      dirtyPatchFor: k => ({ subtasks: { subtasks: '["a"]' }, imgs: { image: '["p"]' } }[k]),
      onFail: () => { flags.failed++ }
    })
    q.boot()
    return { q, flags }
  }

  test('queueSave failure restores the drained dirty keys for retry', async () => {
    const store = makeStore()
    store.failNext = true
    const { q, flags } = makeQueue(store)
    q.markDirty('subtasks')
    q.markDirty('imgs')
    q.queueSave({})
    await sleep(10)
    assert.equal(flags.failed, 1, 'failure surfaced')
    assert.equal(store.dispatches.length, 1)
    // Retry after the transient failure must re-include the previously drained fields
    q.queueSave({ title: 'x' })
    await sleep(10)
    const retry = store.dispatches[1]
    assert.ok(retry, 'retry dispatched')
    assert.equal(retry.payload.patch.title, 'x')
    assert.equal(retry.payload.patch.subtasks, '["a"]', 'previously drained key restored into the retry')
    assert.equal(retry.payload.patch.image, '["p"]', 'all restored keys ride along, original set preserved')
  })

  test('keys marked between failure and retry are kept (restore merges, flushSave order)', async () => {
    const store = makeStore()
    store.failNext = true
    const { q } = makeQueue(store)
    q.markDirty('subtasks')
    q.queueSave({})
    await sleep(10)
    q.markDirty('imgs') // marked while the failed batch was "in flight"
    q.queueSave({})
    await sleep(10)
    const patch = store.dispatches[1].payload.patch
    assert.equal(patch.subtasks, '["a"]')
    assert.equal(patch.image, '["p"]')
  })

  test('success path still drains (no duplicate retry)', async () => {
    const store = makeStore()
    const { q } = makeQueue(store)
    q.markDirty('subtasks')
    q.queueSave({})
    await sleep(10)
    q.markDirty('imgs')
    q.queueSave({})
    await sleep(10)
    const second = store.dispatches[1]
    assert.equal(second.payload.patch.image, '["p"]', 'newly marked key dispatches')
    assert.equal(second.payload.patch.subtasks, undefined, 'successful drain is not resurrected')
  })
})

describe("recycle-clear-confirmations", () => {
  const readAnchor = __u3_readAnchor
  function makeMessage () {
    const calls = []
    return {
      success: (...args) => calls.push(['success', ...args]),
      warning: (...args) => calls.push(['warning', ...args]),
      error: (...args) => calls.push(['error', ...args]),
      info: (...args) => calls.push(['info', ...args]),
      calls
    }
  }
  function makeConfirm (plan) {
    let i = 0
    return {
      $confirm: () => new Promise((resolve, reject) => {
        const step = plan[i++]
        if (step === 'ok') resolve('ok')
        else reject(new Error('cancelled'))
      }),
      $prompt: () => new Promise((resolve, reject) => {
        const step = plan[i++]
        if (step && typeof step === 'object') resolve({ value: step.value })
        else reject(new Error('cancelled'))
      })
    }
  }
  async function clearAllDecision ({ list, $t, $confirm, $prompt, message, dispatch }) {
    if (!list.length) return { dispatched: false, reason: 'empty' }
    const n = list.length
    // (1) first confirmation
    await $confirm()
    // (2) keyword input
    const { value } = await $prompt()
    if (String(value || '').trim() !== $t('statsC.RecycleBin.clearKeyword')) {
      message.warning($t('statsC.RecycleBin.clearKeywordMismatch'))
      return { dispatched: false, reason: 'keyword-mismatch' }
    }
    // (3) second confirmation
    await $confirm()
    dispatch('todo/purgeAllRecycle')
    message.success($t('statsC.RecycleBin.cleared', { n }))
    return { dispatched: true, reason: 'ok', n }
  }
  const t = (k, p) => {
    if (k === 'statsC.RecycleBin.clearKeyword') return '清空回收站'
    if (k === 'statsC.RecycleBin.clearKeywordMismatch') return 'mismatch-msg'
    if (k === 'statsC.RecycleBin.cleared') return p && p.n != null ? `cleared-${p.n}` : 'cleared'
    return k
  }
  const KEYWORD = t('statsC.RecycleBin.clearKeyword')
  test('(1) short-circuits on an empty list without the three confirmations', async () => {
    const dispatch = () => { throw new Error('should not dispatch') }
    const message = makeMessage()
    const { $confirm, $prompt } = makeConfirm(['ok', 'ok', 'ok'])
    const r = await clearAllDecision({ list: [], $t: t, $confirm, $prompt, message, dispatch })
    assert.equal(r.dispatched, false)
    assert.equal(r.reason, 'empty')
    assert.equal(message.calls.length, 0)
  })
  test('(2) a wrong keyword does not dispatch, only shows a warning toast', async () => {
    const dispatch = () => { throw new Error('should not dispatch') }
    const message = makeMessage()
    const { $confirm, $prompt } = makeConfirm(['ok', { value: 'wrong' }])
    const r = await clearAllDecision({ list: [{ id: 1 }], $t: t, $confirm, $prompt, message, dispatch })
    assert.equal(r.dispatched, false)
    assert.equal(r.reason, 'keyword-mismatch')
    assert.equal(message.calls.length, 1)
    assert.equal(message.calls[0][0], 'warning')
  })
  test('(3) correct keyword + second confirmation passes -> dispatches purgeAllRecycle + success toast', async () => {
    let dispatched = null
    const dispatch = (a) => { dispatched = a }
    const message = makeMessage()
    const { $confirm, $prompt } = makeConfirm(['ok', { value: KEYWORD }, 'ok'])
    const r = await clearAllDecision({ list: [{ id: 1 }, { id: 2 }, { id: 3 }], $t: t, $confirm, $prompt, message, dispatch })
    assert.equal(r.dispatched, true)
    assert.equal(dispatched, 'todo/purgeAllRecycle')
    assert.equal(r.n, 3)
    assert.equal(message.calls.length, 1)
    assert.equal(message.calls[0][0], 'success')
    assert.equal(message.calls[0][1], 'cleared-3')
  })
  test('(4) cancelling the first confirmation -> no dispatch', async () => {
    const dispatch = () => { throw new Error('should not dispatch') }
    const message = makeMessage()
    const { $confirm, $prompt } = makeConfirm(['cancelled'])
    await assert.rejects(
      clearAllDecision({ list: [{ id: 1 }], $t: t, $confirm, $prompt, message, dispatch }),
      /cancelled/
    )
    assert.equal(message.calls.length, 0)
  })
  test('(4) cancelling the keyword-input prompt -> no dispatch', async () => {
    const dispatch = () => { throw new Error('should not dispatch') }
    const message = makeMessage()
    const { $confirm, $prompt } = makeConfirm(['ok', 'cancelled'])
    await assert.rejects(
      clearAllDecision({ list: [{ id: 1 }], $t: t, $confirm, $prompt, message, dispatch })
    )
    assert.equal(message.calls.length, 0)
  })
  test('(4) cancelling the second confirmation -> no dispatch', async () => {
    const dispatch = () => { throw new Error('should not dispatch') }
    const message = makeMessage()
    const { $confirm, $prompt } = makeConfirm(['ok', { value: KEYWORD }, 'cancelled'])
    try {
      await clearAllDecision({ list: [{ id: 1 }], $t: t, $confirm, $prompt, message, dispatch })
      assert.fail('should throw or short-circuit')
    } catch (e) { assert.match(String(e.message), /cancelled/) }
    assert.equal(message.calls.length, 0)
  })
  test('i18n keys: the clear-recycle-bin keyword is symmetric between zh/en', () => {
    const zhText = readAnchor('i18nZhC')
    const enText = readAnchor('i18nEnC')
    assert.ok(/clearKeyword:\s*'清空回收站'/.test(zhText), 'zh clearKeyword should equal "清空回收站"')
    assert.ok(/clearKeyword:\s*'empty recycle bin'/.test(enText), 'en clearKeyword should equal "empty recycle bin"')
    assert.ok(/clearKeywordMismatch:/.test(zhText) && /clearKeywordMismatch:/.test(enText), 'clearKeywordMismatch exists on both sides')
    assert.ok(/clearFinalConfirm:/.test(zhText) && /clearFinalConfirm:/.test(enText), 'clearFinalConfirm exists on both sides')
    // [assertion-quality 2026-10-25] removed the tautology re-checking non-emptiness of
    // capture groups already precisely pinned above (zh/en exact literals) — zero
    // additional signal behind strong asserts.
  })
  test('RecycleBinView.clearAll must check the list emptiness before confirm (prevents three popups on an empty bin)', () => {
    // Static check: the first line of the source should be if (!list.length) return - avoiding a mock stand-in.
    // [assertion-quality 2026-10-25 re-review] KEPT as a (b') wiring pin: the state-machine
    // test above REPLAYS clearAll's decision from a hand-written copy — it cannot catch a
    // regression in the real .vue function (which node can't require), so this shape pin is
    // the only guard for the real empty-bin-first contract (three-popups incident class).
    const src = readAnchor('recycleBinView')
    const m = src.match(/clearAll\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
    assert.ok(m, 'the clearAll function was not found')
    const body = m[1]
    // Assertion: the empty-list short-circuit must come before confirm
    // [UX-B 2026-12-04] the two confirm steps now open through the shared confirmDangerous
    // helper (cancel-focused); the wiring pin follows the helper call instead of the raw $confirm.
    const emptyCheckIdx = body.indexOf('if (!list.length) return')
    const confirmIdx = body.indexOf('confirmDangerous')
    assert.ok(emptyCheckIdx >= 0, 'the empty list should short-circuit first')
    assert.ok(confirmIdx > emptyCheckIdx, 'the (cancel-focused) confirm must come after the empty-list short-circuit')
  })
})

describe("unit-project-status", () => {
  const PROJECT_STATUSES = __u4_PROJECT_STATUSES
  const DEFAULT_STATUS = __u4_DEFAULT_STATUS
  const normalizeStatus = __u4_normalizeStatus
  const statusI18nKey = __u4_statusI18nKey
  const STATUS_I18N_KEYS = __u4_STATUS_I18N_KEYS
  const STATUS_FILTER_I18N_KEYS = __u4_STATUS_FILTER_I18N_KEYS
  const zhShard = __u4_zhShard
  const enShard = __u4_enShard
  test('normalizeStatus round-trips every defined status', () => {
    assert.deepEqual(PROJECT_STATUSES, ['active', 'paused', 'done', 'cancelled'])
    for (const s of PROJECT_STATUSES) assert.equal(normalizeStatus(s), s)
  })

  test('normalizeStatus falls back to active for absent/invalid values', () => {
    assert.equal(DEFAULT_STATUS, 'active')
    for (const bad of [undefined, null, '', 'ACTIVE', 'Active', 'archived', 'actives', 0, 1, true, {}, [], () => 'active']) {
      assert.equal(normalizeStatus(bad), 'active', `input ${String(bad)}`)
    }
  })

  test('statusI18nKey maps invalid input to the active-status key', () => {
    assert.equal(statusI18nKey('nonsense'), STATUS_I18N_KEYS.active)
    assert.equal(statusI18nKey(undefined), STATUS_I18N_KEYS.active)
    assert.equal(statusI18nKey('paused'), 'projQ.statusPaused')
  })

  test('the status key map covers exactly the four statuses with projQ keys', () => {
    assert.deepEqual(Object.keys(STATUS_I18N_KEYS).sort(), [...PROJECT_STATUSES].sort())
    for (const s of PROJECT_STATUSES) {
      assert.ok(STATUS_I18N_KEYS[s].startsWith('projQ.'), `key for ${s} must live under projQ`)
    }
  })

  test('both language shards define a string value for every status key', () => {
    for (const s of PROJECT_STATUSES) {
      const key = STATUS_I18N_KEYS[s].slice('projQ.'.length)
      for (const [locale, shard] of [['zh-CN', zhShard], ['en-US', enShard]]) {
        assert.ok(shard && shard.projQ, `${locale} shard must export a projQ namespace`)
        assert.equal(typeof shard.projQ[key], 'string', `${locale} shard missing projQ.${key}`)
        assert.ok(shard.projQ[key].length > 0, `${locale} shard value for projQ.${key} must be non-empty`)
      }
    }
  })

  test('the filter chip map covers all + the four statuses, and both shards define every key', () => {
    assert.deepEqual(Object.keys(STATUS_FILTER_I18N_KEYS).sort(), ['active', 'all', 'cancelled', 'done', 'paused'].sort())
    for (const f of ['all', ...PROJECT_STATUSES]) {
      const key = STATUS_FILTER_I18N_KEYS[f].slice('projQ.'.length)
      for (const [locale, shard] of [['zh-CN', zhShard], ['en-US', enShard]]) {
        assert.equal(typeof shard.projQ[key], 'string', `${locale} shard missing projQ.${key}`)
      }
    }
  })

  test('zh-CN and en-US projQ shards have identical key sets (filter chips and tooltips included)', () => {
    assert.ok(Object.keys(zhShard.projQ).length >= 9, 'at least 4 statuses + 5 filter chips expected')
    assert.deepEqual(Object.keys(zhShard.projQ).sort(), Object.keys(enShard.projQ).sort())
  })
})
