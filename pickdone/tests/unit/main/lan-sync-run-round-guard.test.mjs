/*
 * Unit tests for src/main/lan-sync/run-round-guard.js — the async reentry guard that keeps
 * two sync rounds from racing the same peer: an overlapping call becomes a no-op that
 * latches a dirty flag, the follow-up runs exactly once after the in-flight round settles,
 * and a follow-up failure is demoted to a loud warning (never an unhandled rejection).
 * Real timers are fine here — the internal follow-up delay is 50ms.
 * Run: node --test tests/unit/main/lan-sync-run-round-guard.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const makeGuardedRound = require('../../../src/main/lan-sync/run-round-guard.js')

const settle = (ms = 120) => new Promise(r => setTimeout(r, ms))

function makeLogger () {
  const lines = { warn: [], info: [] }
  return {
    lines,
    warn: (...a) => lines.warn.push(a.join(' ')),
    info: (...a) => lines.info.push(a.join(' '))
  }
}

test('a quiet round returns the round body result directly', async () => {
  const log = makeLogger()
  const run = makeGuardedRound(async () => 42, { log })
  assert.equal(await run(), 42)
  assert.deepEqual(log.lines.info, [])
})

test('an overlapping call is skipped and latches exactly one follow-up round', async () => {
  const log = makeLogger()
  let release
  let calls = 0
  const results = []
  const run = makeGuardedRound(async () => { calls++; await new Promise(r => { release = r }); return calls }, { log, name: 'kickRound' })

  const first = run().then(r => results.push(['first', r]))
  await settle(10) // let the first round enter the body
  const second = await run() // overlapping: no-op
  assert.equal(second, null, 'the skipped call resolves null immediately')
  assert.ok(log.lines.info[0].includes('kickRound skipped') && log.lines.info[0].includes('previous round still in flight'))
  release()
  await first
  await settle(150) // the 50ms follow-up fires
  assert.equal(calls, 2, 'the follow-up ran once after the in-flight round settled')
})

test('two skips during one round still queue only ONE follow-up', async () => {
  const log = makeLogger()
  let release
  let calls = 0
  const run = makeGuardedRound(async () => { calls++; await new Promise(r => { release = r }) }, { log })
  const first = run()
  await settle(10)
  await run()
  await run()
  release()
  await first
  await settle(200)
  assert.equal(calls, 2, 'the dirty flag is boolean, not a counter')
})

test('a failing in-flight round rejects its own caller; the guard un-latches for reuse', async () => {
  const log = makeLogger()
  let calls = 0
  let release
  const run = makeGuardedRound(async () => {
    calls++
    if (calls === 1) { await new Promise(r => { release = r }); throw new Error('socket died') }
  }, { log })
  const first = run()
  await settle(10)
  release() // the round body now proceeds to throw
  await assert.rejects(() => first, /socket died/, 'the caller sees the failure')
  await settle(200)
  assert.equal(calls, 1, 'no follow-up was queued (no overlapping call happened)')
  await run() // the in-flight flag was cleared in the finally even on failure
  assert.equal(calls, 2, 'the guard is reusable after a failed round')
})

test('a follow-up rejection is demoted to a warning (never an unhandled rejection)', async () => {
  const log = makeLogger()
  let calls = 0
  let release
  let failFollowUp = false
  const run = makeGuardedRound(async () => {
    calls++
    if (calls === 1) await new Promise(r => { release = r })
    else if (failFollowUp) throw new Error('follow-up exploded')
  }, { log, name: 'syncRound' })
  const first = run()
  await settle(10)
  await run() // latch the follow-up
  failFollowUp = true
  release()
  await first
  await settle(200)
  assert.equal(calls, 2, 'the follow-up ran')
  assert.ok(log.lines.warn.some(l => l.includes('follow-up round failed') && l.includes('follow-up exploded')), 'the failure is logged')
})
