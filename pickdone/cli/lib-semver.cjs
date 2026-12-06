/** Semver-aware comparison for release tags/versions ("v" prefix optional). Returns -1/0/1.
 *  Extracted from cli/lib.js (file-size ratchet): a pure function with zero lib dependencies,
 *  so it lives in its own module and lib.js re-exports it unchanged.
 *  The pre-extraction update-command comparator split on '.' and coerced to Number, so every prerelease
 *  segment became NaN, collapsed to 0 through `|| 0` — a 0.4.0-beta.15 user was told v0.4.0 was
 *  not newer (up to date) even though semver puts 0.4.0 strictly above 0.4.0-beta.15.
 *  Rules (semver §11): numeric core segments first; a version WITH a prerelease outranks nothing — release > prerelease of the same core; prerelease identifiers compare numerically when both are numeric, otherwise lexicographically, and numeric < alphanumeric; fewer identifiers loses. */
module.exports = function compareVersions (a, b) {
  const parse = v => {
    // W89 F2: strip only the lowercase v prefix — `V1.3.0` used to parse as 0.0.0 (split '.' on
    // "V1" yields NaN cores), so an update check against V1.3.0 wrongly reported up-to-date.
    const s = String(v).replace(/^[vV]/, '')
    const dash = s.indexOf('-')
    const core = (dash < 0 ? s : s.slice(0, dash)).split('.').map(Number)
    const pre = dash < 0 ? null : s.slice(dash + 1).split('.')
    return { core, pre }
  }
  const x = parse(a), y = parse(b)
  for (let i = 0; i < 3; i++) {
    const d = (x.core[i] || 0) - (y.core[i] || 0)
    if (d) return d < 0 ? -1 : 1
  }
  if (!x.pre && !y.pre) return 0
  if (!x.pre) return 1   // release outranks prerelease of the same core
  if (!y.pre) return -1
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    const pNum = /^\d+$/.test(p), qNum = /^\d+$/.test(q)
    if (pNum && qNum) { const d = Number(p) - Number(q); if (d) return d < 0 ? -1 : 1 }
    if (pNum !== qNum) return pNum ? -1 : 1 // numeric identifiers < alphanumeric
    if (p !== q) return p < q ? -1 : 1
  }
  return 0
}
