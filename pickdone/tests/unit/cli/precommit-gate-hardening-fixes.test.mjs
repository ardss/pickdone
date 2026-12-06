/* Pre-commit gate hardening fixes — behavior pins for six verified gate defects, each proven
 * on a temp fixture via GATE_ROOT (no source-regex assertions; every test exercises the gate
 * process or an exported pattern class and asserts observable verdicts):
 *   1. lint-staged.mjs: the staged lint scope now covers pickdone/test/ (the run-all unit pool
 *      already includes the flat sibling dir; staged specs were permanently invisible). A stub
 *      eslint proves a staged test/ file actually reaches the linter, and a failing linter
 *      exit propagates red.
 *   2. check-dualwrite.cjs: dynamic-key bail-outs are ratcheted at baseline 0 — a template-
 *      literal key write point REDS the gate (used to be warning-only), --update-baseline
 *      accepts only down-tightening and refuses to raise.
 *   3. check-boot-order.cjs --staged: the fake-green breaker now recognizes toplevel-relative
 *      `src/main/...` paths (old regex demanded a leading separator — dead wire under a
 *      repo-top root when prefix stripping fails).
 *   4. check-i18n.js: a block window growing past EOF no longer crashes with a bare TypeError;
 *      the gate fails with its normal violation verdict instead.
 *   5. check-tokens.js R3: 4/8-digit alpha hex grays (#3338 / #33333388) are caught; non-gray
 *      6-digit colors like #000088 stay clean (no false red).
 *   6. check-ipc-op-coverage.cjs: the dbCall op slot accepts double-quoted/backtick literals —
 *      `dbCall("getAll")` can no longer escape the whitelist cross-check.
 * Run: node --test tests/unit/cli/precommit-gate-hardening-fixes.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { createRequire } from 'module'
import fs from 'node:fs'
import path from 'node:path'

const CLI = path.join(import.meta.dirname, '../../../cli')
// Fixture anchor inside the checkout (NOT os.tmpdir) — .tmp-* is gitignored, same convention
// as gate-must-fail-golden / w18-gate-fixes.
const FIX_ROOT = path.join(import.meta.dirname, '../../../.tmp-precommit-gate-hardening')
const madeDirs = []

const GIT_SAFE_ENV = (() => {
  const e = { ...process.env }
  for (const k of Object.keys(e)) { if (/^GIT_/i.test(k)) delete e[k] }
  return e
})()

function mkTree (name) {
  const root = fs.mkdtempSync(FIX_ROOT + '-' + name + '-')
  madeDirs.push(root)
  const write = (rel, content) => {
    const p = path.join(root, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, content)
    return p
  }
  return { root, write }
}

function runGate (script, root, args = [], extraEnv = {}) {
  const env = { ...GIT_SAFE_ENV, GATE_ROOT: root, ...extraEnv }
  const r = spawnSync(process.execPath, [path.join(CLI, script), ...args], { timeout: 120000, env, encoding: 'utf8' })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

/** git init + stage files inside a fixture dir; returns nothing, fails loudly. */
function gitInitStage (root, files) {
  const git = (args, cwd = root) => execFileSync('git', args, { cwd, env: GIT_SAFE_ENV, encoding: 'utf8' })
  git(['init', '-q'])
  git(['config', 'user.email', 'fixture@example.com'])
  git(['config', 'user.name', 'fixture'])
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, content)
    git(['add', rel])
  }
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans via .tmp-* */ }
  }
})

// ---- 1. lint-staged.mjs: pickdone/test/ enters the staged lint scope ----

test('[lint-scope] staged pickdone/test/ spec reaches the linter (was permanently out of scope)', () => {
  const t = mkTree('lint-scope-test-dir')
  // Fixture repo with pickdone/ layout (GATE_ROOT = repo top, staged paths carry the prefix).
  // A stub eslint at the anchor's node_modules records its argv — proof the staged test/ file
  // was selected for linting.
  const marker = path.join(t.root, 'eslint-args.txt')
  gitInitStage(t.root, { 'pickdone/test/example.spec.js': "import { test } from 'node:test'\n" })
  t.write('pickdone/.eslintrc.cjs', 'module.exports = {}\n')
  t.write('node_modules/eslint/bin/eslint.js',
    `require('fs').writeFileSync(${JSON.stringify(marker)}, process.argv.slice(2).join('\\n'))\n`)
  const r = runGate('lint-staged.mjs', t.root)
  assert.equal(r.code, 0, 'clean staged spec must pass\n' + r.out)
  const args = fs.readFileSync(marker, 'utf8')
  // Path shape note: under the real pre-commit layout root IS pickdone/, so the worktree
  // branch joins to the original file; under this fixture (GATE_ROOT = repo top) the joined
  // path lacks the pickdone/ prefix — irrelevant here, what is pinned is SELECTION: the
  // staged test/ spec reaches the linter at all (pre-fix it never did).
  assert.match(args, /test[/\\]example\.spec\.js/, 'staged test/ spec must be linted; eslint saw: ' + args)
})

test('[lint-scope] a staged out-of-scope file (e.g. docs) still skips linting', () => {
  const t = mkTree('lint-scope-out-of-scope')
  const marker = path.join(t.root, 'eslint-args.txt')
  gitInitStage(t.root, { 'pickdone/docs/notes.md': 'notes\n' })
  t.write('pickdone/.eslintrc.cjs', 'module.exports = {}\n')
  t.write('node_modules/eslint/bin/eslint.js',
    `require('fs').writeFileSync(${JSON.stringify(marker)}, 'INVOKED')\n`)
  const r = runGate('lint-staged.mjs', t.root)
  assert.equal(r.code, 0, 'no in-scope source staged must pass\n' + r.out)
  assert.equal(fs.existsSync(marker), false, 'eslint must not run for out-of-scope stages')
})

test('[lint-scope] a failing linter on a staged test/ file propagates red', () => {
  const t = mkTree('lint-scope-red')
  gitInitStage(t.root, { 'pickdone/test/broken.spec.js': 'const x =\n' })
  t.write('pickdone/.eslintrc.cjs', 'module.exports = {}\n')
  t.write('node_modules/eslint/bin/eslint.js', 'process.exit(1)\n')
  const r = runGate('lint-staged.mjs', t.root)
  assert.equal(r.code, 1, 'linter failure on a staged test/ file must red the gate')
})

// ---- 2. check-dualwrite.cjs: dynamic-key ratchet at baseline 0 ----

const DYN_RENDERER = "const id = 1\nlocalStorage?.setItem(`pref:` + id, 'v')\n"

test('[dualwrite-ratchet] a template-literal dynamic key write point REDS the gate (baseline 0)', () => {
  const t = mkTree('dualwrite-dyn-red')
  t.write('renderer/js/store.js', DYN_RENDERER)
  const r = runGate('check-dualwrite.cjs', t.root)
  assert.equal(r.code, 1, 'dynamic key write point above the 0 baseline must red\n' + r.out)
  assert.match(r.out, /动态键写点/, 'must attribute the red to the dynamic-key ratchet')
})

test('[dualwrite-ratchet] all-static registered write points stay GREEN at baseline 0', () => {
  const t = mkTree('dualwrite-static-green')
  t.write('renderer/js/store.js', "localStorage.setItem('static:key', 'v')\n")
  t.write('tests/dualwrite-ledger.json', JSON.stringify({
    'renderer/js/store.js::static:key': { authority: 'local-only', note: 'runtime cache, no sync obligation' }
  }))
  const r = runGate('check-dualwrite.cjs', t.root)
  assert.equal(r.code, 0, 'registered static write point must pass\n' + r.out)
})

test('[dualwrite-ratchet] --update-baseline accepts down-tightening and the lowered count passes', () => {
  const t = mkTree('dualwrite-dyn-update')
  t.write('renderer/js/store.js', DYN_RENDERER)
  const baseline = path.join(t.root, 'baseline.json')
  const env = { GATE_DUALWRITE_BASELINE: baseline }
  // Raising 0 -> 1 via the flag is refused (mirrors file-size: raising must be a hand-edited,
  // explicitly committed JSON diff) — covered by the refusal test below. Lowering from a
  // hand-raised baseline IS accepted:
  fs.writeFileSync(baseline, JSON.stringify({ dynamicCount: 3 }))
  let r = runGate('check-dualwrite.cjs', t.root, ['--update-baseline'], env)
  assert.equal(r.code, 0, 'down-tightening 3 -> 1 must succeed\n' + r.out)
  assert.equal(JSON.parse(fs.readFileSync(baseline, 'utf8')).dynamicCount, 1)
  // gate with the lowered baseline 1: green now
  r = runGate('check-dualwrite.cjs', t.root, [], env)
  assert.equal(r.code, 0, 'dynamicCount == baseline must pass\n' + r.out)
})

test('[dualwrite-ratchet] --update-baseline refuses to RAISE the baseline', () => {
  const t = mkTree('dualwrite-dyn-refuse')
  t.write('renderer/js/store.js', DYN_RENDERER + DYN_RENDERER.replace('store.js', '')) // 2 dynamic hits
  const baseline = path.join(t.root, 'baseline.json')
  fs.writeFileSync(baseline, JSON.stringify({ dynamicCount: 0 }))
  const r = runGate('check-dualwrite.cjs', t.root, ['--update-baseline'], { GATE_DUALWRITE_BASELINE: baseline })
  assert.equal(r.code, 1, 'raising 0 -> 2 must be refused\n' + r.out)
  assert.equal(JSON.parse(fs.readFileSync(baseline, 'utf8')).dynamicCount, 0, 'baseline file must stay untouched')
})

// ---- 3. check-boot-order.cjs --staged: fake-green breaker for toplevel-relative src/main paths ----

test('[boot-order-staged] a staged top-level src/main js invisible after prefix strip must trip the breaker (was fake green)', () => {
  const t = mkTree('bootorder-breaker')
  // Repo-top layout: the gate runs with GATE_ROOT = <top>/pickdone (nested), a staged file
  // lives under a TOP-LEVEL src/main (outside the pickdone/ prefix) — prefix stripping yields
  // null, the scan list is empty, and the breaker must fire instead of fake-greening.
  const pkg = path.join(t.root, 'pickdone')
  fs.mkdirSync(pkg, { recursive: true })
  gitInitStage(t.root, { 'src/main/boot.js': 'console.log(1)\n' })
  const env = { ...GIT_SAFE_ENV, GATE_ROOT: pkg }
  const r = spawnSync(process.execPath, [path.join(CLI, 'check-boot-order.cjs'), '--staged'], { timeout: 120000, env, encoding: 'utf8' })
  const out = (r.stdout || '') + (r.stderr || '')
  assert.equal(r.status, 1, 'breaker must red the gate (old regex was a dead wire here)\n' + out)
  assert.match(out, /拒绝假绿/, 'must report the scan-surface collapse')
})

// ---- 4. check-i18n.js: unbalanced EOF bracket must fail with a verdict, not a TypeError crash ----

test('[i18n-eof] an unbalanced bracket on the last line fails with the CN violation, not a crash', () => {
  const t = mkTree('i18n-eof-unbalanced')
  // `alert(` opens a block that never closes — old code grew the window past lines.length and
  // threw bracketDelta(undefined) TypeError. shared/ must exist: --all walks it unconditionally.
  t.write('shared/s.js', 'export const x = 1\n')
  t.write('renderer/js/widget.js', "function f () {\n  alert('打开确认'\n")
  const r = runGate('check-i18n.js', t.root, ['--all'])
  assert.equal(r.code, 1, 'unbalanced EOF with hardcoded CN must red\n' + r.out)
  assert.doesNotMatch(r.out, /TypeError/, 'must not crash with a bare TypeError')
  assert.match(r.out, /打开/, 'must report the hardcoded CN line')
})

test('[i18n-eof] balanced ASCII file still passes --all', () => {
  const t = mkTree('i18n-eof-clean')
  t.write('shared/s.js', 'export const x = 1\n')
  t.write('renderer/js/widget.js', "function f () {\n  alert('confirm')\n}\n")
  const r = runGate('check-i18n.js', t.root, ['--all'])
  assert.equal(r.code, 0, 'clean fixture must green-exit\n' + r.out)
})

// ---- 5. check-tokens.js R3: alpha-hex grays caught, non-gray colors stay clean ----

function tokensFixture (write, baseCss) {
  write('assets/css/base.css', baseCss)
  write('assets/css/theme-dark.css', '/* empty */\n')
}

test('[tokens-r3] 8-digit alpha gray #33333388 reds the gate', () => {
  const t = mkTree('tokens-r3-alpha8')
  tokensFixture(t.write, 'a { color: #33333388; }\n')
  const r = runGate('check-tokens.js', t.root)
  assert.equal(r.code, 1, 'alpha gray must be caught\n' + r.out)
  assert.match(r.out, /R3/)
})

test('[tokens-r3] 4-digit alpha gray #3338 reds the gate', () => {
  const t = mkTree('tokens-r3-alpha4')
  tokensFixture(t.write, 'a { color: #3338; }\n')
  const r = runGate('check-tokens.js', t.root)
  assert.equal(r.code, 1, '4-digit alpha gray must be caught\n' + r.out)
})

test('[tokens-r3] non-gray 6-digit color #000088 is NOT flagged (no false red)', () => {
  const t = mkTree('tokens-r3-nongray')
  tokensFixture(t.write, 'a { color: #000088; }\n')
  const r = runGate('check-tokens.js', t.root)
  assert.equal(r.code, 0, 'non-gray hex must stay clean\n' + r.out)
})

// ---- 6. check-ipc-op-coverage.cjs: quoted-op-slot widening ----

const require_ = createRequire(import.meta.url)
const { PATTERNS } = require_('../../../cli/check-ipc-op-coverage.cjs')
const extract = (src, re) => [...src.matchAll(re)].map(m => m[1])

test('[ipc-op-slot] double-quoted dbCall op is captured (used to escape the scan)', () => {
  assert.deepEqual(extract(`window.todoAPI.dbCall("getAll", {})`, PATTERNS.call), ['getAll'])
})

test('[ipc-op-slot] backtick and single-quote op slots still captured (no regression)', () => {
  assert.deepEqual(extract('dbCall(`filterList`, f)', PATTERNS.call), ['filterList'])
  assert.deepEqual(extract(`dbCall('upsert', x); ledgerWrite('tomatoAdd', t)`, PATTERNS.call), ['upsert', 'tomatoAdd'])
})

test('[ipc-op-slot] non-op first args are not captured', () => {
  assert.deepEqual(extract('dbCall(entry.op, payload)', PATTERNS.call), [])
})
