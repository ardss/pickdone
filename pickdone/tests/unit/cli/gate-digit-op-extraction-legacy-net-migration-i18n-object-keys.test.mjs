/* Gate fixes (2026-11-25) — behavior pins for four verified gate defects, each proven on temp
 * fixtures via GATE_ROOT or on exported gate behavior (no source-regex assertions; every test
 * exercises the gate process or an exported extractor and asserts observable verdicts):
 *   1. check-command-bus.cjs: the four op-key extraction regexes were digit-blind
 *      ([A-Za-z_]+ / [A-Za-z]+), so db.js op `projectV2Keys` was truncated to `projectV` —
 *      a digit-bearing write op escaped the mutator⊆WRITE_OPS cross-check (fake green) while
 *      the truncated entry faked red as a dead entry. All four now share the digit-aware
 *      OP_ID caliber (same as check-ipc-op-coverage.cjs); the exported extractors must keep
 *      digit/underscore ops WHOLE on fixture input.
 *   2. check-file-size.cjs: legacy baseline entries carry net:null (old flat schema — the
 *      structure-baseline.json cli/lib.js entry is a real instance). Header promise: old
 *      entries do LINE-COUNT judgment only. Pinned: a legacy net:null entry + a genuine code
 *      reduction near the cap stays GREEN, while the same line drop achieved by deleting only
 *      blank lines (rhetorical shave, net unchanged) still REDS — the rhetoric check remains
 *      on duty for entries that do carry net.
 *   3. check-file-size.cjs --update-baseline: a legacy net:null entry under a file that has
 *      GROWN used to be written back verbatim (minefield unremovable by operations). Pinned:
 *      after --update-baseline the entry gains a numeric net while its lines ratchet value
 *      does NOT rise.
 *   4. check-i18n.js: the element-plus options-object form `ElNotification({ title: '中文',
 *      message: … })` carries copy in `title:` / `message:` (colon, not `=`) and never
 *      matched VISIBLE_RE — hardcoded CN notifications passed green forever. Pinned: the
 *      object-key form with CN copy REDS; the same shape with English copy stays GREEN.
 * Run: node --test tests/unit/cli/gate-digit-op-extraction-legacy-net-migration-i18n-object-keys.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { createRequire } from 'module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire(import.meta.url)
const CLI = path.join(import.meta.dirname, '../../../cli')
// Fixture anchor inside the checkout (NOT os.tmpdir) — .tmp-* is gitignored, same convention
// as gate-must-fail-golden / precommit-gate-hardening-fixes.
const FIX_ROOT = path.join(import.meta.dirname, '../../../.tmp-gate-w84-fixes')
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

/** git init + commit files inside a fixture dir (the gates need a HEAD to diff against). */
function gitInitCommit (root, files) {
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
  git(['commit', '-q', '-m', 'fixture'])
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans via .tmp-* */ }
  }
})

// ---- 1. check-command-bus.cjs: digit-bearing ops extracted WHOLE ----

test('[command-bus] db.js OPS-key extraction keeps digit ops whole (projectV2Keys, not projectV)', () => {
  const { extractOpsKeys } = require(path.join(CLI, 'check-command-bus.cjs'))
  const fixture = [
    'const OPS = {',
    '  getAll: () => rows,',
    '  projectV2Keys: () => db.prepare("...").all(),',
    '  sync_pull_v2: () => 1,',
    '}'
  ].join('\n')
  const ops = extractOpsKeys(fixture)
  assert.ok(ops.has('projectV2Keys'), 'digit op must be captured whole; got: ' + [...ops].join(','))
  assert.ok(ops.has('sync_pull_v2'), 'underscore+digit op must be captured whole')
  assert.ok(ops.has('getAll'), 'plain ops still captured')
  assert.ok(!ops.has('projectV'), 'pre-fix truncation product must not appear')
})

test('[command-bus] sync dispatcher case labels and quoted Set members keep digit ops whole', () => {
  const { extractCaseOps, extractQuotedOps } = require(path.join(CLI, 'check-command-bus.cjs'))
  const cases = extractCaseOps("switch (op) {\n  case 'getAll':\n  case 'projectV2Keys':\n    break\n}")
  assert.ok(cases.has('projectV2Keys'), 'digit case label must be whole; got: ' + [...cases].join(','))
  assert.ok(!cases.has('projectV'), 'truncated case label must not appear')
  const quoted = extractQuotedOps("new Set(['getAll', 'projectV2Keys', 'applyBatch2'])")
  for (const op of ['getAll', 'projectV2Keys', 'applyBatch2']) {
    assert.ok(quoted.includes(op), 'quoted op "' + op + '" must be whole; got: ' + quoted.join(','))
  }
  assert.ok(!quoted.includes('projectV') && !quoted.includes('applyBatch'), 'truncations must not appear')
})

// ---- 2. check-file-size.cjs: legacy net:null baseline does line-count judgment only ----

/** A deterministic 520-line module: 510 code lines + 10 interleaved blank lines. */
function bigModule ({ blanks }) {
  const lines = []
  for (let i = 0; i < 510; i++) {
    lines.push(`export function fn${i} (a, b) { return a + b + ${i} } // pad line ${i}`)
    if (blanks && i % 51 === 0) lines.push('')
  }
  return lines.join('\n') + '\n'
}

test('[file-size] legacy net:null baseline entry + genuine code reduction near the cap stays green', () => {
  const t = mkTree('file-size-netnull-green')
  const old = bigModule({ blanks: false }) // 510 real code lines
  const dropped = old.split('\n').filter((l, i) => i < 10 ? false : true).join('\n') // delete 10 real code lines → 500 lines
  gitInitCommit(t.root, { 'shared/limiter.js': old })
  fs.writeFileSync(path.join(t.root, 'shared/limiter.js'), dropped) // dirty worktree: lines drop near cap
  const baselinePath = path.join(t.root, 'baseline.json')
  // LEGACY shape: {lines, net:null} — the cli/lib.js baseline instance. Line-count judgment only.
  fs.writeFileSync(baselinePath, JSON.stringify({ files: { 'shared/limiter.js': { lines: 520, net: null } }, commitments: {} }))
  const r = runGate('check-file-size.cjs', t.root, [], { GATE_BASELINE: baselinePath })
  assert.equal(r.code, 0, 'genuine reduction near cap with a net:null legacy entry must pass\n' + r.out)
})

test('[file-size] the same line drop done by deleting only blank lines still reds (rhetoric on duty)', () => {
  const t = mkTree('file-size-netnull-rhetoric-red')
  const old = bigModule({ blanks: true }) // 520 lines incl. 10 blanks
  const shaved = old.split('\n').filter(l => l.trim() !== '').join('\n') // drop 10 lines, net unchanged
  gitInitCommit(t.root, { 'shared/limiter.js': old })
  fs.writeFileSync(path.join(t.root, 'shared/limiter.js'), shaved)
  const baselinePath = path.join(t.root, 'baseline.json')
  fs.writeFileSync(baselinePath, JSON.stringify({ files: { 'shared/limiter.js': { lines: 520, net: null } }, commitments: {} }))
  const r = runGate('check-file-size.cjs', t.root, [], { GATE_BASELINE: baselinePath })
  assert.equal(r.code, 1, 'blank-line-only shave near the cap must red\n' + r.out)
  assert.match(r.out, /修辞合规/, 'red must name the rhetoric violation')
})

// ---- 3. check-file-size.cjs --update-baseline migrates legacy net:null entries ----

test('[file-size] --update-baseline gives a legacy net:null entry a numeric net without raising lines', () => {
  const t = mkTree('file-size-netnull-migrate')
  // 610-line file (over the shared/ 500 error tier) that has GROWN past its 600-line ratchet:
  // the old code wrote the legacy entry back verbatim, so net:null survived forever.
  const grown = Array.from({ length: 610 }, (_, i) => `export function g${i} (a, b) { return a + b + ${i} }`).join('\n') + '\n'
  t.write('shared/legacy.js', grown)
  const baselinePath = t.write('baseline.json', JSON.stringify({ files: { 'shared/legacy.js': { lines: 600, net: null } }, commitments: {} }))
  const r = runGate('check-file-size.cjs', t.root, ['--update-baseline'], { GATE_BASELINE: baselinePath })
  assert.equal(r.code, 0, '--update-baseline must succeed\n' + r.out)
  const entry = JSON.parse(fs.readFileSync(baselinePath, 'utf8')).files['shared/legacy.js']
  assert.equal(entry.lines, 600, 'ratchet lines value must NOT rise to the current 610')
  assert.equal(typeof entry.net, 'number', 'legacy entry must gain a measured numeric net; got: ' + JSON.stringify(entry))
})

// ---- 4. check-i18n.js: element-plus options-object keys are user-visible surface ----

test('[i18n] ElNotification options-object CN title/message copy reds the gate', () => {
  const t = mkTree('i18n-object-key-red')
  // CN spelled via escapes so this spec itself never trips the incremental i18n scan.
  const CN_TITLE = '\u4e2d\u6587\u63d0\u793a' // 中文提示
  const CN_MSG = '\u4fdd\u5b58\u5931\u8d25' // 保存失败
  gitInitCommit(t.root, { 'renderer/js/notify.js': 'export const notifyOk = () => 0\n' })
  fs.writeFileSync(path.join(t.root, 'renderer/js/notify.js'),
    `ElNotification({ title: '${CN_TITLE}', message: '${CN_MSG}', type: 'error' })\n`)
  const r = runGate('check-i18n.js', t.root)
  assert.equal(r.code, 1, 'hardcoded CN in ElNotification object keys must red\n' + r.out)
  assert.match(r.out, /硬编码中文文案/, 'red must name the hardcoded-copy violation')
})

test('[i18n] the same ElNotification object-key shape with English copy stays green', () => {
  const t = mkTree('i18n-object-key-green')
  gitInitCommit(t.root, { 'renderer/js/notify.js': 'export const notifyOk = () => 0\n' })
  fs.writeFileSync(path.join(t.root, 'renderer/js/notify.js'),
    "ElNotification({ title: 'Saved', message: 'All changes stored', type: 'success' })\n")
  const r = runGate('check-i18n.js', t.root)
  assert.equal(r.code, 0, 'English object-key copy must not red\n' + r.out)
})
