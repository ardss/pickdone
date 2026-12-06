/**
 * [W87 F1] DayRail openCreateAt: the future-clamp (clicked minute pulled back to now-30min)
 * must fire only when the rail is viewing TODAY. On a past day a 22:00 click is already
 * history — clamping it against the current wall clock relocated the entry into the past-day
 * equivalent of "now-30min" (observed: yesterday's 22:00 became 08:44).
 *
 * Behavior asserted through the component method with injected deps (loadSFC harness family).
 * Run: node --test tests/unit/renderer/dayrail-opencreate-clamp-today-only.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => readFileSync(path.join(ROOT, p), 'utf8')

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
globalThis.window = { location: { hash: '' } }

const dayjs = (await import('dayjs')).default

function loadSFC (rel, inject = {}) {
  const src = read(rel)
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(m, rel + ': <script> block not found')
  const code = m[1]
    .replace(/^\s*import\s+.*$\n?/gm, '')
    .replace(/export\s+default\s*\{/, 'return {')
  const names = Object.keys(inject)
  return new Function(...names, code)(...names.map(k => inject[k]))
}

const DAY = 86400000
const today0 = () => +dayjs().startOf('day')

const inject = {
  FMT: { date: 'YYYY-MM-DD' },
  dayjs,
  dayStart: ts => +dayjs(ts).startOf('day'),
  FOCUS_INPUT_MAX_MINUTES: 600,
  localDayKey: ts => ts,
  toggleCompleteWithUndo: () => {},
  removeWithUndo: () => {},
  taskContextMenu: () => [],
  overlapsTaskDayRecord: () => false,
  dayPlans: {},
  dayPlannedLoad: () => 0,
  loadLevel: () => ({}),
  getEstimate: () => 1,
  mmToHHmm: m => `${Math.floor(m / 60)}:${m % 60}`,
  today0,
  dayShift: (ts, d) => ts + d * DAY,
  crossDayMovePatch: (t, d) => ({ dayStart: d, todoTime: d }),
  roleButtonActivate: () => () => {},
  broadcastHoverTask: () => {},
  migratePlansShape: m => m,
  collectUsedPlanIds: () => new Set(),
  bucketPlansByHour: () => ({}),
  applyDropToPlans: () => [],
  collectPruneKeepKeys: () => new Set(),
  prunePlansInPlace: () => {},
  V1_CSS: '',
  minToDate: m => '',
  dateToMin: () => 0,
  hhmmToMin: () => 0,
  railMinuteFromRect: (y, r) => Math.round(((y - r.top) / r.height) * 1440),
  entryCardTimestamps: () => ({ startTs: 0, endTs: 0 }),
  buildEditDraft: () => null,
  // capture the startMin the real draft builder receives
  buildCreateDraft: (dayTs, startMin) => ({ create: true, dayTs, startMin }),
  buildCreatedRecord: () => ({}),
  entryCandidates: () => [],
  buildRailSegs: () => [],
  watchRailWidth: () => () => {}
}

const comp = loadSFC('renderer/js/components/DayRail.vue', inject)
const methods = comp.methods
assert.equal(typeof methods.openCreateAt, 'function', 'openCreateAt method present')

function runOpenCreate (selTs, clickedMin) {
  const captured = { draft: null, warned: false }
  const ctx = {
    selTs,
    isViewingToday: comp.computed.isViewingToday.call({ selTs, today0 }),
    entryDraft: null,
    $el: { querySelector: () => null },
    railMinuteFromEvent: () => clickedMin,
    nowMinutes: () => 9 * 60 + 14, // 09:14 wall clock
    $store: { state: { tomato: {} } },
    $message: { warning: () => { captured.warned = true }, error: () => { captured.warned = true } },
    $t: k => k,
    focusCard: () => {}
  }
  methods.openCreateAt.call(ctx, { stopPropagation: () => {} })
  captured.draft = ctx.entryDraft
  return captured
}

test('[W87 F1] past-day 22:00 click keeps the clicked minute (no now-30min relocation)', () => {
  const yesterday = today0() - DAY
  const cap = runOpenCreate(yesterday, 22 * 60)
  assert.ok(cap.draft, 'create card opens on a past day')
  assert.equal(cap.draft.startMin, 22 * 60, 'clicked 22:00 survives unclamped')
  assert.ok(!cap.warned, 'no refusal toast')
})

test('[W87 F1] today click beyond now still clamps to now-30min', () => {
  const cap = runOpenCreate(today0(), 22 * 60) // 22:00 is in the future at 09:14
  assert.ok(cap.draft, 'create card opens on today')
  assert.equal(cap.draft.startMin, 9 * 60 + 14 - 30, 'future click pulled back to now-30min')
})

test('[W87 F1] future day is refused up front (pre-existing W76 F7 behavior intact)', () => {
  const cap = runOpenCreate(today0() + DAY, 10 * 60)
  assert.equal(cap.draft, null, 'no card on a future day')
  assert.ok(cap.warned, 'refusal toast shown')
})
