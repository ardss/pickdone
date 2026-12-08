#!/usr/bin/env node
/**
 * The one full check: everything a change must pass before it reaches main.
 *
 *   node cli/check.mjs            build, static checks, unit tests, live stages, visual
 *   node cli/check.mjs --fast     static checks and unit tests only
 *   node cli/check.mjs --skip-live   everything except the stages that boot Electron or Chrome
 *   node cli/check.mjs --a11y     also run the accessibility scan on a live app
 *
 * Every stage runs once. A red stage is a red check; nothing is retried. Stage output streams
 * to the console and the run ends with one line per stage and a non-zero exit on any red.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const has = name => args.includes(`--${name}`) || args.includes(name)
const LANES = Math.max(1, Math.min(3, os.availableParallelism?.() || 1))

const eslint = ['node', ['node_modules/eslint/bin/eslint.js', 'renderer/js', 'cli', 'src', 'tests', 'test', 'shared', '--quiet', '--cache']]
const tsc = ['node', ['node_modules/vue-tsc/bin/vue-tsc.js', '--noEmit', '--incremental']]
const node = script => ['node', [script]]

/** [name, command, env or null, timeout in minutes] */
const BUILD = [['renderer build', 'npm', ['run', 'build:renderer'], null, 10]]
const STATIC = [
  ['environment boundary', ...node('cli/check-environment-boundary.mjs'), null, 3],
  ['commit identity', ...node('cli/check-commit-identity.js'), null, 3],
  ['version consistency', ...node('cli/check-version-consistency.cjs'), null, 3],
  ['file size', ...node('cli/check-file-size.cjs'), null, 3],
  ['boot order', ...node('cli/check-boot-order.cjs'), null, 3],
  ['module graph', ...node('cli/check-esm-graph.cjs'), null, 3],
  ['design tokens', ...node('cli/check-tokens.js'), null, 3],
  ['css freeze', ...node('cli/check-css-freeze.mjs'), null, 3],
  ['cache stamps', ...node('cli/check-cache-stamp.js'), null, 3],
  ['source contracts', ...node('cli/check-source-contracts.cjs'), null, 3],
  ['i18n copy (cli)', ...node('cli/check-i18n.js'), null, 5],
  ['i18n (app)', ...node('renderer/js/i18n/check-i18n.mjs'), null, 5],
  ['media language', ...node('cli/check-media-lang.js'), null, 3],
  ['hover contrast', ...node('cli/check-hover-contrast.cjs'), { HOVER_CONTRAST_SELFTEST: '1' }, 3],
  ['release fingerprint', ...node('cli/check-fingerprint.js'), null, 3],
  ['licenses', ...node('cli/check-licenses.js'), null, 3],
  ['operation feedback', ...node('cli/check-op-feedback.js'), null, 3],
  ['ipc op coverage', ...node('cli/check-ipc-op-coverage.cjs'), null, 3],
  ['command bus', ...node('cli/check-command-bus.cjs'), null, 3],
  ['sync matrix', ...node('cli/check-sync-matrix.cjs'), null, 3],
  ['dual-write ledger', ...node('cli/check-dualwrite.cjs'), null, 3],
  ['schema manifests', ...node('cli/check-schema-manifests.cjs'), null, 3],
  ['eslint', ...eslint, null, 10],
  ['typecheck', ...tsc, null, 10]
]
// tests/run.mjs enforces its own per-file and per-suite budgets (both locally and on CI); the
// stage minutes below are the hard ceiling so nothing can ever drift back to an hour silently.
const UNIT = [['unit tests', ...node('tests/run.mjs'), null, 12, ['--suite=unit', '--coverage']]]
// Ordered fast-fail first and executed with lanes=1: tests/run.mjs already saturates 8 lanes,
// and every other stage boots Electron/Chrome. Running them concurrently oversubscribes CI VMs
// with 9+ Electron processes at once and turns 1-minute stages into 30-minute flakes.
const LIVE = [
  ['CLI smoke', ...node('cli/cli-smoke.js'), null, 5],
  ['updater flow', ...node('tests/integration-updater-ui.mjs'), null, 6],
  ['UI integration', ...node('tests/e2e-journeys/integration-ui.test.mjs'), null, 8],
  ['live and integration tests', ...node('tests/run.mjs'), null, 18, ['--suite=live,integration']],
  ['UI interaction pool', ...node('tests/run-interactions-shared.mjs'), null, 18]
]
const VISUAL = [['web visual regression', ...node('scripts/visual-web.mjs'), null, 15, ['--spawn', '--port=6175']]]
const A11Y = [['accessibility', ...node('cli/a11y-scan.js'), null, 10]]

function runStage ([name, cmd, argv, extraEnv, minutes, extraArgs = []]) {
  return new Promise(resolve => {
    const t0 = Date.now()
    const env = { ...process.env, ...(extraEnv || {}) }
    delete env.ELECTRON_RUN_AS_NODE
    let child
    const bin = cmd === 'node' ? process.execPath : cmd
    try {
      child = spawn(bin, [...argv, ...extraArgs], {
        cwd: app,
        env,
        stdio: 'inherit',
        shell: process.platform === 'win32' && bin === 'npm'
      })
    } catch (e) { return resolve({ name, code: 1, ms: 0, note: e.message }) }
    const killer = setTimeout(() => {
      console.error(`\n[check] ${name}: over its ${minutes} minute budget, stopping it`)
      if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      else child.kill('SIGKILL')
    }, minutes * 60 * 1000)
    child.on('error', e => { clearTimeout(killer); resolve({ name, code: 1, ms: Date.now() - t0, note: e.message }) })
    child.on('exit', code => { clearTimeout(killer); resolve({ name, code: code ?? 1, ms: Date.now() - t0, note: '' }) })
  })
}

/** Run a group with at most `lanes` stages at a time; a later stage starts as soon as a lane frees up. */
async function runGroup (stages, lanes, results) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(lanes, stages.length) }, async () => {
    while (next < stages.length) {
      const stage = stages[next++]
      console.log(`\n[check] ▶ ${stage[0]}`)
      const r = await runStage(stage)
      results.push(r)
      console.log(`[check] ${r.code === 0 ? '✓' : '✗'} ${r.name} — ${(r.ms / 1000).toFixed(0)}s${r.note ? ` (${r.note})` : ''}`)
    }
  }))
}

const t0 = Date.now()
const results = []
if (!has('fast')) await runGroup(BUILD, 1, results)
await runGroup(STATIC, LANES, results)
await runGroup(UNIT, 1, results)
if (!has('fast') && !has('skip-live') && process.env.CHECK_ALL_SKIP_LIVE !== '1') await runGroup(LIVE, 1, results)
if (!has('fast') && !has('skip-live') && process.env.CI !== 'true') await runGroup(VISUAL, 1, results)
if (has('a11y')) await runGroup(A11Y, 1, results)

const red = results.filter(r => r.code !== 0)
console.log('\n[check] summary')
for (const r of results.sort((a, b) => a.ms - b.ms)) console.log(` ${r.code === 0 ? '✓' : '✗'} ${(r.ms / 1000).toFixed(0).padStart(5)}s  ${r.name}${r.note ? `  (${r.note})` : ''}`)
try {
  fs.mkdirSync(path.join(app, 'tests', '.artifacts'), { recursive: true })
  fs.writeFileSync(path.join(app, 'tests', '.artifacts', 'check-summary.json'), JSON.stringify({ at: new Date().toISOString(), ms: Date.now() - t0, stages: results }, null, 2) + '\n')
} catch { /* the summary file is a convenience */ }
console.log(red.length ? `[check] ✗ ${red.length} of ${results.length} stages failed in ${((Date.now() - t0) / 60000).toFixed(1)} min` : `[check] ✓ all ${results.length} stages passed in ${((Date.now() - t0) / 60000).toFixed(1)} min`)
process.exit(red.length ? 1 : 0)
