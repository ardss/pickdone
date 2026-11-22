/** Main-process entry point for text sanitization.
 *
 *  The implementation lives in shared/sanitize-text.mjs — the renderer imports the same module.
 *  This file used to carry a byte-identical CJS copy, and a test existed solely to prove the two
 *  copies stayed equal (a test that could only ever fail for the reason it existed). It is now a
 *  re-export; main requires .mjs elsewhere already (shared/machine-local-keys.mjs).
 */
/* eslint-disable no-control-regex, no-irregular-whitespace -- control characters/irregular whitespace are exactly this module's sanitization target */
const CONTROL_RE = /[\u0000-\u001f\u202a-\u202e\u2066-\u2069\u200e\u200f\uFEFF]/g
const WS_RE = /\s\s+/g

/** W63-F2: code-point-safe truncation, same semantics as shared/sanitize-text.mjs clipCodePoints
 *  (W34 fixed only the shared copy; this main-process port kept a bare `.slice`, so DB-persisted
 *  clamps via db-rows.js could split an emoji surrogate pair into lone surrogates / U+FFFD).
 *  Replicated here in CJS (src/main is CommonJS) rather than require(esm) so the semantics cannot
 *  be lost to loader constraints; tests/unit/main/w63-f2-integrity.test.mjs pins this copy
 *  equivalent to the shared one on hostile fixtures. */
function clipCodePoints (s, maxLen) {
  const str = String(s == null ? '' : s)
  const pts = Array.from(str)
  return pts.length > maxLen ? pts.slice(0, maxLen).join('') : str
}

/** W63-F2 (attachments stem clamp): truncate to at most `maxUnits` UTF-16 code units WITHOUT
 *  splitting a surrogate pair — walk whole code points and stop before overshooting the unit
 *  budget (unlike clipCodePoints, the cap here is a code-unit budget so filesystem path limits
 *  stay honored). */
function clipStemToUnits (s, maxUnits) {
  const str = String(s == null ? '' : s)
  if (str.length <= maxUnits) return str
  let out = ''
  for (const pt of Array.from(str)) {
    if (out.length + pt.length > maxUnits) break
    out += pt
  }
  return out
}

/** Sanitize and truncate (default 5000, consistent with the editor/DB column constraints) */
function sanitizeText (s, maxLen = 5000) {
  return clipCodePoints(
    String(s || '')
      .replace(CONTROL_RE, '')
      .replace(WS_RE, ' ')
      .replace(/[\t]/g, ' '),
    maxLen
  )
}

/** Strip dangerous characters only, no whitespace collapsing, no truncation (short fields like notification titles) */
function stripDangerous (s) {
  return String(s || '').replace(CONTROL_RE, '')
}

module.exports = { sanitizeText, stripDangerous, clipCodePoints, clipStemToUnits, CONTROL_RE }
