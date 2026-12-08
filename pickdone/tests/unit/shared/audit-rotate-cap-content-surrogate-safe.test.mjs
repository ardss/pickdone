/**
 * Pins that audit-rotate capContent (shared/audit-rotate.cjs) truncates by CODE POINT, not UTF-16 code
 * unit: a bare String.slice could split a surrogate pair (emoji, CJK ext-B) and leave lone surrogates
 * (mojibake / U+FFFD on read) in cli-audit.jsonl lines. The code-point walk mirrors
 * shared/sanitize-text.mjs clipCodePoints and src/main/scheduler.js clipText.
 * Run: node --test tests/unit/shared/audit-rotate-cap-content-surrogate-safe.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { capContent, CONTENT_CAP } = require('../../../shared/audit-rotate.cjs')

const hasLoneSurrogate = s => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

test('capContent: astral-heavy content truncates whole code points (no lone surrogates)', () => {
  // 60 emoji code points = 120 UTF-16 units; the old slice(0,50) cut mid-pair at index 50
  const emoji = '\u{1F680}'.repeat(60)
  const capped = capContent(emoji)
  assert.ok(capped.length > 0)
  assert.ok(!hasLoneSurrogate(capped), 'capped output must not contain lone surrogates')
  // the prefix before the '…(N chars)' marker is whole emoji code points
  const prefix = capped.split('…(')[0]
  assert.equal(Array.from(prefix).length, CONTENT_CAP)
  assert.ok(prefix.startsWith('\u{1F680}'.repeat(CONTENT_CAP)))
})

test('capContent: mixed BMP + astral text truncates on code-point boundaries', () => {
  // 'a' + 60 emoji: code point 0 is BMP, the rest astral — a code-unit cut would split emoji 25
  const s = 'a' + '\u{1F4A9}'.repeat(60)
  const capped = capContent(s)
  const prefix = capped.split('…(')[0]
  assert.ok(!hasLoneSurrogate(prefix))
  assert.equal(Array.from(prefix).length, CONTENT_CAP)
  assert.equal(prefix, 'a' + '\u{1F4A9}'.repeat(CONTENT_CAP - 1))
})

test('capContent: short content passes through unchanged; marker still reports true length', () => {
  assert.equal(capContent('short'), 'short')
  const long = '\u{1F3AF}'.repeat(CONTENT_CAP + 1)
  const capped = capContent(long)
  assert.ok(capped.endsWith(`(${(CONTENT_CAP + 1) * 2} chars)`), 'marker counts UTF-16 length as before')
})
