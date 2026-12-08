/*
 * The scheduler remembers which reminders already fired so that a reload does not fire them a
 * second time. The table has a size cap, so it evicts the oldest entries instead of being
 * emptied wholesale, and it is saved to and restored from the meta table.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const src = fs.readFileSync(new URL('../../../src/main/scheduler.js', import.meta.url), 'utf8')

test('the fired-reminders table is a Map, which alone allows eviction in insertion order', () => {
  assert.match(src, /const firedReminders\s*=\s*new Map\(\)/)
})

test('the fired-reminders table is never emptied as a whole outside the test helper', () => {
  const helperAt = src.indexOf('_clearStateForTest')
  assert.ok(helperAt > -1, 'the test helper exists')
  const start = src.indexOf('{', helperAt)
  let depth = 1
  let end = start + 1
  for (; depth > 0 && end < src.length; end++) {
    if (src[end] === '{') depth++
    else if (src[end] === '}') depth--
  }
  const production = src.slice(0, helperAt) + src.slice(end)
  assert.doesNotMatch(production, /firedReminders\.clear\(\)/)
})

test('the fired-reminders table is saved to meta and restored from it at startup', () => {
  assert.match(src, /commit\('meta',\s*'put',\s*\[FIRED_META_KEY|setMeta',\s*\[FIRED_META_KEY/)
  assert.match(src, /loadFiredFromMeta\(db\)/)
})
