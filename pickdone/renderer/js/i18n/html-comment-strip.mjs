/**
 * HTML template-comment stripper for the i18n whole-tree CJK scanner (check-i18n.mjs).
 *
 * The scanner strips JS block/line comments but would read `<!-- ... -->` bodies in .vue
 * templates as user-visible copy. A comment body is documentation, never UI copy.
 * Pure function, no IO — unit-tested in
 * tests/unit/cli/i18n-gate-strips-html-template-comments.test.mjs.
 *
 * Contract: replace every COMPLETE <!-- ... --> (non-greedy, multi-line) with a single space so
 * surrounding line structure survives for line-numbered reports. An UNTERMINATED <!-- is left
 * untouched on purpose (fail loud): text after a typo'd opener stays visible to the scanner and
 * keeps the gate red until the comment is closed.
 */
export function stripHtmlComments (src) {
  return String(src).replace(/<!--[\s\S]*?-->/g, ' ')
}
