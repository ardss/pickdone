/* CLI sync command channel (2026-09-21, feat/cli-sync-pair).
 *
 * Mirrors the cliTomatoCmd pattern one-for-one: the CLI process writes a JSON command into the
 * machine-local meta slot `cliSyncCmd` (seq-deduped via the atomic `nextCliSyncSeq` counter), the
 * App's external-write DB watcher polls it, and this handler dispatches into the SAME db-sync-ops
 * registry the renderer's Device Center uses (syncGetStatus / syncPairRequest / syncPairRespond /
 * syncPairWithCode / syncUnpairPeer / syncGetPairingCode) — no parallel pairing logic, the CLI can
 * never drift from the UI's capability surface. The receipt is written back to the machine-local
 * meta slot `cliSyncState` ({seq, ok, ...}) and the CLI polls for `state.seq === cmd.seq`.
 *
 * Contract notes:
 *  - seq is consumed BEFORE handling (same trade-off as cliTomato: a crash mid-pair loses that one
 *    command; a retry with a fresh seq always works). Long-running commands (pair waits up to the
 *    transport's 60s confirm window) do NOT block later commands: each seq is answered
 *    independently, so `sync status` stays responsive while a pair is in flight.
 *  - `pair-respond` mirrors the renderer contract exactly: with a pending inbound request it calls
 *    syncPairRespond({accept}); with no pending request an explicit 6-digit --code falls back to
 *    the manual code flow (syncPairWithCode) so either side of the pair can be scripted headless.
 *  - Receipt writes go through the plain setMeta statement (no separate oplog surface), matching
 *    cliTomatoState; both meta keys are machine-local (sync-apply.js isMachineLocalMetaKey).
 */
// 2026-09-28 r2: the abandon/seed policy (TTL constant + fresh-vs-stale decision) moved to the
// shared cli-slot-policy.js — it was previously duplicated with external-db-watch.js (constant
// defined twice, kept in sync only by this comment). Same module now also backs the runtime
// TTL abandon in fix-util.tryForwardTomatoCmd, so all three consumers share one definition.
const { seedSlotWatermark, isStaleSlotCmd } = require('./cli-slot-policy')

function createSyncCmdHandler ({ dispatch, setMeta, log, getMeta, deleteMeta, isLocked = null }) {
  // Round-1 P0 (2026-09-21): lastSeq used to start at 0 per process, so a cliSyncCmd slot that
  // survived the previous app run (e.g. an old `unpair`) was REPLAYED on every restart — the
  // secret rotated and the peer silently dropped. Seed the watermark from the persisted
  // `cliSyncSeq` counter (every command consumed a seq, so anything still in the slot is
  // <= counter = already handled), and delete the slot after handling so a crashed/closed app
  // cannot re-execute it either.
  // Round-2 P1 (2026-09-21): seeding from the counter alone could DROP a queued command — the CLI
  // consumes a seq BEFORE the app writes the slot, so a crash between slot-write and handle left
  // cmd.seq === counter, which the counter watermark then skipped forever. When the slot holds a
  // command at exactly the counter, seed the watermark from THE SLOT (counter - 1) so the command
  // is handled once; clearHandledSlot then deletes it, so a second restart (slot gone) seeds from
  // the counter again and nothing re-executes.
  // 2026-09-28: only for a FRESH queued command (see cli-slot-policy.seedSlotWatermark) — an
  // abandoned waitForSyncAck timeout (APP_NOT_RUNNING) must not replay an unpair days later.
  let lastSeq = 0
  try {
    lastSeq = seedSlotWatermark({
      counter: Number(typeof getMeta === 'function' ? getMeta('cliSyncSeq') : 0) || 0,
      slotRaw: typeof getMeta === 'function' ? getMeta('cliSyncCmd') : null,
      now: Date.now(),
      onAbandon: (queued) => {
        try {
          if (typeof deleteMeta === 'function') {
            const cur = JSON.parse(getMeta('cliSyncCmd') || 'null')
            if (cur && Number(cur.seq) === Number(queued.seq)) deleteMeta('cliSyncCmd')
          }
        } catch { /* best-effort cleanup */ }
      },
    })
  } catch { lastSeq = Number(typeof getMeta === 'function' ? getMeta('cliSyncSeq') : 0) || 0 }
  const clearHandledSlot = async (cmd) => {
    try {
      if (typeof deleteMeta !== 'function' || typeof getMeta !== 'function') return
      const cur = JSON.parse(getMeta('cliSyncCmd') || 'null')
      // Compare-and-delete: only clear the slot when it STILL holds the command we just
      // handled — a newer command must never be eaten by an older handler's cleanup.
      // 2026-11-03 (W31 P2): await the delete so an awaited caller observes the slot as
      // durably gone when this resolves (an unawaited async delete left the exit-replay window).
      if (cur && Number(cur.seq) === Number(cmd.seq)) await deleteMeta('cliSyncCmd')
    } catch (e) { log.warn('[CLI] sync slot cleanup failed:', e.message) }
  }
  const respond = (seq, payload) => {
    try { setMeta('cliSyncState', JSON.stringify({ seq, at: Date.now(), ...payload })) } catch (e) { log.warn('[CLI] sync receipt write failed:', e.message) }
  }
  // W72-F2 (2026-11-21): secret-minting / pairing-mutating CLI commands are gated on the security
  // lock, same caliber as the tomato channel (fix-util.tryForwardTomatoCmd returns untouched while
  // isLocked()). Read-only status (status / relay-status) stays OPEN per the documented headless-
  // pairing rationale (external-db-watch.js: the lock only gates todo-db:call IPC and must not
  // wedge monitoring of an idle machine). Locked behavior: consume the seq and write an explicit
  // { ok:false, error:'app-locked' } receipt — the CLI's waitForSyncAck surfaces it and the user
  // retries after unlocking (silently dropping the slot would hang the CLI forever).
  // W95 FB (2026-12-05 P2): the lock gate covered only the pairing/secret-minting commands, but
  // state-mutating transport actions escaped while locked: set-enabled (flips the LAN listener/
  // mDNS/transport lifecycle — same caliber as relay-enable), relay-disable, relay-forget and
  // relay-sync (pushes the whole DB on demand). The documented carve-out exempts READ-ONLY
  // status queries only (status / relay-status stay open below); every mutating action is gated.
  const LOCKED_BLOCKED_ACTIONS = new Set([
    'pairing-code', 'pair', 'pair-respond', 'relay-enable', 'unpair',
    'set-enabled', 'relay-disable', 'relay-forget', 'relay-sync',
  ])
  async function handle (cmd) {
    const { action, seq } = cmd
    try {
      if (LOCKED_BLOCKED_ACTIONS.has(action) && typeof isLocked === 'function' && isLocked()) {
        return respond(seq, { ok: false, action, error: 'app-locked: unlock the App and retry' })
      }
      if (action === 'status') return respond(seq, { ok: true, action, status: dispatch('syncGetStatus') })
      if (action === 'pairing-code') return respond(seq, { ok: true, action, code: dispatch('syncGetPairingCode') })
      if (action === 'pair') {
        const status = await dispatch('syncPairRequest', { host: cmd.host, port: cmd.port })
        return respond(seq, { ok: true, action, status })
      }
      if (action === 'pair-respond') {
        const pending = dispatch('syncGetStatus').pendingPair
        if (pending) {
          const result = dispatch('syncPairRespond', { accept: cmd.accept !== false })
          if (!result || result.ok === false) return respond(seq, { ok: false, action, error: (result && result.error) || 'pair-respond failed' })
          return respond(seq, { ok: true, action, result })
        }
        if (cmd.code && /^\d{6}$/.test(String(cmd.code))) {
          const result = await dispatch('syncPairWithCode', { code: String(cmd.code) })
          return respond(seq, { ok: true, action, result })
        }
        return respond(seq, { ok: false, action, error: 'no pending pair request and no 6-digit --code given' })
      }
      if (action === 'unpair') {
        const result = dispatch('syncUnpairPeer', { deviceId: cmd.deviceId })
        return respond(seq, { ok: true, action, result })
      }
      // beta.41: record-only cleanup for a peer that no longer exists. Distinct from unpair on
      // purpose — unpair rotates the shared secret and disconnects EVERY device, which is exactly
      // what you cannot do to get rid of one dead dev-instance record.
      if (action === 'forget') {
        const result = await dispatch('syncForgetPeer', { deviceId: cmd.deviceId })
        return respond(seq, { ok: true, action, result })
      }
      // 2026-10-09 real-device drill: enable/disable the LAN-sync node headlessly — the only
      // pre-existing paths were the settings UI (needs the window driven) and nothing at all
      // for SSH/CLI hosts. Same dispatch the settings toggle uses, so lifecycle (start/stop
      // listening, mDNS advertise) is owned by the bootstrap exactly as in the UI path.
      if (action === 'set-enabled') {
        const result = await dispatch('syncSetEnabled', { enabled: cmd.enabled !== false })
        return respond(seq, { ok: true, action, result, status: dispatch('syncGetStatus') })
      }
      // 2026-10-11 (journey-relay): OPTIONAL relay transport over the SAME registry —
      // relayGetStatus/relaySetEnabled/relaySyncNow/relayForget are registered by
      // relay-sync-bootstrap next to the LAN-sync ops, so the CLI can drive the remote
      // transport headlessly exactly like the LAN node (SSH hosts, three-machine drills).
      // The E2E root key may be injected (--root-key) to simulate shared-account pairing;
      // when omitted the adapter generates one on first enable (single-device posture).
      if (action === 'relay-status') {
        return respond(seq, { ok: true, action, status: dispatch('relayGetStatus') })
      }
      if (action === 'relay-enable') {
        const payload = { enabled: true, account: cmd.account, baseUrl: cmd.baseUrl }
        if (cmd.rootKey) payload.rootKey = cmd.rootKey // absent = the adapter generates one
        if (cmd.enrollment) payload.enrollment = cmd.enrollment // operator-issued registration secret
        const result = await dispatch('relaySetEnabled', payload)
        return respond(seq, { ok: true, action, result })
      }
      if (action === 'relay-disable') {
        const result = await dispatch('relaySetEnabled', { enabled: false })
        return respond(seq, { ok: true, action, result })
      }
      if (action === 'relay-sync') {
        const result = await dispatch('relaySyncNow')
        return respond(seq, { ok: true, action, result })
      }
      if (action === 'relay-forget') {
        const result = await dispatch('relayForget')
        return respond(seq, { ok: true, action, result })
      }
      return respond(seq, { ok: false, action, error: 'unknown cliSyncCmd action: ' + action })
    } catch (e) {
      respond(seq, { ok: false, action, error: String((e && e.message) || e) })
    }
  }
  /** Called on every external-write poll tick with the raw cliSyncCmd meta value (may be null). */
  function forward (raw) {
    let cmd = null
    let parseFailed = false
    try { cmd = raw ? JSON.parse(raw) : null } catch { parseFailed = true }
    // D6 P2 (2026-09-21): a non-empty but unparseable (or seq-less) slot value used to be
    // silently swallowed — the CLI had already consumed its seq, so no receipt ever arrived
    // and `cli sync` waited forever. A poisoned slot must be compare-and-deleted (only when
    // the meta value is STILL the payload we just failed on — a newer valid command must
    // never be eaten) so the next poll starts clean and the CLI gets an error receipt.
    if (parseFailed || (cmd && !Number.isFinite(cmd.seq))) {
      if (raw != null && String(raw).length) {
        log.warn('[CLI] cliSyncCmd slot held an unparseable payload, clearing it:', String(raw).slice(0, 120))
        // No error receipt is possible: the payload carries no usable seq to receipt against
        // (a seq-0 receipt would desync the CLI's state polling). Clearing the slot unblocks
        // the next poll; the CLI's own timeout reports the failure.
        try {
          if (typeof deleteMeta === 'function' && typeof getMeta === 'function' && getMeta('cliSyncCmd') === raw) deleteMeta('cliSyncCmd')
        } catch (e) { log.warn('[CLI] poisoned slot cleanup failed:', e.message) }
      }
      return
    }
    if (!cmd || cmd.seq <= lastSeq) return
    lastSeq = cmd.seq
    // 2026-09-28 r5: runtime TTL abandon, same policy as the seed above and as
    // fix-util.tryForwardTomatoCmd (2026-09-28 r2). A STAMPED command (at > 0) older than
    // CLI_SLOT_ABANDON_TTL_MS (predicate shared from cli-slot-policy.isStaleSlotCmd, r6) was
    // already given up on by the CLI — waitForSyncAck (15s) long expired with APP_NOT_RUNNING —
    // so executing it when the window/poll recovers would fire it long after its writer quit
    // (e.g. an unpair rotating the pairing secret → the peer silently drops). Consume WITHOUT
    // executing: seq advances (no replay), the slot is compare-and-deleted via clearHandledSlot
    // (a newer command is never eaten), no receipt is written (the CLI is not polling this seq
    // anymore). A command WITHOUT an `at` stamp keeps execute-once semantics.
    if (isStaleSlotCmd(cmd, Date.now())) {
      log.warn('[CLI] cliSyncCmd abandoned stale command (CLI already reported APP_NOT_RUNNING), seq:', cmd.seq, 'action:', cmd.action)
      Promise.resolve(clearHandledSlot(cmd)).catch(() => {})
      return
    }
    // Slot cleanup after handling (see clearHandledSlot): no restart replay of a handled command.
    // 2026-11-03 (W31 P2): the clear used to be fire-and-forget (`finally(() => { clear(cmd) })`),
    // so an app exit between the receipt write and the async deleteMeta landing left the slot
    // persisted — the next startup's slot seed REPLAYED an already-executed command (an unpair
    // replay re-rotates the pairing secret, non-idempotent). Await the delete inside finally AND
    // return the chain so poll callers that await `forward` block until the slot is durably gone;
    // callers that don't await keep their old fire-and-forget behavior.
    return Promise.resolve(handle(cmd)).finally(async () => { await clearHandledSlot(cmd) })
  }
  return { forward }
}

module.exports = { createSyncCmdHandler }
