/**
 * Regression test: DepView.vue V2 project support for loadMs and projectInfo.
 * (a) loadMs resolves legacyCategoryId without getting stuck in msLoaded=false when
 *     this.projectId is 'prj_legacy_100001' and pid is 100001.
 * (b) projectInfo surfaces projectV2.deadline for V2 projects and falls back to
 *     category/projectMeta keyed by legacyCategoryId.
 *
 * Run: node --test tests/unit/components/depview-v2-milestones-deadline.test.mjs
 */
import '../../setup.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { projectHeaderInfo } from '../../../renderer/js/components/dep-view/deps.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const sfc = readFileSync(path.join(ROOT, 'renderer/js/components/DepView.vue'), 'utf8')

function extractMethod (name, params) {
  const m = sfc.match(new RegExp(`${name} \\(\\) \\{[\\s\\S]*?\\n {4}\\},`))
  assert.ok(m, `method ${name} found in DepView.vue`)
  const body = m[0].replace(new RegExp(`^${name} \\(\\) \\{`), '').replace(/\},$/, '')
  // eslint-disable-next-line no-new-func
  return new Function(...params, body)
}

test('DepView loadMs finishes loading for prj_legacy_* projectId resolved to numeric legacyCategoryId', async () => {
  const loadMs = extractMethod('loadMs', ['loadMilestones'])
  const loadedPids = []
  const fakeLoadMilestones = async pid => {
    loadedPids.push(pid)
    return [{ id: 'm1', title: 'Beta', date: Date.now() + 86400000 }]
  }
  const ctx = {
    projectId: 'prj_legacy_100001',
    msList: [],
    msLoaded: true,
    msError: false,
    $store: {
      getters: {
        'projectV2/byId': id => (id === 'prj_legacy_100001' ? { projectId: id, legacyCategoryId: 100001 } : null)
      }
    }
  }

  loadMs.call(ctx, fakeLoadMilestones)
  assert.equal(ctx.msLoaded, false, 'loading state set while promise is pending')
  await new Promise(r => setImmediate(r))
  assert.deepEqual(loadedPids, [100001])
  assert.equal(ctx.msLoaded, true, 'msLoaded flips to true after resolve (not stuck loading)')
  assert.equal(ctx.msList.length, 1)
  assert.equal(ctx.msList[0].title, 'Beta')
})

test('DepView loadMs discards stale response after rapid project switch', async () => {
  const loadMs = extractMethod('loadMs', ['loadMilestones'])
  const resolvers = []
  const fakeLoadMilestones = () => new Promise(resolve => { resolvers.push(resolve) })
  const ctx = {
    projectId: 'prj_a',
    msList: [],
    msLoaded: true,
    msError: false,
    $store: { getters: { 'projectV2/byId': () => null } }
  }

  loadMs.call(ctx, fakeLoadMilestones)
  ctx.projectId = 'prj_b'
  loadMs.call(ctx, fakeLoadMilestones)

  // Resolve the newer request first, then the stale one
  resolvers[1]([{ id: 'mB', title: 'B', date: 200 }])
  await new Promise(r => setImmediate(r))
  assert.equal(ctx.msList[0].id, 'mB')

  resolvers[0]([{ id: 'mA', title: 'A', date: 100 }])
  await new Promise(r => setImmediate(r))
  assert.equal(ctx.msList[0].id, 'mB', 'stale response must not overwrite current project milestones')
})

test('DepView projectInfo surfaces projectV2.deadline and falls back to legacyCategoryId projectMeta', () => {
  const projectInfo = extractMethod('projectInfo', ['projectHeaderInfo', 'dayjs'])
  const dlV2 = Date.UTC(2026, 11, 20)
  const dlLegacy = Date.UTC(2026, 11, 25)

  const ctxV2 = {
    projectId: 'prj_native_1',
    projects: [{ categoryId: 'prj_native_1', categoryName: 'Native', categoryColor: '#123' }],
    inScope: [],
    msList: [],
    $t: k => k,
    $store: {
      state: { todo: { todayTimestamp: Date.UTC(2026, 11, 4) } },
      getters: {
        'projectV2/byId': id => (id === 'prj_native_1' ? { projectId: id, deadline: dlV2 } : null),
        'category/projectMeta': {}
      }
    }
  }
  const infoV2 = projectInfo.call(ctxV2, projectHeaderInfo, globalThis.window.dayjs)
  assert.equal(infoV2.deadline, dlV2, 'native V2 project deadline is surfaced')

  const ctxLegacy = {
    projectId: 'prj_legacy_100001',
    projects: [{ categoryId: 'prj_legacy_100001', categoryName: 'Legacy', categoryColor: '#456' }],
    inScope: [],
    msList: [],
    $t: k => k,
    $store: {
      state: { todo: { todayTimestamp: Date.UTC(2026, 11, 4) } },
      getters: {
        'projectV2/byId': id => (id === 'prj_legacy_100001' ? { projectId: id, legacyCategoryId: 100001 } : null),
        'category/projectMeta': { 100001: { deadline: dlLegacy } }
      }
    }
  }
  const infoLegacy = projectInfo.call(ctxLegacy, projectHeaderInfo, globalThis.window.dayjs)
  assert.equal(infoLegacy.deadline, dlLegacy, 'legacy-mapped V2 project falls back to category/projectMeta[legacyCategoryId]')
})
