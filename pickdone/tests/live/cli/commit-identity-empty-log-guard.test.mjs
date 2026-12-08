/**
 * cli/check-commit-identity.js fails in the same NAMED style for the `git log` read as for the
 * config read: a failing git (empty repo, broken install) yields a named red verdict, never a raw
 * child-process stack, and an empty log never prints `undefined` for the HEAD author/email.
 * Fixture repos; the gate derives ROOT from __dirname, so it is COPIED into each fixture.
 * Run: node --test tests/live/cli/commit-identity-empty-log-guard.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const CLI = path.join(import.meta.dirname, '../../../cli')
const PICKDONE = path.resolve(CLI, '..')
const FIX_ROOT = path.join(PICKDONE, '.tmp-identity-empty-log')
const madeDirs = []

const GIT_SAFE_ENV = (() => {
  const e = { ...process.env }
  for (const k of Object.keys(e)) { if (/^GIT_/i.test(k)) delete e[k] }
  return e
})()
const NOREPLY = { GIT_AUTHOR_NAME: 'n', GIT_AUTHOR_EMAIL: '92158419+ardss@users.noreply.github.com', GIT_COMMITTER_NAME: 'n', GIT_COMMITTER_EMAIL: '92158419+ardss@users.noreply.github.com' }

function fixtureRepo (name, { commits }) {
  const root = fs.mkdtempSync(FIX_ROOT + '-' + name + '-')
  madeDirs.push(root)
  fs.mkdirSync(path.join(root, 'cli'))
  fs.copyFileSync(path.join(CLI, 'check-commit-identity.js'), path.join(root, 'cli', 'check-commit-identity.js'))
  execSync('git init -q', { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
  execSync('git config user.email 92158419+ardss@users.noreply.github.com && git config user.name n', { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
  for (const [i, who] of (commits || []).entries()) {
    execSync('git commit --allow-empty -qm c' + i, { cwd: root, env: { ...GIT_SAFE_ENV, ...who }, stdio: 'pipe' })
  }
  return root
}

const runCopied = (root, args = []) => {
  const r = spawnSync(process.execPath, [path.join(root, 'cli', 'check-commit-identity.js'), ...args], { cwd: root, env: GIT_SAFE_ENV, encoding: 'utf8' })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), stderr: r.stderr || '' }
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans */ } }
})

test('an EMPTY repo (no commits) yields a named red verdict, not a raw git stack or `undefined`', () => {
  const root = fixtureRepo('empty', { commits: [] })
  const r = runCopied(root)
  assert.equal(r.code, 1, 'an unverifiable history must not pass silently: ' + r.out)
  assert.match(r.out, /git log 无输出/, 'the failure must be a NAMED gate verdict: ' + r.out)
  assert.doesNotMatch(r.stderr, /execFileSync|at .*node:/, 'no raw child-process stack may leak: ' + r.stderr)
  assert.ok(!/undefined/.test(r.out), 'the summary must never print `undefined`: ' + r.out)
})

test('a normal repo still prints the HEAD author/email summary without `undefined`', () => {
  const root = fixtureRepo('clean', { commits: [NOREPLY] })
  const r = runCopied(root)
  assert.equal(r.code, 0, 'a clean noreply history must stay green: ' + r.out)
  assert.match(r.out, /提交身份/, 'a green verdict is printed')
  assert.match(r.out, /<92158419\+ardss@users\.noreply\.github\.com>/, 'the HEAD email is named')
  assert.ok(!/undefined/.test(r.out))
})
