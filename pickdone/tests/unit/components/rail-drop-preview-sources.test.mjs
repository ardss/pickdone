/**
 * Time-rail drop preview: every draggable task row that can sit next to the rail must publish
 * the dragged task id, and the todo-box toolbar label must stay one line.
 *
 * Run: node --test tests/unit/components/rail-drop-preview-sources.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

const rows = [
  'renderer/js/components/TodoItem.vue',
  'renderer/js/components/DepView.vue'
]

for (const file of rows) {
  test(`${path.basename(file)} publishes the dragged task id for the rail preview`, () => {
    const src = read(file)
    assert.match(src, /import \{ setDraggingTask \} from '\.\.\/utils\/dragTask\.js'/)
    assert.match(src, /setDraggingTask\((?:this\.todo\.taskId|t\.taskId)\)/)
    assert.match(src, /setDraggingTask\(''\)/)
  })
}

test('todo-box toolbar dropdown label is one line with an ellipsis (the name is a bare text node)', () => {
  const css = read('assets/css/ui-system.css')
  const m = /\.title__append \.dropdown-select__label \{([^}]*)\}/.exec(css)
  assert.ok(m, 'the toolbar label rule must exist')
  const body = m[1]
  assert.match(body, /white-space: nowrap/)
  assert.match(body, /overflow: hidden/)
  assert.match(body, /text-overflow: ellipsis/)
  assert.match(body, /max-width: 160px/)
  assert.ok(!/> span/.test(css.split('\n').find(l => l.includes('.title__append .dropdown-select__label > span')) || ''),
    'no rule may target a span child of the label: the label holds a bare text node')
})
