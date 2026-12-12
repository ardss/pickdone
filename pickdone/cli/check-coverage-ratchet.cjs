#!/usr/bin/env node
/* Coverage ratchet — test coverage may not fall below the last green reading.
 *
 * The gate runs the whole test suite under Vitest's coverage provider and compares three totals
 * (lines / branches / functions, in whole percent) with the floor stored in cli/.coverage-baseline.json
 * for this platform and node major version. A lower total is a red check: the fix is to add tests.
 * The floor only moves up, and only on evidence from a green run.
 *
 * Usage:
 *   node cli/check-coverage-ratchet.cjs                    # run the suite with coverage, compare
 *   node cli/check-coverage-ratchet.cjs --update-baseline  # store this (green) reading as the floor
 *
 * What the numbers mean: every file under src/, cli/, shared/, server/ and renderer/js/ counts,
 * test files do not, and both tiers (unit + integration) feed the same reading. The reading is
 * therefore per platform and per node major (V8 attributes differently across versions), and it is
 * an instrument of its own: the node:test table the gate used before the Vitest migration measured a
 * different file set, so its baselines were retired, not converted.
 *
 * A platform@node combination with no floor does not calibrate itself. A silent first calibration
 * would store whatever the tree happens to read — including a regression — as the new floor. The
 * gate reports the reading and goes red; storing it is a deliberate --update-baseline on a green tree.
 *
 * Exit code: 0 at or above the floor, 1 below it / suite failed / no floor / unparsable floor file.
 */
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const APP_ROOT = path.join(__dirname, '..')
// Overridable so the gate's own tests can point loadBaseline / writeBaseline at a scratch file.
const BASELINE_FILE = process.env.PICKDONE_COV_RATCHET_BASELINE_FILE || path.join(__dirname, '.coverage-baseline.json')
const PLATFORM = `${process.platform}@node${process.versions.node.split('.')[0]}`
const METRICS = ['lines', 'branches', 'functions']

function runCoverage () {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-cov-'))
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-cov-db-'))
  try {
    const r = spawnSync(process.execPath, [
      path.join('node_modules', 'vitest', 'vitest.mjs'), 'run',
      '--coverage',
      '--coverage.reporter=json-summary',
      `--coverage.reportsDirectory=${outDir}`
    ], {
      cwd: APP_ROOT,
      encoding: 'utf8',
      // Never the developer's real database: the suite isolates itself, and the default is still
      // pointed at a scratch directory so a leak cannot reach user data.
      env: { ...process.env, TODO_DB_DIR: dbDir },
      maxBuffer: 512 * 1024 * 1024
    })
    let total = null
    try {
      const summary = JSON.parse(fs.readFileSync(path.join(outDir, 'coverage-summary.json'), 'utf8'))
      if (summary && summary.total) total = summary.total
    } catch { /* no summary — reported below */ }
    // A failed suite stops early and under-counts, so its reading never reaches the comparison.
    return { code: r.status, total, out: (r.stdout || '') + (r.stderr || '') }
  } finally {
    for (const dir of [outDir, dbDir]) {
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
    }
  }
}

function readBaselineDoc () {
  if (!fs.existsSync(BASELINE_FILE)) return null
  let doc
  try {
    doc = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'))
  } catch (e) {
    // No rebuild: a regenerated file would erase the ratchet history and re-green a regression.
    throw new Error(`coverage baseline file is corrupted (${BASELINE_FILE}): ${e.message} — fix it by hand`)
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || typeof doc.baselines !== 'object' || !doc.baselines || Array.isArray(doc.baselines)) {
    throw new Error(`coverage baseline file has an unexpected shape (${BASELINE_FILE}): expected {"baselines":{"<platform>@node<major>":{lines,branches,functions}}}`)
  }
  return doc
}

function loadBaseline () {
  const doc = readBaselineDoc()
  const base = (doc && doc.baselines[PLATFORM]) || {}
  return Object.fromEntries(METRICS.map(m => [m, Number.isFinite(base[m]) ? base[m] : 0]))
}

function writeBaseline (measured) {
  const doc = readBaselineDoc() || { baselines: {} }
  doc.baselines[PLATFORM] = Object.fromEntries(METRICS.map(m => [m, Math.floor(measured[m])]))
  // Same floor convention as the comparison (whole percent), so a reading can reach its own floor.
  const data = JSON.stringify(doc, null, 2) + '\n'
  const tmp = `${BASELINE_FILE}.tmp-${process.pid}`
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeSync(fd, data)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, BASELINE_FILE)
}

/** Whole-percent view of a measured total; null when the summary lacks any of the three metrics. */
function measuredTotals (total) {
  if (!total) return null
  const m = {}
  for (const key of METRICS) {
    // typeof, not Number.isFinite: Number(null) is 0, and a null percentage is not a zero reading.
    const pct = total[key] && typeof total[key].pct === 'number' ? total[key].pct : NaN
    if (!Number.isFinite(pct)) return null
    m[key] = pct
  }
  return m
}

module.exports = { measuredTotals, loadBaseline, writeBaseline, readBaselineDoc, BASELINE_FILE, PLATFORM }

if (require.main !== module) return

const update = process.argv.includes('--update-baseline')
const { code, total, out } = runCoverage()
const measured = measuredTotals(total)
if (code !== 0 || !measured) {
  console.error(`✗ [check-coverage-ratchet] the test suite did not produce a coverage total (exit ${code}) — coverage not evaluated`)
  const tail = out.split(/\r?\n/).filter(l => /FAIL|✗|×|Error:/.test(l)).slice(0, 20)
  if (tail.length) console.error(tail.map(l => '  | ' + l).join('\n'))
  process.exit(1)
}
const reading = `${measured.lines.toFixed(2)}/${measured.branches.toFixed(2)}/${measured.functions.toFixed(2)} (lines/branches/functions) on ${PLATFORM}`
if (update) {
  writeBaseline(measured)
  console.log(`✓ [check-coverage-ratchet] baseline for ${PLATFORM} set from this green run: ${reading}`)
  process.exit(0)
}

let baseline
try {
  baseline = loadBaseline()
} catch (e) {
  console.error(`✗ [check-coverage-ratchet] ${e && e.message}`)
  process.exit(1)
}
if (METRICS.every(m => baseline[m] <= 0)) {
  console.error(`✗ [check-coverage-ratchet] no baseline for ${PLATFORM}.`)
  console.error(`  this green run reads ${reading}`)
  console.error('  store it deliberately: node cli/check-coverage-ratchet.cjs --update-baseline on a clean tree, then commit the baseline file')
  process.exit(1)
}

const regressions = METRICS
  .filter(m => Math.floor(measured[m]) < baseline[m])
  .map(m => `${m}: ${measured[m].toFixed(2)}% < baseline ${baseline[m]}%`)
if (regressions.length) {
  console.error('✗ [check-coverage-ratchet] coverage regressed below the ratchet baseline:')
  for (const r of regressions) console.error(`  - ${r}`)
  console.error('  fix: add tests. Do not lower the baseline.')
  process.exit(1)
}

const raised = []
for (const m of METRICS) {
  const floored = Math.floor(measured[m])
  if (floored > baseline[m]) { baseline[m] = floored; raised.push(`${m} → ${floored}%`) }
}
if (raised.length) {
  writeBaseline(baseline)
  console.log(`✓ [check-coverage-ratchet] ratchet raised: ${raised.join(', ')} — commit ${path.relative(APP_ROOT, BASELINE_FILE)}`)
}
console.log(`✓ [check-coverage-ratchet] ${reading} ≥ baseline ${baseline.lines}/${baseline.branches}/${baseline.functions}`)
