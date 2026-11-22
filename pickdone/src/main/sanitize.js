/** Main-process entry point for text sanitization.
 *
 *  The implementation lives in shared/sanitize-text.mjs — the renderer imports the same module.
 *  This file used to carry a byte-identical CJS copy, and a test existed solely to prove the two
 *  copies stayed equal (a test that could only ever fail for the reason it existed). It is now a
 *  re-export (the one exception below); main requires .mjs elsewhere already
 *  (shared/machine-local-keys.mjs), and require(esm) is supported on the shipped Node runtime.
 */

// Single-source re-export: sanitizeText / stripDangerous / clipCodePoints / CONTROL_RE come from
// the shared module verbatim, so the renderer and main cannot fork (pinned by identity in
// tests/unit/store/tomato-remote-announce.test.mjs "contract mirror r6").
const shared = require('../../shared/sanitize-text.mjs')

/** W63-F2 (attachments stem clamp): truncate to at most `maxUnits` UTF-16 code units WITHOUT
 *  splitting a surrogate pair — walk whole code points and stop before overshooting the unit
 *  budget (unlike clipCodePoints, the cap here is a code-unit budget so filesystem path limits
 *  stay honored). This one is main-only (filesystem concern), so it stays here instead of the
 *  shared module; tests/unit/main/w63-f2-integrity.test.mjs pins its code-point semantics. */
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

module.exports = {
  sanitizeText: shared.sanitizeText,
  stripDangerous: shared.stripDangerous,
  clipCodePoints: shared.clipCodePoints,
  clipStemToUnits,
  CONTROL_RE: shared.CONTROL_RE
}
