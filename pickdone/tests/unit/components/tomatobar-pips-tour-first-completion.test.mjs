/**
 * Pins that the TomatoBar pips onboarding tour fires on a REAL 0 -> 1 first completion.
 * mounted() seeds _prevTodayDone with the current count, so the watcher's first real transition
 * carries prev===0 and passes the guard.
 * - A genuine 0 -> 1 jump pops the pips tour.
 * - Users starting the session with existing completions get no popup; an already-seen tour never
 *   pops again.
 * - A bulk ledger replace (recordsReplace) within 2.5s is a fill, not a completion: no tour, and
 *   prev is re-baselined.
 * Harness: TomatoBar's <script> is evaluated with the onboardingTours import swapped for an
 * injectable stub (maybePipsTour defers runTour by 800ms).
 * Run: node --test tests/unit/components/tomatobar-pips-tour-first-completion.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const src = fs.readFileSync(path.join(ROOT, 'renderer/js/components/TomatoBar.vue'), 'utf8')

// Load the component options (dynamic import of onboardingTours swapped for an injectable stub)
function loadComponent (tours) {
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, 'TomatoBar.vue: <script> block not found')
  const code = m[1]
    .replace(/^\s*import[\s\S]*?from\s+'[^']+'\s*(\/\/[^\n]*)?$/mg, '')
    .replace(/import\('\.\.\/utils\/onboardingTours\.js'\)/, 'Promise.resolve(tours)')
    .replace(/\bas\s+any\b/g, '')
    .replace(/export\s+default\s*\{/, 'return {')
  return new Function('tours', 'roleButtonActivate', code)(tours, fn => fn)
}

// The injected tours stub runs synchronously; one event-loop turn settles the dynamic-import promise.
const tick = () => new Promise(r => setImmediate(r))

function makeInstance (tours, seededDone) {
  const comp = loadComponent(tours)
  const inst = {
    todayDone: seededDone,
    _pipsTourDone: false,
    ...comp.methods
  }
  // Mirror mounted()'s seed line — the fix under test
  assert.ok(comp.mounted.toString().includes('this._prevTodayDone = this.todayDone'),
    'mounted must seed _prevTodayDone with the current count')
  inst._prevTodayDone = inst.todayDone
  return inst
}

test('a genuine 0→1 first-completion jump pops the pips tour', async () => {
  const run = []
  const tours = { tourSeenState: () => ({ pips: false }), maybeRunTour: name => run.push(name), runTour: name => run.push(name) }
  const inst = makeInstance(tours, 0)
  inst.todayDone = 1 // the watch fires on the real transition
  inst.maybePipsTour()
  await tick(); await tick(); await tick()
  assert.deepEqual(run, ['pips'], 'first-ever completion in-session must trigger the tour')
  assert.equal(inst._pipsTourDone, true)
})

test('users starting the session with existing completions get no popup (guard kept)', async () => {
  const run = []
  const tours = { tourSeenState: () => ({ pips: false }), maybeRunTour: name => run.push(name), runTour: name => run.push(name) }
  const inst = makeInstance(tours, 3)
  inst.todayDone = 4
  inst.maybePipsTour()
  await tick(); await tick(); await tick()
  assert.deepEqual(run, [], 'a 3→4 jump (no 0→1 transition) must not pop the tour')
})

test('an already-seen pips tour never pops again', async () => {
  const run = []
  const tours = { tourSeenState: () => ({ pips: true }), maybeRunTour: name => run.push(name), runTour: name => run.push(name) }
  const inst = makeInstance(tours, 0)
  inst.todayDone = 1
  inst.maybePipsTour()
  await tick(); await tick(); await tick()
  assert.deepEqual(run, [])
  assert.equal(inst._pipsTourDone, true)
})

test('triage: a bulk ledger replace (recordsReplace) within 2.5s is fill — no tour, prev re-baselined', async () => {
  const run = []
  const tours = { tourSeenState: () => ({ pips: false }), maybeRunTour: name => run.push(name), runTour: name => run.push(name) }
  const inst = makeInstance(tours, 0)
  inst.s = { lastLedgerReplaceAt: Date.now() - 100 } // a recordsReplace just landed (seeded rows echo)
  inst.todayDone = 7 // 0→7 over the bulk replace — not a teaching moment
  inst.maybePipsTour()
  await tick(); await tick(); await tick()
  assert.deepEqual(run, [], 'a bulk-fill jump right after a ledger replace must not pop the tour')
  assert.equal(inst._prevTodayDone, 7, 'prev must carry the post-fill count')
  // later, well past the 2.5s replace window: an undo→complete loop (0→1 in-session) still teaches —
  // the watcher would fire on the 0 step (prev re-captured as 0), then the 1 step teaches
  inst.s.lastLedgerReplaceAt = Date.now() - 3000
  inst.todayDone = 0
  inst.maybePipsTour() // the 0 step: maybePipsTour re-baselines prev (early return, no tour)
  inst.todayDone = 1
  inst.maybePipsTour()
  await tick()
  assert.deepEqual(run, ['pips'], 'a genuine in-session 0→1 after the fill window still teaches')
})
