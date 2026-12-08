/**
 * cli/check-cache-stamp.js: a staged asset change is exempt only when renderer/index.html carries a
 * REAL ?v= bump against HEAD. Any staged html change is not enough (an edit that touches prose only
 * leaves the stamps byte-identical, and the mtime fallback is always false within one commit).
 * Verdicts on a fixture repo:
 *   - asset + genuinely bumped ?v= staged together -> exit 0 (same-commit bump)
 *   - asset + html staged with UNCHANGED stamps    -> exit 1, names the stamp drift
 *   - asset staged, html untouched                 -> exit 1
 * Harness: the gate derives ROOT from __dirname, so it is COPIED into each fixture. GATE_ROOT = the gate runs against a temp fixture tree.
 * Run: node --test tests/live/cli/cache-stamp-staged-bump-required.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const CLI = path.join(import.meta.dirname, '../../../cli')
const FIX_ROOT = path.join(import.meta.dirname, '../../../.tmp-cache-stamp-bump')
const madeDirs = []

const GIT_SAFE_ENV = (() => {
  const e = { ...process.env }
  for (const k of Object.keys(e)) { if (/^GIT_/i.test(k)) delete e[k] }
  return e
})()
const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: '92158419+ardss@users.noreply.github.com',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: '92158419+ardss@users.noreply.github.com',
}

const HTML = v => `<!DOCTYPE html><html><head>
<link rel="stylesheet" href="assets/css/app.css?v=${v}">
<script src="assets/vendor-lib/dayjs.min.js?v=${v}"></script>
<!-- build note: ${v} -->
</head><body></body></html>\n`

function fixtureRepo (name, v) {
  const root = fs.mkdtempSync(FIX_ROOT + '-' + name + '-')
  madeDirs.push(root)
  fs.mkdirSync(path.join(root, 'cli'))
  fs.mkdirSync(path.join(root, 'assets', 'css'), { recursive: true })
  fs.mkdirSync(path.join(root, 'assets', 'vendor-lib'), { recursive: true })
  fs.copyFileSync(path.join(CLI, 'check-cache-stamp.js'), path.join(root, 'cli', 'check-cache-stamp.js'))
  fs.writeFileSync(path.join(root, 'renderer.html.tmp'), '')
  fs.rmSync(path.join(root, 'renderer.html.tmp'))
  fs.mkdirSync(path.join(root, 'renderer'), { recursive: true })
  fs.writeFileSync(path.join(root, 'renderer', 'index.html'), HTML(v))
  fs.writeFileSync(path.join(root, 'assets', 'css', 'app.css'), 'body{}\n')
  fs.writeFileSync(path.join(root, 'assets', 'vendor-lib', 'dayjs.min.js'), '// vendor\n')
  execSync('git init -q', { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
  execSync('git add -A && git commit -qm init', { cwd: root, env: { ...GIT_SAFE_ENV, ...GIT_IDENTITY }, stdio: 'ignore' })
  return root
}

const stage = (root, rel, content) => {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
  execSync('git add -- ' + JSON.stringify(rel), { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
}

const runGate = root => {
  const r = spawnSync(process.execPath, [path.join(root, 'cli', 'check-cache-stamp.js')], { cwd: root, env: GIT_SAFE_ENV, encoding: 'utf8' })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans */ } }
})

test('asset + genuinely bumped ?v= staged together pass (same-commit bump contract)', () => {
  const root = fixtureRepo('green', 111)
  stage(root, 'assets/css/app.css', 'body{color:red}\n')
  stage(root, 'renderer/index.html', HTML(222))
  const r = runGate(root)
  assert.equal(r.code, 0, 'a real stamp bump must be green: ' + r.out)
})

test('asset staged + html staged but ?v= stamps UNCHANGED vs HEAD is red', () => {
  const root = fixtureRepo('fake-bump', 111)
  stage(root, 'assets/css/app.css', 'body{color:red}\n')
  // html IS staged — but only a prose comment changes; every ?v= stamp is byte-identical
  stage(root, 'renderer/index.html', HTML(111).replace('build note', 'edited note'))
  const r = runGate(root)
  assert.equal(r.code, 1, 'stamping-identical html edit must NOT count as a bump: ' + r.out)
  assert.match(r.out, /\?v= 戳相对 HEAD 未变/, 'the red must name the missing bump: ' + r.out)
})

test('asset staged with html untouched stays red (pre-existing contract, unchanged)', () => {
  const root = fixtureRepo('no-html', 111)
  stage(root, 'assets/css/app.css', 'body{color:red}\n')
  const r = runGate(root)
  assert.equal(r.code, 1, 'asset-only staging must stay red: ' + r.out)
  assert.match(r.out, /未同步 bump/)
})
