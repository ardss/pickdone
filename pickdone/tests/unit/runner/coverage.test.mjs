import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { mergeLcov, summarize, isProduct } from '../../lib/coverage.mjs'

const ROOT = path.resolve('app')
const key = rel => path.join(ROOT, rel).split(path.sep).join('/')

/** One lcov block for a file; `lines` are line numbers, or "line=0" for a line that did not run. */
const block = (rel, lines) => [
  `SF:${path.join(ROOT, rel)}`,
  ...lines.map(l => `DA:${typeof l === 'number' ? `${l},1` : l}`),
  'end_of_record',
  ''
].join('\n')
const record = body => body.join('\n') + '\nend_of_record\n'

test('a file that arrives as several blocks is reported once, with the union of what ran', () => {
  const files = mergeLcov(block('src/a.js', [1, 2]) + block('src/a.js', [2, 3]) + block('src/b.js', [10]))
  assert.equal(files.size, 2)
  assert.deepEqual([...files.get(key('src/a.js')).lines.keys()].sort(), [1, 2, 3])
})

test('a function counts as covered when any block saw it run', () => {
  const head = [`SF:${path.join(ROOT, 'src/a.js')}`, 'FN:4,one', 'FN:8,two']
  const files = mergeLcov(record([...head, 'FNDA:0,one', 'FNDA:0,two']) + record([...head, 'FNDA:3,one', 'FNDA:0,two']))
  const fns = files.get(key('src/a.js')).functions
  assert.equal(fns.get('4:one'), 3)
  assert.equal(fns.get('8:two'), 0)
})

test('a branch counts as taken when any block saw it taken', () => {
  const head = [`SF:${path.join(ROOT, 'src/a.js')}`]
  const files = mergeLcov(record([...head, 'BRDA:7,1,0,-', 'BRDA:7,1,1,-']) + record([...head, 'BRDA:7,1,0,5', 'BRDA:7,1,1,-']))
  assert.deepEqual(files.get(key('src/a.js')).branches.get(7), { total: 2, covered: 1 })
})

test('the totals cover product code only and list the least covered file first', () => {
  const lcov = block('src/a.js', [1, '2,0', '3,0']) + block('renderer/js/b.js', [1, 2, 3]) +
    block('tests/unit/x.test.mjs', [1]) + block('node_modules/lib/c.js', [1, 2, 3, 4, 5, 6, 7, 8])
  const s = summarize(mergeLcov(lcov), ROOT)
  assert.deepEqual(s.files.map(f => f.path), ['src/a.js', 'renderer/js/b.js'])
  // one of three lines in a.js and three of three in b.js
  assert.equal(s.lines, 66.67)
})

test('product folders are the app code, not tests, fixtures or vendored libraries', () => {
  assert.equal(isProduct('src/main/index.js'), true)
  assert.equal(isProduct('cli/lib.js'), true)
  assert.equal(isProduct('tests/unit/main/x.test.mjs'), false)
  assert.equal(isProduct('cli-check/x.js'), false)
  assert.equal(isProduct('node_modules/x.js'), false)
})
