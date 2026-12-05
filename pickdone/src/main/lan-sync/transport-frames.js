'use strict'

/**
 * W69 split (behavior-neutral mechanical extraction from transport.js, structure-ratchet):
 * the per-frame wire helpers — send / sendEnc / flushThenDestroy / unwrapInbound. These depend
 * only on cipher.js and their explicit arguments, no shared state-machine closure, so they move
 * as a cohesive low-coupling cluster. transport.js requires them back; its public surface stays
 * byte-identical. Pure Node (node:crypto only via cipher), CommonJS.
 */

const cipher = require('./cipher')

/** Serialize + (optionally) encrypt one message onto the socket. Returns TRUE when the frame
 *  was handed to the socket, FALSE when the socket is dead/not writable (or the kernel write
 *  buffer rejected it). P2 2026-09-20: the send used to drop frames silently — callers (e.g. the
 *  attachment server streaming att-chunks) had no way to notice a dead peer and kept "serving"
 *  into the void until the receiver's 120s round deadline. */
function send(socket, msg) {
  if (!socket || socket.destroyed || !socket.writable) return false
  // Post-auth (and post-pair-challenge where applicable) traffic is encrypted under the
  // connection's key; socket._lanKey is null until a session/handshake key is established.
  // Each encrypted frame carries a per-DIRECTION sequence number (starts at 0 on every
  // connection; the peer enforces strictly-increasing — see unwrapInbound) so a captured
  // frame cannot be replayed into the same connection.
  const key = socket._lanKey
  let line
  if (key) {
    const seq = socket._lanSendSeq || 0
    socket._lanSendSeq = seq + 1
    line = cipher.encryptFrame(key, msg, seq)
  } else {
    line = JSON.stringify(msg)
  }
  try {
    // Single concat write, deliberately: a D21 two-write variant was legal framing-wise (write
    // ordering holds) but delivered the newline as its own TCP segment on Linux, which broke
    // naive per-data-event line parsers (our own snapshot mutual-busy harness). One write keeps
    // one segment per frame; the near-32MB concat copy stays an accepted cost.
    return socket.write(line + '\n') !== false
  } catch {
    return false
  }
}

/** Send one message as an encrypted frame under an explicit key (pair-accept handshake).
 *  D17 P1: returns TRUE when handed to the socket, FALSE on a dead/non-writable one (send()
 *  parity) — the pair flows must not report success for a frame that never went out. */
function sendEnc(socket, key, msg) {
  if (!socket || socket.destroyed || !socket.writable) return false
  try { return socket.write(cipher.encryptFrame(key, msg) + '\n') !== false } catch { return false }
}

/** D17 P1: destroy the socket only after its buffered outbound frames are flushed — the pairing
 *  flows used to destroy() right after writing pair-accept / pair-reject, DISCARDING buffered
 *  frames (the requester never saw the accept; the acceptor persisted a secret the requester
 *  never received). end() flushes + FIN; destroy after 'close', a dead socket, or a cap
 *  (default 1s; D20-C13 pair accept/reject paths pass 250ms) so a stalled peer cannot hold the
 *  flow open. Same flush discipline as connect()'s em.close. */
function flushThenDestroy(socket, capMs) {
  if (!socket || socket.destroyed || !socket.writable) { try { socket.destroy() } catch { /* already dead */ } return }
  let settled = false
  const finish = () => {
    if (settled) return
    settled = true
    try { socket.destroy() } catch { /* already dead */ }
  }
  const cap = setTimeout(finish, capMs > 0 ? capMs : 1000)
  cap.unref?.()
  socket.once('close', () => { clearTimeout(cap); finish() })
  try {
    socket.end(() => { /* flushed: 'close' fires right after */ })
  } catch { finish() }
}

/** Decrypt an inbound encrypted frame under the connection's key (session key when
 *  established, else the pair handshake key), enforcing: encrypted frames require an
 *  established key (else sever), post-auth plaintext data messages are refused (else
 *  sever), and session frames carry a STRICTLY-INCREASING per-direction seq (replay or
 *  seq regression severs — conn.recvSeq starts at -1 per connection). ping/pong stays
 *  plaintext in both phases. Returns the decrypted message, or null when the connection
 *  was/should be severed. */
function unwrapInbound(socket, conn, raw) {
  if (!raw || typeof raw !== 'object') return raw
  if (cipher.isEncFrame(raw)) {
    const key = conn.sessionKey || conn.hsKey || null
    if (!key) { socket.destroy(); return null } // encrypted before any key was established
    try {
      const msg = cipher.decryptFrame(key, raw)
      if (conn.sessionKey) {
        // Replay protection: session frames must be strictly increasing per direction. A
        // replayed captured frame (or one with a regressed/missing seq) is rejected by the
        // GCM-bound seq field — an attacker cannot re-stamp a frame without breaking the tag.
        const seq = Number(raw.seq)
        if (!Number.isInteger(seq) || seq <= conn.recvSeq) { socket.destroy(); return null }
        conn.recvSeq = seq
      }
      return msg
    } catch {
      socket.destroy() // GCM tag failure = tampering or key mismatch
      return null
    }
  }
  if (conn.authorized && raw.type !== 'ping' && raw.type !== 'pong') {
    socket.destroy() // post-auth traffic must be encrypted
    return null
  }
  return raw
}

module.exports = { send, sendEnc, flushThenDestroy, unwrapInbound }
