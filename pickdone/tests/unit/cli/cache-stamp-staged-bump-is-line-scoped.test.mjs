/**
 * Regression (2026-11-26 W85-F4, MEDIUM): the staged exemption compared the ?v= stamp SETS
 * of index.html vs HEAD at set level. All stamps share one value in practice, so bumping ANY
 * unrelated asset's stamp exempted a staged change to a DIFFERENT asset (e.g. base.css is
 * edited, only the vendor stamp is bumped → green). The post-hoc mtime layer can never catch
 * it: same-commit timestamps compare equal, so `assetTs > htmlTs` is always false there.
 * Fix: line-level association — for each staged asset path, the ?v= on ITS OWN index.html
 * line must differ from HEAD.
 * Observable behavior on a fixture repo (the gate is self-contained: ROOT = __dirname/..,
 * so the script is COPIED into each fixture):
 *   - base.css staged + index.html staged bumping ONLY another asset's stamp → exit 1
 *   - base.css staged + index.html staged bumping base.css's OWN stamp         → exit 0
 *   - base.css staged + index.html staged REMOVING base.css's stamp            → exit 1
 *   - unstamped (exempt-list shape) asset staged + unrelated stamp bump        → exit 0
 * Run: node --test tests/unit/cli/cache-stamp-staged-bump-is-line-scoped.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const CLI = path.join(import.meta.dirname, '../../../cli')
const FIX_ROOT = path.join(import.meta.dirname, '../../../.tmp-cache-stamp-line-scope')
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

// Two stamped css assets + one stamped vendor asset; base.css is the asset under test.
const HTML = ({ base, other, vendor }) => `<!DOCTYPE html><html><head>
<link rel="stylesheet" href="assets/css/base.css?v=${base}">
<link rel="stylesheet" href="assets/css/other.css?v=${other}">
<script src="assets/vendor-lib/dayjs.min.js?v=${vendor}"></script>
</head><body></body></html>\n`

function fixtureRepo (name) {
  const root = fs.mkdtempSync(FIX_ROOT + '-' + name + '-')
  madeDirs.push(root)
  fs.mkdirSync(path.join(root, 'cli'))
  fs.mkdirSync(path.join(root, 'assets', 'css'), { recursive: true })
  fs.mkdirSync(path.join(root, 'assets', 'vendor-lib'), { recursive: true })
  fs.copyFileSync(path.join(CLI, 'check-cache-stamp.js'), path.join(root, 'cli', 'check-cache-stamp.js'))
  fs.mkdirSync(path.join(root, 'renderer'), { recursive: true })
  fs.writeFileSync(path.join(root, 'renderer', 'index.html'), HTML({ base: 111, other: 111, vendor: 111 }))
  fs.writeFileSync(path.join(root, 'assets', 'css', 'base.css'), 'body{}\n')
  fs.writeFileSync(path.join(root, 'assets', 'css', 'other.css'), '.o{}\n')
  fs.writeFileSync(path.join(root, 'assets', 'vendor-lib', 'dayjs.min.js'), '// vendor\n')
  fs.writeFileSync(path.join(root, 'assets', 'css', 'unstamped.css'), '.u{}\n')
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

test('bumping an UNRELATED asset stamp does not exempt the changed asset (line-level, not set-level)', () => {
  const root = fixtureRepo('unrelated-bump')
  stage(root, 'assets/css/base.css', 'body{color:red}\n')
  // index.html IS staged with a real ?v= change — but only on other.css's line, not base.css's
  stage(root, 'renderer/index.html', HTML({ base: 111, other: 222, vendor: 111 }))
  const r = runGate(root)
  assert.equal(r.code, 1, 'an unrelated stamp bump must NOT count as a bump for base.css: ' + r.out)
  assert.match(r.out, /assets\/css\/base\.css/, 'the red must name the asset whose own line was not bumped: ' + r.out)
})

test('bumping the changed asset OWN stamp passes', () => {
  const root = fixtureRepo('own-bump')
  stage(root, 'assets/css/base.css', 'body{color:red}\n')
  stage(root, 'renderer/index.html', HTML({ base: 222, other: 111, vendor: 111 }))
  const r = runGate(root)
  assert.equal(r.code, 0, 'bumping the changed asset own line must stay green: ' + r.out)
})

test('removing the changed asset stamp while another bump lands is red', () => {
  const root = fixtureRepo('stamp-removed')
  stage(root, 'assets/css/base.css', 'body{color:red}\n')
  stage(root, 'renderer/index.html', HTML({ base: '', other: 222, vendor: 111 }).replace('base.css?v=">', 'base.css">'))
  const r = runGate(root)
  assert.equal(r.code, 1, 'deleting the invalidation stamp is the same incident shape: ' + r.out)
})

test('unstamped asset staged with an unrelated stamp bump stays green (mtime layer contract)', () => {
  const root = fixtureRepo('unstamped')
  stage(root, 'assets/css/unstamped.css', '.u{color:red}\n')
  stage(root, 'renderer/index.html', HTML({ base: 111, other: 222, vendor: 111 }))
  const r = runGate(root)
  assert.equal(r.code, 0, 'an asset with no ?v= line has no line-level proof; pre-existing mtime layer governs: ' + r.out)
})
