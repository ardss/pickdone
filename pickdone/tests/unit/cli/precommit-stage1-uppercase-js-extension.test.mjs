/**
 * Regression (W95 maintenance wave) — pre-commit stage-1 syntax gate matches staged js
 * extensions CASE-INSENSITIVELY. The old `grep -E '\.[cm]?js$'` dropped FOO.JS / FOO.MJS
 * from BOTH the staged list and the checked count, so the zero-checked breaker never fired
 * and node --check was silently skipped for uppercase-extension files. Now an uppercase
 * file with a syntax error REDS stage 1, and a clean uppercase file is counted as checked.
 * Harness mirrors w25-maintenance-gates: a disposable git fixture runs the REAL hook.
 * Run: node --test tests/unit/cli/precommit-stage1-uppercase-js-extension.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PICKDONE = path.resolve(HERE, '..', '..', '..')
const CLI = path.join(PICKDONE, 'cli')
const HOOK = path.join(PICKDONE, '.githooks', 'pre-commit')
const FIX_ROOT = path.join(PICKDONE, '.tmp-precommit-uppercase-ext')
const madeDirs = []

// Scrub every GIT_* pointer (w25 doctrine): a fixture `git init` under the real hook's env
// would re-initialize the REAL gitdir.
const GIT_SAFE_ENV = (() => {
  const e = { ...process.env }
  for (const k of Object.keys(e)) if (/^GIT_/i.test(k)) delete e[k]
  return e
})()

function mkRepo (name, files) {
  const root = fs.mkdtempSync(FIX_ROOT + '-' + name + '-')
  madeDirs.push(root)
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, content)
  }
  execSync('git init -q && git config user.email t@t && git config user.name t && git config core.autocrlf false && git add -A && git commit -qm init',
    { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
  return root
}

function runHook (root) {
  // Reproduce the entrypoints the full hook chain requires (fail-closed, not disabled).
  fs.copyFileSync(path.join(CLI, 'check-environment-boundary.mjs'), path.join(root, 'pickdone/cli/check-environment-boundary.mjs'))
  fs.copyFileSync(path.join(CLI, 'check-version-consistency.cjs'), path.join(root, 'pickdone/cli/check-version-consistency.cjs'))
  const r = spawnSync('sh', [HOOK], { cwd: root, env: GIT_SAFE_ENV, encoding: 'utf8', timeout: 180000 })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans via .tmp-* */ }
  }
})

test('stage-1 catches a BROKEN uppercase-extension file (FOO.MJS can no longer skip node --check)', () => {
  const root = mkRepo('uppercase-broken', { 'pickdone/cli/README.md': 'docs only\n' })
  fs.writeFileSync(path.join(root, 'pickdone/cli/BAD.MJS'), 'syntax((broken\n')
  execSync('git add pickdone/cli/BAD.MJS', { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
  const r = runHook(root)
  assert.equal(r.code, 1, 'a broken staged .MJS must red the hook: ' + r.out)
  assert.match(r.out, /语法错误/, 'stage 1 must name the syntax failure: ' + r.out)
  assert.match(r.out, /BAD\.MJS/, 'the offending uppercase path must be named: ' + r.out)
})

test('stage-1 counts a CLEAN uppercase-extension file as checked (checked set, not dropped)', () => {
  const root = mkRepo('uppercase-clean', { 'pickdone/cli/README.md': 'docs only\n' })
  fs.writeFileSync(path.join(root, 'pickdone/cli/GOOD.JS'), 'let ok = () => {}\n')
  execSync('git add pickdone/cli/GOOD.JS', { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
  const r = runHook(root)
  assert.ok(!r.out.includes('语法错误'), 'a clean .JS must pass stage 1: ' + r.out)
  assert.match(r.out, /✓ 通过（检查 1 个文件）/, 'the uppercase file must be COUNTED as checked: ' + r.out)
  assert.match(r.out, /2\/4/, 'the chain must advance past stage 1: ' + r.out)
})
