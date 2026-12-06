/**
 * ProjectOverviewView: evidence reload race guard + overdue day-caliber.
 *
 * [Race] reloadEvidence() fires from created() AND the onTodosChanged broadcast. Without a
 * sequence token two overlapping invocations can resolve out of order and the OLDER snapshot
 * lands last, leaving stale evidence (milestones/episodes) on the cards. Each invocation now
 * captures a seq token and only commits if it is still the newest one (same pattern as
 * DepView.loadPos's _posSeq) and the component is still alive.
 *
 * [Caliber] projectStats' overdue filter compared the raw `t.dayStart < today0` while the load
 * chip on the same card normalizes both sides through dayStart (todayBounds). With a drifted
 * (non-midnight) todayTimestamp a planned-today row counted as overdue AND planned-today at
 * once. Both compare sides now go through the same dayStart caliber.
 *
 * Run: node --test tests/unit/renderer/project-overview-evidence-race-and-overdue-caliber.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const dayjs = (await import('dayjs')).default
const bounds = await import('../../../renderer/js/utils/todayBounds.js')

// reloadEvidence reads window.todoAPI; a bare object (no bridge) routes it to the no-op branch
globalThis.window = globalThis.window || {}

/** Evaluate a .vue <script> block with its imports injected (same harness as maint-d26) */
function loadSFC (rel, inject = {}) {
  const src = read(rel)
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, rel + ': <script> block not found')
  const code = m[1]
    .replace(/^\s*import\s+.*$\n?/gm, '')
    .replace(/\s+as any/g, '')
    .replace(/export\s+default\s*\{/, 'return {')
  const names = Object.keys(inject)
  return new Function(...names, code)(...names.map(k => inject[k]))
}

function buildComp (loadMilestones) {
  return loadSFC('renderer/js/views/ProjectOverviewView.vue', {
    dayjs,
    FMT: { date: 'YYYY-MM-DD', cnDate: 'MMM D' },
    dueStateOf: () => null,
    loadMilestones,
    dayStart: bounds.dayStart,
    projectOverviewFacts: () => ({ milestones: [] }),
    dayPlannedLoad: (list) => list.length,
    loadLevel: () => 'ok',
    getEstimate: () => 1,
    PROJECT_STATUSES: [],
    normalizeStatus: s => s,
    statusI18nKey: () => '',
    STATUS_FILTER_I18N_KEYS: {},
    EmptyState: {},
    roleButtonActivate: () => {}
  })
}

/* ---------- evidence reload race ---------- */

function evidenceStore () {
  return {
    state: { category: { list: [], projectIds: [] }, projectV2: { projects: [], taskProjects: {} } },
    getters: { 'projectV2/all': [{ projectId: 'p1', legacyCategoryId: null }] },
    dispatch: async () => {}
  }
}

test('a stale reloadEvidence snapshot never lands last (seq-token guard)', async () => {
  const pending = [] // resolve fns, in call order
  const Comp = buildComp(() => new Promise(res => pending.push(res)))
  const ctx = { $store: evidenceStore(), projectEvidence: {}, _evAlive: true, _evSeq: 0 }

  const first = Comp.methods.reloadEvidence.call(ctx)  // seq 1
  const second = Comp.methods.reloadEvidence.call(ctx) // seq 2 (e.g. broadcast mid-flight)
  assert.equal(pending.length, 2)

  // the NEWER invocation resolves first and commits
  pending[1]([{ name: 'm2' }])
  await second
  assert.equal(ctx.projectEvidence.p1.milestones[0].name, 'm2', 'newer snapshot committed')

  // the OLDER invocation resolves afterwards and must NOT overwrite
  pending[0]([{ name: 'm1' }])
  await first
  assert.equal(ctx.projectEvidence.p1.milestones[0].name, 'm2', 'stale snapshot was discarded (older invocation must not land last)')
})

test('a reloadEvidence continuation after unmount does not commit', async () => {
  const pending = []
  const Comp = buildComp(() => new Promise(res => pending.push(res)))
  const ctx = { $store: evidenceStore(), projectEvidence: {}, _evAlive: true, _evSeq: 0 }
  const run = Comp.methods.reloadEvidence.call(ctx)
  ctx._evAlive = false // beforeUnmount ran mid-flight
  pending[0]([{ name: 'm1' }])
  await run
  assert.deepEqual(ctx.projectEvidence, {}, 'unmounted continuation left projectEvidence untouched')
})

/* ---------- overdue day-caliber (same dayStart caliber as the load chip) ---------- */

const todayMidnight = bounds.today0()
const drift = 9 * 3600 * 1000 // todayTimestamp drifted to 09:00 (non-midnight)

function storeWith (todos) {
  return {
    state: {
      todo: { todayTimestamp: todayMidnight + drift, todoList: todos },
      projectV2: { projects: [], taskProjects: Object.fromEntries(todos.map(t => [t.taskId, 'p1'])) },
      category: { list: [], projectIds: [] },
      settings: { dailyLoadWarnThreshold: 0 }
    },
    getters: {
      'projectV2/all': [{ projectId: 'p1', name: 'P', legacyCategoryId: null }],
      'category/byId': () => null,
      'category/projectMeta': {}
    }
  }
}

test('a planned-today row is not counted overdue when todayTimestamp is drifted', () => {
  const Comp = buildComp(async () => [])
  const todos = [{ taskId: 't1', delete: false, complete: false, dayStart: todayMidnight }]
  const card = Comp.computed.projects.call({ $store: storeWith(todos), projectEvidence: {} })[0]
  assert.equal(card.stats.overdue, 0, 'drifted todayTimestamp must not turn a planned-today row into overdue')
  assert.equal(card.load, 1, 'same row still counts as planned-today on the load chip')
})

test('a genuinely past-day incomplete row still counts overdue under the normalized caliber', () => {
  const Comp = buildComp(async () => [])
  const todos = [{ taskId: 't1', delete: false, complete: false, dayStart: todayMidnight - 24 * 3600 * 1000 }]
  const card = Comp.computed.projects.call({ $store: storeWith(todos), projectEvidence: {} })[0]
  assert.equal(card.stats.overdue, 1, 'yesterday incomplete row remains overdue')
  assert.equal(card.load, 0)
})
