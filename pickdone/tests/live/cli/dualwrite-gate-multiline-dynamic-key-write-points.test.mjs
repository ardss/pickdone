/**
 * cli/check-dualwrite.cjs detects multi-line and dynamic-key localStorage write points on a
 * GATE_ROOT fixture tree: a write point whose string-literal key sits on a continuation line is
 * red when unregistered and green when registered; a template-literal key bails out as
 * <expr:...> - red at a zero baseline, warned only when the baseline admits it; a leading
 * string-literal prefix in a concatenated arg registers by prefix; the negative self-test catches
 * an injected fake write point. GIT_* pointers are scrubbed from the fixture env.
 * Run: node --test tests/unit/cli/dualwrite-gate-multiline-dynamic-key-write-points.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const CLI = path.join(import.meta.dirname, '../../../cli')
const FIX_ROOT = path.join(import.meta.dirname, '../../../.tmp-w19-dualwrite')
const madeDirs = []

// scrub GIT_* pointers (see gate-must-fail-golden for the 2026-10-11 incident this prevents)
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

function runGate (root, extraEnv = {}) {
  const env = { ...GIT_SAFE_ENV, GATE_ROOT: root, ...extraEnv }
  const r = spawnSync(process.execPath, [path.join(CLI, 'check-dualwrite.cjs')], { timeout: 60000, env, encoding: 'utf8' })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

const LEDGER_BASE = {
  'renderer/js/ok.js::todoList': { authority: 'sqlite', note: 'LS is a cache of todos table; recalibrated on boot via loadAll()' }
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans via .tmp-* */ }
  }
})

test('a MULTI-LINE write point with a string-literal key on a continuation line is red when unregistered, green when registered', () => {
  const mk = (name, ledger) => {
    const { root, write } = mkTree(name)
    write('renderer/js/ok.js', "export function save (v) {\n  localStorage.setItem(\n    'todoList',\n    JSON.stringify(v)\n  )\n}\n")
    write('tests/dualwrite-ledger.json', JSON.stringify(ledger, null, 2))
    return root
  }
  const rb = runGate(mk('dw-ml-bad', {}))
  assert.equal(rb.code, 1, 'unregistered multi-line write point must be red: ' + rb.out)
  assert.match(rb.out, /renderer\/js\/ok\.js::todoList/, 'the multi-line write point must be named with its resolved key')

  const rg = runGate(mk('dw-ml-good', LEDGER_BASE))
  assert.equal(rg.code, 0, 'registered multi-line write point must pass: ' + rg.out)
})

test('a template-literal (statically unparseable) key bail-outs as <expr:...> — ratcheted RED at baseline, warned only when the baseline admits it', () => {
  // The hole this closes: `localStorage.setItem(`${ns}:k`, ...)` matched NOTHING before —
  // the write point left the ledger surface entirely. W19 semantics were warn-only; W83 F4
  // ratcheted the dynamic bail-out count at a zero baseline (same doctrine as file-size):
  // a NEW dynamic write point is red and must be answered (static key or a manually lowered
  // baseline); the warn-only path survives via the baseline escape hatch.
  const { root, write } = mkTree('dw-dynamic')
  write('renderer/js/dyn.js', "const ns = 'repeatRule'\nexport function put (id, v) {\n  localStorage.setItem(\n    `${ns}:${id}`,\n    v\n  )\n}\n")
  write('tests/dualwrite-ledger.json', JSON.stringify({}, null, 2))
  const r = runGate(root)
  assert.equal(r.code, 1, 'a dynamic-key write point over the zero baseline must red the gate: ' + r.out)
  assert.match(r.out, /<expr:/, 'the bail-out <expr:...> key must appear in the output')

  // baseline escape hatch (admitting 1 dynamic site): warn-only path preserved
  const baseFile = path.join(root, 'dw-dynamic-baseline.json')
  fs.writeFileSync(baseFile, JSON.stringify({ dynamicCount: 1 }, null, 2))
  const rw = runGate(root, { GATE_DUALWRITE_BASELINE: baseFile })
  assert.equal(rw.code, 0, 'a baseline-admitted dynamic write point stays warn-only: ' + rw.out)
  assert.match(rw.out, /无法静态解析/, 'the dynamic-key warning must fire')

  // and the inventory mode lists it, so the naming pass has something to work from
  const ri = runGate(root, { DUALWRITE_INVENTORY: '1', GATE_DUALWRITE_BASELINE: baseFile })
  assert.match(ri.out, /renderer\/js\/dyn\.js::<expr:/, 'inventory must carry the expr bail-out entry: ' + ri.out)
})

test('leading string-literal prefix in a concatenated arg still registers by prefix (repeatRule: shape)', () => {
  // Ledger-parity pin: the old regex registered `'repeatRule:' + id` under the literal prefix;
  // the new extractor must not regress that into an <expr> entry (or the ledger would rot).
  const { root, write } = mkTree('dw-prefix')
  write('renderer/js/pfx.js', "export function put (id, v) { localStorage.setItem('repeatRule:' + id, v) }\n")
  write('tests/dualwrite-ledger.json', JSON.stringify({
    'renderer/js/pfx.js::repeatRule:': { authority: 'local-only', note: 'runtime repeat rule cache keyed by todo id; rebuilt on open' }
  }, null, 2))
  const rg = runGate(root)
  assert.equal(rg.code, 0, 'literal-prefix concatenated key must still match its ledger entry: ' + rg.out)
})

test('negative self-test still catches an injected fake write point (detector alive)', () => {
  const { root, write } = mkTree('dw-selftest')
  write('renderer/js/ok.js', "export const noop = () => {}\n")
  write('tests/dualwrite-ledger.json', JSON.stringify(LEDGER_BASE, null, 2))
  const r = runGate(root, { DUALWRITE_SELFTEST: '1' })
  assert.equal(r.code, 0, 'SELFTEST must report the fake write point caught: ' + r.out)
  assert.match(r.out, /假写点被正确拦截/, 'negative self-test marker missing')
})
