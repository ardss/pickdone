/**
 * [W85 F1] ProjectOverviewView "planned today" load uses the DayRail day caliber.
 *
 * The card's today-load filter used a bare strict `t.dayStart === today0` — a drifted row whose
 * dayStart carries a non-midnight time-of-day was excluded, forking from the DayRail's
 * dayStart-normalized caliber. Both sides are now normalized through dayStart (todayBounds).
 * The .vue <script> block is evaluated with the loadSFC harness family (see maint-d26), and the
 * projects computed is driven against a minimal store mock.
 *
 * Run: node --test tests/unit/renderer/project-overview-today-load-caliber.test.mjs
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

/** Evaluate a .vue <script> block with its imports injected (same harness as maint-d26) */
function loadSFC (rel, inject = {}) {
  const src = read(rel)
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, rel + ': <script> block not found')
  const code = m[1]
    .replace(/^\s*import\s+.*$\n?/gm, '')
    .replace(/\s+as any/g, '') // strip the file's single TS annotation
    .replace(/export\s+default\s*\{/, 'return {')
  const names = Object.keys(inject)
  return new Function(...names, code)(...names.map(k => inject[k]))
}

const today0 = bounds.today0()

const Comp = loadSFC('renderer/js/views/ProjectOverviewView.vue', {
  dayjs,
  FMT: { date: 'YYYY-MM-DD', cnDate: 'MMM D', cnMonth: 'YYYY年MM月', cnFull: 'YYYY年MM月D日 dddd' },
  dueStateOf: () => null,
  loadMilestones: async () => [],
  dayStart: bounds.dayStart,
  projectOverviewFacts: () => ({ milestones: [] }),
  dayPlannedLoad: (list, est) => list.reduce((s, t) => s + est(t.taskId), 0),
  loadLevel: () => 'ok',
  getEstimate: () => 1,
  PROJECT_STATUSES: [],
  normalizeStatus: s => s,
  statusI18nKey: () => '',
  STATUS_FILTER_I18N_KEYS: {},
  EmptyState: {},
  roleButtonActivate: () => {}
})

function storeWith (todos) {
  return {
    state: {
      todo: { todayTimestamp: today0, todoList: todos },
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

const drift = 3600 * 1000 // one hour past midnight: same day, but never strictly === today0

test('a drifted dayStart row of TODAY counts toward the project load (dayStart-normalized)', () => {
  const todos = [{ taskId: 't1', delete: false, dayStart: today0 + drift }]
  const ctx = { $store: storeWith(todos), projectEvidence: {} }
  const cards = Comp.computed.projects.call(ctx)
  assert.equal(cards.length, 1)
  assert.equal(cards[0].load, 1, 'drifted today row must count (bare === excluded it)')
})

test('rows on other days still do not count toward the today load', () => {
  const todos = [
    { taskId: 't1', delete: false, dayStart: today0 + drift },
    { taskId: 't2', delete: false, dayStart: today0 + 30 * 3600 * 1000 },
    { taskId: 't3', delete: false, dayStart: today0 - 24 * 3600 * 1000 }
  ]
  const ctx = { $store: storeWith(todos), projectEvidence: {} }
  const cards = Comp.computed.projects.call(ctx)
  assert.equal(cards[0].load, 1, 'only the today row counts')
})
