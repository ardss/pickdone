/**
 * Comment/string-aware top-level `{` counter for hand-written stylesheets — the disk-side
 * twin of the browser CSSOM rule count (see tests/cssom-integrity.mjs, exact-compare lane).
 * Kept as an importable helper so it can be unit-anchored: a copy inline in a gate that
 * self-executes on import is untestable. Escape handling must be a real single-character
 * comparison — a `'\\\\'` literal is the 2-char string "\\" at runtime and never equals the
 * 1-char css[i], which lets `\"` / `\'` escapes close a string scan early and miscount.
 */
export function countTopLevel (css) {
  let depth = 0, n = 0
  for (let i = 0; i < css.length; i++) {
    const c = css[i]
    if (c === '/' && css[i + 1] === '*') { i = css.indexOf('*/', i + 2); if (i < 0) break; i++; continue }
    if (c === '"' || c === "'") { const q = c; for (i++; i < css.length; i++) { if (css[i] === '\\') i++; else if (css[i] === q) break } continue }
    if (c === '{') { if (depth === 0) n++; depth++ }
    else if (c === '}') depth--
  }
  return n
}
