import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Regression for the 2026-09-10 nav-gate restructure, as amended by the graduations:
// - today-x previously had NO module switch of its own (developerMode was the only gate),
//   so users with developer mode left on from experiment reviews saw the Today Lab entry
//   permanently in the sidebar with no way to hide it short of dropping developer mode.
//   It then became the ONE two-layer surface (developer-mode master switch AND its own
//   module switch both on). 2026-12-06: the owner retired the Today (Lab) view — the gate
//   no longer special-cases it at all; an unknown route name passes through untouched and
//   developerMode alone hides nothing in the sidebar.
// - A same-day attempt to graduate projects onto its own switch alone was REVERTED by user
//   verdict (the module was still experimental); the pd20 cycle later hardened it and the
//   graduation re-shipped (pd20 lane B 2026-11-07): projects rides its own switch alone.
// - Habit tracking joined the graduation (settings-ux lane B 2026-12-04): cross-platform
//   habit sync is complete, so the sidebar entry rides showHabitModule alone. The default
//   stays false (opt-in Feature toggle in General → Features), so a missing/undefined
//   switch still reads as OFF and hides the entry.
import { visibleNavRoutes } from '../../../renderer/js/utils/nav-gate.js'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const GATE_SRC = readFileSync(ROOT + 'renderer/js/utils/nav-gate.js', 'utf8')

const ORDER = ['todo-list-today', 'todo-list-today-x', 'todo-list-habit', 'todo-list-projects', 'todo-list-stats']
const nav = (st) => visibleNavRoutes(st, ORDER)

// 2026-12-06: the Today (Lab) view was retired; the gate must neither filter nor mention it.
test('today-x is never filtered: the gate no longer special-cases the retired route', () => {
  assert.ok(!GATE_SRC.includes('today-x'), 'nav-gate.js must not mention today-x anymore')
  for (const st of [
    { developerMode: false, showTodayXModule: true },
    { developerMode: true, showTodayXModule: true },
    { developerMode: true, showTodayXModule: false },
    {}
  ]) {
    assert.ok(nav(st).includes('todo-list-today-x'),
      'a route name the gate does not manage passes through untouched: ' + JSON.stringify(st))
  }
})

// 2026-12-06: the two-layer doctrine lost its last tenant — developerMode alone must hide nothing.
test('developerMode alone hides nothing in the sidebar (two-layer doctrine retired)', () => {
  const base = ['todo-list-today', 'todo-list-today-x', 'todo-list-stats']
  assert.deepEqual(nav({ developerMode: true }), base, 'developer mode on adds no sidebar entry by itself')
  assert.deepEqual(nav({ developerMode: false }), base, 'developer mode off hides no non-module entry')
})

test('projects rides its own switch alone — graduated off the developer master gate (pd20 lane B 2026-11-07)', () => {
  assert.ok(nav({ developerMode: false, showProjectsModule: true }).includes('todo-list-projects'),
    'a non-developer with the module on must see the Project entry')
  assert.ok(nav({ developerMode: true, showProjectsModule: true }).includes('todo-list-projects'))
  assert.ok(!nav({ developerMode: true, showProjectsModule: false }).includes('todo-list-projects'),
    'an explicitly hidden module stays hidden regardless of developer mode')
})

test('habit rides its own switch alone — promoted off the developer master gate (settings-ux lane B 2026-12-04)', () => {
  assert.ok(nav({ developerMode: false, showHabitModule: true }).includes('todo-list-habit'),
    'a non-developer with the module on must see the habit entry')
  assert.ok(nav({ developerMode: true, showHabitModule: true }).includes('todo-list-habit'))
  assert.ok(!nav({ developerMode: true, showHabitModule: false }).includes('todo-list-habit'),
    'an explicitly hidden module stays hidden regardless of developer mode')
})

// 2026-12-06: retargeted — defaults stay opt-in for the module switches; today-x is pass-through.
test('missing/undefined switches read as off (defaults stay opt-in for habit/projects)', () => {
  assert.ok(!nav({}).includes('todo-list-habit'))
  assert.ok(!nav({}).includes('todo-list-projects'))
  assert.deepEqual(nav({}), ['todo-list-today', 'todo-list-today-x', 'todo-list-stats'],
    'only the module-gated entries are filtered from an undefined settings blob')
})
