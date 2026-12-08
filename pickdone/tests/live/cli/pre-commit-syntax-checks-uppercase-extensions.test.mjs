/**
 * pre-commit stage 1 (syntax of staged files) matches js extensions CASE-INSENSITIVELY: a
 * staged FOO.MJS / FOO.JS file is syntax-checked as that extension and counted, so a broken
 * upper-case file is red (with the path named) and a clean one shows up in the checked count.
 * A disposable git fixture runs the real hook.
 * Run: node --test tests/unit/cli/pre-commit-syntax-checks-uppercase-extensions.test.mjs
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
const FIX_ROOT = path.join(PICKDONE, '.tmp-pre-commit-uppercase-ext')
const madeDirs = []

// Scrub every GIT_* pointer: a fixture `git init` under the real hook's env would re-initialize
// the REAL gitdir.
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
  execSync('git init -q && git config user.email fixture@test.invalid && git config user.name fixture && git config core.autocrlf false && git add -A && git commit -qm init',
    { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
  return root
}

function runHook (root) {
  // Reproduce the entrypoints the hook reaches up to the end of stage 1 and the head of stage 2.
  for (const name of ['check-environment-boundary.mjs', 'check-commit-identity.js']) {
    fs.copyFileSync(path.join(CLI, name), path.join(root, 'pickdone/cli', name))
  }
  const r = spawnSync('sh', [HOOK], { cwd: root, env: GIT_SAFE_ENV, encoding: 'utf8', timeout: 180000 })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans via .tmp-* */ }
  }
})

test('pre-commit stage 1: a broken staged file with an upper-case extension (FOO.MJS) is red', () => {
  const root = mkRepo('uppercase-broken', { 'pickdone/cli/README.md': 'docs only\n' })
  fs.writeFileSync(path.join(root, 'pickdone/cli/BAD.MJS'), 'syntax((broken\n')
  execSync('git add pickdone/cli/BAD.MJS', { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
  const r = runHook(root)
  assert.equal(r.code, 1, 'a broken staged .MJS must red the hook: ' + r.out)
  assert.match(r.out, /syntax error/, 'stage 1 must name the syntax failure: ' + r.out)
  assert.match(r.out, /BAD\.MJS/, 'the offending uppercase path must be named: ' + r.out)
})

test('pre-commit stage 1: a clean staged file with an upper-case extension (FOO.JS) is counted as checked', () => {
  const root = mkRepo('uppercase-clean', { 'pickdone/cli/README.md': 'docs only\n' })
  fs.writeFileSync(path.join(root, 'pickdone/cli/GOOD.JS'), 'let ok = () => {}\n')
  execSync('git add pickdone/cli/GOOD.JS', { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
  const r = runHook(root)
  assert.ok(!r.out.includes('syntax error'), 'a clean .JS must pass stage 1: ' + r.out)
  assert.match(r.out, /✓ 1 file\(s\)/, 'the uppercase file must be COUNTED as checked: ' + r.out)
  assert.match(r.out, /2\/4/, 'the chain must advance past stage 1: ' + r.out)
})
