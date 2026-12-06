/* W86-F3 regression — selectPrunes must prune auto- prefixed junk names that RE_AUTO cannot
 * parse (mirror of the W34 evt- fallback). Such names belonged to no GFS tier and accumulated
 * forever. Run: node --test tests/unit/main/backup-autojunk-fallback.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectPrunes } from '../../../src/main/autoBackup.js'

test('unparseable auto- prefixed junk is pruned; parseable autos keep tier treatment', () => {
  const good = 'auto-20261101-120000.json'
  const dupSuffix = 'auto-20261102-120000-dup1.json' // parseable (suffix group) — tiered, not junk
  const junk = 'auto-garbage-name.json'
  const evtJunk = 'evt--20261101-120000.json' // historical evt junk, W34 case
  const prunes = selectPrunes([good, dupSuffix, junk, evtJunk], { recent: 10, dailyDays: 14, weeklyWeeks: 8, eventKeep: 10 })
  assert.ok(prunes.includes(junk), 'auto- junk that RE_AUTO cannot parse gets pruned')
  assert.ok(prunes.includes(evtJunk), 'evt- junk still pruned (W34 fallback intact)')
  assert.ok(!prunes.includes(good), 'parseable auto stays in the recent-N keep')
  assert.ok(!prunes.includes(dupSuffix), 'parseable dup-suffixed auto keeps its tier treatment')
})

test('a directory of only junk names is fully pruned (unbounded accumulation fixed)', () => {
  const junk = ['auto-x.json', 'auto-.json', 'auto-2026110-120000.json']
  const prunes = selectPrunes(junk)
  for (const n of junk) assert.ok(prunes.includes(n), `${n} pruned`)
})
