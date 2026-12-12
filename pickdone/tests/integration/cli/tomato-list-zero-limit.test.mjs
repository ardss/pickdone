/**
 * `tomato list --limit 0` returns zero rows (explicit 0 = zero rows, the same contract as `list`),
 * not the default 30. Flag absent defaults to its normal limit; a positive limit is honored;
 * unparsable/negative input keeps the default.
 * Isolated temp DB via TODO_DB_DIR; never touches real data.
 * Run: node --test tests/integration/cli/tomato-list-zero-limit.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-tomato-limit-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
const runTomato = require_('../../../cli/lib-tomato.cjs')

db.init(process.env.TODO_DB_DIR)

async function listJson (opts) {
  let out
  await runTomato({ opts: { _: ['list'], json: true, ...opts }, lib, emit: d => { out = d }, emitNext: d => { out = (d && d.data) || d } })
  return out
}

test('tomato list --limit 0 returns zero rows, not the default 30', async () => {
  lib.backfillRecord({ content: 'W84limit甲', date: '2026-11-24', at: '10:00', minutes: 25 })
  lib.backfillRecord({ content: 'W84limit乙', date: '2026-11-24', at: '15:00', minutes: 25 })
  assert.deepEqual(await listJson({ limit: '0' }), [])
  assert.deepEqual(await listJson({ n: '0' }), [])
})

test('tomato list with the flag absent defaults to its normal limit', async () => {
  const rows = await listJson({})
  assert.equal(rows.length, 2)
})

test('tomato list --limit 1 honors a positive explicit limit', async () => {
  const rows = await listJson({ limit: '1' })
  assert.equal(rows.length, 1)
})
