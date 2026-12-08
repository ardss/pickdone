/**
 * SFC + Vite engineering gates for the renderer:
 * 1. Every .vue carries a <template> and a <script lang="ts"> (TS logic layer).
 * 2. Renderer .js files contain no template: string components (the SFC is the only template carrier).
 * 3. CSP stays free of unsafe-eval and the vendored Vue build is runtime-only and version-locked
 *    (SFC compilation happens at build time).
 * 4. The index.html module entry is the Vite output form (/js/main.js source entry -> hashed
 *    asset injected from dist).
 * Directory walkers fail closed: a missing or empty scan dir turns the guard red instead of
 * asserting over zero files.
 * Run: node --test tests/unit/components/sfc-vite-render-gates.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

// Fail-closed (W79-F3, same doctrine as cli/check-source-contracts.cjs): a missing or empty
// scan dir means the guard would assert over zero files — vacuous green. Explode instead.
function walk (dir, acc = []) {
  const abs = path.join(ROOT, dir)
  if (!fs.existsSync(abs)) throw new Error(`walk: scan dir missing — ${dir} (vacuous guard, fail closed)`)
  if (!acc.length && !fs.readdirSync(abs).length) throw new Error(`walk: scan dir empty — ${dir} (vacuous guard, fail closed)`)
  for (const f of fs.readdirSync(abs)) {
    const p = path.join(dir, f)
    if (fs.statSync(path.join(ROOT, p)).isDirectory()) walk(p, acc)
    else if (f.endsWith('.vue') || f.endsWith('.js')) acc.push(p)
  }
  return acc
}

test('sfc-gate: every .vue carries <template> and <script lang="ts">', () => {
  const broken = []
  for (const f of walk('renderer/js')) {
    if (!f.endsWith('.vue')) continue
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
    if (!/<template>\r?\n[\s\S]*?\r?\n<\/template>/.test(src)) broken.push(`${f}: missing <template>`)
    if (!/<script lang="ts">/.test(src)) broken.push(`${f}: script is not lang="ts"`)
  }
  assert.deepEqual(broken, [], broken.join('\n'))
})

test('sfc-gate: no template: string components remain in renderer js (SFC is the only template carrier)', () => {
  const offenders = []
  for (const f of walk('renderer/js')) {
    if (!f.endsWith('.js') || f.endsWith('.render.js') || f.endsWith('router.js')) continue
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
    if (/\btemplate:\s*[`']/.test(src)) offenders.push(f)
  }
  assert.deepEqual(offenders, [], 'runtime template strings must not return; offenders: ' + offenders.join(', '))
})

test('sfc-gate: CSP stays free of unsafe-eval and vendor Vue stays runtime-only', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8')
  assert.ok(!html.includes('unsafe-eval'), 'CSP must not re-introduce unsafe-eval (SFC templates are compiled at build time)')
  const vendor = fs.readFileSync(path.join(ROOT, 'assets/vendor-lib/vue3.global.prod.js'), 'utf8')
  const runtimeDist = fs.readFileSync(path.join(ROOT, 'node_modules/vue/dist/vue.runtime.global.prod.js'), 'utf8')
  assert.equal(vendor, runtimeDist, 'vendor vue3.global.prod.js must be the runtime-only build in lockstep with @vue/compiler-dom')
})

test('sfc-gate: renderer entry is the Vite module source form', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8')
  assert.ok(html.includes('<script type="module" src="/js/main.js">'), 'entry must be the Vite-processed module source (/js/main.js)')
})

test('sfc-gate: walker fails closed on a missing scan dir (a vanished renderer/js must turn the guard red, not green)', () => {
  assert.throws(() => walk('renderer/js/does-not-exist-w79'), /vacuous guard, fail closed/)
})
