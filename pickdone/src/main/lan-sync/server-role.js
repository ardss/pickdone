'use strict'

/**
 * Server-role message handler (extracted from lan-sync/index.js, round-3 review line ratchet).
 *
 * Handles the messages a CONNECTED PEER sends to OUR server role after auth:
 *   segments-chunk*  the peer's push: ingest per chunk, ack once at final (appliedToSeq in the
 *                    SENDER's seq space + oldestSeq advertisement), then stream our own response
 *                    pull — starting past what the peer already acked (serverPullAck)
 *   ack              the peer acking OUR push: record appliedToSeq (OUR seq space)
 *   snapshot-request stream the live state as bounded snapshot-chunks + snapshot-end trailer,
 *                    with a per-peer busy invariant (snapshot-busy) and a transfer ceiling
 *                    (snapshot-error 'too-large')
 *
 * Pure orchestration over injected callbacks — no Electron imports (electron-log is optional and
 * guarded). CommonJS.
 */

const { chunkSnapshot, rowChunks } = require('./snapshot')
const { packSegmentChunks } = require('./segments-chunk')

// Row-count ceiling for a served snapshot (round-3 review): beyond this the requester gets a
// clean snapshot-error {reason:'too-large'} instead of an unbounded stream.
const MAX_SNAPSHOT_ROWS = 1000000

/**
 * @param {object} deps
 *   deviceId, ingestSegment(segment), buildSegments(fromSeq?), buildSnapshot?, buildSnapshotRows?,
 *   getMaxSeq?(), getOldestSeq?(), serverSnapshotBusy (Set), serverPullAck (Map),
 *   onIngestFlushFailed?(peer) — Layer-2: arms the engine's snapshot recovery when a pushed segment flush-fails,
   *   maxSnapshotChunks (number), snapshotSchemaVersion (number),
   *   pushRecent(entry), onSnapshotError(info), onSnapshotSync(info), onServerError(err)
   * @returns {(peer, msg, socket, sendVia) => void}
   */
function createServerRoleHandler(deps) {
  const {
    ingestSegment, buildSegments, buildSnapshot, buildSnapshotRows,
    getMaxSeq, getOldestSeq, serverSnapshotBusy, serverPullAck,
    maxSnapshotChunks, snapshotSchemaVersion, pushRecent, onSnapshotError, onServerError,
    serveAttachments, onIngestFlushFailed,
  } = deps
  // Layer-2 defense in depth (stalled-push finding): when OUR ingest of a pushed segment
  // flush-fails, the ack flag alone only recovers the SENDER's side (it force-arms its
  // snapshot trigger). The engine injects onIngestFlushFailed so the SERVER role also arms
  // its own recovery (needSnapshotForce) toward this peer — if the sender is gone or its
  // round never fires, the stalled state no longer goes completely un-armed on our end.
  const maxSnapshotRows = Number(deps.maxSnapshotRows) || MAX_SNAPSHOT_ROWS
  const currentMaxSeq = () => { try { return Number(getMaxSeq()) || 0 } catch { return 0 } }
  const currentOldestSeq = () => { try { return Number(getOldestSeq()) || 0 } catch { return 0 } }

  return function handleServerMessage(peer, msg, socket, sendVia) {
    try {
      if (msg.type === 'segments-chunk' && Array.isArray(msg.segments)) {
        // Push receiver: ingest per chunk (idempotent under the merge rules), ack ONCE at the
        // final chunk. appliedToSeq is in the SENDER's seq space (the max seq among the rows
        // pushed across ALL chunks — the sender feeds it into buildSegments(fromSeq) against
        // ITS OWN oplog; reporting OUR local max seq overshot the sender's cursor with >=3
        // devices — permanent holes). Empty push -> omit the field: the sender keeps its cursor.
        // oldestSeq advertises the oldest oplog seq we RETAIN: a peer whose pull watermark is
        // below it must request a snapshot (see the client trigger).
        if (!socket._segPush) socket._segPush = { maxSeq: 0, segments: 0, flushFailedFrom: null, pushId: null }
        // D20-C7: key the accumulator per PUSH GENERATION. A push whose final chunk never arrived
        // used to merge the NEXT push's rows on the same connection into it — the eventual ack
        // reported a BLENDED count/seq. Senders carrying a `pushId` (our client-round mints one
        // per round) get a fresh accumulator when it changes; legacy senders (no pushId) keep
        // the historical single-accumulator behavior.
        const pushId = typeof msg.pushId === 'string' && msg.pushId ? msg.pushId : null
        if (pushId && socket._segPush.pushId && socket._segPush.pushId !== pushId) {
          socket._segPush = { maxSeq: 0, segments: 0, flushFailedFrom: null, pushId }
        } else if (pushId) {
          socket._segPush.pushId = pushId
        }
        const acc = socket._segPush
        for (const seg of msg.segments) {
          const ing = ingestSegment(seg)
          // P0-1 (2026-09-19 data-safety round): a segment whose bulk flush failed must NOT count
          // as applied — its rows were dropped locally. Keep the acked appliedToSeq BELOW the
          // failed segment's fromSeq (the sender re-pushes) and flag the ack so the sender
          // force-arms its snapshot trigger. Layer-2: arm the engine's recovery trigger toward
          // THIS peer too (previously only the sender's force-arm existed).
          if (ing && ing.flushFailed) {
            // S7: the cap comes from the engine-returned span (the rows it actually saw), not
            // the outer envelope — same versioned contract as the client role below.
            const fFrom = (ing && Number.isFinite(Number(ing.fromSeq))) ? Number(ing.fromSeq) : null
            if (fFrom != null && (acc.flushFailedFrom == null || fFrom < acc.flushFailedFrom)) acc.flushFailedFrom = fFrom
            if (typeof onIngestFlushFailed === 'function') { try { onIngestFlushFailed(peer) } catch { /* recovery hook must not break ingest */ } }
            continue
          }
          acc.segments += 1
          // S7 (2026-10-03): appliedToSeq derives from the engine-returned span — the seq range
          // ingestSegment actually validated/applied — never from the envelope's wire fields
          // (invariant: the pull watermark never exceeds the highest seq actually applied).
          const to = (ing && Number.isFinite(Number(ing.toSeq))) ? Number(ing.toSeq) : null
          if (to != null && to > acc.maxSeq) acc.maxSeq = to
        }
          if (msg.final) {
            // The response pull travels through the SAME bounded chunking (the server's own
            // first-sync backlog is just as large as the client's): it starts past what the
            // peer already acked (serverPullAck), full window for unknown peers.
            // P0-1: cap the acked seq below the earliest flush-failed segment and tell the sender
            // (flushFailed:true) so it does NOT advance its per-peer watermark and instead
            // re-requests a snapshot next round.
            if (acc.flushFailedFrom != null) acc.maxSeq = Math.min(acc.maxSeq, acc.flushFailedFrom - 1)
            const acked = serverPullAck.get(peer.deviceId)
            const pullFrom = Number.isFinite(acked) && acked > 0
              ? Math.min(acked, currentMaxSeq()) // defensive clamp: a lying peer must not skip our fresh rows
              : undefined
            const mine = buildSegments ? buildSegments(pullFrom) : []
            // W39 F2 (P3): the response-pull chunk loop discarded sendVia's boolean delivery
            // report — a half-dead socket burned the rest of the batch (and the peer's whole
            // round deadline) streaming frames into the void. Honor the report like this file's
            // snapshot branch above (:150-155, att-transfer.js shape): stop on the FIRST failed
            // frame and skip the ack (the success report) — the peer's connection-error handler
            // surfaces the round promptly.
            let aborted = false
            const emit = (m) => {
              try { return sendVia(socket, m) !== false } catch { return false }
            }
            for (const chunk of packSegmentChunks(mine)) {
              if (!emit({ type: 'segments-chunk', segments: chunk.segments, final: chunk.final })) { aborted = true; break }
            }
            if (!aborted && !emit({
              type: 'ack', applied: acc.segments, rejected: 0,
              ...(acc.maxSeq > 0 ? { appliedToSeq: acc.maxSeq } : {}),
              ...(acc.flushFailedFrom != null ? { flushFailed: true } : {}),
              oldestSeq: getOldestSeq ? currentOldestSeq() : undefined,
            })) aborted = true
            socket._segPush = null // the push round is complete (or aborted); a new push re-accumulates
            if (aborted) return
          }
      } else if (msg.type === 'ack') {
        // The peer is acking OUR push: appliedToSeq is OUR seq space (see the segments-chunk
        // branch). Recorded per peer so the NEXT pull response starts past it (incremental).
        const seq = Number(msg.appliedToSeq) || 0
        if (seq > (serverPullAck.get(peer.deviceId) || 0)) serverPullAck.set(peer.deviceId, seq)
      } else if (msg.type === 'snapshot-request') {
        // Snapshot-request protocol: stream the live state as bounded snapshot-chunk messages
        // + a snapshot-end trailer carrying OUR current cursor, so the peer records it as its
        // pull watermark and the next round is incremental. One transfer per peer at a time
        // (serverSnapshotBusy — the SERVER role's flag, independent of the client role's);
        // sends are synchronous, so the busy flag is a documented invariant guard. A request
        // while busy is answered with snapshot-busy (NOT silently dropped): a silent drop made
        // a mutual snapshot exchange deadlock until both rounds hit the 120s deadline.
        // M-5 (2026-09-20): the no-builder case used to `return` silently too — the requester then
        // burned the full 120s round deadline waiting for chunks that would never come. Reply
        // snapshot-error (same terminal the too-large path uses) so the peer fails fast.
        if (!buildSnapshot && !buildSnapshotRows) {
          sendVia(socket, { type: 'snapshot-error', reason: 'no-builder' })
          return
        }
        if (serverSnapshotBusy.has(peer.deviceId)) {
          sendVia(socket, { type: 'snapshot-busy' })
          return
        }
        serverSnapshotBusy.add(peer.deviceId)
        // D19-DOM1 (2026-10-02) dead-peer abort: the chunk loops honor sendVia's boolean report
        // (mirrors att-transfer.js): stop on the FIRST failed frame, log, skip the success
        // report — the requester's connection-error handler surfaces the round promptly.
        const emit = (m) => {
          try { return sendVia(socket, m) !== false } catch { return false }
        }
        try {
          const cursor = currentMaxSeq()
          let totalRows = 0
          let schemaVersion = Number(snapshotSchemaVersion) || 1
          let sent = 0
          if (buildSnapshotRows) {
            // Memory-bounded sender path (2026-09-18): chunk DIRECTLY from the rows array —
            // the old string -> JSON.parse -> re-stringify round-trip held ~3x the dataset.
            const rows = buildSnapshotRows()
            rows.sort((a, b) => String(a.id).localeCompare(String(b.id)))
            totalRows = rows.length
            // Row-count ceiling: refuse the transfer before streaming anything.
            // D20-C6: this refusal used the THROWING sendVia — a dead socket threw into the
            // outer catch (onServerError fan-out) instead of using the abort-aware emit()
            // wrapper like every other send below. On failed delivery, skip the refusal
            // bookkeeping too: the peer never received it.
            if (totalRows > maxSnapshotRows) {
              if (!emit({ type: 'snapshot-error', reason: 'too-large' })) {
                try { require('electron-log').warn('[LanSync] snapshot too-large refusal undeliverable, aborting serve for', peer.deviceId) } catch { /* noop */ }
                return
              }
              pushRecent({ at: Date.now(), kind: 'error', peer: peer.deviceId, detail: { error: `snapshot too large: ${totalRows} rows` } })
              onSnapshotError({ peer: peer.deviceId, reason: 'too-large' })
              return
            }
            for (const c of rowChunks(rows)) {
              // Transfer ceiling (round-3 review): refuse unboundedly large snapshots with a
              // clean snapshot-error terminal instead of streaming forever.
              if (sent >= maxSnapshotChunks) {
                emit({ type: 'snapshot-error', reason: 'too-large' })
                pushRecent({ at: Date.now(), kind: 'error', peer: peer.deviceId, detail: { error: `snapshot too large: more than ${maxSnapshotChunks} chunks` } })
                onSnapshotError({ peer: peer.deviceId, reason: 'too-large' })
                return
              }
              if (!emit({ type: 'snapshot-chunk', index: sent, totalChunks: 0, schemaVersion, rows: c.rows })) {
                try { require('electron-log').warn('[LanSync] snapshot send failed, aborting serve for', peer.deviceId) } catch { /* noop */ }
                return
              }
              sent += 1
            }
            } else {
              const built = chunkSnapshot(buildSnapshot(), { cursor })
              totalRows = built.totalRows
              schemaVersion = built.schemaVersion
              if (built.chunks.length > maxSnapshotChunks) {
                emit({ type: 'snapshot-error', reason: 'too-large' })
                pushRecent({ at: Date.now(), kind: 'error', peer: peer.deviceId, detail: { error: `snapshot too large: more than ${maxSnapshotChunks} chunks` } })
                onSnapshotError({ peer: peer.deviceId, reason: 'too-large' })
                return
              }
              for (const c of built.chunks) {
              if (!emit({ type: 'snapshot-chunk', index: c.index, totalChunks: built.chunks.length, schemaVersion, rows: c.rows })) {
                try { require('electron-log').warn('[LanSync] snapshot send failed, aborting serve for', peer.deviceId) } catch { /* noop */ }
                return
              }
              sent += 1
            }
          }
          if (!emit({ type: 'snapshot-end', totalChunks: sent, totalRows, cursor, schemaVersion })) {
            try { require('electron-log').warn('[LanSync] snapshot send failed (trailer), aborting serve for', peer.deviceId) } catch { /* noop */ }
            return
          }
          pushRecent({
            at: Date.now(), kind: 'snapshot', peer: peer.deviceId,
            // Locale-neutral detail (round-3 review): the raw detail is rendered verbatim by
            // the Device Center feed — no CJK strings from main-process code.
            detail: `snapshot: ${totalRows} rows`,
          })
          deps.onSnapshotSync({ peer: peer.deviceId, direction: 'sent', rows: totalRows, cursor })
        } catch (err) {
          // A build failure (e.g. chunkSnapshot: single row exceeds chunk budget) must NOT
          // burn the requester's 120s round deadline: answer snapshot-error so the peer's
          // round ends cleanly and it stops re-arming the trigger for this session.
          try { sendVia(socket, { type: 'snapshot-error', reason: String((err && err.message) || 'snapshot failed') }) } catch { /* socket gone */ }
          throw err
        } finally {
          serverSnapshotBusy.delete(peer.deviceId)
        }
      } else if (msg.type === 'unpaired') {
        // P1-4 (2026-09-19 data-safety round): the peer removed OUR pairing (best-effort control
        // message sent from its unpair flow). Stop dialing it: record the terminal unpaired
        // state (deps.onUnpaired) so the Device Center renders "please re-pair" instead of
        // retrying an auth that can never succeed until the user re-pairs.
        if (deps.onUnpaired) deps.onUnpaired(peer)
      } else if (msg.type === 'att-req') {        // Attachment FILE pull (feature): the peer requests missing attachment files after a
        // sync round applied their metadata rows. Served over the same encrypted session with
        // per-file hash + chunked frames + per-peer rate cap (att-transfer.js). No-op when the
        // caller did not wire a server (attachment serving is optional per node).
        // serveAttachments expects a ONE-ARG send(msg); sendVia is (socket, msg) — adapt
        // the raw socket in (2026-09-19: passing sendVia directly made every att-meta/
        // att-chunk reply throw, so the requester's pull always starved to its deadline).
        if (serveAttachments) {
          serveAttachments(peer, msg, (m) => sendVia(socket, m))
        } else {
          // W66-F1 (P2): a node with NO wired serveAttachments used to send NOTHING here — the
          // requester burned its full 120s round deadline EVERY round it had missing files, then
          // re-requested forever. Mirror the M-5 snapshot-error contract: answer a terminal
          // att-end {capped:true, reason:'no-server'} so the peer fails fast. It is a CAPABILITY
          // gap, not data loss — the client-side puller treats capped att-end as batch-terminal
          // WITHOUT writing the ids into the 24h failed-set.
          const ids = Array.isArray(msg && msg.ids) ? msg.ids.length : 0
          try { sendVia(socket, { type: 'att-end', sent: 0, missing: ids, capped: true, reason: 'no-server' }) } catch { /* socket gone */ }
        }
      }
    } catch (err) {
      try { require('electron-log').warn('[LanSync] server handler failed:', err && err.message) } catch { /* noop */ }
      require('../log-isolation') // test isolation: redirect electron-log file transport into TODO_DB_DIR/TODO_USER_DATA_DIR
      onServerError(err)
    }
  }
}

module.exports = { createServerRoleHandler }
