/* Security ring persistence (survives restarts; recent ring stays ephemeral).
 * Extracted from lan-sync-bootstrap.js for the size ratchet — same injected-deps factory
 * shape as lan-sync/paired-peers.js, so the swappable module-level `state` (__test.setState)
 * still applies via getState().
 *
 * S6 (2026-10-03): the security ring is the second member of the settings-backed whole-store
 * class — the same read-throw/abort-write contract that D15 C1 gave sync.peers and S3 gave the
 * watermark store: a failed read latches degraded and BOTH writers (the throttled tick and the
 * stopSync flush) then skip, so a corrupt read can never shrink/erase the durable 20-entry ring. */
const SECURITY_PERSIST_MIN_MS = 1000 // write-throttle: at most one security-log write per second

module.exports = function createSecurityLog ({ createJsonSettingStore, settingGet, settingPut, log, key, getState }) {
  const securitySettingStore = createJsonSettingStore({ settingGet, settingPut, log, key, name: 'security log', defaultValue: '[]', validate: v => Array.isArray(v) })
  function loadSecurityLog () {
    try {
      const v = securitySettingStore.load()
      return Array.isArray(v) ? v.slice(-20) : []
    } catch (e) {
      log.warn('[LanSync] security log seeded empty — persistence stays degraded until a successful read:', e.message)
      return []
    }
  }
  let securityPersistTimer = null
  function scheduleSecurityPersist () {
    // Write-throttled to <=1 write/sec: an attacker spraying pair-requests must not turn the
    // settings table into a write amplifier.
    if (securityPersistTimer) return
    securityPersistTimer = setTimeout(() => {
      securityPersistTimer = null
      try {
        const state = getState()
        if (!state || !state.node) return
        // S6: abort the whole-array write while degraded — never derive a write from a failed read.
        if (!securitySettingStore.canPersist()) return
        settingPut(key, JSON.stringify(state.node.getStatus().security.slice(-20)))
      } catch (e) { log.warn('[LanSync] security log persist failed:', e.message) }
    }, SECURITY_PERSIST_MIN_MS)
    securityPersistTimer.unref?.()
  }
  // W30 stop-path flush: clear the pending throttled timer and persist the ring synchronously
  // while the node handle is still live (node-less stop just drains the timer; S6 degraded aborts).
  function flushOnStop () {
    try {
      if (securityPersistTimer) { clearTimeout(securityPersistTimer); securityPersistTimer = null }
      const state = getState()
      const n = state && state.node
      if (n && typeof n.getStatus === 'function' && securitySettingStore.canPersist()) settingPut(key, JSON.stringify(n.getStatus().security.slice(-20)))
    } catch (e) { log.warn('[LanSync] security log flush on stop failed:', e.message) }
  }
  return { loadSecurityLog, scheduleSecurityPersist, flushOnStop, securitySettingStore, SECURITY_PERSIST_MIN_MS }
}
