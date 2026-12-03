/**
 * [extension-connect] The one-click button behavior — syncCrossPlatformMethods.
 * connectBrowserExtension() (renderer/js/components/settings/syncCrossPlatformMethods.js).
 *
 * 2026-12-04 loopback-handshake redesign: connect() now returns a nonce-gated loopback
 * /connect?n=... URL that the renderer must open EXTERNALLY (window.todoAPI.openExternal).
 *
 * Behavior under test (the method object is driven directly against a stubbed
 * window.extensionConnectAPI / window.todoAPI / $message — same seam as the capture-tab
 * tests; no DOM, no source-regex):
 *   - success: the loopback /connect?n= URL opens via openExternal + success toast;
 *   - bridge failure ({ok:false,error}): error toast with the failure message, nothing opened;
 *   - missing/unavailable bridge API: silent no-op (no toast spam when the host lacks the channel);
 *   - a connectUrl that never opens (openExternal unavailable/rejecting) surfaces an error toast;
 *   - re-entrancy guard: a second click while busy is dropped.
 *
 * Run: node --test tests/unit/renderer/settings/extension-connect.test.mjs
 */
import '../../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const { syncCrossPlatformMethods } = await import(pathToFileURL(path.join(ROOT, 'renderer/js/components/settings/syncCrossPlatformMethods.js')))

/** Build a component instance with only the state + methods the flow touches. */
function makeInstance ({ api, openExternal, messages } = {}) {
  const inst = {
    _extConnBusy: false,
    $t: (key, params) => key + (params ? ':' + JSON.stringify(params) : ''),
    $message: {
      success: m => { messages.push(['success', m]) },
      error: m => { messages.push(['error', m]) }
    }
  }
  globalThis.window.extensionConnectAPI = api
  globalThis.window.todoAPI = { openExternal: openExternal || (async () => {}) }
  return Object.assign(inst, syncCrossPlatformMethods)
}

test('success: the nonce-gated loopback connect URL opens externally + success toast', async () => {
  const messages = []
  const opened = []
  const inst = makeInstance({
    messages,
    api: { connect: async () => ({ ok: true, connectUrl: 'http://127.0.0.1:7791/connect?n=feedface' }) },
    openExternal: url => { opened.push(url); return Promise.resolve() }
  })
  await inst.connectBrowserExtension()
  assert.deepEqual(opened, ['http://127.0.0.1:7791/connect?n=feedface'], 'the handshake page opens in the default browser')
  assert.equal(messages.length, 1)
  assert.equal(messages[0][0], 'success')
  assert.match(messages[0][1], /connectExtensionDone/)
  assert.equal(inst._extConnBusy, false, 'the busy flag always clears')
})

test('bridge failure: error toast carries the failure reason, nothing opens', async () => {
  const messages = []
  const opened = []
  const inst = makeInstance({
    messages,
    api: { connect: async () => ({ ok: false, error: 'capture door is not running — enable it in Settings -> Connections', connectUrl: null }) },
    openExternal: url => { opened.push(url); return Promise.resolve() }
  })
  await inst.connectBrowserExtension()
  assert.equal(opened.length, 0, 'no connect page on failure')
  assert.equal(messages[0][0], 'error')
  assert.match(messages[0][1], /capture door is not running/)
})

test('unavailable bridge API: silent no-op (no crash, no toast, nothing opened)', async () => {
  const messages = []
  const opened = []
  const inst = makeInstance({ messages, api: null, openExternal: url => { opened.push(url); return Promise.resolve() } })
  await inst.connectBrowserExtension()
  assert.deepEqual(messages, [])
  assert.deepEqual(opened, [])
})

test('a response without a connectUrl surfaces an error instead of a fake success', async () => {
  const messages = []
  const opened = []
  const inst = makeInstance({
    messages,
    api: { connect: async () => ({ ok: true, connectUrl: null }) },
    openExternal: url => { opened.push(url); return Promise.resolve() }
  })
  await inst.connectBrowserExtension()
  assert.deepEqual(opened, [])
  assert.equal(messages[0][0], 'error')
  assert.match(messages[0][1], /connect URL/)
})

test('openExternal failure surfaces an error toast (the page never opened)', async () => {
  const messages = []
  const inst = makeInstance({
    messages,
    api: { connect: async () => ({ ok: true, connectUrl: 'http://127.0.0.1:7789/connect?n=aa' }) },
    openExternal: () => Promise.reject(new Error('shell refused'))
  })
  await inst.connectBrowserExtension()
  assert.equal(messages[0][0], 'error')
  assert.match(messages[0][1], /shell refused/)
})

test('re-entrancy: a click while a connect is already in flight is dropped', async () => {
  const messages = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  let calls = 0
  const inst = makeInstance({
    messages,
    api: { connect: () => { calls++; return gate.then(() => ({ ok: true, connectUrl: 'http://127.0.0.1:7789/connect?n=bb' })) } }
  })
  const first = inst.connectBrowserExtension()
  await inst.connectBrowserExtension() // busy → dropped immediately
  assert.equal(calls, 1, 'the second click did not reach the bridge')
  release()
  await first
  assert.equal(calls, 1)
  assert.equal(messages[0][0], 'success')
})
