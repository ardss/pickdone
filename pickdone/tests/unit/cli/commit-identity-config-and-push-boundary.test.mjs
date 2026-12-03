/**
 * Regression (2026-11-25 W82-F4, MEDIUM): the commit-identity gate had a time-window hole —
 * cli/check-commit-identity.js only swept EXISTING history (`git log -10`) and ran only at
 * pre-commit, so (a) the identity the NEXT commit will carry (git config user.email) was
 * never checked before it was written into history, and (b) .githooks/pre-push had no
 * identity check at all: a `--no-verify` commit with personal metadata reached the public
 * remote unchallenged. Fixes: config-level pre-check in the gate itself, plus a `--head`
 * mode wired into the pre-push hook.
 * Observable behavior (fixture repos; the gate derives ROOT from __dirname, so it is COPIED
 * into each fixture — same technique as the W21 pin):
 *   - git config user.email personal  → exit 1 BEFORE any commit metadata check
 *   - config noreply + personal HEAD  → full mode exit 1; `--head` mode exit 1
 *   - config noreply + personal NON-HEAD commit + clean HEAD → `--head` exit 0, full exit 1
 *   - .githooks/pre-push wires `--head` (contract: the hook text invokes the gate's head mode)
 * Run: node --test tests/unit/cli/commit-identity-config-and-push-boundary.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const CLI = path.join(import.meta.dirname, '../../../cli')
const PICKDONE = path.resolve(CLI, '..')
const HOOK = path.join(PICKDONE, '.githooks', 'pre-push')
const FIX_ROOT = path.join(PICKDONE, '.tmp-identity-push-boundary')
const madeDirs = []

const GIT_SAFE_ENV = (() => {
  const e = { ...process.env }
  for (const k of Object.keys(e)) { if (/^GIT_/i.test(k)) delete e[k] }
  return e
})()
const NOREPLY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: '92158419+ardss@users.noreply.github.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: '92158419+ardss@users.noreply.github.com' }
const PERSONAL = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 'leak@qq.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 'leak@qq.com' }

function fixtureRepo (name, { configEmail, commits }) {
  const root = fs.mkdtempSync(FIX_ROOT + '-' + name + '-')
  madeDirs.push(root)
  fs.mkdirSync(path.join(root, 'cli'))
  fs.copyFileSync(path.join(CLI, 'check-commit-identity.js'), path.join(root, 'cli', 'check-commit-identity.js'))
  execSync('git init -q', { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
  if (configEmail) {
    execSync('git config user.email ' + JSON.stringify(configEmail) + ' && git config user.name t', { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
  }
  for (const [i, who] of (commits || []).entries()) {
    execSync('git commit --allow-empty -qm c' + i, { cwd: root, env: { ...GIT_SAFE_ENV, ...who }, stdio: 'pipe' })
  }
  return root
}

const runCopied = (root, args = [], env = {}) => {
  const r = spawnSync(process.execPath, [path.join(root, 'cli', 'check-commit-identity.js'), ...args], { cwd: root, env: { ...GIT_SAFE_ENV, ...env }, encoding: 'utf8' })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans */ } }
})

test('a personal git config user.email is red BEFORE the commit is created', () => {
  const root = fixtureRepo('cfg-personal', { configEmail: 'me@163.com', commits: [] })
  const r = runCopied(root)
  assert.equal(r.code, 1, 'config-level personal identity must be blocked pre-commit: ' + r.out)
  assert.match(r.out, /me@163\.com/, 'the offending config email must be named: ' + r.out)
  assert.match(r.out, /即将创建的提交/, 'the message must be about the NEXT commit, not history: ' + r.out)
})

test('a noreply config with clean history stays green (no false arrest)', () => {
  const root = fixtureRepo('cfg-clean', { configEmail: '92158419+ardss@users.noreply.github.com', commits: [NOREPLY] })
  const r = runCopied(root)
  assert.equal(r.code, 0, 'noreply config + clean history must pass: ' + r.out)
})

test('--head mode: personal HEAD commit is red at the push boundary', () => {
  // noreply LOCAL config: hermetic against the machine's GLOBAL git identity (a personal
  // global user.email would trip the gate's config pre-check before the --head history
  // check ever runs). The tested identity comes from the commit envs below.
  const root = fixtureRepo('head-personal', { configEmail: '92158419+ardss@users.noreply.github.com', commits: [NOREPLY, PERSONAL] })
  const r = runCopied(root, ['--head'])
  assert.equal(r.code, 1, 'a personal-metadata HEAD must be red via --head: ' + r.out)
  assert.match(r.out, /leak@qq\.com/, 'the offending email must be named: ' + r.out)
})

test('--head mode: personal commit buried under a clean HEAD does NOT red the tip check', () => {
  const root = fixtureRepo('head-clean-tip', { configEmail: '92158419+ardss@users.noreply.github.com', commits: [PERSONAL, NOREPLY] })
  const r = runCopied(root, ['--head'])
  assert.equal(r.code, 0, '--head checks the TIP only; full mode still owns the history window: ' + r.out)
  const full = runCopied(root)
  assert.equal(full.code, 1, 'full mode must still name the buried dirty commit: ' + full.out)
})

test('isPersonalEmail: shared predicate discriminates personal forms vs noreply', async () => {
  const { isPersonalEmail, PERSONAL } = await import('file://' + path.join(CLI, 'check-commit-identity.js').split(path.sep).join('/'))
  for (const bad of ['leak@qq.com', 'a@vip.qq.com', 'x@qq.com.cn', 'y@mail.163.com', 'z@gmail.com']) {
    assert.ok(PERSONAL.test(bad), `${bad} must match PERSONAL`)
    assert.equal(isPersonalEmail(bad), true, `${bad} must be personal`)
  }
  for (const good of ['92158419+ardss@users.noreply.github.com', 'dev@pickdone.example.org', '']) {
    assert.equal(isPersonalEmail(good), false, `${good} must NOT be personal`)
  }
})

test('pre-push hook wires the identity --head boundary check', () => {
  const hook = fs.readFileSync(HOOK, 'utf8')
  assert.match(hook, /check-commit-identity\.js --head/, 'pre-push must run the HEAD identity check')
})
