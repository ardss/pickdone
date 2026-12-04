import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scrubMilestoneBlob } from '../../../shared/milestone-gc.mjs'

test('milestone-gc: scrubMilestoneBlob skips null and primitive elements without throwing', () => {
  const raw = JSON.stringify([
    null,
    42,
    'corrupt-entry',
    true,
    { id: 'm1', title: 'Alpha', taskIds: ['t-dead', 't-alive'] }
  ])
  const out = scrubMilestoneBlob(raw, new Set(['t-dead']))
  assert.notEqual(out, null)
  const parsed = JSON.parse(out)
  assert.deepEqual(parsed[4].taskIds, ['t-alive'])
})

test('milestone-gc: scrubMilestoneBlob returns null when array has only null/primitives', () => {
  const raw = JSON.stringify([null, 0, 'x', false])
  assert.equal(scrubMilestoneBlob(raw, new Set(['t-dead'])), null)
})
