import { getSyncStatus, pairWithCode } from '../../utils/lanSync.js'
import { parseConnectAddress, pairFailureKey } from './sync-tab-helpers.js'

/** Desktop-to-desktop LAN pairing flows mixed into SettingsSyncTab.vue (2026-12-04 split,
 *  same convention as syncCrossPlatformMethods.js / syncRelayMethods.js): discover-by-IP,
 *  connect-by-address, and manual 6-digit code pairing. Keeps SettingsSyncTab.vue under the
 *  structural size gate while preserving identical `this` bindings. Outbound pairing always
 *  goes through the dbCall contract op `syncPairRequest` (main-window-gated in main). */
const dbCallLoose = (op, params) => window.todoAPI.dbCall(op, params)
const syncPairRequest = (host, port) => dbCallLoose('syncPairRequest', { host, port })

export const syncLanPairMethods = {
  /** Pair a nearby auto-discovered computer (wizard + discovered list share this). */
  pairDiscovered (d) {
    if (!d || !d.host || this.busy || this.connecting) return
    this.busy = true
    this.connecting = true
    syncPairRequest(d.host, d.port).then(() => {
      this.$message.success(this.$t('sync.pairOkMsg'))
      if (this.wizardStep === 'pc') this.closeAddWizard()
    }).catch(e => {
      const key = pairFailureKey(e)
      this.$message.error(this.$t(key || 'sync.pairFailGenericMsg'))
    }).finally(() => { this.busy = false; this.connecting = false; this.refresh() })
  },
  /** D2-b/c pair-by-address: parse the typed field (host or host:port), then dial the pair. */
  async connectPeer () {
    const parsed = parseConnectAddress(this.connectHost)
    if (this.busy || this.connecting) return
    if (!parsed || !parsed.host) { this.$message.warning(this.$t('sync.connectInvalidAddress')); return }
    this.busy = true
    this.connecting = true
    try {
      syncPairRequest(parsed.host, parsed.port).then(() => {
        this.$message.success(this.$t('sync.pairOkMsg'))
        this.connectHost = ''
        if (this.wizardStep === 'pc') this.closeAddWizard()
      }).catch(e => {
        const key = pairFailureKey(e)
        this.$message.error(this.$t(key || 'sync.pairFailGenericMsg'))
      }).finally(() => { this.busy = false; this.connecting = false; this.refresh() })
    } catch (e) { this.busy = false; this.connecting = false }
  },
  /** Manual 6-digit code pairing (collapsed fallback): failure reason is mapped, not swallowed. */
  async submitPairing () {
    if (this.busy || this.connecting) return
    this.busy = true
    const fallbackTarget = (this.manualPairTargets[0] && this.manualPairTargets[0].deviceId) || (this.peers[0] && this.peers[0].deviceId)
    pairWithCode(this.pairDraft, this.pairTarget || fallbackTarget).then(async () => {
      this.$message.success(this.$t('sync.pairOkMsg'))
      this.pairDraft = ''
      try {
        this.status = await getSyncStatus()
      } catch (e) {
        console.warn('[sync] post-pair status refresh failed (non-fatal):', e)
      }
      if (this.wizardStep === 'pc') this.closeAddWizard()
    }).catch(e => {
      const key = pairFailureKey(e)
      this.$message.error(this.$t(key || 'sync.pairFailMsg'))
    }).finally(() => { this.busy = false })
  }
}
