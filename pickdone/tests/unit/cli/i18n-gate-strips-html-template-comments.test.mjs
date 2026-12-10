/**
 * The i18n gate (renderer/js/i18n/check-i18n.mjs) does not count HTML template comments in .vue
 * files as user-visible copy: comment bodies are stripped, real copy outside comments still fires,
 * an UNTERMINATED <!-- is not treated as a comment (fail loud), and plain JS passes through
 * untouched (the caller gates the strip on .vue only). Pure helper, no DB. Imports tests/support/shims.mjs.
 * Run: node --test tests/unit/cli/i18n-gate-strips-html-template-comments.test.mjs
 */
import '../../support/shims.mjs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { stripHtmlComments } from '../../../renderer/js/i18n/html-comment-strip.mjs'

test('multi-line CJK inside an HTML template comment is stripped (a comment is not UI copy)', () => {
  const src = '<template>\n  <div>ok</div>\n  <!-- J1: the bar showed 待开始 for its whole run\n       while panel/float said 专注中/休息中 -->\n  <span>{{ x }}</span>\n</template>'
  assert.ok(!/[\u4e00-\u9fff]/.test(stripHtmlComments(src)), 'CJK inside the comment is gone')
  assert.match(stripHtmlComments(src), /<span>/, 'real markup survives')
})

test('hardcoded CJK copy OUTSIDE comments survives the strip (detection preserved)', () => {
  const src = '<template><div>操作成功</div><!-- 注释 --></template>'
  assert.match(stripHtmlComments(src), /操作成功/, 'real copy is untouched so the gate still fires')
})

test('an UNTERMINATED <!-- is not treated as a comment (fail loud, gate stays red)', () => {
  const src = '<template><div>待开始</div><!-- oops never closed\n  <div>专注中</div></template>'
  assert.match(stripHtmlComments(src), /待开始/, 'unterminated comment leaves CJK visible to the scanner')
})

test('plain JS source passes through untouched (caller gates the strip on .vue only)', () => {
  const js = "const s = '已添加' // comment 专注中"
  assert.equal(stripHtmlComments(js), js, 'JS strings/comments are the existing scanner state machine\u2019s job')
})
