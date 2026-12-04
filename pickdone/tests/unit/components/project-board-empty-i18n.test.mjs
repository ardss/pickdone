/**
 * Regression test: ProjectBoard.vue empty column must render translated text via $t(col.emptyKey),
 * not the literal i18n key string.
 *
 * Run: node --test tests/unit/components/project-board-empty-i18n.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { parse, compileTemplate } from '@vue/compiler-sfc'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const sfc = readFileSync(path.join(ROOT, 'renderer/js/components/ProjectBoard.vue'), 'utf8')

test('ProjectBoard compiled template passes col.emptyKey through $t() when a column is empty', () => {
  const { descriptor } = parse(sfc, { filename: 'ProjectBoard.vue' })
  const compiled = compileTemplate({
    source: descriptor.template.content,
    filename: 'ProjectBoard.vue',
    id: 'project-board-test'
  })
  assert.equal(compiled.errors.length, 0, 'template compiles cleanly')

  // Execute the compiled render function with minimal Vue runtime stubs
  const renderedTexts = []
  const VueStub = {
    resolveComponent: name => name,
    openBlock: () => {},
    createElementBlock: (_tag, _props, children) => children,
    createElementVNode: (_tag, _props, children) => children,
    createBlock: (comp, _props, slots) => {
      if (comp === 'empty-state' && slots && typeof slots.text === 'function') {
        renderedTexts.push(slots.text())
      }
      return null
    },
    createCommentVNode: () => null,
    createTextVNode: s => String(s),
    renderList: (list, fn) => list.map(fn),
    toDisplayString: v => String(v),
    normalizeClass: c => c,
    withCtx: fn => fn,
    withKeys: fn => fn,
    withModifiers: fn => fn,
    Fragment: Symbol('Fragment')
  }

  // Strip ES import lines from compiled render code and bind helpers from VueStub
  const body = compiled.code
    .replace(/^import\s+\{([^}]+)\}\s+from\s+["']vue["']\s*$/gm, (_, names) => {
      const bindings = names.split(',').map(s => {
        const [orig, alias] = s.trim().split(/\s+as\s+/)
        return alias ? `${orig.trim()}: ${alias.trim()}` : orig.trim()
      })
      return `const { ${bindings.join(', ')} } = VueStub;`
    })
    .replace(/export function render/, 'return function render')

  // eslint-disable-next-line no-new-func
  const render = new Function('VueStub', body)(VueStub)
  const dict = {
    'statsB.ProjectView.viewBoard': 'Board',
    'statsB.ProjectView.boardActiveEmpty': 'No active tasks',
    'statsB.ProjectView.boardDoneEmpty': 'No completed tasks'
  }
  const ctx = {
    $t: k => dict[k] || `MISSING:${k}`,
    columns: [
      { key: 'active', title: 'Active', emptyKey: 'statsB.ProjectView.boardActiveEmpty', items: [] },
      { key: 'done', title: 'Done', emptyKey: 'statsB.ProjectView.boardDoneEmpty', items: [] }
    ]
  }
  render(ctx, {})
  const flat = renderedTexts.flat().map(String)
  assert.deepEqual(flat, ['No active tasks', 'No completed tasks'])
})
