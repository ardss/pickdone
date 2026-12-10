/**
 * EditPanelWork task-switch isolation, stale-response guard, and string tid_* prop support:
 * 1. Switching taskId from Task A to Task B resets editingId, epForm, fndForm, decForm, srcForm,
 *    and save states so saving on Task B never carries Task A's episode id (preventing re-parenting).
 * 2. Out-of-order async load() responses for Task A arriving after Task B loaded are discarded.
 * 3. Same-task post-save refresh preserves epSaveState.
 * 4. taskId prop accepts string tid_* IDs without Vue prop-type warnings.
 *
 * Run: node --test tests/unit/renderer/editpanel-work-task-switch-reset.test.mjs
 */
import '../../support/shims.mjs'
import { test, beforeAll, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const WORK_SFC = path.join(ROOT, 'renderer/js/components/editpanel/EditPanelWork.vue')

let cleanupGlobals = () => {}
let Vue

function deferred () {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function loadWorkComponent (commitStub) {
  const src = readFileSync(WORK_SFC, 'utf8')
  const sm = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  const tm = src.match(/<template>([\s\S]*?)<\/template>/)
  assert.ok(sm && tm, 'EditPanelWork.vue script and template blocks present')
  const code = sm[1]
    .replace(/^\s*import\s+.*$/gm, '')
    .replace(/\bas\s+any\b/g, '')
    .replace(/:\s*any(?=[\s,)\]=;])/g, '')
    .replace(/export\s+default\s*\{/, 'return {')
  const comp = new Function('commit', code)(commitStub)
  comp.template = tm[1]
  return comp
}

beforeAll(() => {
  const { JSDOM } = require('jsdom')
  const g = globalThis
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
  const w = dom.window
  for (const [k, v] of Object.entries({
    window: w, document: w.document, navigator: w.navigator,
    HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, SVGElement: w.SVGElement
  })) {
    try { g[k] = v } catch { Object.defineProperty(g, k, { value: v, configurable: true, writable: true }) }
  }
  Vue = require('vue')
  cleanupGlobals = () => { dom.window.close() }
})

afterAll(() => { cleanupGlobals() })

test('switching taskId resets editingId/forms/save states and never re-parents Task A episode onto Task B', async () => {
  const commits = []
  const warnings = []
  const dataByTask = {
    tid_task_a: {
      episodes: [{ episodeId: 'ep_from_a', taskId: 'tid_task_a', startedAt: 1000, summary: 'goal: A goal\noutcome: A out\nnextAction: A next', role: 'agent' }],
      sources: [], findings: [], decisions: []
    },
    tid_task_b: {
      episodes: [{ episodeId: 'ep_from_b', taskId: 'tid_task_b', startedAt: 2000, summary: 'B goal', role: 'human' }],
      sources: [], findings: [], decisions: []
    }
  }
  globalThis.window.todoAPI = {
    dbCall: async (op, id) => {
      const bucket = dataByTask[id] || { episodes: [], sources: [], findings: [], decisions: [] }
      if (op === 'queryEpisodesByTask') return bucket.episodes
      if (op === 'querySourcesByTask') return bucket.sources
      if (op === 'queryFindingsByTask') return bucket.findings
      if (op === 'queryDecisionsByTask') return bucket.decisions
      return []
    }
  }

  const WorkComp = loadWorkComponent(async (domain, action, payload) => {
    commits.push({ domain, action, payload })
    return 'ep_new'
  })

  const state = Vue.reactive({ taskId: 'tid_task_a', taskTitle: 'Task A' })
  const app = Vue.createApp({
    components: { WorkComp },
    setup () { return { state } },
    template: '<WorkComp ref="work" :task-id="state.taskId" :task-title="state.taskTitle" />'
  })
  app.config.warnHandler = (msg) => { warnings.push(msg) }
  app.config.globalProperties.$t = k => k
  app.component('app-icon', { template: '<i/>' })
  const host = globalThis.document.createElement('div')
  globalThis.document.body.appendChild(host)
  const rootVm = app.mount(host)
  await new Promise(r => setTimeout(r, 15))

  const vm = rootVm.$refs.work
  assert.equal(warnings.length, 0, 'string tid_* taskId must not trigger Vue prop-type warnings: ' + warnings.join('; '))
  assert.equal(vm.episodes.length, 1)
  assert.equal(vm.episodes[0].episodeId, 'ep_from_a')

  // User clicks Edit on Task A's episode and fills other forms / save states
  vm.editEpisode(vm.episodes[0])
  assert.equal(vm.editingId, 'ep_from_a')
  assert.equal(vm.epForm.goal, 'A goal')
  vm.fndForm.statement = 'Task A finding'
  vm.decForm.choice = 'Task A decision'
  vm.srcForm.externalId = 'https://example.com/a'
  vm.epSaveState = 'Saved'
  vm.fndSaveState = 'Saved'
  vm.decSaveState = 'Saved'
  vm.srcSaveState = 'Saved'

  // Switch open panel to Task B
  state.taskId = 'tid_task_b'
  state.taskTitle = 'Task B'
  await Vue.nextTick()
  await new Promise(r => setTimeout(r, 15))

  assert.equal(vm.editingId, '', 'editingId cleared on task switch')
  assert.equal(vm.epForm.goal, '', 'epForm reset on task switch')
  assert.equal(vm.epForm.role, 'human', 'epForm role reset to default')
  assert.equal(vm.fndForm.statement, '', 'fndForm reset on task switch')
  assert.equal(vm.decForm.choice, '', 'decForm reset on task switch')
  assert.equal(vm.srcForm.externalId, '', 'srcForm reset on task switch')
  assert.equal(vm.epSaveState, '', 'epSaveState cleared on task switch')
  assert.equal(vm.fndSaveState, '', 'fndSaveState cleared on task switch')
  assert.equal(vm.decSaveState, '', 'decSaveState cleared on task switch')
  assert.equal(vm.srcSaveState, '', 'srcSaveState cleared on task switch')

  // User now creates a new episode on Task B and saves
  vm.epForm.goal = 'Fresh B episode'
  await vm.saveEpisode()

  assert.equal(commits.length, 1)
  assert.equal(commits[0].payload.taskId, 'tid_task_b')
  assert.equal('id' in commits[0].payload, false, 'must NOT send Task A editingId (would re-parent Task A episode onto Task B)')
  assert.equal(vm.epSaveState, 'statsJ.EditPanel.workEpisodeSaveOk', 'same-task post-save load preserves epSaveState')

  app.unmount()
})

test('stale-response guard drops out-of-order Task A load resolving after Task B load', async () => {
  const slowA = deferred()
  globalThis.window.todoAPI = {
    dbCall: (op, id) => {
      if (id === 'tid_slow_a' && op === 'queryEpisodesByTask') return slowA.promise
      if (id === 'tid_fast_b' && op === 'queryEpisodesByTask') {
        return Promise.resolve([{ episodeId: 'ep_b', taskId: 'tid_fast_b', summary: 'B episode', role: 'human' }])
      }
      if (id === 'tid_fast_b' && op === 'queryFindingsByTask') {
        return Promise.resolve([{ findingId: 'f_b', statement: 'B finding' }])
      }
      return Promise.resolve([])
    }
  }

  const WorkComp = loadWorkComponent(async () => 'ok')
  const state = Vue.reactive({ taskId: 'tid_slow_a', taskTitle: 'Slow A' })
  const app = Vue.createApp({
    components: { WorkComp },
    setup () { return { state } },
    template: '<WorkComp ref="work" :task-id="state.taskId" :task-title="state.taskTitle" />'
  })
  app.config.globalProperties.$t = k => k
  app.component('app-icon', { template: '<i/>' })
  const host = globalThis.document.createElement('div')
  globalThis.document.body.appendChild(host)
  const rootVm = app.mount(host)
  await Vue.nextTick()

  // Switch to Task B while Task A's queryEpisodesByTask is still pending
  state.taskId = 'tid_fast_b'
  state.taskTitle = 'Fast B'
  await Vue.nextTick()
  await new Promise(r => setTimeout(r, 15))

  const vm = rootVm.$refs.work
  assert.equal(vm.episodes.length, 1)
  assert.equal(vm.episodes[0].episodeId, 'ep_b')
  assert.equal(vm.findings.length, 1)

  // Now Task A's stale query resolves late — must NOT clobber Task B's lists
  slowA.resolve([{ episodeId: 'ep_stale_a', taskId: 'tid_slow_a', summary: 'Stale A', role: 'human' }])
  await new Promise(r => setTimeout(r, 15))

  assert.equal(vm.episodes.length, 1)
  assert.equal(vm.episodes[0].episodeId, 'ep_b', 'stale Task A response must not overwrite Task B episodes')
  assert.equal(vm.findings.length, 1, 'Task B findings remain intact')

  app.unmount()
})
