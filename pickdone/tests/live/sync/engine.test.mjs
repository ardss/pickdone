/**
 * Unit tests for the sync engine: push/pull roundtrip, cursor crash semantics
 * ("cursor advances only after confirmed delivery; half-delivered = whole segment
 * re-push"), the 256KB segment cap, snapshot determinism + fresh-device apply, loopback
 * echo filtering, per-peer fromSeq pushes, oversize-batch shedding, and segment span
 * derivation from validated rows only (a failed hydration or a lying outer envelope never
 * widens the claimed seq span).
 * Harness: in-memory stores; deterministic — no Date.now/Math.random.
 * Run: node --test tests/live/sync/engine.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEngine, canonicalStringify } from '../../../shared/sync-core/engine.mjs'
import { applyRow } from '../../../shared/sync-core/merge.mjs'

/** In-memory localStore adapter (the contract engine.mjs documents). */
function makeStore(deviceId) {
  const state = new Map() // id -> live row
  const oplog = []
  let seq = 0
  let cursor = 0
  return {
    deviceId,
    append(row) {
      seq++
      const r = { ...row, seq, deviceId }
      oplog.push(r)
      state.set(r.id, applyRow(state, r).row)
      return r
    },
    getRowsSince(s) {
      return oplog.filter((r) => r.seq > s)
    },
    applyRow(row) {
      // remote rows merge into STATE only — the oplog is own-origin ops
      const before = JSON.stringify(state.get(row.id) ?? null)
      const { row: winner, conflictCopy } = applyRow(state, row)
      state.set(row.id, winner)
      return JSON.stringify(winner) !== before || !!conflictCopy
    },
    getCursor: () => cursor,
    setCursor(s) {
      cursor = s
    },
    allRows: () => [...state.values()],
    replaceAll(rows) {
      state.clear()
      oplog.length = 0
      seq = 0
      for (const r of rows) {
        state.set(r.id, r)
        oplog.push(r)
      }
    },
  }
}

test('push/pull roundtrip: rows cross devices and merge', () => {
  const a = makeStore('devA')
  const ea = createEngine({ localStore: a, deviceId: 'devA' })
  const b = makeStore('devB')
  const eb = createEngine({ localStore: b, deviceId: 'devB' })

  a.append({ id: 't1', title: 'hello', updatedAt: 10 })
  a.append({ id: 't2', title: 'world', updatedAt: 11 })

  const { segments, toSeq } = ea.buildSegments()
  assert.equal(segments.length, 1)
  assert.equal(toSeq, 2)
  const res = eb.ingestSegment(segments[0].body)
  assert.deepEqual(res, { applied: 2, rejected: 0, fromSeq: 1, toSeq: 2 })
  assert.equal(b.allRows().find((r) => r.id === 't1').title, 'hello')

  // reverse direction: B's own new op pushes back to A; oplog stays own-origin
  assert.equal(eb.buildSegments().segments.length, 0, 'no own ops yet -> nothing to push')
  b.append({ id: 't3', title: 'from B', updatedAt: 20 })
  const back = eb.buildSegments()
  assert.equal(back.segments.length, 1)
  const res2 = ea.ingestSegment(back.segments[0].body)
  assert.deepEqual(res2, { applied: 1, rejected: 0, fromSeq: 1, toSeq: 1 })
  assert.equal(a.allRows().find((r) => r.id === 't3').title, 'from B')

  // loopback: A ingesting its own segment is a no-op
  const loop = ea.ingestSegment(segments[0].body)
  assert.deepEqual(loop, { applied: 0, rejected: 0, fromSeq: null, toSeq: null })
})

test('cursor crash semantics: unconfirmed push re-delivers everything', () => {
  const a = makeStore('devA')
  const ea = createEngine({ localStore: a, deviceId: 'devA' })
  const b = makeStore('devB')
  const eb = createEngine({ localStore: b, deviceId: 'devB' })

  for (let i = 0; i < 5; i++) a.append({ id: `t${i}`, title: `v${i}`, updatedAt: 100 + i })

  // attempt 1: build, simulate crash BEFORE delivery — cursor must not move
  const first = ea.buildSegments()
  assert.equal(a.getCursor(), 0)
  assert.equal(first.toSeq, 5)

  // attempt 2: deliver segment 1 of 2, confirm only it, then crash
  const half = Math.ceil(first.segments.length / 2)
  for (let i = 0; i < half; i++) eb.ingestSegment(first.segments[i].body)
  for (let i = 0; i < half; i++) ea.markPushed(first.segments[i].toSeq)
  assert.ok(a.getCursor() > 0)

  // attempt 3: re-push covers everything NOT confirmed; peer converges
  const retry = ea.buildSegments()
  for (const seg of retry.segments) eb.ingestSegment(seg.body)
  ea.markPushed(retry.toSeq)
  // re-ingest of already-applied rows is idempotent (rejected = no state change)
  const dup = eb.ingestSegment(first.segments[0].body)
  assert.equal(dup.applied, 0)

  const got = Object.fromEntries(b.allRows().map((r) => [r.id, r.title]))
  assert.deepEqual(got, { t0: 'v0', t1: 'v1', t2: 'v2', t3: 'v3', t4: 'v4' })
  assert.equal(ea.buildSegments().segments.length, 0) // nothing left to push
})

test('buildSegments respects the 256KB cap per segment', () => {
  const a = makeStore('devA')
  const ea = createEngine({ localStore: a, deviceId: 'devA' })
  const blob = 'x'.repeat(40 * 1024) // 8 rows of ~40KB -> >256KB total
  for (let i = 0; i < 8; i++) a.append({ id: `big${i}`, title: blob, updatedAt: i })
  const { segments, toSeq } = ea.buildSegments()
  assert.ok(segments.length >= 2, 'should split into multiple segments')
  assert.equal(toSeq, 8)
  for (const seg of segments) {
    assert.ok(seg.body.length <= 256 * 1024)
    assert.ok(seg.fromSeq <= seg.toSeq)
  }
})

test('snapshot: byte-deterministic roundtrip given identical input', () => {
  const a = makeStore('devA')
  const clock = () => 42
  const ea = createEngine({ localStore: a, deviceId: 'devA', clock })
  a.append({ id: 'b', title: 'second', updatedAt: 2, extra: { z: 1, y: 2 } })
  a.append({ id: 'a', title: 'first', updatedAt: 1 })
  const s1 = ea.buildSnapshot()
  const s2 = ea.buildSnapshot()
  assert.equal(s1, s2, 'same input + clock -> identical bytes')
  assert.ok(s1.includes('"a"') && s1.indexOf('"a"') < s1.indexOf('"b"'), 'rows sorted by id')
  assert.ok(s1.includes('"createdAt":42'))
  assert.equal(canonicalStringify({ b: 1, a: 2 }), '{"a":2,"b":1}')
})

test('snapshot: fresh-device apply replaces state and resets cursor', () => {
  const a = makeStore('devA')
  const ea = createEngine({ localStore: a, deviceId: 'devA' })
  a.append({ id: 't1', title: 'from A', updatedAt: 5 })
  const snap = ea.buildSnapshot()

  const c = makeStore('devC')
  const ec = createEngine({ localStore: c, deviceId: 'devC' })
  c.append({ id: 'junk', title: 'pre-existing', updatedAt: 1 })
  c.setCursor(99)
  const res = ec.applySnapshot(snap)
  assert.equal(res.rows, 1)
  assert.equal(c.getCursor(), 0, 'fresh device cursor resets')
  assert.equal(c.allRows().length, 1)
  assert.equal(c.allRows()[0].title, 'from A')

  // fresh device can immediately continue the oplog cycle
  const push = ec.buildSegments()
  assert.ok(push.segments.length >= 1)
  const r = ea.ingestSegment(push.segments[0].body)
  assert.ok(r.applied >= 0)
})

test('engine rejects bad construction and invalid snapshots', () => {
  assert.throws(() => createEngine({ deviceId: 'x' }), /localStore/)
  assert.throws(() => createEngine({ localStore: makeStore('x') }), /deviceId/)
  const ea = createEngine({ localStore: makeStore('x'), deviceId: 'x' })
  assert.throws(() => ea.applySnapshot('not json'), /not valid JSON/)
  assert.throws(
    () => ea.applySnapshot(JSON.stringify({ schemaVersion: 999, rows: [] })),
    /schemaVersion/
  )
  assert.throws(() => ea.markPushed(-1), /invalid seq/)
})

test('engine: ingestSegment accepts both the packed body string and the {body} envelope', async () => {
  // Live-drill regression (2026-09-17): transports carry the {body} envelope object; feeding it
  // verbatim used to throw 'segment body is not decodable JSON' inside the server handler.
  const storeA = makeStore('env-a')
  const a = createEngine({ deviceId: 'env-a', localStore: storeA })
  const b = createEngine({ deviceId: 'env-b', localStore: makeStore('env-b') })
  storeA.append({ id: 't1', title: 'hello', updatedAt: 10 })
  const built = a.buildSegments()
  assert.ok(built.segments.length >= 1, 'fixture produced a segment')
  const seg = built.segments[0]
  const asEnvelope = typeof seg === 'string' ? { body: seg } : seg
  const r = b.ingestSegment(asEnvelope)
  assert.equal(r.rejected, 0, 'envelope-object ingest must not reject rows')
  assert.equal(r.applied > 0, true, 'envelope-object ingest applies rows')
})

test('buildSegments(fromSeq) overrides the global cursor for per-peer pushes', () => {
  // Live-drill regression (2026-09-18): per-peer watermarks need an explicit push start; a global
  // cursor would skip rows a lagging peer still needs.
  const storeA = makeStore('wm-a')
  const ea = createEngine({ localStore: storeA, deviceId: 'wm-a' })
  for (let i = 1; i <= 5; i++) storeA.append({ id: `w${i}`, title: 'row', updatedAt: i })
  const full = ea.buildSegments()
  assert.equal(full.toSeq, 5)
  ea.markPushed(5)
  const afterCursor = ea.buildSegments()
  assert.equal(afterCursor.toSeq, 0, 'cursor says everything is pushed')
  const since3 = ea.buildSegments(3)
  assert.equal(since3.toSeq, 5, 'explicit fromSeq reaches past the cursor')
  assert.ok(since3.segments.length >= 1, 'rows 4-5 are re-packed')
})

test('flush sheds rows off an oversize batch instead of failing the whole push', () => {
  // Live-drill regression (2026-09-18): the per-row byte estimate undershot the packed size
  // (263257 > 262144 at the receiving peer) and the whole round died on the segment gate.
  const storeA = makeStore('shed-a')
  const ea = createEngine({ localStore: storeA, deviceId: 'shed-a' })
  // rows whose JSON-escaped size differs from their raw length to skew the estimate upward gap
  const title = 'x'.repeat(30 * 1024) + 'ééé' // multibyte chars: estimate vs packed bytes diverge
  for (let i = 0; i < 40; i++) storeA.append({ id: `s${i}`, title, updatedAt: i })
  const { segments } = ea.buildSegments()
  assert.ok(segments.length >= 2, 'large backlog splits')
  for (const seg of segments) {
    assert.ok(seg.body.length <= 256 * 1024, `segment within cap (got ${seg.body.length})`)
  }
})

test('shed carry landing as the TERMINAL segment keeps fromSeq/toSeq consistent', () => {
  // Round-3 review regression: when a shed `carry` became the last segment, toSeq stayed stale
  // (carry.seq - 1 from the shedding catch) and the carry's own flush packed
  // {fromSeq > toSeq} -> SegmentRangeError -> buildSegments threw EVERY round for such backlogs
  // (permanent sync outage). These exact parameters reproduced it pre-fix (tiny rows force a
  // >512-row batch whose packed overhead exceeds the 512-byte headroom, so the final flush sheds).
  const storeA = makeStore('tail-a')
  const ea = createEngine({ localStore: storeA, deviceId: 'tail-a' })
  const title = 'y'.repeat(40)
  for (let i = 0; i < 11000; i++) storeA.append({ id: `t${i}`, title, updatedAt: i })
  const { segments, toSeq } = ea.buildSegments()
  assert.ok(segments.length >= 2, 'large backlog splits')
  assert.equal(toSeq, 11000, 'result toSeq covers the whole backlog')
  let prevTo = 0
  for (const seg of segments) {
    assert.ok(seg.body.length <= 256 * 1024, `segment within cap (got ${seg.body.length})`)
    assert.equal(seg.fromSeq, prevTo + 1, `contiguous ascending fromSeq (got ${seg.fromSeq}, prev toSeq ${prevTo})`)
    assert.ok(seg.toSeq >= seg.fromSeq, 'toSeq >= fromSeq within every segment')
    assert.equal(seg.toSeq, JSON.parse(seg.body).toSeq, 'envelope toSeq matches the meta toSeq')
    prevTo = seg.toSeq
  }
  assert.equal(prevTo, 11000, 'segment ranges tile the whole backlog')
})

test('a failed hydration truncates the delta — no segment claims a toSeq covering the failed row', () => {
  // Adapter contract (S2 2026-10-03): getRowsSince may return { rows, incompleteAtSeq } when a
  // hydration failure truncates the egress window. The receiver acks seg.toSeq at face value
  // and the sender advances its watermark/cursor to the ack, so a segment claiming a toSeq over
  // a row it did not include makes the loss PERMANENT once the oplog ring prunes. Invariant:
  // final segment toSeq < incompleteAtSeq, and a healthy subsequent round re-attempts from
  // below it.
  const a = makeStore('trunc-a')
  const ea = createEngine({ localStore: a, deviceId: 'trunc-a' })
  const b = makeStore('trunc-b')
  const eb = createEngine({ localStore: b, deviceId: 'trunc-b' })
  for (let i = 1; i <= 4; i++) a.append({ id: `u${i}`, title: 'v', updatedAt: i })
  // Hydration fails at seq 3: rows 1,2 hydrate, 3 fails, 4 hydrates (must NOT be packed).
  const origGet = a.getRowsSince.bind(a)
  let failOnce = true
  a.getRowsSince = (s) => {
    const rows = origGet(s)
    if (!failOnce) return rows
    failOnce = false
    return { rows: rows.filter((r) => r.seq !== 3), incompleteAtSeq: 3 }
  }
  const first = ea.buildSegments()
  assert.ok(first.segments.length >= 1, 'fixture produced segments')
  const finalSeg = first.segments[first.segments.length - 1]
  assert.equal(finalSeg.toSeq, 2, 'the terminal segment stops BELOW the failed seq (was 4 pre-fix)')
  assert.equal(first.toSeq, 2, 'the round toSeq never covers the failed row')
  // Deliver what was packed; the sender's cursor/watermark advances honestly to 2.
  for (const seg of first.segments) eb.ingestSegment(seg.body)
  ea.markPushed(first.toSeq)
  assert.equal(a.getCursor(), 2)
  // Recovery: the read is healthy again — the next round re-attempts from BELOW the failed seq.
  const second = ea.buildSegments()
  assert.equal(second.toSeq, 4, 'the truncated tail re-pushes on a later round')
  assert.ok(second.segments.every((s) => s.fromSeq >= 3), 'the retry starts at the failed seq, not past it')
  for (const seg of second.segments) eb.ingestSegment(seg.body)
  assert.deepEqual(Object.fromEntries(b.allRows().map((r) => [r.id, r.title])),
    { u1: 'v', u2: 'v', u3: 'v', u4: 'v' }, 'the previously lost row converges')
})

test('ingestSegment derives the seq span from the VALIDATED rows, never the outer envelope', () => {
  // The outer {body, fromSeq, toSeq} wire fields are produced independently at pack time; a
  // corrupt/mismatched peer build can raise toSeq above the body's real max row. The engine —
  // not the receiver call sites — is the single source of the span: after ingest, the returned
  // toSeq equals the actual max applied row seq, so a receiver advancing its pull watermark or
  // appliedToSeq ack from it can NEVER exceed the highest seq actually applied
  // (docs/sync-matrix.md §5.3).
  const storeA = makeStore('span-a')
  const a = createEngine({ localStore: storeA, deviceId: 'span-a' })
  const b = createEngine({ localStore: makeStore('span-b'), deviceId: 'span-b' })
  for (let i = 1; i <= 3; i++) storeA.append({ id: `sp${i}`, title: 'v', updatedAt: i })
  const seg = a.buildSegments().segments[0]
  const tampered = { ...seg, fromSeq: 0, toSeq: 999 } // envelope claims rows that were never sent
  const r = b.ingestSegment(tampered)
  assert.equal(r.toSeq, 3, 'the returned toSeq is the real max applied row seq, not the envelope value 999')
  assert.equal(r.fromSeq, 1)
  assert.equal(r.applied, 3)
  // Loopback ingests report no span at all (nothing was applied).
  const loop = a.ingestSegment(tampered)
  assert.equal(loop.toSeq, null)
  assert.equal(loop.applied, 0)
  // An empty body yields a null span (nothing to advance over).
  const empty = b.ingestSegment({ body: JSON.stringify({ v: 1, deviceId: 'span-a', fromSeq: 1, toSeq: 1, rows: [] }), fromSeq: 1, toSeq: 1 })
  assert.equal(empty.toSeq, null)
})
