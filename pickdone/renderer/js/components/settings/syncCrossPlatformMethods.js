import { setSyncEnabled } from '../../utils/lanSync.js'

/**
 * Unified Phone/Web Companion bridge & Add-Device wizard methods mixed into SettingsSyncTab.vue.
 * Keeps SettingsSyncTab.vue under the structural size gate while preserving identical `this` bindings.
 */
export const syncCrossPlatformMethods = {
  async refreshCross () {
    const api = typeof window !== 'undefined' ? window.crossPlatformAPI : null
    if (!api || typeof api.status !== 'function') return
    try {
      const st = await api.status()
      if (!st) return
      this.crossStatus = st
      if (!this.selectedLanIp && Array.isArray(st.lanAddresses) && st.lanAddresses.length > 0) {
        this.selectedLanIp = st.lanAddresses[0]
      }
      if (this.wizardStep === 'mobile' && this.crossPairing && !this.wizardPairedSuccess) {
        const ch = st.challenge
        const newlyPaired = (st.devices || []).some(d => d.deviceId === this.crossPairing.deviceId && !d.revokedAt)
        if (newlyPaired || (ch && ch.challengeId === this.crossPairing.challengeId && ch.state === 'used')) {
          this.wizardPairedSuccess = true
          this.crossPairing = null
          if (this._crossCountdownTimer) { clearInterval(this._crossCountdownTimer); this._crossCountdownTimer = null }
        } else if (ch && ch.challengeId === this.crossPairing.challengeId && ch.state === 'expired') {
          this.crossPairingExpired = true
        }
      }
    } catch { /* main bridge not ready */ }
  },
  openAddWizard (step = 'pick') {
    this._wizardPrevFocus = typeof document !== 'undefined' ? document.activeElement : null
    this.wizardPairedSuccess = false
    this.crossPairingExpired = false
    this.wizardStep = step
  },
  backToWizardPick () {
    this.wizardStep = 'pick'
    this.wizardPairedSuccess = false
    this.crossPairingExpired = false
    this.crossPairing = null
    if (this._crossCountdownTimer) { clearInterval(this._crossCountdownTimer); this._crossCountdownTimer = null }
    if (this._wizardPollTimer) { clearInterval(this._wizardPollTimer); this._wizardPollTimer = null }
  },
  closeAddWizard () {
    this.wizardStep = null
    this.wizardPairedSuccess = false
    this.crossPairing = null
    if (this._crossCountdownTimer) { clearInterval(this._crossCountdownTimer); this._crossCountdownTimer = null }
    if (this._wizardPollTimer) { clearInterval(this._wizardPollTimer); this._wizardPollTimer = null }
    const prev = this._wizardPrevFocus
    this._wizardPrevFocus = null
    this.$nextTick(() => { if (prev && typeof prev.focus === 'function') try { prev.focus() } catch {} })
  },
  openWebCompanion () {
    const url = 'https://pickdone.app/app/'
    if (window.todoAPI && typeof window.todoAPI.openExternal === 'function') window.todoAPI.openExternal(url)
    else window.open(url, '_blank', 'noopener')
  },
  async enableLanForWizard () {
    const api = typeof window !== 'undefined' ? window.crossPlatformAPI : null
    if (!api || typeof api.setLan !== 'function') return
    this.busy = true
    try {
      this.crossStatus = await api.setLan(true)
    } catch (e) {
      this.$message && this.$message.error(String(e && e.message || e).slice(0, 120))
      this.busy = false
      return
    }
    this.busy = false
    await this.issueCrossPairing()
  },
  crossDeviceFresh (d) {
    void this.relTick
    return !!(d && d.lastSeenAt && (Date.now() - Number(d.lastSeenAt)) < 15 * 60 * 1000)
  },
  startCrossAlias (d) {
    if (!d || !d.deviceId) return
    this.aliasEditingId = 'cp:' + d.deviceId
    this.aliasDraft = d.label || ''
  },
  async saveCrossAlias (d) {
    if (!d || this.aliasEditingId !== 'cp:' + d.deviceId) return
    this.aliasEditingId = null
    const alias = String(this.aliasDraft || '').trim()
    const api = typeof window !== 'undefined' ? window.crossPlatformAPI : null
    if (!api || typeof api.setLabel !== 'function') return
    try {
      this.crossStatus = await api.setLabel(d.deviceId, alias)
      this.$message && this.$message.success(this.$t('sync.aliasSaved'))
    } catch {
      this.$message && this.$message.error(this.$t('sync.aliasSaveFail'))
    }
  },
  openCaptureFromWizard () {
    this.closeAddWizard()
    this.$emit('open-capture')
  },
  async startPcWizard () {
    this.wizardStep = 'pc'
    if (!this.enabled) {
      try {
        await setSyncEnabled(true)
        await this.refresh()
      } catch { /* ignore */ }
    }
  },
  async startMobileWizard (kind) {
    this.wizardKind = kind === 'web' ? 'web' : 'phone'
    this.wizardPairedSuccess = false
    this.crossPairingExpired = false
    this.pairLabel = kind === 'web' ? this.$t('crossPlatform.pairPresetWeb') : this.$t('crossPlatform.pairPresetPhone')
    this.pairScope = 'WRITE'
    this.wizardStep = 'mobile'
    const api = typeof window !== 'undefined' ? window.crossPlatformAPI : null
    if (api && !this.crossStatus.running) {
      try {
        this.crossStatus = await api.setEnabled(true, { lan: true })
      } catch { /* ignore */ }
    }
    await this.issueCrossPairing()
    if (!this._wizardPollTimer) {
      this._wizardPollTimer = setInterval(() => this.refreshCross(), 2000)
    }
  },
  async issueCrossPairing () {
    const api = typeof window !== 'undefined' ? window.crossPlatformAPI : null
    if (!api || typeof api.issuePairing !== 'function' || this.busy) return
    const label = (this.pairLabel || '').trim() || this.$t('crossPlatform.pairPresetPhone')
    this.busy = true
    this.crossPairingExpired = false
    try {
      const res = await api.issuePairing(label, this.pairScope)
      this.crossPairing = {
        challengeId: res.challengeId,
        code: res.code,
        deviceId: res.deviceId || label,
        endpoint: this.activeEndpoint,
        expiresAt: res.expiresAt,
        scope: res.scope
      }
      this.startCrossCountdown(res.expiresAt)
      await this.refreshCross()
    } catch (e) {
      this.$message && this.$message.error(String(e && e.message || e).slice(0, 120))
    } finally {
      this.busy = false
    }
  },
  startCrossCountdown (expiresAt) {
    if (this._crossCountdownTimer) clearInterval(this._crossCountdownTimer)
    const tick = () => {
      this.crossPairSecondsLeft = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))
      if (this.crossPairSecondsLeft <= 0) {
        clearInterval(this._crossCountdownTimer)
        this._crossCountdownTimer = null
        this.crossPairingExpired = true
      }
    }
    tick()
    this._crossCountdownTimer = setInterval(tick, 1000)
  },
  async copyText (text) {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      this.$message && this.$message.success(this.$t('crossPlatform.copiedTip'))
    } catch {
      this.$message && this.$message.error(this.$t('aiSettings.copyFailedMsg'))
    }
  },
  async onToggleLocalOnly (localOnly) {
    const api = typeof window !== 'undefined' ? window.crossPlatformAPI : null
    if (!api || typeof api.setLan !== 'function') return
    this.busy = true
    try {
      this.crossStatus = await api.setLan(!localOnly)
    } catch (e) {
      this.$message && this.$message.error(String(e && e.message || e).slice(0, 120))
    } finally {
      this.busy = false
    }
  },
  async changeCrossScope (deviceId, scope) {
    const api = typeof window !== 'undefined' ? window.crossPlatformAPI : null
    if (!api || typeof api.setScope !== 'function') return
    this.busy = true
    try {
      this.crossStatus = await api.setScope(deviceId, scope)
      this.$message && this.$message.success(this.$t('sync.scopeUpdated'))
    } catch (e) {
      this.$message && this.$message.error(String(e && e.message || e).slice(0, 120))
    } finally {
      this.busy = false
    }
  },
  askRevokeCross (d) {
    if (!d || !d.deviceId || this.busy) return
    const name = d.label || d.deviceId
    this.askConfirm('sync.disconnectConfirmTitle', 'sync.disconnectConfirmBody', { name }, async () => {
      const api = typeof window !== 'undefined' ? window.crossPlatformAPI : null
      if (!api || typeof api.revoke !== 'function') return
      this.busy = true
      try {
        this.crossStatus = await api.revoke(d.deviceId)
        this.$message && this.$message.success(this.$t('sync.unpairDoneMsg', { name }))
      } catch (e) {
        this.$message && this.$message.error(String(e && e.message || e).slice(0, 120))
      } finally {
        this.busy = false
      }
    })
  }
}
