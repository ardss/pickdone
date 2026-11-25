/**
 * W83 F2 fixes, behavior regression tests:
 *  1. shared/parse-date.mjs FULL Y-M-D milestone dates are calendar-validated (the module's
 *     "invalid returns null" contract): '2026-02-30' used to dayjs-parse into Mar 2 AND report
 *     valid; '2026-13-01' landed next-year January. Both must return null now; real dates pass.
 *  2. cli/lib-projects.cjs msMint fails CLOSED on persistent id collision (mirrors
 *     src/main/db/plans.js W40-F2): after 16 re-mints against a still-taken id it used to
 *     RETURN the taken id and the second milestone collapsed onto the first row.
 *  3. cli/lib.js importEvents counts UNDER-minimum estimates as clamped: a negative estimate
 *     was silently zeroed by clampEstimate while the report claimed an unclamped import.
 *
 * Isolated temp DB via TODO_DB_DIR (d11-cli-round-fixes pattern); the clock/random surfaces in
 * the msMint test are pinned locally and restored, so no test depends on today's real date.
 * Run: node --test tests/unit/cli/ms-mint-failclosed-negative-estimate-fulldate.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'

const require_ = createRequire(import.meta.url)
const dayjs = require_('dayjs')
const { parseMilestoneDateCore } = await import('../../../shared/parse-date.mjs')

/* ---------- 1: full Y-M-D milestone dates are calendar-validated ---------- */
test('milestone full date 2026-02-30 returns null (was carried to Mar 2 and reported valid)', () => {
  assert.equal(parseMilestoneDateCore('2026-02-30', dayjs), null,
    'RED before the fix: dayjs(s) carried 2026-02-30 to 2026-03-02 and isValid() said yes')
})

test('milestone full date 2026-13-01 returns null (was carried into next-year January)', () => {
  assert.equal(parseMilestoneDateCore('2026-13-01', dayjs), null)
})

test('milestone full date keeps accepting real dates (2026-02-28, leap 2028-02-29, / and . separators)', () => {
  const feb28 = parseMilestoneDateCore('2026-02-28', dayjs)
  assert.equal(dayjs(feb28).format('YYYY-MM-DD'), '2026-02-28')
  const leap = parseMilestoneDateCore('2028-02-29', dayjs)
  assert.equal(dayjs(leap).format('YYYY-MM-DD'), '2028-02-29')
  const slashed = parseMilestoneDateCore('2026/02/14', dayjs)
  assert.equal(dayjs(slashed).format('YYYY-MM-DD'), '2026-02-14')
})

/* ---------- 2: msMint fails closed on persistent collision ---------- */
const buildProjects = () => require_('../../../cli/lib-projects.cjs')({
  open: () => ({ call: () => null }),
  CliError: class CliError extends Error { constructor (msg, code) { super(msg); this.code = code } },
  dayjs, commit: () => {}, audit: { record () {} }, resolveCategory: x => x,
  resolveTask: x => x, liveTasks: () => [], tomatoRecords: () => [],
  parseDate: s => +dayjs(s), dayStartOf: ts => ts, parseMilestoneDateCore
})
const codeOf = fn => { try { fn() } catch (e) { return e.code || '' } return '' }

test('msMint throws when the id stays taken after the re-mint loop (was: returned the taken id)', () => {
  const { msMint } = buildProjects()
  const realRandom = Math.random; const realNow = Date.now
  Math.random = () => 0.5 // (0.5).toString(36) = '0.i' → suffix 'i' for both mint shapes
  Date.now = () => 1700000000000
  try {
    const taken = [{ id: 'ms_1700000000000i' }]
    assert.throws(() => msMint(taken), /unique milestone id/,
      'RED before the fix: the exhausted loop still RETURNED the taken id')
    assert.equal(codeOf(() => msMint(taken)), 'MS_ID_COLLISION', 'structured code for the caller')
  } finally {
    Math.random = realRandom; Date.now = realNow
  }
})

test('msMint still mints freely when there is no collision', () => {
  const { msMint } = buildProjects()
  const id = msMint([{ id: 'ms_totally_different' }])
  assert.notEqual(id, 'ms_totally_different')
  assert.match(id, /^ms_\d/)
})

/* ---------- 3: importEvents reports under-minimum estimate clamps ---------- */
process.env.TODO_DB_DIR = (await import('../../lib/tmp-dir.mjs')).isolatedTmpDir('todo-cli-w83f2-')
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
db.init(process.env.TODO_DB_DIR)

test('importEvents counts a NEGATIVE estimate as clamped (stored 0) instead of silently zeroing it', async () => {
  const future = dayjs().add(3, 'day').format('YYYY-MM-DD')
  const notes = []
  const r = await lib.importEvents([
    { date: future, start: '09:00', end: '10:00', title: 'w83f2-negative-estimate', estimate: -5 },
    { date: future, start: '11:00', end: '12:00', title: 'w83f2-in-range-estimate', estimate: 3 }
  ], { onProgress: n => notes.push(n) })
  assert.equal(r.created, 2)
  assert.equal(r.clamped, 1, 'the negative estimate must be counted as clamped (RED before: count was 0)')
  const note = notes.find(n => n.status === 'estimate-clamped')
  assert.ok(note, 'a clamp progress note is emitted')
  assert.equal(note.wanted, -5)
  assert.equal(note.stored, 0, 'clampEstimate floors the negative value to ESTIMATE_MIN')
  const taskId = note && lib.listTodos({ deleted: 0 }).find(t => t.taskContent === 'w83f2-negative-estimate')
  const stored = taskId ? lib.getEstimateOf(taskId) : null
  assert.ok(stored === 0 || stored == null, 'the stored estimate must not be the negative value')
})
