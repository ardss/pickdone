/* Pairing / unpair IPC op bodies, extracted from lan-sync-bootstrap.js (2026-09-27 structure
 * size ratchet). Same injected-deps pattern as lan-sync/paired-peers.js: the bootstrap's
 * swappable module-level `state` (via getState) still applies, so __test.setState keeps working.
 * Registration stays in the bootstrap's registerOps (cli/check-command-bus.cjs anchors the
 * sync-conflict-backups spread there); only the handler bodies moved. */
const { generatePairingSecret, derivePairingCode } = require('../../../shared/sync-core/pairing.mjs')

module.exports = ({ getState, settingGet, settingPut, busWrite, getSettingsPayload, ensureIdentity,
  stopSync, startSync, runRound, persistPeerWatermarks, persistPairedPeer, removePairedPeer, loadPairedPeers,
  restartSync, // S5: the ONE fail-closed restart path (bootstrap) — awaited everywhere below
  manualPeers, loadPeerWatermarks, notifyRenderers, emitSyncEvent,
  K_PAIRING_SECRET, K_DEVICE_NAME, K_MANUAL_PEERS, K_PEER_WATERMARKS, K_ENABLED,
  K_PEER_ALIAS_PREFIX, PAIRING_CODE_TTL_MS, DEFAULT_PORT, log }) => {
  /* ---------- P1-3 (2026-09-19 UX review): unpair a device ---------- */
  /** F1/F2 (2026-11-11 real two-machine acceptance): BOTH initiator pairing ops restart the
   *  node BEFORE persisting the fresh per-pair secret, so the restarted node's live peer entry
   *  still holds the STALE secret — the post-pair round dialed with it, the peer's server
   *  answered auth-failed, and the dialer entered the TERMINAL unpaired state ("re-pair
   *  required") immediately after a SUCCESSFUL re-pair. Inbound/backlog then stayed dead until
   *  a manual sync disable/enable. Fix: after the persist, install the fresh secret into the
   *  live entry (addPeer) and clear that peer's terminal flag + poll backpressure
   *  (node.onPairSuccess) so the kicked post-pair round dials with the RIGHT secret. */
  function tellLiveNodePaired (deviceId, name, host, port, secret) {
    try {
      const state = getState()
      if (!state.node || !deviceId) return
      if (typeof state.node.addPeer === 'function') {
        state.node.addPeer({ deviceId, name: name || undefined, host: host || undefined, port, secret })
      }
      if (typeof state.node.onPairSuccess === 'function') state.node.onPairSuccess(deviceId)
    } catch (e) { log.warn('[LanSync] live-node pair refresh failed:', e && e.message) }
  }
  /**
   * Remove a paired device: drop its manual peer record + push watermark and REVOKE the shared
   * pairing secret. Documented consequence (surfaced in the confirm dialog): pairing uses a single
   * shared secret, so rotating it disconnects EVERY previously paired device — the unpaired peer's
   * authenticated hello now fails (peer-unauthorized = syncing with it is paused) and both sides
   * must re-pair to resume.
   */
  async function syncUnpairPeerOp (p) {
    const state = getState()
    const deviceId = String((p && p.deviceId) || '').trim()
    if (!deviceId) throw new Error('syncUnpairPeer: deviceId is required')
    if (!state.node) throw new Error('syncUnpairPeer: sync is not enabled')
    // W41-F2 (P3): resolve EVERY candidate host:port this deviceId dialled, from TWO sources —
    // the live node status AND the persisted paired-peer record (loadPairedPeers). The old
    // status-only resolution broke when the peer was OFFLINE at unpair time: no live peer row,
    // so the manual-peer record (keyed by host:port) survived and restorePeers kept dialling a
    // revoked, now-unauthorized address after every restart. The paired record persists the
    // peer's last known address, so it covers the offline case (falls back to no-op when even
    // the record is missing — nothing to clean).
    const addrTargets = []
    const pushTarget = (h, pt) => {
      const host = String(h || '').trim()
      const port = Number(pt) || DEFAULT_PORT
      if (host && !addrTargets.some(t => t.host === host && t.port === port)) addrTargets.push({ host, port })
    }
    try {
      const peer = (state.node.getStatus().peers || []).find(x => x && x.deviceId === deviceId)
      if (peer) pushTarget(peer.host, peer.port)
    } catch { /* status read is best-effort; the rest still applies */ }
    try {
      const rec = (typeof loadPairedPeers === 'function' ? loadPairedPeers() : {})[deviceId]
      if (rec && rec.host) pushTarget(rec.host, rec.port)
    } catch (e) { log.warn('[LanSync] unpair: paired-record address lookup failed:', e && e.message) }
    for (const t of addrTargets) {
      const rest = manualPeers().filter(x => !(x.host === t.host && Number(x.port) === t.port))
      if (rest.length !== manualPeers().length) settingPut(K_MANUAL_PEERS, JSON.stringify(rest))
      try { state.node.removePeer(String('manual-' + t.host + ':' + t.port)) } catch { /* older nodes: entry dies with the next restart */ }
    }
    // Round-1 P0: drop the persisted paired-peer record too (it keyed the stale address the manual
    // record mirrored); re-pairing then starts from a clean table instead of merging into it.
    removePairedPeer(deviceId)
    // D19-DOM1 (2026-10-02): the removed peer's `tomatoRunAnnounce.<deviceId>` meta row is
    // immortal otherwise — unpair never touched it, the Meta GC had no family rule for it, and
    // the ids map in tomato-announce pruned only after a value read went dead. Delete the row
    // here (best-effort; peers hear about the removal via their own unpair/notify path).
    try { busWrite('deleteMeta', require('../tomato-announce').keyFor(deviceId)) } catch (e) { log.warn('[LanSync] announce row drop failed:', e && e.message) }
    // Drop the per-peer push watermark (a stale watermark must not survive a revoked pairing).
    // S3 (2026-10-03): revocation goes through the watermark store, not a bare point-delete —
    // the id is marked REVOKED (and persisted), so the in-flight ack path (client-round's
    // peerProgress.set into the same Map while stopSync awaits n.stop()) and stopSync's
    // whole-map settle-point flush are filtered at the store and cannot resurrect the deleted
    // watermark into the settings row. Cleared only by a real pairing (persistPairedPeer).
    try {
      if (state.peerWatermarks && typeof state.peerWatermarks.revoke === 'function') {
        state.peerWatermarks.revoke(deviceId)
        persistPeerWatermarks()
      } else {
        // Legacy map (pre-store tests/hosts): plain point-delete as before.
        const wm = loadPeerWatermarks()
        if (wm[deviceId] != null) {
          delete wm[deviceId]
          settingPut(K_PEER_WATERMARKS, JSON.stringify(wm))
          if (state.peerWatermarks && typeof state.peerWatermarks.delete === 'function') state.peerWatermarks.delete(deviceId)
        }
      }
    } catch (e) { log.warn('[LanSync] watermark drop failed:', e.message) }
    // Revoke the shared secret: the removed peer (and any other existing peer) can no longer
    // authenticate until re-paired. Restart so the node advertises/authenticates with the new one.
    settingPut(K_PAIRING_SECRET, generatePairingSecret())
    state.pairingCode = null
    // P1-4 (2026-09-19 data-safety round): best-effort tell the unpaired peer while a connection
    // may still be live — it can then forget OUR peer record and enter its terminal unpaired
    // state instead of auth-retrying forever. Never blocks the unpair flow. Round-1 P0: guard the
    // method existence (a stale/older node reference threw `notifyUnpaired is not a function`).
    if (state.node && typeof state.node.notifyUnpaired === 'function') {
      try { const notified = state.node.notifyUnpaired(deviceId); log.info('[LanSync] unpaired notify to', deviceId, notified ? 'delivered' : 'no live connection (peer will discover via auth rejection)') } catch (e) { log.warn('[LanSync] unpaired notify failed:', e.message) }
    }
    // S5: the restart owns the fail-closed contract — only restart while sync is enabled, and a
    // failed bind rolls K_ENABLED back to false and REJECTS (never enabled-with-node-null).
    await restartSync({ preserveEnabled: settingGet(K_ENABLED) === true })
    notifyRenderers('peer-unpaired')
    emitSyncEvent('peer-unpaired', { deviceId, host: addrTargets.length ? addrTargets[0].host : null })
    log.info('[LanSync] unpaired', deviceId, '- shared secret revoked (all peers must re-pair)')
    return { ...getSettingsPayload(), unpaired: deviceId }
  }

  /* ---------- beta.41: forget one stale peer record WITHOUT touching the shared secret ---------- */
  /** Why this exists: `sync unpair` rotates the single shared pairing secret, so ONE dead record
   *  could only be removed by disconnecting every real device. The record left behind by an old
   *  dev instance (203.0.113.9:58472, state=hibernating, pending=324) then re-dialled on every
   *  round: ECONNREFUSED in the log forever, and neither the Device Center nor the CLI could drop
   *  just it. `forget` is unpair's bookkeeping — manual-peer mirror, paired record, tomato-announce
   *  row, push watermark — minus the three steps that hurt healthy devices: no secret rotation, no
   *  node restart, no notifyUnpaired (there is nobody left to notify). */
  async function syncForgetPeerOp (p) {
    const state = getState()
    const deviceId = String((p && p.deviceId) || '').trim()
    if (!deviceId) throw new Error('syncForgetPeer: deviceId is required')
    // Unlike unpair this is legal with sync disabled: cleaning a record must not require a live node.
    let host = null
    let port = null
    try {
      const peer = (state.node && state.node.getStatus().peers || []).find(x => x && x.deviceId === deviceId)
      if (peer) { host = peer.host; port = peer.port }
    } catch { /* status read is best-effort; the persisted record still goes */ }
    if (host && state.node) {
      const rest = manualPeers().filter(x => !(x.host === host && Number(x.port) === Number(port)))
      settingPut(K_MANUAL_PEERS, JSON.stringify(rest))
      try { state.node.removePeer(String('manual-' + host + ':' + port)) } catch { /* older nodes */ }
    }
    if (state.node) { try { state.node.removePeer(deviceId) } catch { /* older nodes */ } }
    removePairedPeer(deviceId)
    try { busWrite('deleteMeta', require('../tomato-announce').keyFor(deviceId)) } catch (e) { log.warn('[LanSync] announce row drop failed:', e && e.message) }
    try {
      if (state.peerWatermarks && typeof state.peerWatermarks.revoke === 'function') {
        state.peerWatermarks.revoke(deviceId)
        persistPeerWatermarks()
      } else {
        const wm = loadPeerWatermarks()
        if (wm[deviceId] != null) {
          delete wm[deviceId]
          settingPut(K_PEER_WATERMARKS, JSON.stringify(wm))
          if (state.peerWatermarks && typeof state.peerWatermarks.delete === 'function') state.peerWatermarks.delete(deviceId)
        }
      }
    } catch (e) { log.warn('[LanSync] watermark drop failed:', e.message) }
    notifyRenderers('peer-unpaired') // same refresh signal: the card must disappear
    emitSyncEvent('peer-unpaired', { deviceId, host })
    log.info('[LanSync] forgot peer', deviceId, '- shared secret kept (no other device is affected)')
    return { ...getSettingsPayload(), forgotten: deviceId }
  }

  const syncPairWithCode = async p => {
    const state = getState()
    const code = String((p && p.code) || '').trim()
    if (!/^\d{6}$/.test(code)) throw new Error('syncPairWithCode: 6-digit code required')
    if (!state.node) throw new Error('syncPairWithCode: sync is not enabled')
    const r = await state.node.pairWith(p && p.deviceId || undefined, code)
    // F1 (2026-09-28 drill): the global secret is still adopted as a LEGACY fallback, but the
    // per-pair secret now lives in the peer record — a later pairing must not invalidate this one.
    // D19-DOM1 (2026-10-02): "adopted as fallback" used to mean OVERWRITTEN on EVERY successful
    // pairing — transport auth resolves `secretFor(claimed) || pairingSecret`, so a legacy peer
    // still authenticating against the OLD global secret was terminally un-paired by the next
    // pairing of an unrelated device. The global secret is now mint-once: only adopted when
    // absent (first pairing on a fresh install); later pairings keep it (rotation stays the
    // unpair flow's job — syncUnpairPeerOp below — which is the documented revoke point).
    if (!settingGet(K_PAIRING_SECRET)) settingPut(K_PAIRING_SECRET, String(r.secret))
    log.info('[LanSync] paired with peer', r.peer && r.peer.deviceId, '- shared secret adopted, restarting node')
    state.pairingCode = null // consumed; issue a fresh code on next click
    // F4 #6 (2026-10-21): persist AFTER the restart succeeds. The old order persisted the paired
    // peer BEFORE restartSync, so a failed bind left a half-success the UI reported as a failure:
    // pairing rejected on screen, but the peer record was already on disk (and the OTHER side was
    // fully paired) — a "ghost" pairing invisible in the settings UI. Fail-closed now: a restart
    // failure persists NOTHING and rejects with a structured code carrying the true cross-side
    // state (the peer may already show us as paired) so the user can re-pair knowingly.
    // (The legacy global-secret adoption above stays before the restart on purpose: it is a
    // fallback secret for pre-F1 peers, inert without a persisted peer record.)
    // R7 P0 fix (2026-11-13 real two-machine drill): persist BEFORE the restart. restorePeers()
    // inside startSync is the only registration path observed to actually reach the live node —
    // with persist AFTER the restart (the old order), the initiator's freshly restarted node
    // missed the just-paired peer entirely (rounds ran targets=0 until the next FULL app
    // restart; repro'd twice on physical Windows A/B, beta.29). Fail-closed F4 #6 is preserved
    // by rolling the just-written record back when the restart fails, so a failed bind still
    // persists NOTHING and rejects with the same structured code as before.
    const peerRec = r.peer && r.peer.deviceId
      ? { deviceId: r.peer.deviceId, name: r.peer.name, host: r.peer.host, port: r.peer.port, secret: r.secret }
      : null
    if (peerRec) persistPairedPeer(peerRec)
    try {
      // S5: awaited + fail-closed — a bind failure after pairing surfaces to the renderer as a
      // rejected pairing op with sync OFF, not as a silent dead toggle.
      await restartSync({ preserveEnabled: true })
    } catch (e) {
      if (peerRec) { try { removePairedPeer(peerRec.deviceId) } catch { /* rollback best-effort */ } }
      const err = new Error('syncPairWithCode: pairing accepted by the peer but the node restart failed — NOT persisted locally (the peer may already show this device as paired): ' + ((e && e.message) || e))
      err.code = 'PAIR_RESTART_FAILED_NOT_PERSISTED'
      throw err
    }
    // Belt-and-braces: on the restored node the peer is already present (restorePeers); this
    // also covers any restart implementation that does not hydrate from the persisted table.
    if (peerRec) tellLiveNodePaired(peerRec.deviceId, peerRec.name, peerRec.host, peerRec.port, peerRec.secret)
    // D2 fix (2026-10-21): the fire-and-forget round used to have NO catch — a rejected round
    // (transport dead right after pairing) surfaced as an unhandled promise rejection.
    Promise.resolve().then(runRound).then(persistPeerWatermarks).catch(e => log.warn('[LanSync] post-pair first round failed:', e && e.message))
    return { ...getSettingsPayload(), peer: r.peer }
  }

  // Two-way confirmed pairing: respond to the pending inbound pair-request (from syncEvent
  // 'pair-request'). The transport's 60s timer already auto-rejects on silence.
  const syncPairRespond = p => {
    const state = getState()
    const accept = !!(p && p.accept)
    const info = state.pendingPair
    state.pendingPair = null
    if (!info || typeof info.respond !== 'function') return { ok: false, error: 'no pending pair request' }
    try { info.respond(accept) } catch (e) { log.warn('[LanSync] pair respond failed:', e.message); return { ok: false, error: e.message } }
    log.info('[LanSync] inbound pair request', accept ? 'accepted' : 'rejected', 'from', info.host)
    return { ok: true, accept }
  }

  // Two-way confirmed pairing: dial the peer and ask. Resolves once the peer's human accepts
  // (secret adopted like syncPairWithCode, node restarted, first round kicked off); rejects on
  // pair-reject / timeout, with the syncEvent 'pair-rejected' already emitted by the node.
  const syncPairRequest = async p => {
    const state = getState()
    const host = String((p && p.host) || '').trim()
    const port = Number.isInteger(p && p.port) ? p.port : DEFAULT_PORT
    if (!host || !/^[.:\w-]+$/.test(host)) throw new Error('syncPairRequest: host is required')
    if (!state.node) throw new Error('syncPairRequest: sync is not enabled')
    const r = await state.node.requestPair(host, port)
    // F1: legacy global adoption stays as fallback; the per-pair secret is persisted in the
    // peer record (deviceId comes back in the pair-accept since this flow has no discovered peer).
    // D19-DOM1: mint-once contract (see syncPairWithCode above) — an existing global secret is
    // PRESERVED so legacy global-secret peers keep authenticating across new pairings.
    if (!settingGet(K_PAIRING_SECRET)) settingPut(K_PAIRING_SECRET, String(r.secret))
    log.info('[LanSync] two-way pairing accepted by', host, '- shared secret adopted, restarting node')
    // R7 P0 fix (2026-11-13): same persist-before-restart + rollback-on-failure contract as
    // syncPairWithCode above — restorePeers() at restart is the proven live-node registration
    // path; the post-restart tellLiveNodePaired alone was observed swallowed on real A/B
    // (initiator rounds ran targets=0 until the next full app restart).
    const rec = r.deviceId ? { deviceId: r.deviceId, host: r.host, port: r.port, secret: r.secret } : null
    if (rec) persistPairedPeer(rec)
    // F4 #6 / S5 fail-closed: a failed bind must leave NOTHING persisted — the just-written
    // record is rolled back here, keeping the old "NOT persisted locally" contract intact.
    try {
      // S5: awaited + fail-closed (same contract as syncPairWithCode above).
      await restartSync({ preserveEnabled: true })
    } catch (e) {
      if (rec) { try { removePairedPeer(rec.deviceId) } catch { /* rollback best-effort */ } }
      const err = new Error('syncPairRequest: pairing accepted by ' + host + ' but the node restart failed — NOT persisted locally (the peer may already show this device as paired): ' + ((e && e.message) || e))
      err.code = 'PAIR_RESTART_FAILED_NOT_PERSISTED'
      throw err
    }
    if (rec) tellLiveNodePaired(rec.deviceId, undefined, rec.host, rec.port, rec.secret)
    // D2 fix (2026-10-21): same catch contract as syncPairWithCode above.
    Promise.resolve().then(runRound).then(persistPeerWatermarks).catch(e => log.warn('[LanSync] post-pair first round failed:', e && e.message))
    return { ...getSettingsPayload(), host: r.host, port: r.port }
  }

  // Round-2 P1: machine-local per-peer display alias for Device Center (sync.peerAlias.<id>).
  const syncSetPeerAlias = p => {
    const deviceId = String((p && p.deviceId) || '').trim()
    if (!deviceId) throw new Error('syncSetPeerAlias: deviceId is required')
    const alias = String((p && p.alias) || '').trim().slice(0, 40)
    const key = K_PEER_ALIAS_PREFIX + deviceId
    if (alias) settingPut(key, alias)
    else busWrite('settingsRowDelete', { key }) // empty string clears the alias
    return { deviceId, alias: alias || null }
  }

  const syncGetPairingCode = () => {
    const state = getState()
    const secret = settingGet(K_PAIRING_SECRET)
    if (!secret) return { code: null, expiresAt: 0 }
    if (state.pairingCode && state.pairingCode.expiresAt > Date.now()) return state.pairingCode
    const { deviceId } = ensureIdentity()
    const expiresAt = Date.now() + PAIRING_CODE_TTL_MS
    state.pairingCode = { code: derivePairingCode(secret, deviceId + ':' + expiresAt), expiresAt }
    return state.pairingCode
  }

  const syncSetName = async p => {
    const name = String((p && p.name) || '').trim().slice(0, 40)
    if (!name) throw new Error('syncSetName: name is required')
    settingPut(K_DEVICE_NAME, name)
    if (getState().node) { // advertising payload carries the name: restart to re-broadcast
      // S5: the restart is awaited and fail-closed — a bind failure rolls sync OFF and rejects
      // the rename op instead of reporting enabled with a dead node.
      await restartSync({ preserveEnabled: settingGet(K_ENABLED) === true })
    }
    return getSettingsPayload()
  }

  return { syncUnpairPeerOp, syncForgetPeerOp, syncPairWithCode, syncPairRespond, syncPairRequest, syncSetPeerAlias, syncGetPairingCode, syncSetName }
}
