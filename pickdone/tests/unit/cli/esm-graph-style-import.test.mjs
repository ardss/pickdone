/**
 * Regression (2026-12-04): cli/check-esm-graph.cjs treated a side-effect stylesheet import
 * (`import './ui-system.css'`) as a JS module edge — collectExports() handed the CSS text to
 * acorn and the gate crashed with an uncaught SyntaxError instead of reporting. A stylesheet
 * has no export surface: the edge must end after the existence check. Observable behavior on a
 * GATE_ROOT fixture tree:
 *   - entry imports an existing stylesheet                 → exit 0
 *   - entry imports a stylesheet that does not exist       → exit 1, names the target
 *   - a JS import of a missing module next to it stays red (the skip is extension-scoped)
 * Run: node --test tests/unit/cli/esm-graph-style-import.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const CLI = path.join(import.meta.dirname, '../../../cli')
const FIX_ROOT = path.join(import.meta.dirname, '../../../.tmp-esm-style-import')
const madeDirs = []
const GATE = path.join(CLI, 'check-esm-graph.cjs')

function fixtureTree (name, files) {
  const root = fs.mkdtempSync(FIX_ROOT + '-' + name + '-')
  madeDirs.push(root)
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, content)
  }
  return root
}

const runGate = root => {
  const r = spawnSync(process.execPath, [GATE], { cwd: root, env: { ...process.env, GATE_ROOT: root }, encoding: 'utf8' })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans */ } }
})

test('a side-effect stylesheet import is not walked as a module', () => {
  const root = fixtureTree('style-ok', {
    'renderer/js/main.js': "import './ui-system.css'\nimport { helper } from './helper.js'\nnew (class { mount () { return helper } })()\n",
    'renderer/js/helper.js': 'export const helper = () => 1\n',
    'renderer/js/ui-system.css': ':root { --radius-ctl: 6px; }\n.page__header { box-shadow: none; }\n'
  })
  const r = runGate(root)
  assert.equal(r.code, 0, 'a stylesheet import must not be parsed as JS: ' + r.out)
})

test('a missing stylesheet target is still red', () => {
  const root = fixtureTree('style-missing', {
    'renderer/js/main.js': "import './ui-system.css'\nimport { helper } from './helper.js'\nnew (class { mount () { return helper } })()\n",
    'renderer/js/helper.js': 'export const helper = () => 1\n'
  })
  const r = runGate(root)
  assert.equal(r.code, 1, 'a missing stylesheet must fail the gate')
  assert.match(r.out, /ui-system\.css/, 'the red must name the missing stylesheet: ' + r.out)
})

test('the skip is extension-scoped: a missing JS import stays red', () => {
  const root = fixtureTree('js-missing', {
    'renderer/js/main.js': "import './ui-system.css'\nimport { ghost } from './missing.js'\nnew (class { mount () { return ghost } })()\n",
    'renderer/js/ui-system.css': ':root { --radius-ctl: 6px; }\n'
  })
  const r = runGate(root)
  assert.equal(r.code, 1)
  assert.match(r.out, /missing\.js/)
})
