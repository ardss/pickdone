/**
 * Regression (2026-11-25 W84-F4, LOW): cli/check-cache-stamp.js read the staged index.html
 * blob with a try/catch that returned null on ANY failure. When HEAD has the blob but the
 * index blob (:0:) cannot be read (transient git error), the old code silently fell through
 * and the staged exemption shipped without bump proof — fail-open. Now: HEAD blob present +
 * index blob unreadable = red (fail-closed, matching the css-freeze/file-size family);
 * headHtml==null (index.html newly added, first stamp introduction) keeps its exemption.
 * Observable behavior on a fixture repo (the gate is self-contained: ROOT = __dirname/..,
 * so the script is COPIED into each fixture):
 *   - asset staged + index.html staged as DELETED (index blob unreadable, HEAD blob exists)
 *       → exit 1 naming the fail-closed guard (was a silent green before the fix)
 *   - asset staged + brand-new index.html first stamp (no HEAD blob) → exit 0 (exemption kept)
 *   - asset staged + html staged with a REAL ?v= bump                 → exit 0 (normal path intact)
 * Run: node --test tests/unit/cli/cache-stamp-unreadable-index-blob-fails-closed.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const CLI = path.join(import.meta.dirname, '../../../cli')
const FIX_ROOT = path.join(import.meta.dirname, '../../../.tmp-cache-stamp-fail-closed')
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
</head><body></body></html>\n`

function fixtureRepo (name, { withHtml }) {
  const root = fs.mkdtempSync(FIX_ROOT + '-' + name + '-')
  madeDirs.push(root)
  fs.mkdirSync(path.join(root, 'cli'))
  fs.mkdirSync(path.join(root, 'assets', 'css'), { recursive: true })
  fs.mkdirSync(path.join(root, 'assets', 'vendor-lib'), { recursive: true })
  fs.copyFileSync(path.join(CLI, 'check-cache-stamp.js'), path.join(root, 'cli', 'check-cache-stamp.js'))
  fs.mkdirSync(path.join(root, 'renderer'), { recursive: true })
  if (withHtml) fs.writeFileSync(path.join(root, 'renderer', 'index.html'), HTML(111))
  fs.writeFileSync(path.join(root, 'assets', 'css', 'app.css'), 'body{}\n')
  fs.writeFileSync(path.join(root, 'assets', 'vendor-lib', 'dayjs.min.js'), '// vendor\n')
  execSync('git init -q', { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
  execSync('git add -A && git commit -qm init', { cwd: root, env: { ...GIT_SAFE_ENV, ...GIT_IDENTITY }, stdio: 'ignore' })
  return root
}

const stage = (root, rel, content) => {
  const p = path.join(root, rel)
  if (content === null) {
    fs.rmSync(p)
  } else {
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, content)
  }
  execSync('git add -- ' + JSON.stringify(rel), { cwd: root, env: GIT_SAFE_ENV, stdio: 'ignore' })
}

const runGate = root => {
  const r = spawnSync(process.execPath, [path.join(root, 'cli', 'check-cache-stamp.js')], { cwd: root, env: GIT_SAFE_ENV, encoding: 'utf8' })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans */ } }
})

test('index blob unreadable while HEAD blob exists is fail-closed red, not silent pass', () => {
  const root = fixtureRepo('blob-lost', { withHtml: true })
  stage(root, 'assets/css/app.css', 'body{color:red}\n')
  // Staged deletion removes the stage-0 index entry: `git show :0:...` fails while the
  // HEAD blob still exists — exactly the transient/unreadable shape the old code waved through.
  stage(root, 'renderer/index.html', null)
  const r = runGate(root)
  assert.equal(r.code, 1, 'unreadable index blob with HEAD present must be red: ' + r.out)
  assert.match(r.out, /fail-closed/, 'the red must name the fail-closed guard: ' + r.out)
})

test('brand-new index.html first stamp (no HEAD blob) keeps its exemption', () => {
  const root = fixtureRepo('first-stamp', { withHtml: false })
  stage(root, 'assets/css/app.css', 'body{color:red}\n')
  stage(root, 'renderer/index.html', HTML(222))
  const r = runGate(root)
  assert.equal(r.code, 0, 'first stamp introduction must stay green: ' + r.out)
})

test('normal same-commit bump stays green (fail-closed guard does not over-fire)', () => {
  const root = fixtureRepo('legit-bump', { withHtml: true })
  stage(root, 'assets/css/app.css', 'body{color:red}\n')
  stage(root, 'renderer/index.html', HTML(333))
  const r = runGate(root)
  assert.equal(r.code, 0, 'a real stamp bump must remain green: ' + r.out)
})
