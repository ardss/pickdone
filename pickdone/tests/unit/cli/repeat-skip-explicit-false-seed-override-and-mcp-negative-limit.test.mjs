/**
 * W91 F2 regression: repeat skip-flag explicit-false seed override + MCP negative limit USAGE.
 *   1. [P3] lib-repeat.cjs buildRepeatRule: the bare truthy check only implemented the ENABLE
 *      half. With repeatDefaultSettings seeding skipWeekends:true, `--skip-weekends=false`
 *      (eq form → boolean false) could never disable it, and the space form 'false' was truthy
 *      and ENABLED the flag. Explicit-false forms must write false; absent keeps the seed;
 *      bare/true keeps writing true. Same contract for --skip-holidays → skipStatutoryHolidays.
 *   2. [P3] mcp-server.mjs listTasks/searchTasks: a negative limit passed the Number.isFinite
 *      gate and reached db.js, which threw a plain INTERNAL-class Error. It must be rejected
 *      with a structured USAGE CliError (tool-level isError text the model can correct from).
 *
 * Run: node --test tests/unit/cli/repeat-skip-explicit-false-seed-override-and-mcp-negative-limit.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { isolatedTmpDir } from '../../lib/tmp-dir.mjs'

// Isolated tmp DB pinned BEFORE the first lib require (never the real user DB)
process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-w91-f2-repeat-mcp-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')

db.init(process.env.TODO_DB_DIR)

/* ---------- fix 1: repeat skip flags ---------- */
function seedSkipDefault (over) {
  // B9-P3: the rule is seeded from the synced repeatDefaultSettings doc (settings blob
  // db.settingsState — same seam as cli-fixes-subtasks-repeat-ledger.test.mjs). Simulate a
  // user default with both skip flags ON, the state where the old truthy check could not disable.
  const doc = (() => { try { return JSON.parse(db.call('getMeta', 'db.settingsState') || 'null') || {} } catch { return {} } })()
  doc.repeatDefaultSettings = { skipWeekends: true, skipStatutoryHolidays: true, ...(over || {}) }
  db.call('setMeta', ['db.settingsState', JSON.stringify(doc)])
}

test('seeded skipWeekends:true is kept when the flags are absent', () => {
  seedSkipDefault()
  const rule = lib.buildRepeatRule({ type: 'daily', interval: 1 })
  assert.equal(rule.skipWeekends, true, 'absent flag must keep the seeded default')
  assert.equal(rule.skipStatutoryHolidays, true)
})

test('explicit false (eq form, boolean) overrides the seeded true', () => {
  seedSkipDefault()
  const rule = lib.buildRepeatRule({ type: 'daily', interval: 1, 'skip-weekends': false, 'skip-holidays': false })
  assert.equal(rule.skipWeekends, false, 'red before fix: `false` fell out of the truthy check and the seed stayed')
  assert.equal(rule.skipStatutoryHolidays, false)
})

test('explicit false via the space form word ("false"/"0"/"no") overrides the seeded true', () => {
  seedSkipDefault()
  const rule = lib.buildRepeatRule({ type: 'daily', interval: 1, 'skip-weekends': 'false', 'skip-holidays': 'no' })
  assert.equal(rule.skipWeekends, false, 'red before fix: the truthy string "false" ENABLED the flag')
  assert.equal(rule.skipStatutoryHolidays, false)
})

test('bare/true still enables over a seeded false', () => {
  seedSkipDefault({ skipWeekends: false, skipStatutoryHolidays: false })
  const rule = lib.buildRepeatRule({ type: 'daily', interval: 1, 'skip-weekends': true })
  assert.equal(rule.skipWeekends, true)
  assert.equal(rule.skipStatutoryHolidays, false, 'absent flag keeps the seeded false')
})

/* ---------- fix 2: MCP negative limit ---------- */
const SERVER = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'cli', 'mcp-server.mjs'))
const { handleMessage } = await import(SERVER)

test('pickdone_list_tasks rejects a negative limit with a structured USAGE tool error', () => {
  const res = handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pickdone_list_tasks', arguments: { limit: -5 } } })
  assert.equal(res.error, undefined, 'a USAGE CliError is a tool-level result, not a protocol error')
  assert.equal(res.result.isError, true)
  const text = res.result.content[0].text
  assert.match(text, /limit must be >= 0/, `tool text must be the structured USAGE message, got: ${text}`)
  assert.match(text, /limit/)
})

test('pickdone_search_tasks rejects a negative limit the same way (delegation path)', () => {
  const res = handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'pickdone_search_tasks', arguments: { keyword: 'x', limit: -1 } } })
  assert.equal(res.result.isError, true)
  assert.match(res.result.content[0].text, /limit must be >= 0/)
})

test('a valid (non-negative) limit still flows through without a USAGE error', () => {
  const res = handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pickdone_list_tasks', arguments: { limit: 0 } } })
  assert.equal(res.error, undefined)
  assert.equal(res.result.isError, false, 'limit 0 is valid (zero rows, db fails closed)')
})
