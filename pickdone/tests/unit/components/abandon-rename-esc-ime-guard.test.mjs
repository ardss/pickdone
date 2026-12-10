/**
 * Pins the Esc guards of the abandon / rename inputs: an Esc that cancels an IME composition
 * (isComposing / keyCode 229) must never act on the UI.
 * TomatoAbandonModal (guarded onEsc on the modal root):
 * - An IME-composition Esc does not cancel the abandon.
 * - Esc inside the reason input with typed text CLEARS the reason and keeps the modal open; Esc
 *   inside an empty reason input cancels (second-Esc exit path); a plain Esc outside the input
 *   cancels.
 * SnManageCategoriesModal: the rename input's @keydown.esc carries the same IME guard shape as its
 * Enter binding.
 * The component options are loaded by evaluating the SFC <script> block.
 * Run: node --test tests/unit/components/abandon-rename-esc-ime-guard.test.mjs
 */
import { test, beforeAll, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { focusedMinutesText } = await import('../../../renderer/js/utils/tomatoShared.js')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SFC = path.join(ROOT, 'renderer/js/components/TomatoAbandonModal.vue')
const SN_SFC = path.join(ROOT, 'renderer/js/components/side-nav/SnManageCategoriesModal.vue')

let cleanupGlobals = () => {}

function loadComponent () {
  const src = fs.readFileSync(SFC, 'utf8')
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, 'TomatoAbandonModal.vue: <script> block not found')
  const code = m[1]
    .replace(/^\s*import\s+[^;]+?from\s+'[^']+'\s*$/mg, '')
    .replace(/\bas\s+any\b/g, '')
    .replace(/export\s+default\s*\{/, 'return {')
  const factory = new Function('dialogA11y', 'focusedMinutesText', code)
  return factory({}, focusedMinutesText)
}

beforeAll(() => {
  const { JSDOM } = require('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></body></html>'.replace('</body></body>', '</body>'), { url: 'http://localhost/' })
  const w = dom.window
  const g = globalThis
  const setGlobal = (k, v) => {
    try { g[k] = v } catch { Object.defineProperty(g, k, { value: v, configurable: true, writable: true }) }
  }
  for (const [k, v] of Object.entries({
    window: w, document: w.document, navigator: w.navigator,
    HTMLElement: w.HTMLElement, SVGElement: w.SVGElement, Element: w.Element, Node: w.Node,
    CustomEvent: w.CustomEvent, KeyboardEvent: w.KeyboardEvent
  })) setGlobal(k, v)
  cleanupGlobals = () => {
    for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'SVGElement', 'Element', 'Node', 'CustomEvent', 'KeyboardEvent']) {
      try { delete g[k] } catch { Object.defineProperty(g, k, { value: undefined, configurable: true }) }
    }
    dom.window.close()
  }
})

afterAll(() => { cleanupGlobals() })

function mount () {
  const Vue = require('vue')
  const Vuex = require('vuex')
  const Comp = loadComponent()
  const calls = { giveUp: 0, close: 0 }
  const store = Vuex.createStore({
    state: { tomato: { startedAt: Date.now() - 5 * 60000 }, ui: {} },
    actions: { 'tomato/giveUp': () => { calls.giveUp++ } },
    mutations: { 'ui/closeTomatoAbandon': () => { calls.close++ } }
  })
  const app = Vue.createApp(Comp)
  app.use(store)
  app.config.globalProperties.$t = (key) => key
  app.config.globalProperties.$announce = () => {}
  const host = globalThis.document.createElement('div')
  globalThis.document.body.appendChild(host)
  const vm = app.mount(host)
  return { vm, calls }
}

/** jsdom KeyboardEvent with isComposing/keyCode patched on (matching real IME Esc) */
function escEvent ({ isComposing, keyCode, target }) {
  const ev = new globalThis.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  Object.defineProperty(ev, 'isComposing', { value: isComposing })
  Object.defineProperty(ev, 'keyCode', { value: keyCode })
  if (target) Object.defineProperty(ev, 'target', { value: target })
  return ev
}

test('IME composition Esc (keyCode 229 / isComposing) does NOT cancel the abandon', () => {
  const { vm, calls } = mount()
  vm.onEsc(escEvent({ isComposing: true, keyCode: 229 }))
  vm.onEsc(escEvent({ isComposing: false, keyCode: 229 }))
  vm.onEsc(escEvent({ isComposing: true, keyCode: 27 }))
  assert.equal(calls.close, 0, 'IME-cancel Esc must not close the modal / cancel the abandon')
})

test('Esc inside the reason input with typed text CLEARS the reason and keeps the modal open', () => {
  const { vm, calls } = mount()
  const input = globalThis.document.createElement('input')
  input.className = 'abandon-reason-input'
  vm.reason = '打字中'
  vm.onEsc(escEvent({ isComposing: false, keyCode: 27, target: input }))
  assert.equal(vm.reason, '', 'Esc in a non-empty reason input clears the text')
  assert.equal(calls.close, 0, 'the abandon stays open after the clear')
})

test('Esc inside an EMPTY reason input cancels (second-Esc exit path)', () => {
  const { vm, calls } = mount()
  const input = globalThis.document.createElement('input')
  input.className = 'abandon-reason-input'
  vm.reason = ''
  vm.onEsc(escEvent({ isComposing: false, keyCode: 27, target: input }))
  assert.equal(calls.close, 1, 'empty-input Esc still cancels the abandon')
})

test('a plain Esc outside the input still cancels the abandon', () => {
  const { vm, calls } = mount()
  const root = globalThis.document.createElement('div')
  vm.onEsc(escEvent({ isComposing: false, keyCode: 27, target: root }))
  assert.equal(calls.close, 1, 'plain Esc closes the modal')
})

test('template wires the guarded onEsc on the modal root', () => {
  const src = fs.readFileSync(SFC, 'utf8')
  assert.match(src, /@keydown\.esc="onEsc"/, 'root must bind onEsc, not cancelAbandon')
})

test('SnManageCategoriesModal rename-input Esc carries the IME guard (same shape as its Enter)', () => {
  const src = fs.readFileSync(SN_SFC, 'utf8')
  const escLine = src.split('\n').find(l => l.includes('@keydown.esc') && l.includes('cancelMgrEdit'))
  assert.ok(escLine, 'esc binding on the rename input not found')
  assert.match(escLine, /isComposing \|\| e\.keyCode === 229/, 'Esc must be guarded for IME composition')
})
