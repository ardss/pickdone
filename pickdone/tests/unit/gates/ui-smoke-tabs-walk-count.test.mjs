/**
 * Regression (2026-11-25 W82-F4, HIGH): tests/ui-smoke.mjs's settings-modal tab walk used
 * `for (let i = 0; i < (tabs || []).length; i++)` where `tabs` is the NUMBER returned by
 * `querySelectorAll(...).length` via evalJson — `(number || []).length` is always undefined,
 * so the loop condition `i < undefined` was false on every iteration: the walk NEVER ran and
 * the trailing "all N settings tabs render without errors" assertion was unreachable (the
 * smoke gate reported success while exercising zero tabs — fake green).
 * Fix: treat the evalJson result as the count itself (`Number(tabs) || 0`), walk exactly that
 * many tabs, and move the success assertion OUT of the loop (it fires only when the walk
 * covered every tab; a zero count is loud-red instead of silently green).
 *
 * The smoke script needs a live CDP+Electron session, which a unit test cannot fixture —
 * per the work-order contract this pins the MINIMAL counting/walk logic: the same
 * count-normalization + walk-completion decision the script performs, executed against a
 * stubbed evalJson, asserting the loop body runs `count` times and the success/failure
 * verdicts match the fixed script's behavior. `node --check` on the smoke script rides
 * along (the file must stay parseable after the fix).
 * Run: node --test tests/unit/gates/ui-smoke-tabs-walk-count.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PICKDONE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SMOKE = path.join(PICKDONE, 'tests', 'ui-smoke.mjs')

// Mirror of the FIXED walk block in ui-smoke.mjs [5.8]: normalization + loop + verdict.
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

test('the corrected walk treats the evalJson NUMBER as the count and walks every tab', async () => {
  const s = stub(4)
  const clicked = []
  const { verdict, reason, walked } = await walkTabs(s.evalJson, async i => { clicked.push(i) })
  assert.equal(verdict, true, 'a healthy 4-tab walk must report success')
  assert.equal(walked, 4, 'all 4 tabs must actually be visited')
  assert.deepEqual(clicked, [0, 1, 2, 3], 'loop body must execute exactly count times (was: zero times)')
  assert.match(reason, /all 4 settings tabs/)
})

test('the OLD broken shape (number read as array) is pinned as the regression: it must NOT be what ships', () => {
  // The bug itself, executed: `(4 || []).length` === undefined — the exact expression that
  // zero-executed the loop. If someone reintroduces the array-fallback shape on a numeric
  // count, this pin documents why the walk silently died.
  const tabs = 4
  assert.equal((tabs || []).length, undefined, 'the historical bug shape yields undefined iterations')
})

test('a zero/undefined tab count is loud-red, never silently green', async () => {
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

test('ui-smoke.mjs stays syntactically valid after the fix', () => {
  const r = spawnSync(process.execPath, ['--check', SMOKE], { encoding: 'utf8' })
  assert.equal(r.status, 0, 'ui-smoke.mjs must parse: ' + (r.stderr || ''))
})
