/**
 * cli/check-tokens.js rule R1 flags every all-white literal family used for dark-mode panel
 * backgrounds, not only hex: the keyword `white`, rgb(255,255,255) and hsl(..,..,100%) are red;
 * whitesmoke / #eee / low-alpha rgba white stay green; the gate's own --selftest passes on the
 * real tree. The gate is GATE_ROOT-parameterized, so fixtures point the scan at a temp tree.
 * Run: node --test tests/live/cli/token-gate-blocks-white-literal-forms.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const APP_ROOT = path.join(import.meta.dirname, '../../..')
const GATE = path.join(APP_ROOT, 'cli', 'check-tokens.js')
const madeDirs = []

const fixture = cssBody => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'token-gate-white-literal-'))
  madeDirs.push(root)
  fs.mkdirSync(path.join(root, 'assets', 'css'), { recursive: true })
  fs.writeFileSync(path.join(root, 'assets', 'css', 'base.css'), cssBody)
  fs.writeFileSync(path.join(root, 'assets', 'css', 'theme-dark.css'), '')
  return root
}

const runGate = root => {
  const r = spawnSync(process.execPath, [GATE], {
    cwd: APP_ROOT,
    env: { ...process.env, GATE_ROOT: root },
    encoding: 'utf8',
  })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans */ } }
})

test('keyword white / rgb(255,255,255) / hsl 100%-lightness panel backgrounds are red', () => {
  const root = fixture([
    '.a { background: white; }',
    '.b { background-color: white; }',
    '.c { background: rgb(255,255,255); }',
    '.d { background: rgb(255, 255, 255); }',
    '.e { background: hsl(0,0%,100%); }',
    '.f { background: hsl(0, 0%, 100%); }',
    '.g { background: hsl(120 50% 100%); }',
  ].join('\n') + '\n')
  const r = runGate(root)
  assert.equal(r.code, 1, 'all-white literal panel backgrounds must be red: ' + r.out)
  const r1Hits = (r.out.match(/R1 /g) || []).length
  assert.ok(r1Hits >= 7, 'every injected all-white line must hit R1, got ' + r1Hits + ': ' + r.out)
})

test('near-miss forms that are NOT all-white literals stay green', () => {
  const root = fixture([
    '.a { background: whitesmoke; }',
    '.b { background: #eee; }',
    '.c { background: rgba(255,255,255,.3); }',
    '.d { background: hsl(0, 0%, 50%); }',
    '.e { background: var(--panel, #fff); }',
  ].join('\n') + '\n')
  const r = runGate(root)
  assert.equal(r.code, 0, 'near-miss non-white forms must not be flagged: ' + r.out)
})

test('gate --selftest (which pins the new bypass samples) passes on the real tree', () => {
  const r = spawnSync(process.execPath, [GATE, '--selftest'], { cwd: APP_ROOT, encoding: 'utf8' })
  const out = (r.stdout || '') + (r.stderr || '')
  assert.equal(r.status, 0, 'selftest must pass with the new R1 samples: ' + out)
  assert.match(out, /自检/, 'selftest banner must be present: ' + out)
})
