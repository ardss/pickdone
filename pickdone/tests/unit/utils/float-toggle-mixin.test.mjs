/*
 * Unit tests for renderer/js/utils/floatToggleMixin.js — the desktop-float switch mixin:
 * "the SETTING records intent, the WINDOW is the truth". Drives the mixin's options against
 * a stub host component and a stub window.todoAPI to pin the real contracts: the visibility
 * re-read on mount, the storage ping filter (wrong key / null newValue are ignored, the
 * float-visibility key re-reads), the listener teardown on unmount, the toggle that always
 * re-reads actual visibility after show/hide (never assumes the write took), the browser
 * debug shell fallback (no API -> the setting is the truth), and the failed show/hide that
 * still refreshes instead of throwing. Also pins the exported ping key.
 * Run: node --test tests/unit/utils/float-toggle-mixin.test.mjs
 */
import '../../support/shims.mjs'
import { test, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import mixin, { FLOAT_VIS_PING_KEY } from '../../../renderer/js/utils/floatToggleMixin.js'

const listeners = new Map()
function installWindowStub (todoAPI) {
  globalThis.window.addEventListener = (type, fn) => { listeners.set(type, fn) }
  globalThis.window.removeEventListener = (type) => { listeners.delete(type) }
  globalThis.window.todoAPI = todoAPI
}
afterAll(() => {
  delete globalThis.window.addEventListener
  delete globalThis.window.removeEventListener
  delete globalThis.window.todoAPI
})

/** A minimal host component wired to the mixin's options. */
function host ({ set } = {}) {
  const ctx = {
    floatShown: null,
    set: set || (() => {}),
    _onFloatVisPing: undefined
  }
  for (const [k, fn] of Object.entries(mixin.methods)) ctx[k] = fn.bind(ctx)
  return ctx
}

const tick = (ms = 5) => new Promise(r => setTimeout(r, ms))

test('the exported ping key is stable (TomatoBar and the settings tab share it)', () => {
  assert.equal(FLOAT_VIS_PING_KEY, 'tomatoFloatVisPing')
})

test('mounted reads the real visibility and subscribes to the storage ping; unmount removes it', async () => {
  let shownCalls = 0
  installWindowStub({ tomatoFloatShown: async () => { shownCalls++; return 1 } })
  const ctx = host()
  mixin.mounted.call(ctx)
  await tick() // mounted() fires the async read without awaiting it
  assert.equal(shownCalls, 1, 'mount triggers the first read')
  assert.equal(ctx.floatShown, true, '1 (truthy) reads as shown')
  assert.equal(listeners.get('storage'), ctx._onFloatVisPing, 'the storage listener is registered')

  mixin.beforeUnmount.call(ctx)
  assert.equal(listeners.has('storage'), false, 'the listener is removed on unmount')
})

test('the storage ping re-reads only for the visibility key with a non-null newValue', async () => {
  let shownCalls = 0
  installWindowStub({ tomatoFloatShown: async () => { shownCalls++; return false } })
  const ctx = host()
  mixin.mounted.call(ctx)
  await tick()
  assert.equal(shownCalls, 1)
  ctx._onFloatVisPing({ key: 'someOtherKey', newValue: 'x' })
  assert.equal(shownCalls, 1, 'a foreign key is ignored')
  ctx._onFloatVisPing({ key: FLOAT_VIS_PING_KEY, newValue: null })
  assert.equal(shownCalls, 1, 'a null newValue (item removed) is ignored')
  ctx._onFloatVisPing(null)
  assert.equal(shownCalls, 1, 'a missing event is ignored')
  ctx._onFloatVisPing({ key: FLOAT_VIS_PING_KEY, newValue: '0' })
  assert.equal(shownCalls, 2, 'the visibility ping triggers a re-read')
  assert.equal(ctx.floatShown, false)
})

test('setTomatoFloat records the setting intent and re-reads the actual window state', async () => {
  const patches = []
  let visible = false
  installWindowStub({
    tomatoFloatShown: async () => visible,
    showTomatoFloat: async () => { visible = true },
    hideTomatoFloat: async () => { visible = false }
  })
  const ctx = host({ set: patch => patches.push({ ...patch }) })
  await ctx.setTomatoFloat(true)
  assert.deepEqual(patches, [{ enableTomatoFloating: true }], 'the setting records intent')
  assert.equal(ctx.floatShown, true, 'the re-read reflects the real window')
  await ctx.setTomatoFloat(false)
  assert.deepEqual(patches, [{ enableTomatoFloating: true }, { enableTomatoFloating: false }])
  assert.equal(ctx.floatShown, false)
})

test('without todoAPI (browser debug shell) the toggle falls back to the setting value', async () => {
  installWindowStub(undefined)
  const ctx = host()
  await ctx.refreshFloatShown()
  assert.equal(ctx.floatShown, null, 'the read is a no-op')
  await ctx.setTomatoFloat(true)
  assert.equal(ctx.floatShown, true, 'the setting value becomes the truth')
})

test('a show/hide failure is surfaced but the re-read still happens', async () => {
  const errs = []
  const prevErr = console.error
  console.error = (...a) => errs.push(a.join(' '))
  let shownCalls = 0
  try {
    installWindowStub({
      tomatoFloatShown: async () => { shownCalls++; return false },
      showTomatoFloat: async () => { throw new Error('window create failed') }
    })
    const ctx = host()
    await ctx.setTomatoFloat(true) // must not reject
    assert.ok(errs.some(e => e.includes('window create failed')), 'the failure is logged')
    assert.equal(shownCalls, 1, 'the re-read still ran after the failure')
    assert.equal(ctx.floatShown, false, 'the truth (still hidden) wins over the intent')
  } finally {
    console.error = prevErr
  }
})
