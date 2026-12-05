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
  /* 2026-12-04 device-type pill: the bridge payload carries no kind field (main contract left
     untouched), but the wizard stores the preset label ("My Phone" / "Web Browser") as the device
     label — so the known presets resolve the real kind, and anything else falls back to the
     generic companion pill. */
  crossDeviceKind (d) {
    const label = String((d && d.label) || '').trim()
    if (label && label === String(this.$t('crossPlatform.pairPresetWeb')).trim()) return 'web'
    if (label && (label === String(this.$t('crossPlatform.pairPresetPhone')).trim() || label === String(this.$t('crossPlatform.pairPresetTablet')).trim())) return 'phone'
    // Pairing issued from the CLI or an older build carries the untranslated preset label.
    const lower = label.toLowerCase()
    if (lower === 'web' || lower === 'web companion') return 'web'
    if (lower === 'phone' || lower === 'tablet' || lower === 'mobile') return 'phone'
    return 'companion'
  },
  crossDeviceTypeLabel (d) {
    const kind = this.crossDeviceKind(d)
    if (kind === 'web') return this.$t('sync.deviceTypeWeb')
    if (kind === 'phone') return this.$t('sync.deviceTypePhoneOnly')
    return this.$t('sync.deviceTypePhone')
  },
  dotTipForCross (d) {
    void this.relTick
    return this.$t(this.crossDeviceFresh(d) ? 'sync.onlineTip' : 'sync.offlineTip')
  },
  startCrossAlias (d) {
    if (!d || !d.deviceId) return
    this.aliasEditingId = 'cp:' + d.deviceId
    this.aliasDraft = d.label || ''
    this.focusAliasInput()
  },
  async saveCrossAlias (d) {
    if (!d || this.aliasEditingId !== 'cp:' + d.deviceId) return
    this.aliasEditingId = null
    const alias = String(this.aliasDraft || '').trim()
    // 2026-12-04 alias-rename fix (standard edit pattern): an EMPTY input CANCELS the edit —
    // the old code called setLabel('') and the main process reset the label to the raw device id;
    // an unchanged draft is a silent no-op too.
    if (!alias || alias === String(d.label || '')) return
    const api = typeof window !== 'undefined' ? window.crossPlatformAPI : null
    if (!api || typeof api.setLabel !== 'function') return
    try {
      this.crossStatus = await api.setLabel(d.deviceId, alias)
      this.$message && this.$message.success(this.$t('sync.aliasSaved'))
    } catch {
      this.$message && this.$message.error(this.$t('sync.aliasSaveFail'))
    }
  },
  /* 2026-12-04: the wizard's 4th tile no longer pretends the browser extension is a device type —
     it is a plain link that closes the wizard and scrolls to the extensions section below. */
  openExtensionsFromWizard () {
    this.closeAddWizard()
    this.$nextTick(() => {
      const el = this.$refs.extensionsSection
      if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  },
  /* Live capture-door status for the extensions section (toggle state, listening flag and
     the bind error behind the localized error strip). Cheap boolean/status payload — no key. */
  async refreshExtStatus () {
    const api = typeof window !== 'undefined' ? window.extensionConnectAPI : null
    if (!api || typeof api.status !== 'function') return
    try {
      const st = await api.status()
      this.extConn = st || { door: { enabled: false, endpoint: null, port: null }, lastAuthAt: 0, listening: false, bindError: null }
    } catch { /* bridge not ready */ }
  },
  /* Push a fresh read into the embedded capture rows (key/endpoint) after auto-enable. */
  refreshEmbeddedCapture () {
    const tab = this.$refs && this.$refs.captureTab
    if (tab && typeof tab.refresh === 'function') tab.refresh()
  },
  async toggleExtDoor (v) {
    if (this.extConnBusy) return
    this.extConnBusy = true
    try {
      const tab = this.$refs && this.$refs.captureTab
      if (tab && typeof tab.toggleCapture === 'function') await tab.toggleCapture(v)
    } finally {
      this.extConnBusy = false
      this.refreshExtStatus()
    }
  },
  /* One-click extension connect (2026-12-04, loopback handshake): asks main for a
     nonce-gated loopback /connect URL (extensionConnect:connect) and opens it in the
     default browser via todoAPI.openExternal. Main auto-enables the capture door first
     (P0-1), so a disabled door never yields a dead connect page. Failures are mapped from
     the MACHINE CODE (`r.code`) to localized keys — the raw English `r.error` is never
     interpolated into toasts. The manual key/endpoint fields stay as fallback. */
  async connectBrowserExtension () {
    const api = typeof window !== 'undefined' ? window.extensionConnectAPI : null
    if (!api || typeof api.connect !== 'function') return
    if (this.extConnBusy) return
    this.extConnBusy = true
    try {
      const r = await api.connect()
      if (!r || !r.ok) throw Object.assign(new Error('connect failed'), { code: (r && r.code) || 'door_not_listening' })
      if (!r.connectUrl || !window.todoAPI || typeof window.todoAPI.openExternal !== 'function') {
        throw Object.assign(new Error('open failed'), { code: 'open_failed' })
      }
      await window.todoAPI.openExternal(r.connectUrl)
      this.$message && this.$message.success(this.$t('sync.connectExtensionDone'))
    } catch (e) {
      const code = String((e && e.code) || '')
      const key = code === 'door_not_listening'
        ? 'sync.connectErrNotListening'
        : (code === 'door_disabled' || code === 'secret_missing')
            ? 'sync.connectErrDisabled'
            : 'sync.connectErrGeneric'
      this.$message && this.$message.error(this.$t(key))
    } finally {
      this.extConnBusy = false
      this.refreshExtStatus()
      this.refreshEmbeddedCapture()
    }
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
  // changeCrossScope was removed (2026-12-04): the per-device READ/WRITE scope UI no longer
  // exists — pairing is always WRITE. The main-process setScope channel stays for API compat.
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
