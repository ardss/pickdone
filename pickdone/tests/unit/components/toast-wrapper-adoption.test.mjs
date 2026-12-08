/**
 * Pins that long-lived component toasts go through the $message wrapper
 * (utils/uiFeedback.js installToastBelowChrome), whose 64px below-chrome offset keeps them from
 * landing over the quick-add / search chrome; raw ElementPlus.ElMessage calls are not used.
 * Covered sites: EpAttachments.openFileUrl (missing-file, structured-error and invoke-rejection
 * toasts) and TomatoFloatPage.openRemoteTodo (missing-todo warning).
 * Behavioural assertion: with the injected $message wrapper present the toast is delivered THROUGH
 * it and a spy on window.ElementPlus.ElMessage stays cold; with a live todo openRemoteTodo summons
 * the main window and never toasts. Methods are extracted from the SFCs with a recording logger
 * stand-in injected for the module-scope import.
 * Run: node --test tests/unit/components/toast-wrapper-adoption.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

function extractMethod (file, name, params = '') {
  const sfc = readFileSync(path.join(ROOT, file), 'utf8')
  const m = sfc.match(new RegExp(`(?:async )?${name} \\([^)]*\\) \\{[\\s\\S]*?\\n {4}\\}`))
  assert.ok(m, `method ${name} found in ${file}`)
  const src = m[0].replace(/ as (any|HTMLElement)\b/g, '')
  // The method keeps its ORIGINAL signature (so `f` etc. stay bound); `params` become
  // closure-scope stand-ins for module-scope imports (e.g. EpAttachments' `logger`).
  // eslint-disable-next-line no-new-func
  const factory = new Function(params, 'return (function ' + src + ')')
  return factory(noopLogger)
}

// EpAttachments' openFileUrl body calls the module-scope `logger`; extraction injects a
// recording stand-in so the test stays behavioral (toasts) without loading the whole SFC.
const noopLogger = { info: () => {}, warn: () => {}, error: () => {}, flush: () => {} }

function spyRawElMessage () {
  globalThis.window = globalThis.window || {}
  const raw = []
  globalThis.window.ElementPlus = { ElMessage: opts => raw.push(opts) }
  return raw
}

test('EpAttachments openFileUrl missing-file toast goes through the $message wrapper', async () => {
  const openFileUrl = extractMethod('renderer/js/components/edit-panel/EpAttachments.vue', 'openFileUrl', 'logger')
  const raw = spyRawElMessage()
  const viaWrapper = []
  globalThis.window.todoAPI = { openFile: () => Promise.resolve({ missing: true, name: 'a.txt' }) }
  openFileUrl.call({ $t: k => k, $message: o => viaWrapper.push(o) }, { url: 'local://gone' })
  await new Promise(r => setTimeout(r, 30))
  assert.equal(viaWrapper.length, 1, 'toast must be delivered through the injected wrapper')
  assert.equal(viaWrapper[0].type, 'warning')
  assert.equal(viaWrapper[0].duration, 6000)
  assert.equal(raw.length, 0, 'raw ElementPlus.ElMessage must NOT be called')
})

test('EpAttachments openFileUrl structured-error toast goes through the $message wrapper', async () => {
  const openFileUrl = extractMethod('renderer/js/components/edit-panel/EpAttachments.vue', 'openFileUrl', 'logger')
  const raw = spyRawElMessage()
  const viaWrapper = []
  globalThis.window.todoAPI = { openFile: () => Promise.resolve({ ok: false, error: 'no association' }) }
  openFileUrl.call({ $t: k => k, $message: o => viaWrapper.push(o) }, { url: 'local://gone' })
  await new Promise(r => setTimeout(r, 30))
  assert.equal(viaWrapper.length, 1, 'structured-error toast must ride the wrapper')
  assert.equal(viaWrapper[0].type, 'error')
  // [UX-audit row 11] the raw OS error text stays out of the toast — friendly prefix only
  assert.doesNotMatch(viaWrapper[0].message, /no association/, 'raw OS error must not ride the toast')
  assert.equal(viaWrapper[0].message, 'statsJ.EditPanel.attachmentOpenFailed', 'toast carries the friendly key text only ($t is identity here)')
  assert.equal(raw.length, 0, 'raw ElementPlus.ElMessage must NOT be called')
})

test('EpAttachments openFileUrl invoke-level rejection toasts through the wrapper', async () => {
  const openFileUrl = extractMethod('renderer/js/components/edit-panel/EpAttachments.vue', 'openFileUrl', 'logger')
  const raw = spyRawElMessage()
  const viaWrapper = []
  globalThis.window.todoAPI = { openFile: () => Promise.reject(new Error('locked')) }
  openFileUrl.call({ $t: k => k, $message: o => viaWrapper.push(o) }, { url: 'local://gone' })
  await new Promise(r => setTimeout(r, 30))
  assert.equal(viaWrapper.length, 1, 'invoke-level failure still reaches the user via the wrapper')
  assert.equal(viaWrapper[0].type, 'error')
  // [UX-audit row 11] the raw exception text stays out of the toast — friendly prefix only
  assert.doesNotMatch(viaWrapper[0].message, /locked/, 'raw exception must not ride the toast')
  assert.equal(viaWrapper[0].message, 'statsJ.EditPanel.attachmentOpenFailed', 'toast carries the friendly key text only ($t is identity here)')
  assert.equal(raw.length, 0)
})

test('TomatoFloatPage openRemoteTodo missing-todo toast goes through the $message wrapper', () => {
  const openRemoteTodo = extractMethod('renderer/js/views/TomatoFloatPage.vue', 'openRemoteTodo')
  const raw = spyRawElMessage()
  const viaWrapper = []
  const calls = []
  globalThis.window.todoAPI = { showMainFromFloat: () => calls.push('show') }
  openRemoteTodo.call({
    $t: k => k,
    $message: o => viaWrapper.push(o),
    remoteRun: null,
    $store: { state: { todo: { todoList: [] } } }
  })
  assert.equal(viaWrapper.length, 1, 'absent linked-todo warning must ride the wrapper')
  assert.equal(viaWrapper[0].type, 'warning')
  assert.match(viaWrapper[0].message, /remoteTodoMissing/)
  assert.equal(raw.length, 0, 'raw ElementPlus.ElMessage must NOT be called')
  assert.equal(calls.length, 0, 'absent todo must not summon the main window')
})

test('TomatoFloatPage openRemoteTodo with a live todo summons the main window and never toasts', () => {
  const openRemoteTodo = extractMethod('renderer/js/views/TomatoFloatPage.vue', 'openRemoteTodo')
  const raw = spyRawElMessage()
  const viaWrapper = []
  const calls = []
  globalThis.window.todoAPI = { showMainFromFloat: () => calls.push('show') }
  openRemoteTodo.call({
    $t: k => k,
    $message: o => viaWrapper.push(o),
    remoteRun: { attachTodoId: 't1' },
    $store: { state: { todo: { todoList: [{ taskId: 't1', delete: false }] } } }
  })
  assert.deepEqual(calls, ['show'])
  assert.equal(viaWrapper.length, 0)
  assert.equal(raw.length, 0)
})
