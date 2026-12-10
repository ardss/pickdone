/**
 * Pins for gate behaviors that are unit-testable without a full hook run:
 *   1. check-commit-identity.js: the personal-email regex matches subdomain forms
 *      (user@vip.qq.com, user@mail.163.com) and leaves noreply forms alone;
 *   2. cli/env-clean.js: TEST_TMP_FAMILY matches the real mkdtemp prefix families and does not
 *      eat unrelated tmp entries;
 *   3. check-esm-graph.cjs: a RELATIVE dynamic import whose path contains "node_modules" is still
 *      existence-checked; a bare dynamic import stays allowed;
 *   4. check-licenses.js: a corrupt package.json turns the audit RED with the package named; a
 *      clean fixture tree stays green. GIT_* pointers are scrubbed from the fixture env.
 * Run: node --test tests/unit/cli/gates-personal-email-subdomains-tmp-family-dynamic-import-corrupt-manifest.test.mjs
 */
import { test, afterEach } from 'vitest'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const require_ = createRequire(import.meta.url)
const CLI = path.join(import.meta.dirname, '../../../cli')
const madeDirs = []

const GIT_SAFE_ENV = (() => {
  const e = { ...process.env }
  for (const k of Object.keys(e)) { if (/^GIT_/i.test(k)) delete e[k] }
  return e
})()

function mkFixture (tag) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pickdone-tests', 'w28-' + tag + '-'))
  madeDirs.push(root)
  return root
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans via .tmp-* */ } }
})

// ---- #1 personal-email subdomain coverage ----
const { PERSONAL } = require_(path.join(CLI, 'check-commit-identity.js'))
const RED_EMAILS = ['user@vip.qq.com', 'user@mail.163.com', 'dev@smtp.gmail.com', 'a@b.qq.com', 'x@foxmail.com', 'u@126.net']
const GREEN_EMAILS = ['92158419+ardss@users.noreply.github.com', 'dev@corp.example.com', 'a@mycompany.cn', 'user@notqq.com']
for (const e of RED_EMAILS) test(`${e} is personal (subdomain forms must not escape)`, () => assert.ok(PERSONAL.test(e)))
for (const e of GREEN_EMAILS) test(`${e} is not personal`, () => assert.ok(!PERSONAL.test(e)))

// ---- #3 env-clean prefix family sync ----
const { TEST_TMP_FAMILY } = require_(path.join(CLI, 'env-clean.js'))
const FAMILIES = ['todo-cli-smoke-x', 'todo-shared-y', 'todo-smoke-z', 'pd-upd-pid1-a', 'pd-it-b', 'todo-test-c',
  'journey-relay-d', 'pickdone-e2e-x', 'jrelay-a-pid2', 'lan-sync-pid3', 'd10-cfg-z', 'r17-att-x',
  'relay-boot-pid4', 'todo-cov-pid5'] // w29: r12-snap-w was synthetic — r\d+- narrowed to enumerated real prefixes
for (const n of FAMILIES) {
  test(`env-clean recognizes ${n}`, () => assert.ok(TEST_TMP_FAMILY.test(n), `${n} must be cleanable residue`))
}
test('env-clean does not eat unrelated tmp entries', () => {
  // att-*/b5-* are extraction-discovered families — the tmp-dir.mjs sweeper's face, not this
  // synced manifest (env-clean stays exactly on tests/support/tmp-dir.mjs FAMILY_FALLBACK)
  assert.ok(!TEST_TMP_FAMILY.test('att-micro-x'))
  assert.ok(!TEST_TMP_FAMILY.test('b5-att-y'))
  assert.ok(!TEST_TMP_FAMILY.test('webpack-cache'))
  assert.ok(!TEST_TMP_FAMILY.test('electron-packager-x'))
})

// ---- #4 esm-graph: relative dynamic import containing "node_modules" must stay checked ----
test('relative dynamic import with node_modules in path is RED (existence checked)', () => {
  const root = mkFixture('esm')
  fs.mkdirSync(path.join(root, 'renderer/js'), { recursive: true })
  fs.writeFileSync(path.join(root, 'renderer/js', 'main.js'),
    "import('./node_modules-shim/missing.js').then(m => m.run())\n")
  const r = spawnSync(process.execPath, [path.join(CLI, 'check-esm-graph.cjs')], {
    cwd: root, encoding: 'utf8', env: { ...GIT_SAFE_ENV, GATE_ROOT: root }, timeout: 120000 })
  assert.equal(r.status, 1, 'relative dynamic spec containing "node_modules" must not escape: ' + (r.stdout + r.stderr))
  assert.match(r.stdout + r.stderr, /node_modules-shim\/missing\.js/)
})
test('bare dynamic import stays allowed (escape hatch intact)', () => {
  const root = mkFixture('esm-bare')
  fs.mkdirSync(path.join(root, 'renderer/js'), { recursive: true })
  // W33 update: bare dynamic names are no longer UNCONDITIONALLY exempt — the name must
  // resolve against the alias set ∪ node_modules (guaranteed runtime failure otherwise).
  // 'dayjs' is not an alias, so the fixture now ships the real node_modules entry; the
  // anchor's intent (a resolvable bare dynamic import stays green) is unchanged.
  fs.mkdirSync(path.join(root, 'node_modules/dayjs'), { recursive: true })
  fs.writeFileSync(path.join(root, 'renderer/js', 'main.js'),
    "import('dayjs').then(m => m())\nimport { createApp } from 'vue'\ncreateApp({})\n")
  const r = spawnSync(process.execPath, [path.join(CLI, 'check-esm-graph.cjs')], {
    cwd: root, encoding: 'utf8', env: { ...GIT_SAFE_ENV, GATE_ROOT: root }, timeout: 120000 })
  assert.equal(r.status, 0, 'bare dynamic import must stay allowed: ' + (r.stdout + r.stderr))
})

// ---- #7 licenses: corrupt package.json = red, named ----
test('corrupt package.json turns license audit RED with the package named', () => {
  const root = mkFixture('lic')
  fs.mkdirSync(path.join(root, 'node_modules/corrupt-pkg'), { recursive: true })
  fs.writeFileSync(path.join(root, 'node_modules/corrupt-pkg', 'package.json'), '{ not json !!')
  const r = spawnSync(process.execPath, [path.join(CLI, 'check-licenses.js')], {
    cwd: root, encoding: 'utf8', env: { ...GIT_SAFE_ENV, GATE_ROOT: root }, timeout: 60000 })
  assert.equal(r.status, 1, 'corrupt manifest must be red, not silently skipped: ' + (r.stdout + r.stderr))
  assert.match(r.stdout + r.stderr, /corrupt-pkg/)
})
test('clean fixture tree stays green (no-manifest tooling dirs only named, not red)', () => {
  const root = mkFixture('lic-green')
  fs.mkdirSync(path.join(root, 'node_modules/mit-pkg'), { recursive: true })
  fs.writeFileSync(path.join(root, 'node_modules/mit-pkg', 'package.json'), JSON.stringify({ name: 'mit-pkg', version: '1.0.0', license: 'MIT' }))
  fs.mkdirSync(path.join(root, 'node_modules/.bin'), { recursive: true })
  const r = spawnSync(process.execPath, [path.join(CLI, 'check-licenses.js')], {
    cwd: root, encoding: 'utf8', env: { ...GIT_SAFE_ENV, GATE_ROOT: root }, timeout: 60000 })
  assert.equal(r.status, 0, 'missing-manifest tooling dirs must not red: ' + (r.stdout + r.stderr))
})
