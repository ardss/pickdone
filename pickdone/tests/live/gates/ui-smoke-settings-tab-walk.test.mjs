/**
 * tests/ui-smoke.mjs walks the settings-modal tabs with a count read from the page. The count
 * is a NUMBER, so the walk must treat it as such (`Number(tabs) || 0`): reading it as an array
 * length yields undefined and the loop never runs, which would report success after exercising
 * zero tabs. The success verdict sits outside the loop and fires only when every tab was
 * visited; a zero count is red, not silently green.
 *
 * The smoke script needs a live CDP+Electron session, which a unit test cannot fixture, so this
 * pins the MINIMAL counting/walk logic: the same count-normalization + walk-completion decision
 * the script performs, executed against a stubbed evalJson, asserting the loop body runs
 * `count` times and the verdicts match the script's behaviour. `node --check` on the smoke
 * script rides along (the file must stay parseable).
 * Run: node --test tests/unit/gates/ui-smoke-settings-tab-walk.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PICKDONE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SMOKE = path.join(PICKDONE, 'tests', 'ui-smoke.mjs')

// Mirror of the walk block in ui-smoke.mjs: normalization + loop + verdict.
// Kept in lockstep intentionally — this is the minimal logic pin, not a reimplementation
// of the CDP plumbing (send/sleep are stubbed; the verdict table is what's under test).
async function walkTabs (evalJson, send) {
  const tabCount = Number(await evalJson(`document.querySelectorAll('.settings-nav__item[role="tab"]').length`)) || 0
  let tabErr = null
  for (let i = 0; i < tabCount; i++) {
    await send(i)
    const e = await evalJson(`err`)
    if (e !== null) { tabErr = e; break }
  }
  if (tabErr !== null) return { verdict: false, reason: tabErr, walked: tabCount }
  if (tabCount > 0) return { verdict: true, reason: `all ${tabCount} settings tabs render without errors`, walked: tabCount }
  return { verdict: false, reason: '0 tab items matched', walked: 0 }
}

const stub = count => ({
  evalJson: async (expr) => expr.includes('length') ? count : null, // length probe → count; err probe → null
  send: async () => {},
})

test('the walk treats the evalJson NUMBER as the count and visits every tab', async () => {
  const s = stub(4)
  const clicked = []
  const { verdict, reason, walked } = await walkTabs(s.evalJson, async i => { clicked.push(i) })
  assert.equal(verdict, true, 'a healthy 4-tab walk must report success')
  assert.equal(walked, 4, 'all 4 tabs must actually be visited')
  assert.deepEqual(clicked, [0, 1, 2, 3], 'loop body must execute exactly count times')
  assert.match(reason, /all 4 settings tabs/)
})

test('reading a numeric count as an array length yields no iterations (the shape the walk must not use)', () => {
  // `(4 || []).length` === undefined: if someone reintroduces the array-fallback shape on a
  // numeric count, the loop condition is false on every iteration.
  const tabs = 4
  assert.equal((tabs || []).length, undefined, 'the array-fallback shape yields undefined iterations')
})

test('a zero/undefined tab count is red, never silently green', async () => {
  const z = await walkTabs(stub(0).evalJson, stub(0).send)
  assert.equal(z.verdict, false, 'zero tabs must be red (selector matched nothing = walk did not run)')
  const n = await walkTabs(stub(undefined).evalJson, stub(undefined).send)
  assert.equal(n.verdict, false, 'null/undefined count must be red, not green')
  assert.equal(n.walked, 0)
})

test('a Vue error mid-walk stops the walk and reports the failure', async () => {
  let errPhase = 0
  const s = {
    evalJson: async expr => expr.includes('length') ? 3 : (errPhase >= 1 ? 'TypeError: x' : null),
    send: async () => {},
  }
  const r = await walkTabs(s.evalJson, async () => { errPhase++ })
  assert.equal(r.verdict, false, 'an error on tab 2 must fail the walk')
  assert.match(r.reason, /TypeError/)
  assert.equal(r.walked, 3, 'walked count reflects the probed tab total')
})

test('ui-smoke.mjs stays syntactically valid', () => {
  const r = spawnSync(process.execPath, ['--check', SMOKE], { encoding: 'utf8' })
  assert.equal(r.status, 0, 'ui-smoke.mjs must parse: ' + (r.stderr || ''))
})
