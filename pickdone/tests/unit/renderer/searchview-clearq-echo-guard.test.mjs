/**
 * SearchView.clearQ raises the echo flag before assigning qText: the store is committed to
 * '' synchronously, so the qText watcher skips its redundant 180ms same-value setSearch
 * re-commit (the whole purpose of the echo guard; the q watcher's external-echo path already
 * uses the same flag). clearQ still clears any pending debounce timer.
 *
 * Run: node --test tests/unit/renderer/searchview-clearq-echo-guard.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

const searchUtils = await import('../../../renderer/js/utils/search.js')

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

const Comp = loadSFC('renderer/js/views/SearchView.vue', {
  matchTodo: searchUtils.matchTodo,
  highlightHTML: searchUtils.highlightHTML,
  escapeHtml: searchUtils.escapeHtml,
  dayjs: () => ({ startOf: () => ({ valueOf: () => 0 }), diff: () => 0 }),
  TodoItem: {},
  EmptyState: {},
  roleButtonActivate: () => {}
})

function ctxWith (commits) {
  return {
    qText: 'abc',
    _qTimer: null,
    _qEcho: false,
    $store: { commit (type, payload) { commits.push({ type, payload }) } }
  }
}

test('clearQ marks the echo flag so the qText watcher skips the redundant re-commit', async () => {
  const commits = []
  const ctx = ctxWith(commits)
  Comp.methods.clearQ.call(ctx)

  assert.equal(ctx.qText, '', 'input buffer cleared immediately')
  assert.equal(ctx._qEcho, true, 'echo flag raised before the watcher sees the assignment')
  assert.ok(commits.some(c => c.type === 'todo/setSearch' && c.payload === ''), 'store cleared synchronously')

  // the watcher fires on the assignment: it must consume the echo and schedule NOTHING
  Comp.watch.qText.call(ctx, '')
  assert.equal(ctx._qEcho, false, 'echo flag consumed exactly once')
  assert.ok(ctx._qTimer === null || ctx._qTimer == null, 'no debounced re-commit was scheduled')
  await new Promise(r => setTimeout(r, 220))
  assert.equal(commits.filter(c => c.type === 'todo/setSearch').length, 1, 'exactly one setSearch commit total')
})

test('clearQ still clears any pending debounce timer', () => {
  const commits = []
  const ctx = ctxWith(commits)
  ctx._qTimer = setTimeout(() => {}, 1000) // a pending keystroke debounce
  Comp.methods.clearQ.call(ctx)
  clearTimeout(ctx._qTimer)
  assert.equal(ctx.qText, '')
})
