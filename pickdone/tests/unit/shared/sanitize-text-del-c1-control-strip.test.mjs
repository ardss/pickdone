// W88 F3 (P3) — CONTROL_RE tightening: DEL (U+007F) and C1 controls (U+0080-U+009F).
//
// The control-char class only covered C0 (U+0000-001F); DEL and the C1 block are equally
// strip-able hostile characters (invisible, spoofing-capable) and the repo's other strip rule
// (src/main/lan-sync/line-reader.js) already strips U+007F. Sanitizers are only ever TIGHTENED:
// widening the class can only strip more hostile characters, never alter clean text, so this
// test pins BOTH the new coverage AND the untouched legacy behavior.
//
// Run: node --test tests/unit/shared/sanitize-text-del-c1-control-strip.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CONTROL_RE, sanitizeText, stripDangerous, sanitizeMultiline } from '../../../shared/sanitize-text.mjs'

test('CONTROL_RE: DEL (U+007F) is stripped', () => {
  assert.equal('a\u007Fb'.replace(CONTROL_RE, ''), 'ab')
})

test('CONTROL_RE: C1 controls (U+0080-U+009F) are stripped', () => {
  assert.equal('a\u0080\u009B\u009Fb'.replace(CONTROL_RE, ''), 'ab')
  // every single C1 code point
  let s = ''
  for (let c = 0x80; c <= 0x9f; c++) s += String.fromCharCode(c) + 'x'
  assert.equal(s.replace(CONTROL_RE, ''), 'x'.repeat(32))
})

test('CONTROL_RE: legacy coverage is preserved (tighten-only)', () => {
  assert.equal('a\u0000\u001Fb'.replace(CONTROL_RE, ''), 'ab')
  assert.equal('to\u202Edo\u2066evil\u200F!'.replace(CONTROL_RE, ''), 'todoevil!')
  assert.equal('a\uFEFFb'.replace(CONTROL_RE, ''), 'ab')
  // visible printable text (incl. adjacent U+00A0 nbsp, which is NOT in the class) is untouched
  assert.equal('hello world'.replace(CONTROL_RE, ''), 'hello world')
  assert.equal('caf\u00E9 \u00A0ok'.replace(CONTROL_RE, ''), 'caf\u00E9 \u00A0ok')
})

test('sanitizeText / stripDangerous strip DEL and C1 too', () => {
  assert.equal(sanitizeText('todo\u007Fnext\u0093step'), 'todonextstep')
  assert.equal(stripDangerous('title\u0081here\u007F'), 'titlehere')
})

test('sanitizeMultiline keeps its newline-preserving shape (C0 stripped, layout intact)', () => {
  // MULTILINE_CONTROL_RE (the sibling rule keeping \n) is intentionally unchanged by this fix —
  // only CONTROL_RE consumers (sanitizeText/stripDangerous) tighten.
  assert.equal(sanitizeMultiline('line1\u0000\nline2'), 'line1\nline2')
})

test('sanitizeText: clean text is unchanged and clamping still works (no behavior drift)', () => {
  assert.equal(sanitizeText('plain task'), 'plain task')
  assert.equal(sanitizeText('abc', 2), 'ab')
})
