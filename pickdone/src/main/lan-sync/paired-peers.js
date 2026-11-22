'use strict'
/* Paired-peer table persistence + host address hygiene (Round-1 P0, 2026-09-21).
 * Extracted verbatim from lan-sync-bootstrap.js for the structure size ratchet —
 * behavior identical. Settings access and limits are injected by the bootstrap so
 * the module-level swappable `state` (tests use __test.setState) keeps working. */
module.exports = function createPairedPeers ({ settingGet, settingPut, log, isDialableHost, DEFAULT_PORT, K_PAIRED_PEERS, onPeerPersisted }) {
  /** Normalize a wire/host address to a dialable form: strip IPv4-mapped IPv6 (::ffff:a.b.c.d);
   *  return null for junk (scope-less link-local, 169.254.*, virtual ranges). */
  function normalizeHost (host) {
    let h = String(host || '').trim()
    if (h.startsWith('::ffff:')) h = h.slice(7)
    return isDialableHost(h) ? h : null
  }
  /* D15 C1 (2026-10-03): a read THROW is not the same as "never paired". The old catch{}
   * returned {} for an unreadable/locked settings table, so persistPairedPeer merged one new
   * peer into an EMPTY map and settingPut erased EVERY previously paired peer (secrets
   * included) — exactly on a busy/closed db. Now a read failure THROWS; the persist/remove
   * paths catch it and ABORT, keeping the old durable map intact. Only a genuinely empty or
   * malformed-but-readable value yields {}. */
  function loadPairedPeers () {
    let v
    try {
      v = JSON.parse(settingGet(K_PAIRED_PEERS) || '{}')
    } catch (e) {
      throw new Error('paired-peers read failed (refusing to derive a write from it): ' + (e && e.message))
    }
    return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}
  }
  /** Merge a peer record keyed by deviceId. Writes ONLY on a real change (connection events fire
   *  per dial — this must not turn into a settings-table write amplifier). Returns true when written. */
  function persistPairedPeer (entry) {
    try {
      if (!entry || !entry.deviceId || typeof entry.deviceId !== 'string') return false
      const all = loadPairedPeers()
      const prev = all[entry.deviceId] || {}
      const next = {
        deviceId: entry.deviceId,
        name: entry.name || prev.name || entry.deviceId,
        // ACTUAL TCP address first (the caller passes socket remote addresses), previous value as
        // fallback; undialable junk never overwrites a working address.
        host: normalizeHost(entry.host) || prev.host || null,
        port: (Number.isInteger(entry.port) && entry.port > 0 && entry.port <= 65535) ? entry.port : (prev.port || DEFAULT_PORT),
        pairedAt: prev.pairedAt || Date.now(),
        // Per-pair secret (2026-09-28 3-machine drill F1): the global sync.pairingSecret is
        // overwritten on every new pairing, invalidating every PREVIOUS pair. Each pair now
        // carries its own secret here; auth/dial prefer it and fall back to the global.
        secret: entry.secret || prev.secret || null,
      }
      if (prev.host === next.host && prev.port === next.port && prev.name === next.name && prev.secret === next.secret) return false
      all[entry.deviceId] = next
      settingPut(K_PAIRED_PEERS, JSON.stringify(all))
      // S3 (2026-10-03): a successful persist for a deviceId is the REAL pairing event — it is
      // the ONLY thing allowed to clear that id's watermark revocation (the unpair/recovery
      // revocation set lives in the watermark store; wiring lives in the bootstrap closure).
      if (typeof onPeerPersisted === 'function') { try { onPeerPersisted(entry.deviceId) } catch { /* reinstatement must never fail the persist */ } }
      return true
    } catch (e) { log.warn('[LanSync] paired-peer persist failed:', e.message); return false }
  }
  /** W44 F3-3 (P3): the write failure used to be swallowed — the caller believed the pair was
   *  revoked while the durable record (and its per-pair secret) survived, re-authenticating
   *  after a restart with NO trace. Returns true when the table no longer holds the peer
   *  (removed, or never present), FALSE on a failed read/write so the caller can surface the
   *  failure (syncEvent / Device Center). */
  function removePairedPeer (deviceId) {
    try {
      const all = loadPairedPeers()
      if (all[deviceId]) { delete all[deviceId]; settingPut(K_PAIRED_PEERS, JSON.stringify(all)) }
      return true
    } catch (e) { log.warn('[LanSync] paired-peer remove failed:', e.message); return false }
  }
  return { normalizeHost, loadPairedPeers, persistPairedPeer, removePairedPeer }
}
