/**
 * W86 F2 regression — cli/env-clean.js must not destroy the git-ignored long-lived test state
 * inside tests/.artifacts: the visual-web/*.png screenshot baselines and the flake-files.json
 * flake ledger are INPUTS to test verdicts, not regenerable residue. The old code pushed the
 * whole .artifacts dir as a target and rmSync'd it unconditionally. The sweep now works per-entry:
 * protected names are never collected, and the remaining entries keep the STALE_MS guard every
 * other target applies (a fresh artifact may belong to a suite running right now).
 *
 * Run: node --test tests/unit/cli/env-clean-artifacts-protection.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

const OLD = Date.now() - 13 * 60 * 60 * 1000 // past the 12h STALE_MS guard
const touchOld = p => { const d = new Date(OLD); try { fs.utimesSync(p, d, d) } catch {} }

/** Build a fake world: a fake os.tmpdir() (patched before the module loads so TESTS_TMP_ROOT
 *  lands inside it) and a fake appRoot carrying tests/.artifacts. */
function buildWorld () {
  const fakeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'env-clean-world-'))
  const realTmpdir = os.tmpdir
  os.tmpdir = () => fakeTmp
  const require_ = createRequire(import.meta.url)
  const envClean = require_(path.join(ROOT, 'cli', 'env-clean.js'))
  const appRoot = fs.mkdtempSync(path.join(fakeTmp, 'app-root-'))
  const artifacts = path.join(appRoot, 'tests', '.artifacts')
  fs.mkdirSync(path.join(artifacts, 'visual-web'), { recursive: true })
  fs.mkdirSync(path.join(artifacts, 'stale-logs'), { recursive: true })
  fs.writeFileSync(path.join(artifacts, 'visual-web', 'baseline.png'), 'png')
  fs.writeFileSync(path.join(artifacts, 'flake-files.json'), '{}')
  fs.writeFileSync(path.join(artifacts, 'stale-logs', 'run.log'), 'log')
  fs.writeFileSync(path.join(artifacts, 'fresh-artifact.json'), '{}')
  fs.mkdirSync(path.join(fakeTmp, 'pickdone-stale-family'), { recursive: true })
  fs.mkdirSync(path.join(fakeTmp, 'pickdone-fresh-family'), { recursive: true })
  touchOld(path.join(artifacts, 'visual-web'))
  touchOld(path.join(artifacts, 'flake-files.json'))
  touchOld(path.join(artifacts, 'stale-logs'))
  touchOld(path.join(fakeTmp, 'pickdone-stale-family'))
  return { envClean, fakeTmp, appRoot, artifacts, restore: () => { os.tmpdir = realTmpdir } }
}

test('tests/.artifacts sweep protects visual-web and flake-files.json and keeps the stale guard', () => {
  const w = buildWorld()
  try {
    const targets = w.envClean.collectTargets({ appRoot: w.appRoot }).map(t => t.p)
    assert.ok(!targets.includes(path.join(w.artifacts, 'visual-web')), 'visual-web baselines are never collected')
    assert.ok(!targets.includes(path.join(w.artifacts, 'flake-files.json')), 'the flake ledger is never collected')
    assert.ok(!targets.includes(path.join(w.artifacts, 'fresh-artifact.json')), 'a fresh artifact survives the STALE_MS guard')
    assert.ok(targets.includes(path.join(w.artifacts, 'stale-logs')), 'stale artifact entries are still collected')
    assert.ok(targets.includes(path.join(w.fakeTmp, 'pickdone-stale-family')), 'the legacy tmp-family sweep still works')
    assert.ok(!targets.includes(path.join(w.fakeTmp, 'pickdone-fresh-family')), 'fresh tmp-family dirs keep the stale guard')
  } finally { w.restore() }
})

test('a real cleanEnv run deletes stale residue but leaves the baselines and ledger on disk', () => {
  const w = buildWorld()
  try {
    const r = w.envClean.cleanEnv({ appRoot: w.appRoot })
    assert.equal(r.failedCount, 0, 'nothing fails to delete')
    assert.ok(fs.existsSync(path.join(w.artifacts, 'visual-web', 'baseline.png')), 'visual baseline survives the clean')
    assert.ok(fs.existsSync(path.join(w.artifacts, 'flake-files.json')), 'flake ledger survives the clean')
    assert.ok(fs.existsSync(path.join(w.artifacts, 'fresh-artifact.json')), 'fresh artifact survives the clean')
    assert.ok(!fs.existsSync(path.join(w.artifacts, 'stale-logs')), 'stale artifact entry is removed')
    assert.ok(!fs.existsSync(path.join(w.fakeTmp, 'pickdone-stale-family')), 'stale tmp-family dir is removed')
    assert.ok(fs.existsSync(path.join(w.fakeTmp, 'pickdone-fresh-family')), 'fresh tmp-family dir survives')
  } finally { w.restore() }
})
