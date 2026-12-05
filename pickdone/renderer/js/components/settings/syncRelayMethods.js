import { SELF_HOST_RELAY_DOCS_URL } from './syncRelayHelpers.js'

/**
 * Self-hosted relay sync (Sync v2) methods mixed into SettingsSyncTab.vue.
 * Keeps SettingsSyncTab.vue under the structural size gate while preserving identical
 * `this` bindings (same split as syncCrossPlatformMethods.js). All calls go through the
 * dedicated main-window-gated window.syncRelayAPI (src/main/sync/relay-ipc.js); the relay
 * ops throw until relay-bootstrap.initRelaySync() has run, which every method treats as
 * "transport unavailable in this host" (silent — never blocks the rest of the tab).
 */
export const syncRelayMethods = {
  async refreshRelay () {
    const api = typeof window !== 'undefined' ? window.syncRelayAPI : null
    if (!api || typeof api.status !== 'function') return
    try {
      const st = await api.status()
      this.relayStatus = st && typeof st === 'object' ? st : null
    } catch { /* relay ops not initialized (CLI/test host, or relay module missing) */ }
  },
  /** Save the form the drawer validated: {endpoint, account, token}. Persist only — turning on is a separate button. */
  async saveRelayConfig (payload) {
    const api = typeof window !== 'undefined' ? window.syncRelayAPI : null
    if (!api || typeof api.configure !== 'function' || this.relayBusy || !payload) return
    this.relayBusy = true
    try {
      this.relayStatus = await api.configure(payload)
      this.$message && this.$message.success(this.$t('sync.relaySavedMsg'))
    } catch (e) {
      this.$message && this.$message.error(String(e && e.message || e).slice(0, 140))
    } finally {
      this.relayBusy = false
    }
  },
  /** Turn the transport on (from the saved config) or off. Applies live — no restart. */
  async toggleRelay (on) {
    const api = typeof window !== 'undefined' ? window.syncRelayAPI : null
    if (!api || typeof api.setEnabled !== 'function' || this.relayBusy) return
    this.relayBusy = true
    try {
      const st = await api.setEnabled(!!on)
      this.relayStatus = st && typeof st === 'object' ? st : this.relayStatus
      this.$message && this.$message.success(this.$t(on ? 'sync.relayEnabledMsg' : 'sync.relayDisabledMsg'))
    } catch (e) {
      this.$message && this.$message.error(String(e && e.message || e).slice(0, 140))
    } finally {
      this.relayBusy = false
      this.refreshRelay()
    }
  },
  /** One immediate round; the adapter never throws (failures land in status.lastError). */
  async relaySyncNow () {
    const api = typeof window !== 'undefined' ? window.syncRelayAPI : null
    if (!api || typeof api.syncNow !== 'function' || this.relayBusy) return
    this.relayBusy = true
    try {
      const r = await api.syncNow()
      if (r && r.ok) this.$message && this.$message.success(this.$t('sync.relaySyncDoneMsg', { pushed: r.pushed || 0, pulled: r.pulled || 0 }))
      else this.$message && this.$message.error(this.$t('sync.relaySyncFailMsg', { msg: String((r && r.error) || '').slice(0, 100) || '—' }))
    } catch (e) {
      this.$message && this.$message.error(this.$t('sync.relaySyncFailMsg', { msg: String(e && e.message || e).slice(0, 100) }))
    } finally {
      this.relayBusy = false
      this.refreshRelay()
    }
  },
  askRelayForget () {
    if (this.relayBusy) return
    this.askConfirm('sync.relayForgetTitle', 'sync.relayForgetConfirm', {}, () => this.forgetRelay())
  },
  async forgetRelay () {
    const api = typeof window !== 'undefined' ? window.syncRelayAPI : null
    if (!api || typeof api.forget !== 'function' || this.relayBusy) return
    this.relayBusy = true
    try {
      this.relayStatus = await api.forget()
      this.$message && this.$message.success(this.$t('sync.relayForgetDoneMsg'))
    } catch (e) {
      this.$message && this.$message.error(String(e && e.message || e).slice(0, 140))
    } finally {
      this.relayBusy = false
    }
  },
  openRelayDocs () {
    if (window.todoAPI && typeof window.todoAPI.openExternal === 'function') window.todoAPI.openExternal(SELF_HOST_RELAY_DOCS_URL)
    else window.open(SELF_HOST_RELAY_DOCS_URL, '_blank', 'noopener')
  }
}
