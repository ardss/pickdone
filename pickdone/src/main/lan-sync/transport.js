'use strict'

/**
 * LAN sync transport: TCP JSON-line framing (node:net), one JSON object per
 * `\n`-delimited line, hard-capped at 512KB per line. Peers must authenticate
 * with a pairing-derived authCode (`hello` / `hello-ack`) before `segments-chunk`
 * or `snapshot-*` messages are accepted; anything else is rejected and the
 * socket destroyed.
 *
 * Message types:
 *   hello          {deviceId, protoVer, authCode, enc:1, salt}   salt = 16B b64 session-key salt
 *   hello-ack      {ok, protoVer, enc?, error?}                  enc:1 echoes encryption support
 *   segments-chunk {segments:[...], final}   sync-core packed segment envelopes, bounded chunk of
 *                                            a round's push (final:true on the last chunk) -- ENCRYPTED
 *   snapshot       {snapshot}                                          -- ENCRYPTED (removed: unused)
 *   ack            {applied, rejected}                                 -- ENCRYPTED
 *   ping / pong    {}
 *   pair-request   {deviceId, code?, nonce, pub}  pre-auth: with code = manual 6-digit mode,
 *                                             without code = two-way confirmed pairing;
 *                                             pub = client ephemeral ECDH P-256 key (b64)
 *   pair-challenge {challenge, pub}            server's 16B random + server ephemeral ECDH key;
 *                                             the pair-accept is encrypted under the v2
 *                                             ECDH-based handshake key (see cipher.js)
 *   pair-accept    {secret}                   pairing succeeded (either mode); ENCRYPTED under
 *                                             the ephemeral pair handshake key (see cipher.js)
 *   pair-reject    {error}                    two-way mode: rejected / pair-throttled (plaintext)
 *   pair-ack       {ok}                       manual mode: ok=false on bad code (plaintext)
 *
 * Encryption (cipher.js): after a successful hello/hello-ack BOTH sides derive the session key
 * HKDF-SHA256(pairingSecret, salt) and every further message in EITHER direction is framed as
 * `{"enc":1,"iv","tag","data"}` (AES-256-GCM). Encrypted frames before a session key exists, or
 * plaintext data messages after auth, sever the connection. Both sides ship together in this
 * repo, so a peer that does not advertise `enc:1` is REFUSED (hello-ack ok:false
 * 'encryption required') rather than falling back to plaintext — PROTO_VER bumped 1 -> 2.
 *
 * Pure Node (node:net + node:crypto), no Electron imports. CommonJS.
 */

const { EventEmitter } = require('node:events')
const net = require('node:net')
const { randomBytes } = require('node:crypto')
// C8 (2026-10-10 daily sweep): log-isolation at MODULE LOAD — the old inline require ran AFTER the warn it accompanied, so under TODO_DB_DIR/TODO_USER_DATA_DIR the first line leaked into the REAL user log.
require('../log-isolation')
const { verifyAuthCode } = require('./pairing')
const cipher = require('./cipher')
const { MAX_LINE_BYTES, PRE_AUTH_LINE_BYTES, LINE_BUFFER_BUDGET_BYTES, __setLineBufferBudget, ProtocolError, cleanDeviceName, LineReader } = require('./line-reader')

const PROTO_VER = 2
// W16 (2026-10-28) protoVer ENFORCEMENT: PROTO_VER was advertised-only since the encrypted
// transport (hello/hello-ack accepted any peer version). MIN_PROTO_VER is the lowest version
// this build pairs with — currently equal to PROTO_VER, i.e. anything older than the v2
// encrypted handshake is refused (a v1 peer cannot do the enc:1 handshake anyway, but the
// explicit gate answers with a DISTINCT reason instead of a misleading "encryption required";
// a hello with NO protoVer field at all — the legacy shape — counts as below MIN_PROTO_VER).
// A peer NEWER than us is refused too: silently ingesting a newer protocol's messages is how
// data corrupts. Both rejections ride the EXISTING error faces (hello-ack ok:false on the
// server, 'rejected' + onUnauthorized on the dialer) with a structured `code` field
// ('peer-too-new' / 'peer-too-old') + peerProtoVer, so the syncEvent consumer can map copy.
const MIN_PROTO_VER = 2
// W16: our own app version, advertised in `hello` so a peer can record which build it is
// talking to (stored on the server's state.peer, delivered to the app via onPeer). Resolved
// lazily from package.json (see lan-sync/app-version.js — [w29 size split])
const { ownAppVersion, __resetOwnAppVersionForTests } = require('./app-version.js')
// W16: structured code for a version-gate rejection.
function protoVerRejectCode (peerProto) {
  return peerProto > PROTO_VER ? 'peer-too-new' : 'peer-too-old'
}
// TODO_SYNC_PORT (2026-10-01): per-instance sync port for single-machine multi-instance debugging
// (PICKDONE_MULTI=1 + scripts/dev-duo.mjs). Unset env keeps the historical fixed 58471 — the pure
// resolver is unit-tested (tests/unit/main/multi-instance-port.test.cjs). UDP fallback discovery
// already fans out to every candidate port plus the ADVERTISED TCP port (discovery.js), so a
// peer listening on an overridden port stays discoverable without touching discovery.js.
function resolveSyncPort (env) {
  const n = Number(env && env.TODO_SYNC_PORT)
  return (Number.isInteger(n) && n > 0 && n < 65536) ? n : 58471
}
const DEFAULT_PORT = resolveSyncPort(process.env)
// A round's push travels as bounded `segments-chunk` lines (~1MB payload each, see
// segments-chunk.js) since 2026-09-18: one whole-backlog line used to exceed this cap once
// AES-GCM base64 framing inflated it, destroying first-sync rounds permanently. The cap stays
// as abuse/oversize protection, not as the transfer mechanism. Pre-auth abuse is bounded by — the hello/pair gate below: only peers holding the pairing secret can push large lines.
// Two-way confirmed pairing: an unanswered pair-request is auto-rejected after this window
// (the pending decision dialog must not stay open forever). Injectable per server for tests.
const PAIR_CONFIRM_TIMEOUT_MS = 60 * 1000
// Wave-B P2-1: post-auth idle timeout. The pre-auth 30s timer is DISARMED at hello-ack (snapshot
// builds can sit silent), but with no replacement an authenticated socket whose peer vanished
// (sleep, Wi-Fi drop, crash without FIN) held its maxSockets slot forever — 64 zombies plugged
// the accept cap. Every authenticated connection that sees NO inbound traffic for this long is
// destroyed; live rounds re-arm the timer implicitly with every inbound frame. Matches the
// 120s round deadline so a legitimately slow round is never killed between frames.
const AUTH_IDLE_TIMEOUT_MS = 120 * 1000
// D19-DOM1 (2026-10-02): TOTAL pre-auth connection lifetime cap. The 30s pre-auth timer is a
// Node socket timeout — it re-arms on EVERY inbound byte, so an unauthenticated peer that
// answers our pings (or drips any traffic) every <30s never trips it and holds one of the 64
// maxSockets slots forever. Pairing legitimately needs pre-auth ping/pong kept alive (the
// pairing flows can sit in a human-decision window), so the fix is not a tighter idle bound
// but a TOTAL lifetime budget measured from accept: when it fires and the connection is
// still unauthenticated, the socket is destroyed regardless of how "active" it was.
// Injectable for tests (opts.preAuthMaxLifeMs); <= 0 disables.
const PRE_AUTH_MAX_LIFE_MS = 10 * 60 * 1000
// D20-C13: flush cap for pair accept/reject teardown — the 1s default is for data paths; a
// control frame needs only a short window (a stalled peer must not hold the pairing flow).
const PAIR_FLUSH_CAP_MS = 250

// W69 split (behavior-neutral, structure-ratchet): the per-frame wire helpers (send /
// sendEnc / flushThenDestroy / unwrapInbound — cipher-only, low coupling) moved to
// transport-frames.js; required back so the module.exports surface stays byte-identical.
const { send, sendEnc, flushThenDestroy, unwrapInbound } = require('./transport-frames')

/** Shared server-side connection state machine (auth gate + dispatch).
 *  pairGate(remoteAddress) -> boolean: server-level sliding-window rate limiter, applied to
 *  BOTH pair-request attempts and FAILED hello auth attempts (see createLanServer); when
 *  absent, no IP-level limiting is applied.
 *  seenPairNonces: server-level Map (insertion-ordered) of client pair-request nonces — a nonce
 *  is single-use per server, so a captured pair-request cannot be replayed into a fresh accept. */
function wireConnection(socket, { deviceId, pairingSecret, secretFor, getHandler, onPeer, onUnauthorized, verifyPairingCode, onPaired, pairGate, onPairRequest, onPairThrottled, pairConfirmTimeoutMs, seenPairNonces, authIdleMs }) {
  // pairPending: a two-way pair-request awaits the respondent's decision on THIS connection.
  const state = { peer: null, authorized: false, sessionKey: null, pairPending: false, recvSeq: -1 }
  socket._lanSend = (msg) => send(socket, msg) // encrypted send for server-side handlers (index.js sendVia)
  // M-6 (2026-09-20): close AND error both invoke finish — without a guard a socket that errors
  // then closes emitted 'peer-closed' twice, double-counting peer bookkeeping upstream. Re-entry
  // is now a no-op; everything else is identical to the old behavior.
  let finishCalled = false
  const finish = () => {
    if (finishCalled) return
    finishCalled = true
    // Best-effort zeroization of the derived session key on socket close (GC copies inside
    // node:crypto internals are unreachable — documented in cipher.js).
    cipher.zeroize(state.sessionKey)
    state.sessionKey = null
    state.pairPending = false // W47 F2: release the shared pairPending mutex on teardown (manual-code branch latches it too)
    if (state.peer) socket.emit('peer-closed', state.peer)
  }
  socket.on('close', finish)
  socket.on('error', finish)

  const reader = new LineReader(
    socket,
    (raw) => {
      const msg = unwrapInbound(socket, state, raw)
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'ping') { send(socket, { type: 'pong' }); return }
      if (!state.authorized) {
        // Manual pairing: the peer proves knowledge of our currently displayed 6-digit code and
        // receives the persisted pairing secret (same threat model as WPS push-button: the LAN +
        // the short-lived code are the gate). Rate-limited to blunt online guessing.
        if (msg.type === 'pair-request') {
          // Rate limit is SERVER-level per remoteAddress (sliding 10-minute window), not
          // per-connection (a per-connection counter resets on reconnect, making online code
          // guessing cheap). BOTH modes; throttled attempts answer pair-reject/pair-ack and
          // surface via onPairThrottled for the Device Center security ring.
          const code = typeof msg.code === 'string' && msg.code ? msg.code : null
          // Client half of the pair handshake key material (cipher.js): random 16B nonce plus
          // the requester's EPHEMERAL ECDH pub (v2, 2026-09-18) — without it the accept key
          // would be derivable by a passive sniffer from the transcript alone.
          const pairNonce = cipher.isValidToken(msg.nonce, cipher.SALT_BYTES) ? msg.nonce : ''
          const peerPub = typeof msg.pub === 'string' && msg.pub ? msg.pub : null
          // Single-use nonce: a captured pair-request transcript must not be replayable into a
          // fresh pair-accept later (server-level, survives reconnects).
          if (pairNonce && seenPairNonces) {
            if (seenPairNonces.has(pairNonce)) {
              if (code !== null) send(socket, { type: 'pair-ack', ok: false })
              else send(socket, { type: 'pair-reject', error: 'nonce reuse' })
              socket.destroy()
              return
            }
            // Bounded memory: a flood of pair-requests cannot grow the map without limit.
            // M-7 (2026-09-20): the old `size >= 4096 → clear()` wiped the WHOLE replay set on
            // flood, un-replay-protecting every nonce captured before it. FIFO eviction via Map
            // insertion order: drop the OLDEST entry past an 8192-entry cap (2x a realistic
            // forgery burst; ~200KB worst case) — earlier captured nonces stay rejected.
            if (seenPairNonces.size >= 8192) {
              const oldest = seenPairNonces.keys().next().value
              if (oldest !== undefined) seenPairNonces.delete(oldest)
            }
            seenPairNonces.set(pairNonce, true)
          }
          if (pairGate && !pairGate(socket.remoteAddress)) {
            if (onPairThrottled) onPairThrottled({ ip: socket.remoteAddress, reason: 'pair-throttled' })
            if (code !== null) send(socket, { type: 'pair-ack', ok: false })
            else send(socket, { type: 'pair-reject', error: 'pair-throttled' })
            socket.destroy()
            return
          }
          if (!peerPub) {
            // v2 handshake (2026-09-18): both sides ship together — a pair-request without an
            // ephemeral ECDH key cannot produce a sniffer-safe accept, so it is refused outright
            // instead of falling back to the transcript-derivable v1 scheme.
            if (code !== null) send(socket, { type: 'pair-ack', ok: false })
            else send(socket, { type: 'pair-reject', error: 'ephemeral key required' })
            socket.destroy()
            return
          }
          if (code !== null) {
            // Manual pairing: the peer proves knowledge of our displayed 6-digit code and gets the
            // persisted pairing secret (WPS push-button threat model). The reply is ENCRYPTED under
            // HKDF(code | ECDH | nonce | challenge) — see cipher.js for the honest threat scope.
            // W47 F2: the manual-code branch shares the state.pairPending mutex with the two-way
            // branch below — a duplicate request on this connection used to re-run the whole flow
            // (second freshSecret + second onPaired = permanently half-paired device). W44 parity.
            if (state.pairPending) { send(socket, { type: 'pair-reject', error: 'request pending' }); socket.destroy(); return }
            state.pairPending = true
            // W66-F1 (P2): the latch happens BEFORE the fallible body (verifyPairingCode,
            // cipher key derivation, sends). A synchronous throw used to escape into
            // LineReader's dispatch-error path — which deliberately KEEPS the socket alive
            // (D21) — wedging 'request pending' for every later pair-request on this
            // connection forever. Clear the mutex on throw before rethrowing.
            try {
            if (!verifyPairingCode || !verifyPairingCode(code)) {
              send(socket, { type: 'pair-ack', ok: false })
              socket.destroy()
              return
            }
            const serverEph = cipher.createPairEphemeral()
            const challenge = cipher.randomToken()
            send(socket, { type: 'pair-challenge', challenge, pub: serverEph.pub })
            let hsKey
            try {
              hsKey = cipher.deriveHandshakeKey({ code, ecdh: serverEph.ecdh, peerPub, nonce: pairNonce, challenge })
            } catch {
              // Not a valid curve point: not a handshake peer (also blunts invalid-key probing).
              send(socket, { type: 'pair-ack', ok: false })
              socket.destroy()
              return
            }
            // F1 (2026-09-28 drill): mint a FRESH per-pair secret instead of handing out the
            // global pairingSecret — a second pairing no longer invalidates earlier pairs.
            const freshSecret = randomBytes(32).toString('hex') // same shape as generatePairingSecret (isValidPairingSecret)
            // D17 P1: only a successfully handed-off accept frame records the pair — a dropped
            // accept must not persist a secret the requester never received; destroy AFTER flush.
            const acceptSent = sendEnc(socket, hsKey, { type: 'pair-accept', secret: freshSecret, deviceId })
            if (acceptSent && onPaired) onPaired({ deviceId: typeof msg.deviceId === 'string' ? msg.deviceId : '', host: socket.remoteAddress, secret: freshSecret,
              // Per-instance-port fix: the requester's LISTEN port from the pair-request, so the
              // acceptor persists a dialable address (null on legacy requesters — node-events falls back).
              port: Number.isInteger(msg.listenPort) && msg.listenPort > 0 && msg.listenPort <= 65535 ? msg.listenPort : null })
            flushThenDestroy(socket, PAIR_FLUSH_CAP_MS) // D20-C13: short cap for control frames
            return
            } catch (err) { state.pairPending = false; throw err }
          }
          // Two-way confirmed pairing: an unpaired client asks {type:'pair-request', deviceName,
          // deviceId, pub} BEFORE auth; a human decides via respond(accept) within the confirm
          // window (auto-reject + close on timeout, timer unref'd). Accept hands out the
          // persisted pairing secret, encrypted under HKDF(ECDH | nonce | challenge): the
          // challenge AND our ephemeral pub go out NOW (pre-decision) so both sides can derive
          // the key before the human answers — the secret is never plaintext on the wire.
          // W44 F3-1 (P2): ONE pending pair flow per connection — the shared `state.pairHs` slot
          // used to be clobbered by a SECOND pending request, so flow 1's finish(accept) derived
          // its key from flow 2's ECDH/nonce: an undecryptable accept that still "sent",
          // onPaired fired, secret persisted = half-pairing (D17 P1 class). Duplicates are
          // rejected outright (also kills the stacked close-listener/confirmTimer problem).
          if (state.pairPending) {
            send(socket, { type: 'pair-reject', error: 'request pending' })
            socket.destroy()
            return
          }
          state.pairPending = true
          // W66-F1 (P2): same latch-before-fallible-body hazard as the manual-code branch —
          // a throw from createPairEphemeral / send / the onPairRequest IPC fan-out escaped
          // into LineReader's keep-socket dispatch-error path (D21) and wedged 'request
          // pending' forever. Clear the mutex on throw before rethrowing; the confirmTimer +
          // close-listener teardown below still runs its own finish(false) on destruction.
          try {
          const serverEph = cipher.createPairEphemeral()
          const challenge = cipher.randomToken()
          send(socket, { type: 'pair-challenge', challenge, pub: serverEph.pub })
          // Round-4 P1: disarm the pre-auth idle timeout (30s) — it would otherwise destroy this
          // socket MID-decision; the human-decision window is already bounded by confirmTimer.
          if (socket.setTimeout) socket.setTimeout(0)
          let settled = false
          // Round-5 P2: declared before finish() so the early-close handler can clear it (below).
          let confirmTimer = null
          const finish = (accept) => {
            if (settled) return
            settled = true
            clearTimeout(confirmTimer)
            if (accept) {
              // W44 F3-1: ONLY this flow's captured parameters — never a shared slot.
              const hs = { ecdh: serverEph.ecdh, peerPub, nonce: pairNonce, challenge }
              let hsKey
              try {
                hsKey = cipher.deriveHandshakeKey(hs)
              } catch {
                socket.destroy()
                return
              }
              // F1: fresh per-pair secret here too (minted at accept time, not request time).
              const freshSecret = randomBytes(32).toString('hex')
              // D17 P1/P2: same lost-frame discipline as the manual path — if the accept cannot be
              // handed to the socket (requester walked away mid-window, socket already destroyed),
              // onPaired must NOT fire: persisting a per-pair secret the requester never received
              // would create a half-pairing that can never authenticate. The reject path flushes
              // too: destroy() after send() used to discard the buffered pair-reject.
              const acceptSent = sendEnc(socket, hsKey, { type: 'pair-accept', secret: freshSecret, deviceId })
              if (acceptSent && onPaired) onPaired({
                deviceId: typeof msg.deviceId === 'string' ? msg.deviceId : '',
                deviceName: cleanDeviceName(msg.deviceName),
                host: socket.remoteAddress,
                confirmed: true,
                secret: freshSecret,
                // Per-instance-port fix: same as the manual-code path above.
                port: Number.isInteger(msg.listenPort) && msg.listenPort > 0 && msg.listenPort <= 65535 ? msg.listenPort : null,
              })
              if (acceptSent) { flushThenDestroy(socket, PAIR_FLUSH_CAP_MS); return } // D20-C13
            } else {
              const rejectSent = send(socket, { type: 'pair-reject', error: 'rejected' })
              if (rejectSent) { flushThenDestroy(socket, PAIR_FLUSH_CAP_MS); return } // D20-C13
            }
            socket.destroy()
          }
          confirmTimer = setTimeout(() => finish(false), pairConfirmTimeoutMs || PAIR_CONFIRM_TIMEOUT_MS)
          confirmTimer.unref?.()
          // Round-5 P2 + W20 (P3, 2026-10-30): clear the confirmTimer when the socket dies
          // mid-window, AND still run finish(false) — timer-clear alone left pendingPair hung.
          socket.once('close', () => { if (confirmTimer) { clearTimeout(confirmTimer); confirmTimer = null } finish(false) })
          if (!onPairRequest) { finish(false); return }
          onPairRequest({
            deviceId: typeof msg.deviceId === 'string' ? msg.deviceId : '',
            deviceName: cleanDeviceName(msg.deviceName),
            host: socket.remoteAddress,
            respond: finish,
          })
          return
          } catch (err) { state.pairPending = false; throw err }
        }
        if (msg.type !== 'hello') {
          send(socket, { type: 'hello-ack', ok: false, protoVer: PROTO_VER, error: 'hello required' })
          socket.destroy()
          return
        }
        // W16 protoVer gate: BEFORE the enc gate — a peer outside [MIN_PROTO_VER, PROTO_VER]
        // gets the precise version reason instead of "encryption required". Absent/garbage
        // protoVer (legacy hello shape) is treated as below MIN_PROTO_VER.
        const peerProto = Number(msg.protoVer) || 0
        if (peerProto < MIN_PROTO_VER || peerProto > PROTO_VER) {
          const code = protoVerRejectCode(peerProto)
          const reason = code === 'peer-too-new' ? 'peer too new' : 'peer too old'
          if (onUnauthorized) onUnauthorized({ deviceId: typeof msg.deviceId === 'string' ? msg.deviceId : '', host: socket.remoteAddress, error: reason, code, peerProtoVer: peerProto || null })
          send(socket, { type: 'hello-ack', ok: false, protoVer: PROTO_VER, error: reason })
          socket.destroy()
          return
        }
        // Encryption capability gate (PROTO_VER 2): both sides ship together in this repo, so
        // a peer that does not advertise enc support is refused instead of silently falling
        // back to plaintext sync data. Checked BEFORE auth so old peers get a clear reason.
        if (msg.enc !== 1 || !cipher.isValidToken(msg.salt, cipher.SALT_BYTES)) {
          send(socket, { type: 'hello-ack', ok: false, protoVer: PROTO_VER, error: 'encryption required' })
          socket.destroy()
          return
        }
        const claimed = typeof msg.deviceId === 'string' ? msg.deviceId : ''
        // Self-connection guard: a hello claiming OUR OWN deviceId means the sender is this very
        // node dialing itself (stale manual peer / own-address entry — 2026-09-18 real-machine
        // incident: both machines endlessly rejected "themselves" with a generic auth error).
        // Answer with a DISTINCT reason so the dialing side can drop the bogus peer entry.
        if (claimed === deviceId) {
          if (onUnauthorized) onUnauthorized({ deviceId: claimed, host: socket.remoteAddress, self: true })
          send(socket, { type: 'hello-ack', ok: false, protoVer: PROTO_VER, error: 'self-connection' })
          socket.destroy()
          return
        }
        // F1 (2026-09-28 drill): auth prefers the peer's own per-pair secret from the paired-peer
        // table; the global pairingSecret remains the fallback for legacy peers paired before
        // per-peer secrets existed. A new pairing overwriting the global no longer breaks
        // earlier pairs.
        // S1 (2026-10-03) read-failure taxonomy: a secretFor read THROW is a transient settings
        // failure, NOT an auth failure — it must never fire onUnauthorized (no 'auth-rejected'
        // security entry, no terminal unpaired on the dialer) and never feed the per-IP failure
        // gate. Answer the distinct 'secret-unavailable' class so the dialer retries.
        let peerSecret
        try {
          peerSecret = (typeof secretFor === 'function' && secretFor(claimed)) || pairingSecret
        } catch (err) {
          try { require('electron-log').warn(`[LanSync] secret lookup failed for ${claimed} — answering secret-unavailable: ${err && err.message}`) } catch { /* logging is best-effort */ }
          send(socket, { type: 'hello-ack', ok: false, protoVer: PROTO_VER, error: 'secret-unavailable' })
          socket.destroy()
          return
        }
        if (!verifyAuthCode(peerSecret, claimed, msg.authCode)) {
          if (onUnauthorized) onUnauthorized({ deviceId: claimed, host: socket.remoteAddress })
          // Online-guessing throttle: FAILED hello attempts feed the same server-level
          // per-IP sliding window as pair-requests (count only failures — a successful auth
          // never touches the counter, matching the pairGate "count every allowed attempt"
          // semantics from the failure side). 5 failures per IP per 10 minutes, then refuse.
          if (pairGate && !pairGate(socket.remoteAddress)) {
            if (onPairThrottled) onPairThrottled({ ip: socket.remoteAddress, reason: 'auth-throttled' })
            send(socket, { type: 'hello-ack', ok: false, protoVer: PROTO_VER, error: 'auth throttled' })
            socket.destroy()
            return
          }
          send(socket, { type: 'hello-ack', ok: false, protoVer: PROTO_VER, error: 'auth failed' })
          socket.destroy()
          return
        }
        state.peer = { deviceId: claimed, host: socket.remoteAddress, protoVer: peerProto,
          // W16: the peer's app build, advertised in hello (best-effort, length-capped) —
          // delivered through onPeer so the peer-info surface can display it. Absent on
          // peers older than W16.
          appVersion: typeof msg.appVersion === 'string' && msg.appVersion ? msg.appVersion.slice(0, 64) : null,
          // Per-instance-port fix (2026-10-01): the peer's own LISTEN port, advertised in hello —
          // this is the port a dial BACK to them must use when per-instance TODO_SYNC_PORT
          // overrides make it differ from ours. Absent on legacy peers (node-events falls back).
          listenPort: Number.isInteger(msg.listenPort) && msg.listenPort > 0 && msg.listenPort <= 65535 ? msg.listenPort : null }
        state.authorized = true
        // Session key: HKDF-SHA256(pairingSecret, client salt from this hello). Every further
        // message in BOTH directions is now an encrypted frame (cipher.js).
        state.sessionKey = cipher.deriveSessionKey(peerSecret, msg.salt)
        // hello-ack itself stays PLAINTEXT (handshake boundary) — the send key is attached
        // only after it, so the ack goes out unencrypted and both sides key up from it.
        send(socket, { type: 'hello-ack', ok: true, protoVer: PROTO_VER, enc: 1 })
        // Round-3 P1: authenticated — the pre-auth idle timeout (30s) would otherwise destroy
        // this socket (snapshot builds can legitimately keep the socket silent far longer than
        // the 30s pre-auth budget). Wave-B P2-1: replace it with a LONGER authenticated-phase
        // idle timeout instead of disarming entirely — a dead peer (no FIN, e.g. sleep/crash)
        // must release its maxSockets slot. Node re-arms the timer on every inbound byte, so an
        // active round (even a slow one, as long as frames keep arriving) is never killed.
        // authIdleMs <= 0 opts out entirely (the legacy disarm behavior).
        if (socket.setTimeout) socket.setTimeout(authIdleMs != null ? authIdleMs : AUTH_IDLE_TIMEOUT_MS)
        // D19-DOM1: authenticated — the total pre-auth lifetime cap no longer applies
        // (clear the createLanServer accept-time timer so it can never fire post-auth).
        if (socket._preAuthLifeTimer) { clearTimeout(socket._preAuthLifeTimer); socket._preAuthLifeTimer = null }
        socket._lanKey = state.sessionKey
        // Authenticated peers may stream full sync rounds: raise the line cap from 4KB to 32MB.
        reader.setLimit(MAX_LINE_BYTES)
        if (onPeer) onPeer(state.peer, socket)
        return
      }
      const handler = getHandler ? getHandler(state.peer) : null
      if (handler) handler(msg, socket)
    },
    () => { /* framing/JSON errors: socket already destroyed in LineReader */ }
  )
  return { state, reader }
}

/**
 * Create a LAN sync TCP server.
 * @param {object} opts
 *   port (default 58471), host (bind address, e.g. '127.0.0.1' or '0.0.0.0'),
 *   deviceId, pairingSecret, getHandler(peer) -> handler(msg, socket),
 *   onPeer(peer, socket), onUnauthorized({deviceId, host})
 * @returns EventEmitter with .port (after 'listening'), .close()
 */
function createLanServer(opts) {
  const { deviceId, pairingSecret, secretFor, getHandler, onPeer, onUnauthorized, verifyPairingCode, onPaired, host, onPairRequest, onPairThrottled, pairConfirmTimeoutMs } = opts
  const port = Number.isInteger(opts.port) ? opts.port : DEFAULT_PORT
  const em = new EventEmitter()
  const sockets = new Set()
  // Server-level pair-attempt rate limiter: Map<remoteAddress, timestamp[]> of pair-request
  // attempts inside the sliding window. >5 attempts per IP per 10 minutes = refuse + destroy.
  // Lives at server scope so reconnecting cannot reset the counter (the old per-connection
  // counter made online code guessing free: one attempt per TCP connect).
  const pairAttemptsByIp = new Map()
  // Server-level insertion-ordered Map of client pair-request nonces (single-use per server): a
  // captured pair-request replayed on a fresh connection cannot mint a fresh pair-accept.
  // M-7: Map (not Set) so the 4096-cap evicts the OLDEST entry (FIFO) instead of clearing the
  // whole replay set on a flood of forged nonces.
  const seenPairNonces = new Map()
  const PAIR_WINDOW_MS = 10 * 60 * 1000
  const PAIR_MAX_ATTEMPTS = 5
  // Round-3 P1: bounded memory for the rate limiter itself — a bot spraying SYN packets from
  // 10k+ spoofed/virtual source IPs used to grow pairAttemptsByIp without limit. Map insertion
  // order gives FIFO eviction (mirrors seenPairNonces above): drop the OLDEST IP entry past the
  // 8192-key cap. Worst case ~8192 small arrays; a live attacker re-inserts on its next attempt.
  const PAIR_IP_KEY_CAP = 8192
  const pairGate = (ip) => {
    const now = Date.now()
    const key = String(ip || 'unknown')
    const recent = (pairAttemptsByIp.get(key) || []).filter((t) => now - t < PAIR_WINDOW_MS)
    if (recent.length >= PAIR_MAX_ATTEMPTS) {
      pairAttemptsByIp.set(key, recent)
      return false
    }
    recent.push(now)
    pairAttemptsByIp.set(key, recent)
    if (pairAttemptsByIp.size > PAIR_IP_KEY_CAP) {
      const oldest = pairAttemptsByIp.keys().next().value
      if (oldest !== undefined) pairAttemptsByIp.delete(oldest)
    }
    return true
  }

  // Round-3 P1 (pre-auth slow-loris): an UNAUTHENTICATED socket that connects and then sends
  // nothing (or drips bytes to stay under the line reader) used to hold a server slot forever.
  // Arm a 30s idle timeout on every accepted socket; wireConnection disarms it (setTimeout(0))
  // at hello-ack, so authenticated sync rounds (which can legitimately sit silent while the
  // peer builds a snapshot batch) are never killed by it. Configurable for tests.
  const preAuthIdleMs = Number.isInteger(opts.preAuthIdleMs) ? opts.preAuthIdleMs : 30000
  // Wave-B P2-1: authenticated-phase idle timeout (replaces the disarmed pre-auth timer at
  // hello-ack; see wireConnection). Injectable for tests; <= 0 disables.
  const authIdleMs = opts.authIdleMs !== undefined ? opts.authIdleMs : AUTH_IDLE_TIMEOUT_MS
  // Round-3 P1: concurrent-socket cap. Beyond MAX_SOCKETS concurrent connections every further
  // accept is refused (destroyed immediately) — a socket-flood cannot exhaust fds/memory for
  // the rest of the app. Authenticated peers count toward the same cap; normal operation uses
  // at most a handful of sockets (one per paired peer).
  const maxSockets = Number.isInteger(opts.maxSockets) ? opts.maxSockets : 64
  // D19-DOM1: total pre-auth lifetime cap (see PRE_AUTH_MAX_LIFE_MS above). Armed on accept,
  // cleared by wireConnection at hello-ack. Injectable for tests; <= 0 disables.
  const preAuthMaxLifeMs = opts.preAuthMaxLifeMs !== undefined ? opts.preAuthMaxLifeMs : PRE_AUTH_MAX_LIFE_MS

  const server = net.createServer((socket) => {
    if (sockets.size >= maxSockets) {
      try { socket.destroy() } catch { /* never let a flood crash the accept loop */ }
      return
    }
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    if (preAuthMaxLifeMs > 0) {
      // D19-DOM1: unbounded pre-auth lifetime fix. Unlike the idle timer below, this one is a
      // plain setTimeout measured from accept — peer traffic (ping/pong keepalives) cannot
      // re-arm it. Destroyed pre-auth = the slot is released; authenticated sockets cleared
      // the timer at hello-ack.
      socket._preAuthLifeTimer = setTimeout(() => {
        socket._preAuthLifeTimer = null
        try { if (!socket.destroyed) socket.destroy() } catch { /* best-effort */ }
      }, preAuthMaxLifeMs)
      if (typeof socket._preAuthLifeTimer.unref === 'function') socket._preAuthLifeTimer.unref()
    }
    // D20-C1: the destroy-on-fire 'timeout' handler must exist in BOTH phases. It used to be
    // attached only under preAuthIdleMs > 0 — with that budget disabled (<= 0) the socket kept
    // wireConnection's hello-ack re-arm (setTimeout(authIdleMs)) with NO listener, so a dead
    // authenticated peer held its maxSockets slot forever. The pre-auth branch still arms the
    // shorter budget; the disabled branch gets the auth-phase idle timeout via this handler.
    socket.on('timeout', () => { try { socket.destroy() } catch { /* best-effort */ } })
    if (preAuthIdleMs > 0) socket.setTimeout(preAuthIdleMs)
    wireConnection(socket, { deviceId, pairingSecret, secretFor, getHandler, onPeer, onUnauthorized, verifyPairingCode, onPaired, pairGate, onPairRequest, onPairThrottled, pairConfirmTimeoutMs, seenPairNonces, authIdleMs })
  })
  server.on('error', (err) => {
    // Fixed port taken (round-3 review): FAIL LOUDLY instead of silently degrading to an
    // ephemeral port. An ephemeral bind is undiscoverable via the fixed-port rendezvous (manual
    // peers, firewall rules, existing saved peers all target the fixed port), so a second app
    // instance or a foreign squatter must surface as a visible sync error, not a silent
    // half-working node. Port 0 (explicitly ephemeral config) can never hit EADDRINUSE.
    // D17 P3: the old `em.port === null` clause was vacuous — this handler can only fire while
    // listen() is still binding (em.port stays null until the listen callback), so it was always
    // true and added nothing. The `port !== 0` guard is the real condition (an explicitly
    // ephemeral config can never hit EADDRINUSE).
    if (err && err.code === 'EADDRINUSE' && port !== 0) {
      try { require('electron-log').error(`[LanSync] fixed sync port ${port} is in use — sync is NOT discoverable (EADDRINUSE)`) } catch { /* electron-log unavailable in pure-node contexts */ }
      // (log-isolation now loads at module top — C8 2026-10-10)
    }
    em.emit('error', err)
  })
  // Listen on next tick: on Windows a same-tick EADDRINUSE fires the 'error' event
  // SYNCHRONOUSLY, before the caller can attach an 'error' listener — the unhandled 'error'
  // event would crash the process instead of surfacing through the documented API.
  // C1 (2026-09-25, round-3 P1 follow-up): a createLanServer() whose close() lands in the SAME
  // tick (before this nextTick ran — e.g. the F3 eviction test, or a feature-flagged shutdown)
  // used to leave an ORPHAN LISTENING server: the deferred listen() still opened the port with
  // nobody left to close it, and the process never exited. The `closing` flag is checked here
  // (skip listen entirely) and again inside the listen callback (unwind a handle that already
  // started binding), so close() is honored no matter which side of the nextTick it lands on.
  let closing = false
  process.nextTick(() => {
    if (closing) return
    server.listen(port, host, () => {
      if (closing) { try { server.close() } catch { /* already closed */ } return }
      em.port = server.address().port
      em.emit('listening', em.port)
    })
  })

  em.port = null
  em.close = () => new Promise((resolve) => {
    closing = true
    for (const s of sockets) s.destroy()
    // A never-listened server's close() hands ERR_SERVER_NOT_RUNNING to the callback — that is
    // still "no longer serving" for the caller, so the promise resolves on every path.
    try { server.close(() => resolve()) } catch { resolve() }
  })
  em.on = em.on.bind(em)
  em._server = server
  // Round-3 P1 test hooks (pure-node unit tests): the per-IP rate limiter and its FIFO cap are
  // server-internal state; expose read/access handles so the eviction behavior is testable
  // without opening thousands of real sockets.
  em._pairGate = pairGate
  em._pairAttemptsByIp = pairAttemptsByIp
  return em
}

/**
 * Connect to a LAN peer and authenticate.
 * @param {string} host
 * @param {number} port
 * @param {object} opts {deviceId, authCode, pairingSecret, protoVer=2, timeoutMs=5000,
 *   onUnauthorized, pairCode?, pairOpen?, deviceName?}
 *   pairingSecret is REQUIRED for authenticated rounds: the session key is derived from it
 *   (HKDF over the salt this client generates and sends in `hello`).
 * @returns EventEmitter with .send(msg), .close(), events:
 *   'ready' (hello-ack ok), 'rejected' (auth failed / peer lacks encryption), 'message',
 *   'paired' {secret} (pair flows; secret decrypted under the pair handshake key),
 *   'error', 'close'
 */
function connect(host, port, opts) {
  const { deviceId, authCode, pairingSecret, onUnauthorized, pairCode, pairOpen, deviceName } = opts
  const protoVer = opts.protoVer || PROTO_VER
  const timeoutMs = opts.timeoutMs || 5000
  // Per-instance-port fix (2026-10-01 journey drill): the client advertises its own LISTEN port
  // in hello / pair-request so the SERVER side can persist a dialable address for us. With the
  // fixed historical port (58471) both sides' ports were identical and the old "store myPort"
  // shortcut happened to be right; with TODO_SYNC_PORT overrides they differ and the acceptor
  // must learn our port from the wire. Optional + validated: peers that omit it keep the
  // server-side legacy fallback (node-events.js).
  const listenPort = Number.isInteger(opts.listenPort) && opts.listenPort > 0 && opts.listenPort <= 65535
    ? opts.listenPort
    : null
  const em = new EventEmitter()
  em.ready = false
  // Connection crypto state: session key (post-auth, HKDF over pairingSecret + our salt), the
  // ephemeral pair handshake key (pre-pairing pair-accept decryption only), and the per-direction
  // replay-protection receive counter (strictly-increasing seq; -1 = nothing received yet).
  const conn = { sessionKey: null, hsKey: null, authorized: false, recvSeq: -1 }
  const salt = cipher.randomToken() // client-chosen per-connection session-key salt (in hello)
  const pairNonce = cipher.randomToken() // client half of the pair-accept handshake key
  const pairEph = cipher.createPairEphemeral() // client ephemeral ECDH half (v2 handshake)

  const socket = net.createConnection({ host, port })
  socket.setTimeout(timeoutMs)
  socket._lanSend = (msg) => send(socket, msg)

  socket.on('connect', () => {
    if (pairCode !== undefined) { send(socket, { type: 'pair-request', deviceId, code: String(pairCode), nonce: pairNonce, pub: pairEph.pub, ...(listenPort ? { listenPort } : {}) }); return }
    // Two-way confirmed pairing (no code): ask the peer; the human there accepts or rejects.
    if (pairOpen) { send(socket, { type: 'pair-request', deviceId, deviceName: deviceName || '', nonce: pairNonce, pub: pairEph.pub, ...(listenPort ? { listenPort } : {}) }); return }
    send(socket, { type: 'hello', deviceId, protoVer, authCode, enc: cipher.ENC_VER, salt,
      // W16: advertise our app build alongside protoVer (best-effort, capped).
      appVersion: (typeof opts.appVersion === 'string' && opts.appVersion ? opts.appVersion : ownAppVersion()).slice(0, 64),
      ...(listenPort ? { listenPort } : {}) })
  })
  // D17 P3: dial 'close' must emit exactly ONCE per dial. The timeout path used to emit 'close'
  // manually AND socket.destroy() then fired the socket 'close' handler which emitted it AGAIN —
  // callers treating the second close as a second lifecycle event mis-counted dials.
  let closeEmitted = false
  const emitCloseOnce = () => { if (closeEmitted) return; closeEmitted = true; em.emit('close') }
  socket.on('timeout', () => {
    const err = new Error(`connect timeout to ${host}:${port}`)
    // A caller without an 'error' listener must not turn the deadline into an uncaught
    // exception — the close signal is the contract every caller already handles.
    if (em.listenerCount('error') > 0) em.emit('error', err)
    else emitCloseOnce()
    socket.destroy()
  })
  socket.on('error', (err) => {
    // D14 C5: mirror the guarded timeout path above — a caller without an 'error' listener must
    // not turn a socket error into an uncaught 'error' event (process crash). The close that
    // always follows a socket error is the contract every caller already handles.
    if (em.listenerCount('error') > 0) em.emit('error', err)
  })
  socket.on('close', () => {
    // Best-effort zeroization of derived keys (see cipher.js for the GC-copy caveat).
    cipher.zeroize(conn.sessionKey)
    cipher.zeroize(conn.hsKey)
    conn.sessionKey = null
    conn.hsKey = null
    em.ready = false
    emitCloseOnce()
  })

  const reader = new LineReader(
    socket,
    (raw) => {
      const msg = unwrapInbound(socket, conn, raw)
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'ping') { send(socket, { type: 'pong' }); return }
      if (msg.type === 'pair-challenge') {
        // Server half of the pair-accept handshake key: the server's EPHEMERAL ECDH pub (v2)
        // plus its challenge. The encrypted pair-accept follows on the same connection.
        try {
          conn.hsKey = cipher.deriveHandshakeKey({
            code: pairCode !== undefined ? String(pairCode) : '',
            ecdh: pairEph.ecdh,
            peerPub: typeof msg.pub === 'string' ? msg.pub : '',
            nonce: pairNonce,
            challenge: cipher.isValidToken(msg.challenge, cipher.SALT_BYTES) ? msg.challenge : '',
          })
        } catch {
          // Peer sent no/invalid ephemeral key: not a v2 handshake peer — refuse.
          em.emit('rejected', { type: 'pair-challenge', error: 'peer ephemeral key missing or invalid' })
          socket.destroy()
          return
        }
        return
      }
      if (!em.ready) {
        if (pairCode !== undefined || pairOpen) {
          if (msg.type === 'pair-accept' && typeof msg.secret === 'string' && msg.secret) {
            reader.setLimit(MAX_LINE_BYTES)
            // F1: the accept carries the responder's deviceId so the initiator can persist the
            // per-pair secret under the RIGHT peer record (requestPair resolves host:port only).
            em.emit('paired', { secret: msg.secret, deviceId: typeof msg.deviceId === 'string' ? msg.deviceId : '' })
          } else {
            em.emit('rejected', msg)
          }
          socket.destroy()
          return
        }
        if (msg.type === 'hello-ack' && msg.ok) {
          // W16 protoVer gate (dialer side): the ack echoes the SERVER's protoVer. Outside our
          // [MIN_PROTO_VER, PROTO_VER] window the round is refused BEFORE any data flows —
          // structured code + peer version ride the existing 'rejected' / onUnauthorized face.
          // A legacy ack with NO protoVer counts as below MIN_PROTO_VER.
          const peerAckProto = Number(msg.protoVer) || 0
          if (peerAckProto < MIN_PROTO_VER || peerAckProto > PROTO_VER) {
            const code = protoVerRejectCode(peerAckProto)
            const reason = code === 'peer-too-new' ? 'peer too new' : 'peer too old'
            em.emit('rejected', { type: 'hello-ack', ok: false, error: reason, code, peerProtoVer: peerAckProto || null })
            if (onUnauthorized) onUnauthorized({ deviceId, host, error: reason, code, peerProtoVer: peerAckProto || null })
            socket.destroy()
            return
          }
          // Refuse plaintext peers (option a, both sides ship together): the ack MUST echo
          // enc support, else syncing over an unencrypted link would be silent.
          if (msg.enc !== 1) {
            em.emit('rejected', { type: 'hello-ack', ok: false, error: 'peer does not support encryption' })
            if (onUnauthorized) onUnauthorized({ deviceId, host, error: 'peer does not support encryption' })
            socket.destroy()
            return
          }
          if (typeof pairingSecret !== 'string' || !pairingSecret) {
            em.emit('error', new Error('connect: pairingSecret is required for authenticated rounds'))
            socket.destroy()
            return
          }
          em.ready = true
          conn.authorized = true
          conn.sessionKey = cipher.deriveSessionKey(pairingSecret, salt)
          socket._lanKey = conn.sessionKey
          // Authenticated: raise the pre-auth 4KB line cap to the full 32MB round cap.
          reader.setLimit(MAX_LINE_BYTES)
          em.emit('ready', msg)
        } else {
          if (msg.type === 'hello-ack' && onUnauthorized) {
            onUnauthorized({ deviceId, host, error: msg.error })
          }
          em.emit('rejected', msg)
          socket.destroy()
        }
        return
      }
      if (msg.type === 'ping') { send(socket, { type: 'pong' }); return }
      em.emit('message', msg)
    },
    () => { /* socket destroyed by LineReader */ }
  )

  em.send = (msg) => send(socket, msg)
  // Fix-round (2026-09-22, lan-sync-9): close() used to end()+destroy() in the same tick —
  // frames still in the user-space/kernel write buffer (e.g. the round's final ack) were
  // DISCARDED, the peer's watermark never advanced, and the next round re-pushed the whole window. end() alone flushes buffered frames + FIN; destroy() runs only after the flush completes (socket 'close'), an already-dead socket, or a 1s cap so a stalled peer can never hold close() open.
  em.close = () => new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      try { socket.destroy() } catch { /* already dead */ }
      resolve()
    }
    const cap = setTimeout(finish, 1000)
    cap.unref?.()
    socket.once('close', () => { clearTimeout(cap); finish() })
    try {
      if (!socket.writable || socket.destroyed) finish()
      else socket.end(() => { /* flushed: 'close' fires right after and resolves */ })
    } catch { finish() }
  })
  em.on = em.on.bind(em)
  em._socket = socket
  return em
}

module.exports = { createLanServer, connect, send, wireConnection, flushThenDestroy, PAIR_FLUSH_CAP_MS, ProtocolError, PROTO_VER, MIN_PROTO_VER, DEFAULT_PORT, resolveSyncPort, MAX_LINE_BYTES, PRE_AUTH_LINE_BYTES, PAIR_CONFIRM_TIMEOUT_MS, AUTH_IDLE_TIMEOUT_MS, PRE_AUTH_MAX_LIFE_MS, cleanDeviceName, LINE_BUFFER_BUDGET_BYTES, __setLineBufferBudget, ownAppVersion, __resetOwnAppVersionForTests }
