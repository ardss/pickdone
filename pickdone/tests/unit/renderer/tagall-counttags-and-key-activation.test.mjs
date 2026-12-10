/**
 * TagAllView consumes the memoized single-source countTags (utils/search.js, the core the
 * todo/tagCounts getter wraps) instead of an unmemoized hand-rolled aggregation, and routes its
 * role="link" chip keydown through the shared roleButtonActivate helper (A9 contract).
 *
 * Run: node --test tests/unit/renderer/tagall-counttags-and-key-activation.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const search = await import('../../../renderer/js/utils/search.js')
const roleKey = await import('../../../renderer/js/utils/roleButtonKey.js')

function loadSFC (rel, inject = {}) {
  const src = read(rel)
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, rel + ': <script> block not found')
  const code = m[1]
    .replace(/^\s*import\s+.*$\n?/gm, '')
    .replace(/export\s+default\s*\{/, 'return {')
  const names = Object.keys(inject)
  return new Function(...names, code)(...names.map(k => inject[k]))
}

let countTagsCalls = 0
const Comp = loadSFC('renderer/js/views/TagAllView.vue', {
  countTags: (todos, userTags) => { countTagsCalls++; return search.countTags(todos, userTags) },
  roleButtonActivate: roleKey.roleButtonActivate,
  EmptyState: {}
})

function storeWith (rows, userTags) {
  return {
    getters: { 'todo/activeList': rows },
    state: { ui: { userTags } }
  }
}

test('tags computed aggregates via the memoized countTags single source', () => {
  const rows = [
    { taskId: 'a', taskContent: '做 #工作 和 #工作 的事', taskDescribe: '' },
    { taskId: 'b', taskContent: '#生活', taskDescribe: '备注 #工作' }
  ]
  const before = countTagsCalls
  const tags = Comp.computed.tags.call({ $store: storeWith(rows, ['从侧边栏新建']) })
  assert.equal(countTagsCalls, before + 1, 'aggregation went through countTags (one call)')
  assert.deepEqual(tags, search.countTags(rows, ['从侧边栏新建']), 'output identical to the shared counter')
  const byName = Object.fromEntries(tags.map(t => [t.name, t.count]))
  assert.equal(byName['工作'], 2, 'TAG_RE extraction across content (deduped per row) and describe')
  assert.equal(byName['从侧边栏新建'], 0, 'count-0 backfill of user-created tags')
  for (let i = 1; i < tags.length; i++) assert.ok(tags[i - 1].count >= tags[i].count, 'count-desc sort preserved')
})

/* ---------- chip key activation (A9) ---------- */

test('Enter on a tag chip navigates to the tag view (prevented default)', () => {
  const navigated = []
  const ctx = { goTag (name) { navigated.push(name) } }
  let prevented = false
  Comp.methods.onTagKey.call(ctx, '工作', { key: 'Enter', preventDefault () { prevented = true } })
  assert.deepEqual(navigated, ['工作'], 'Enter activates the chip')
  assert.ok(prevented, 'default scroll/navigation was prevented')
})

test('a non-Enter key does not activate a tag chip', () => {
  const navigated = []
  const ctx = { goTag (name) { navigated.push(name) } }
  Comp.methods.onTagKey.call(ctx, '工作', { key: 'a', preventDefault () {} })
  assert.deepEqual(navigated, [], 'only Enter routes through the activation helper')
})
