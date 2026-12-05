/** Quit-flush ack handshake state (extracted 2026-09-11 so the handshake is unit-testable — the
 *  wiring in index.js runs inside Electron where no plain-node test can reach it). Pure state
 *  machine: one round per quit attempt, token-guarded so acks from an aborted previous round can
 *  never satisfy the current one, sender-deduped, and "zero live windows" takes the fast path. */
/** P3 fix (2026-09-25): token generation is a MODULE-GLOBAL monotonic source shared by every
 *  tracker instance in this process. Each tracker used to seed its own space with
 *  Math.max(token+1, Date.now()), and the app runs TWO trackers (index.js quit path +
 *  updater.js flushOnceOnReady) — both created within the same millisecond on startup start
 *  from the same value, so their token spaces collide. The ack router (index.js
 *  'app-quitting-flush-ack') tries the quit tracker first and only falls back to the updater's
 *  on failure: a colliding token made the quit tracker consume the updater round's ack (or vice
 *  versa after an aborted quit), stalling one round until its cap. One shared counter makes
 *  tokens process-unique, so a token identifies exactly one round on exactly one tracker. */
let _lastToken = 0
function nextSharedToken () {
  _lastToken = Math.max(_lastToken + 1, Date.now())
  return _lastToken
}

function createQuitAckTracker () {
  let token = 0
  const acked = new Set()
  const abandoned = new Set()
  const expectedSenders = new Set() // P2 2026-09-19: exact sender set when the caller passes ids
  let expected = 0
  let idSetRound = false // true when the round was opened with the exact sender-id array
  return {
    /** Open a new round; returns the token to broadcast.
     *  liveWindows: either a COUNT (legacy — any sender may ack) or the ARRAY of webContents ids we
     *  actually sent to. P2 2026-09-19: with the id set, an ack from a sender we never sent to
     *  (unexpected window / spoof) no longer satisfies allAcked() — only expected senders count. */
    beginRound (liveWindows, roundToken) {
      token = roundToken
      acked.clear()
      abandoned.clear()
      expectedSenders.clear()
      if (Array.isArray(liveWindows)) {
        for (const id of liveWindows) expectedSenders.add(id)
        expected = expectedSenders.size
        idSetRound = true
      } else {
        expected = liveWindows
        idSetRound = false
      }
      return token
    },
    /** Strictly increasing token generator (P2 2026-09-12): Date.now() collides within the same
     *  millisecond, and a colliding stale ack from an aborted round would then pass the token guard
     *  and satisfy the current round prematurely. Max(prev+1, now) guarantees monotonicity; since
     *  2026-09-25 the counter is shared across tracker instances (see nextSharedToken above). */
    nextToken () {
      token = nextSharedToken()
      return token
    },
    /** Record an ack; false when stale-token, sender-less, a duplicate from the same sender,
     *  abandoned this round, or — when the round was opened with an id set — from a sender
     *  outside the expected set.
     *  W67 F2 (2026-11-19): abandon/ack asymmetry — abandon() registered the sender but ack()
     *  never checked the abandoned set, so a window destroyed mid-handshake whose in-pipe ack
     *  was already queued still satisfied the round it was abandoned from (the ack landed after
     *  abandon had decremented expected, making progress()/allAcked() disagree with the
     *  abandonment). Enforced symmetrically: an abandoned sender's late ack is refused. */
    ack (t, senderId) {
      if (t !== token || senderId == null || acked.has(senderId)) return false
      if (abandoned.has(senderId)) return false
      if (expectedSenders.size > 0 && !expectedSenders.has(senderId)) return false
      acked.add(senderId)
      return true
    },
    /** P2 2026-09-12: a window destroyed between the send and its ack can never ack — without this
     *  the quit path waited out the full 2s cap every time the window closed mid-handshake. Drops the
     *  sender from the expected count (idempotent; a sender that already acked is a no-op, since its
     *  ack is what satisfies allAcked). Returns true when expected was actually decremented.
     *  W14 (2026-10-27, P3): same expected-set membership gate as ack() — without it a stale
     *  webContents id from an ABORTED previous round (destroyed after its round ended, abandon
     *  delivered into the new round) decremented the CURRENT round's expected count for senders
     *  that were never sent to, driving expected to 0 and satisfying allAcked() prematurely
     *  (truncating the 2s flush window before the real windows acked).
     *  W21 (2026-10-30, P3): the W14 gate only covered id-set rounds. In the legacy COUNT form
     *  (beginRound(n)) expectedSenders is empty, so ANY senderId — including a stale id from an
     *  aborted round that was never part of this count — still decremented expected, driving it
     *  to 0 with zero real acks. Audit of both callers (index.js before-quit passes the
     *  liveWindows id array; updater.js runFlushRound passes the `senders` array it just sent
     *  to) confirms NO caller uses the count form anymore, so abandon in a count round is by
     *  definition a stale/unknown sender: warn loudly and refuse (no decrement). */
    abandon (senderId) {
      if (senderId == null || abandoned.has(senderId)) return false
      if (!idSetRound) {
        try { console.warn('[quit-ack] abandon() on a count-form round — no id-set membership gate exists; refusing a likely-stale sender:', senderId) } catch { /* noop */ }
        return false
      }
      if (!expectedSenders.has(senderId)) return false
      abandoned.add(senderId)
      if (acked.has(senderId)) return false
      expected = Math.max(0, expected - 1)
      return true
    },
    /** True when nobody was expected (fast path) or every live window has acked. */
    allAcked () { return expected === 0 || acked.size >= expected },
    progress () { return acked.size + '/' + expected }
  }
}

/** P2 (dw wave5 2026-09-24): the broadcast→ack→bounded-wait→flushMain loop existed twice —
 *  index.js's will-quit flush window and updater.js's flushOnceOnReady — with drifted caps
 *  (2000 vs 1500ms). Converged here. The unified cap is 2000ms (the quit-path value; the
 *  updater's early round only gains extra bound time, renderer dispatch typically finishes in
 *  far less). Lifecycle teardown (stopDbWatch/unregisterShortcuts/dbm.close/app.quit) stays in
 *  index.js — only the handshake round is shared. */
const FLUSH_ACK_CAP_MS = 2000
const POLL_MS = 50

/** Bounded wait for the current round's acks, then flushMain. Used by runFlushRound and by
 *  index.js's will-quit (which broadcasts earlier, in before-quit, together with the abandon
 *  wiring — so it only needs the wait half). Never calls flushMain twice: guard in the caller.
 *  2026-09-28: flushMain runs inside the timer callback mid-teardown — a throwing implementation
 *  used to surface as an uncaughtException that could abort teardown and trigger crashRelaunch
 *  (same per-callback try/catch convention as command-bus.runHooks). A throw is now contained
 *  and logged; the quit chain continues. */
function awaitFlushAcks ({ tracker, capMs = FLUSH_ACK_CAP_MS, pollMs = POLL_MS, flushMain, onDone }) {
  const startedAt = Date.now()
  const poll = setInterval(() => {
    if (tracker.allAcked() || Date.now() - startedAt >= capMs) {
      clearInterval(poll)
      try {
        flushMain()
      } catch (e) {
        try { console.warn('[quit-ack] flushMain threw during quit teardown:', (e && e.stack) || e) } catch { /* noop */ }
      }
      // W27 (P3): onDone gets the same containment as flushMain — it runs mid-teardown inside
      // this timer callback, and a throwing implementation (updater's round-tracker swap,
      // index.js's flush-once bookkeeping) would surface as an uncaughtException that could
      // abort teardown and trigger crashRelaunch. Same per-callback try/catch convention.
      if (onDone) {
        try {
          onDone(tracker)
        } catch (e) {
          try { console.warn('[quit-ack] onDone threw during quit teardown:', (e && e.stack) || e) } catch { /* noop */ }
        }
      }
    }
  }, pollMs)
  if (poll.unref) poll.unref()
}

/** One full flush round: broadcast 'app-quitting-flush' with a fresh token to every live window
 *  (onSend(w) hooks per-window extras), open the tracker round on the exact sender set, then
 *  wait bounded for the acks and run flushMain. Returns the round token. */
function runFlushRound ({ tracker, getWindows, flushMain, capMs, pollMs, onSend, onDone }) {
  const t = tracker || createQuitAckTracker()
  const senders = []
  const token = t.nextToken()
  for (const w of (getWindows ? getWindows() : [])) {
    try {
      if (w && !w.isDestroyed()) {
        // Renderer side: same channel + token shape for every round — the renderer flushes its
        // debounced mirrors (pending edits / pomodoro ledger), then acks 'app-quitting-flush-ack'.
        w.webContents.send('app-quitting-flush', { token })
        senders.push(w.webContents.id)
        if (onSend) onSend(w)
      }
    } catch { /* dead window */ }
  }
  t.beginRound(senders, token)
  awaitFlushAcks({ tracker: t, capMs, pollMs, flushMain, onDone })
  return token
}

module.exports = { createQuitAckTracker, runFlushRound, awaitFlushAcks, FLUSH_ACK_CAP_MS, POLL_MS }
