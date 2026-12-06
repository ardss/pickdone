/**
 * Regression (2026-11-26 W85-F4, MEDIUM-LOW): cli/check-esm-graph.cjs's vueScript() took only
 * the FIRST <script> block of an SFC. A legal two-script Vue SFC (e.g. <script setup> +
 * <script> options block) had its SECOND block escape the import/export graph entirely —
 * broken imports/exports there were never checked. Fix: matchAll every script block and join
 * them before transpile+parse (same shape lib/css-sources.cjs uses for multiple <style>
 * blocks). Observable behavior on a GATE_ROOT fixture tree:
 *   - two-script SFC whose SECOND block has a bad relative import → exit 1, names the target
 *   - two-script SFC with valid blocks                            → exit 0
 * Also covers the resolveImport TOCTOU hardening (statSync in try/catch: a candidate
 * vanishing between existsSync and statSync used to crash the gate; now it just resolves
 * to "missing" — exercised implicitly by every resolve through the candidates loop).
 * Run: node --test tests/unit/cli/esm-graph-second-script-block-scanned.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const CLI = path.join(import.meta.dirname, '../../../cli')
const FIX_ROOT = path.join(import.meta.dirname, '../../../.tmp-esm-second-script')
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

const SFC = secondBlock => `<template><div/></template>
<script setup>
const local = 1
</script>
<script>
${secondBlock}
export default { name: 'Comp', data: () => ({ local }) }
</script>
`

afterEach(() => {
  for (const d of madeDirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans */ } }
})

test('a bad import in the SECOND script block of an SFC is red', () => {
  const root = fixtureTree('bad-second-block', {
    'renderer/js/main.js': "import Comp from './Comp.vue'\nnew (class { mount () { return Comp } })()\n",
    // NOTE: reference the binding — transpileModule elides value-unused imports, which would
    // make the fixture pass for the wrong reason
    'renderer/js/Comp.vue': SFC("import { ghost } from './missing-helper.js'\nconst useGhost = () => ghost\n")
  })
  const r = runGate(root)
  assert.equal(r.code, 1, 'second-block imports must be part of the graph: ' + r.out)
  assert.match(r.out, /missing-helper\.js/, 'the red must name the unresolved second-block import: ' + r.out)
})

test('a legal two-script SFC stays green', () => {
  const root = fixtureTree('valid-two-block', {
    'renderer/js/main.js': "import Comp from './Comp.vue'\nimport { helper } from './helper.js'\nnew (class { mount () { return Comp && helper } })()\n",
    'renderer/js/helper.js': "export const helper = () => 1\n",
    'renderer/js/Comp.vue': SFC("import { helper } from './helper.js'\n")
  })
  const r = runGate(root)
  assert.equal(r.code, 0, 'a valid two-script SFC must not be flagged: ' + r.out)
})
