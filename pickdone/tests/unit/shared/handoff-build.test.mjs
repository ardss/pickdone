/**
 * [shared/handoff] buildHandoff — the pure session-handoff assembler (pd20 S2 slice, S1 closure).
 *
 * The integration /handoff route (tests/integration/main/capture-endpoint/read-door.test.mjs)
 * exercises it over HTTP, but only the two-arg task/episodes/sources shape. The pd20 S1 closure
 * added the optional findings/decisions inputs whose normalizers were still never run, plus the
 * freshness pass-through. Pinned here with meaningful expected text/json:
 *   - findings/decisions normalize honestly (unknown fields read '' / [], never fabricated);
 *   - the speculation storage rule surfaces verbatim (a guess exports AS a guess);
 *   - sources carry lastVerifiedAt + freshness (unknown when never verified, fresh/stale by age);
 *   - episodes sort by startedAt and keep the no-episodes placeholder;
 *   - a decision renders its alternatives/tradeoffs/rationale/supersedes lines.
 *
 * Run: node node_modules/vitest/vitest.mjs run tests/unit/shared/handoff-build.test.mjs
 */
import { afterEach, test, vi } from 'vitest'
import assert from 'node:assert/strict'

import { buildHandoff } from '../../../shared/handoff.mjs'

afterEach(() => vi.useRealTimers())

const EP = (startedAt, role, goal) => ({ startedAt, role, goal, outcome: 'did it', nextAction: 'next' })

test('buildHandoff: findings and decisions ride the handoff with honest normalization', () => {
  const findings = [
    {
      findingId: 'f1',
      statement: 'the queue drains in bursts',
      confidence: 'high',
      verificationLevel: 'speculation',
      status: 'confirmed', // the storage layer already blocked this; the handoff must SHOW the guess
      createdBy: 'agent-a',
      ts: 1700000000000,
      sourceRefs: ['s1', 's2'],
    },
    null, // junk input normalizes to the all-unknown shape, never fabricated
  ]
  const decisions = [
    {
      decisionId: 'd1',
      choice: 'keep the ring buffer',
      alternatives: ['rewrite to streams', 'do nothing'],
      tradeoffs: ['memory', 'complexity'],
      decider: 'maintainer',
      rationale: 'smallest diff that holds',
      relatedFindings: ['f1'],
      supersedes: 'd0',
      supersededBy: [],
      ts: 1700000001000,
    },
    { choice: 'ship as is' }, // sparse input: the rest reads '' / [] / null
  ]
  const r = buildHandoff([EP('2026-11-08T09:00Z', 'agent', 'drain the queue')], [], { id: 't9', title: 'Queue work' }, findings, decisions)

  // json side: normalizers emit the full closed shape (no undefined leaking into JSON)
  assert.equal(r.json.findings.length, 2)
  assert.deepEqual(r.json.findings[0], {
    findingId: 'f1', statement: 'the queue drains in bursts', confidence: 'high',
    verificationLevel: 'speculation', status: 'confirmed', createdBy: 'agent-a',
    ts: 1700000000000, sourceRefs: ['s1', 's2'],
  })
  assert.deepEqual(r.json.findings[1], {
    findingId: '', statement: '', confidence: 'unknown', verificationLevel: 'unknown',
    status: 'open', createdBy: '', ts: 0, sourceRefs: [],
  })
  assert.deepEqual(r.json.decisions[0], {
    decisionId: 'd1', choice: 'keep the ring buffer', alternatives: ['rewrite to streams', 'do nothing'],
    tradeoffs: ['memory', 'complexity'], decider: 'maintainer', rationale: 'smallest diff that holds',
    relatedFindings: ['f1'], supersedes: 'd0', supersededBy: [], ts: 1700000001000,
  })
  assert.deepEqual(r.json.decisions[1], {
    decisionId: '', choice: 'ship as is', alternatives: [], tradeoffs: [], decider: '',
    rationale: '', relatedFindings: [], supersedes: null, supersededBy: [], ts: 0,
  })

  // text side: a speculation finding renders its level + confidence verbatim so the receiver SEES the guess
  assert.ok(r.text.includes('- [speculation/high] (confirmed) the queue drains in bursts — by agent-a'),
    'the speculation line names its verification level and confidence')
  // decision block: choice + decider + the optional detail lines, in the documented order
  assert.ok(r.text.includes('- keep the ring buffer (decider: maintainer)'))
  assert.ok(r.text.includes('  alternatives: rewrite to streams | do nothing'))
  assert.ok(r.text.includes('  tradeoffs: memory | complexity'))
  assert.ok(r.text.includes('  rationale: smallest diff that holds'))
  assert.ok(r.text.includes('  supersedes: d0'))
  // the sparse decision renders with the unknown decider fallback and no empty detail lines
  assert.ok(r.text.includes('- ship as is (decider: unknown)'))
  assert.ok(!r.text.includes('alternatives:  |'), 'empty arrays never render as empty list lines')
})

test('buildHandoff: non-array findings/decisions inputs are ignored (back-compat with the 2/3-arg callers)', () => {
  const r = buildHandoff(
    [EP('2026-11-08T09:00Z', 'human', 'review')],
    [{ level: 'L1', canonicalUri: 'https://example.com/spec', freshness: 'fresh' }],
    { title: 'Spec review' },
    'not an array',
    42,
  )
  assert.deepEqual(r.json.findings, [])
  assert.deepEqual(r.json.decisions, [])
  assert.ok(!r.text.includes('Findings:'))
  assert.ok(!r.text.includes('Decisions:'))
  assert.ok(r.text.includes('- [L1] https://example.com/spec (verified)'), 'a provided freshness renders as its state word')
})

test('buildHandoff: episodes sort by startedAt; empty episodes keep the placeholder; task id renders in brackets', () => {
  const r = buildHandoff(
    [EP('2026-11-08T10:00Z', 'human', 'second'), EP('2026-11-08T09:00Z', 'agent', 'first')],
    [],
    { id: 't-77', title: '' },
  )
  assert.deepEqual(r.json.episodes.map(e => e.goal), ['first', 'second'], 'startedAt ascending, inputs untouched')
  assert.deepEqual(r.json.task, { id: 't-77', title: '' }, 'the task record carries id + title verbatim')
  assert.ok(r.text.includes('Task: (untitled) [t-77]'), 'untitled task falls back to the (untitled) marker, id in brackets')
  assert.ok(r.text.includes('Episodes:\n- [2026-11-08T09:00Z] (agent)\n  goal: first'))
})

test('buildHandoff: no episodes at all renders the placeholder and json keeps an empty array', () => {
  const r = buildHandoff([], [], { title: 'Empty run' })
  assert.deepEqual(r.json.episodes, [])
  assert.ok(r.text.includes('Episodes: no episodes recorded.'))
  assert.ok(!r.text.includes('Sources:'), 'no sources block without sources')
})

test('buildHandoff: source freshness is computed when not provided — unknown / fresh / stale by age', () => {
  const NOW = 1_800_000_000_000
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  const STALE_MS = 14 * 24 * 60 * 60 * 1000
  const r = buildHandoff([], [
    { level: 'L0', canonicalUri: 'https://example.com/never-verified', lastVerifiedAt: 0 },
    { level: 'L1', canonicalUri: 'https://example.com/recent', lastVerifiedAt: NOW - 60 * 1000 },
    { level: 'L2', canonicalUri: 'https://example.com/old', lastVerifiedAt: NOW - STALE_MS - 1000 },
    { level: 'L3', canonicalUri: 'https://example.com/bad-level' }, // out-of-family level passes through here (storage normalizes it; the handoff renders verbatim)
  ], { title: 't' })
  const srcs = r.json.sources
  assert.equal(srcs[0].freshness, 'unknown', 'never verified reads unknown')
  assert.equal(srcs[1].freshness, 'fresh', 'verified inside the horizon reads fresh')
  assert.equal(srcs[2].freshness, 'stale', 'verified beyond 14 days reads stale')
  assert.ok(r.text.includes('- [L0] https://example.com/never-verified (unknown)'))
  assert.ok(r.text.includes('- [L1] https://example.com/recent (verified)'), 'fresh renders as the word verified')
  assert.ok(r.text.includes('- [L2] https://example.com/old (stale)'))
  assert.equal(srcs[3].lastVerifiedAt, 0, 'a missing stamp reads 0, not NaN')
})

test('buildHandoff: the findings/decisions text lines render honestly — unknown decider, the supersedes link', () => {
  // A junk finding/decision element still normalizes to the honest all-unknown shape, so the
  // text shows blanks rather than a fabricated statement or choice.
  const out = buildHandoff([], [], { content: 'T' },
    [null, { findingId: 'f1', statement: 'the queue drains in bursts' }],
    [null, { decisionId: 'd1', choice: 'keep the retry', supersedes: 'd0' }])
  const text = out.text
  assert.ok(text.includes('Findings:\n- [unknown/unknown] (open)  — by unknown\n- [unknown/unknown] (open) the queue drains in bursts — by unknown'),
    'each finding line is [verificationLevel/confidence] (status) statement — by author; a missing author reads unknown')
  assert.ok(text.includes('Decisions:\n-  (decider: unknown)\n- keep the retry (decider: unknown)\n  supersedes: d0'),
    'each decision line is choice (decider: …), a missing decider reads unknown, and supersedes rides its own line')
  assert.equal(out.json.decisions[1].supersedes, 'd0', 'the supersedes link travels in the json too')
  assert.equal(out.json.decisions[0].supersedes, null, 'a decision without a supersedes link reads null, never fabricated')
})
