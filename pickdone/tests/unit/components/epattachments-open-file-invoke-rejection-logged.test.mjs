/**
 * Pins how EpAttachments.openFileUrl handles failures of the open-file IPC:
 * - A rejected invoke is routed to the renderer logger explicitly. An explicit empty catch would
 *   swallow it, because the global unhandledrejection capture (installGlobalErrorCapture in
 *   renderer/js/utils/logger.js) never sees a rejection that already has a handler.
 * - A structured {missing:true} result keeps the missing-file warning toast.
 * Harness: the SFC <script lang="ts"> body is copied to a temp dir with its few TS casts stripped, and
 * the logger is swapped for a recording stub through the import specifier.
 * Run: node --test tests/unit/components/epattachments-open-file-invoke-rejection-logged.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import os from 'node:os'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SRC = 'renderer/js/components/edit-panel/EpAttachments.vue'

/** Extract the <script lang="ts"> body and strip the few TS casts it uses. */
async function loadComponent () {
  const src = readFileSync(path.join(ROOT, SRC), 'utf8')
  const m = src.match(/<script lang="ts">([\s\S]*?)<\/script>/)
  assert.ok(m, 'script block found')
  let js = m[1].replace(/ as (any|HTMLElement)\b/g, '')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ep-att-openfile-'))
  // Recording stub swapped in for the real logger via the import specifier.
  writeFileSync(path.join(dir, 'logger-stub.mjs'), `
const calls = []
export const logger = {
  info: () => {}, warn: () => {},
  error: (msg, stack) => { calls.push({ level: 'error', msg: String(msg), stack: stack ? String(stack) : '' }) },
  flush: () => {}
}
export const __calls = calls
`)
  js = js.replace("from '../../utils/logger.js'", "from './logger-stub.mjs'")
  // Every remaining RELATIVE import must resolve against the real renderer tree: the script text
  // is executed from a temp copy, so any '../../x.js' left in place silently resolves against
  // os.tmpdir()'s parent and dies with ERR_MODULE_NOT_FOUND (this broke when EpAttachments grew
  // its second import, core.js's isRenderableAttachmentUrl). Rewriting the whole class — not one
  // specifier — keeps the harness immune to future imports.
  js = js.replace(/from '((?:\.\.\/)+[^']+)'/g,
    (_, rel) => `from '${pathToFileURL(path.join(ROOT, 'renderer/js/components/edit-panel', rel)).href}'`)
  const modPath = path.join(dir, 'component.mjs')
  writeFileSync(modPath, js)
  // The relative rewrite now pulls in real renderer modules (core.js → i18n) that touch `window`
  // at module load, so the shell stub must exist BEFORE the import — per-test todoAPI/ElementPlus
  // still override afterwards (tests assign onto the same object).
  globalThis.window = globalThis.window || { location: { hash: '' } }
  globalThis.localStorage = globalThis.localStorage || {
    getItem: () => null, setItem: () => {}, removeItem: () => {}
  }
  const stub = await import(pathToFileURL(path.join(dir, 'logger-stub.mjs')).href)
  const mod = await import(pathToFileURL(modPath).href)
  return { comp: mod.default, calls: stub.__calls }
}

test('openFileUrl logs an invoke-level rejection instead of swallowing it', async () => {
  const { comp, calls } = await loadComponent()
  const before = calls.length
  // Simulate the main-process 'open-file' locked gate rejecting the invoke.
  globalThis.window = globalThis.window || {}
  globalThis.window.todoAPI = { openFile: () => Promise.reject(new Error('locked')) }
  comp.methods.openFileUrl.call({ $t: k => k }, { url: 'local://abc' })
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('rejection was never logged')), 1000)
    setTimeout(() => { clearTimeout(t); resolve() }, 50)
  })
  const logged = calls.slice(before)
  assert.ok(logged.length >= 1, 'invoke-level failure must reach the renderer logger')
  assert.match(logged[0].msg, /open-file invoke failed/)
  assert.match(logged[0].msg, /locked/)
})

test('openFileUrl keeps the missing-file warning toast for structured {missing:true} results', async () => {
  const { comp, calls } = await loadComponent()
  const toasts = []
  globalThis.window = globalThis.window || {}
  globalThis.window.todoAPI = { openFile: () => Promise.resolve({ missing: true, name: 'a.txt' }) }
  const before = calls.length
  // W78-F2: toasts ride the $message wrapper (installToastBelowChrome), not raw ElMessage.
  comp.methods.openFileUrl.call({ $t: k => k, $message: opts => toasts.push(opts) }, { url: 'local://gone' })
  await new Promise(r => setTimeout(r, 50))
  assert.equal(toasts.length, 1, 'missing-file toast preserved')
  assert.equal(toasts[0].type, 'warning')
  assert.equal(calls.length, before, 'structured missing result must NOT be logged as an error')
})
