import { test } from 'node:test'
import assert from 'node:assert/strict'

// Regression for the 2026-09-10 nav-gate restructure, as amended by the graduations:
// - today-x previously had NO module switch of its own (developerMode was the only gate),
//   so users with developer mode left on from experiment reviews saw the Today Lab entry
//   permanently in the sidebar with no way to hide it short of dropping developer mode.
//   Today-x stays the ONE two-layer surface: the developer-mode master switch AND its own
//   module switch must both be on.
// - A same-day attempt to graduate projects onto its own switch alone was REVERTED by user
//   verdict (the module was still experimental); the pd20 cycle later hardened it and the
//   graduation re-shipped (pd20 lane B 2026-11-07): projects rides its own switch alone.
// - Habit tracking joined the graduation (settings-ux lane B 2026-12-04): cross-platform
//   habit sync is complete, so the sidebar entry rides showHabitModule alone. The default
//   stays false (opt-in Feature toggle in General → Features), so a missing/undefined
//   switch still reads as OFF and hides the entry.
import { visibleNavRoutes } from '../../../renderer/js/utils/nav-gate.js'

const ORDER = ['todo-list-today', 'todo-list-today-x', 'todo-list-habit', 'todo-list-projects', 'todo-list-stats']
const nav = (st) => visibleNavRoutes(st, ORDER)

test('developer mode off still hides today-x (the one remaining two-layer surface)', () => {
  assert.ok(!nav({ developerMode: false, showTodayXModule: true }).includes('todo-list-today-x'),
    'today-x without developerMode stays hidden even with its own switch on')
})

test('today-x requires BOTH the master gate and its own module switch (two-layer doctrine)', () => {
  assert.ok(!nav({ developerMode: true, showTodayXModule: false }).includes('todo-list-today-x'),
    'developer mode alone must NOT surface today-x anymore')
  assert.ok(!nav({ developerMode: false, showTodayXModule: true }).includes('todo-list-today-x'))
  assert.ok(nav({ developerMode: true, showTodayXModule: true }).includes('todo-list-today-x'))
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

test('missing/undefined switches read as off (defaults stay opt-in for habit, off for today-x/projects)', () => {
  assert.ok(!nav({}).includes('todo-list-today-x'))
  assert.ok(!nav({}).includes('todo-list-habit'))
  assert.ok(!nav({}).includes('todo-list-projects'))
})
