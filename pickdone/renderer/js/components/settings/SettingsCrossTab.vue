<template>
  <div class="tab-panel">
    <!-- Unified Phone & Web Companion Sync panel. Talks ONLY through window.crossPlatformAPI
         (main-gated, sanitized IPC); zero secrets exposed beyond the ephemeral pairing bundle. -->
    <div class="form">
      <div class="form-label">{{ $t('crossPlatform.section') }}</div>
      <div class="form-item">
        <div class="form-item__meta">
          <span class="form-item__label">{{ $t('crossPlatform.enableLabel') }}</span>
          <span class="tip">{{ $t('crossPlatform.enableTip') }}</span>
        </div>
        <div class="form-item__control">
          <el-switch :model-value="status.enabled" :disabled="busy" @change="onToggleEnabled"/>
        </div>
      </div>
      <div class="form-item" v-if="status.enabled">
        <div class="form-item__meta">
          <span class="form-item__label">{{ $t('crossPlatform.lanLabel') }}</span>
          <span class="tip">{{ $t('crossPlatform.lanTip') }}</span>
        </div>
        <div class="form-item__control">
          <el-switch :model-value="status.lanEnabled" :disabled="busy" @change="onToggleLan"/>
        </div>
      </div>
      <div class="form-item form-item--bare">
        <div class="form-item__control cross-status-row">
          <span class="cross-status-dot" :class="statusDotClass"></span>
          <span class="tip cross-status-text">{{ statusSummary }}</span>
          <button v-if="status.running && primaryEndpoint" type="button" class="mini" @click="copyText(primaryEndpoint)">
            {{ $t('crossPlatform.copyUrlBtn') }}
          </button>
        </div>
      </div>
      <div class="form-item form-item--bare" v-if="status.lastError">
        <div class="form-item__control">
          <span class="sync-device-error">{{ $t('crossPlatform.lastErrorLabel') }}: {{ status.lastError }}</span>
        </div>
      </div>
    </div>

    <!-- Step-by-step pairing card: prefilled friendly name, WRITE default, QR code + 1-click Copy -->
    <div class="form" v-if="status.enabled">
      <div class="form-label">{{ $t('crossPlatform.pairSection') }}</div>
      <div class="form-item">
        <span class="form-item__label">{{ $t('crossPlatform.pairDeviceIdLabel') }}</span>
        <div class="form-item__control cross-device-ctl">
          <el-input size="small" class="ctl-md" maxlength="64" v-model="pairDeviceId"
                    :aria-label="$t('crossPlatform.pairDeviceIdLabel')"
                    @keydown.enter="e => { if (e.isComposing || e.keyCode === 229) return; issuePairing() }"/>
          <div class="cross-presets">
            <button type="button" class="mini" @click="pairDeviceId = $t('crossPlatform.pairPresetPhone')">{{ $t('crossPlatform.pairPresetPhone') }}</button>
            <button type="button" class="mini" @click="pairDeviceId = $t('crossPlatform.pairPresetWeb')">{{ $t('crossPlatform.pairPresetWeb') }}</button>
            <button type="button" class="mini" @click="pairDeviceId = $t('crossPlatform.pairPresetTablet')">{{ $t('crossPlatform.pairPresetTablet') }}</button>
          </div>
        </div>
      </div>
      <div class="form-item">
        <span class="form-item__label">{{ $t('crossPlatform.pairScopeLabel') }}</span>
        <div class="form-item__control">
          <el-select size="small" class="ctl-md" v-model="pairScope" :aria-label="$t('crossPlatform.pairScopeLabel')">
            <el-option value="WRITE" :label="$t('crossPlatform.pairScopeWrite')"/>
            <el-option value="READ" :label="$t('crossPlatform.pairScopeRead')"/>
          </el-select>
        </div>
      </div>
      <div class="form-item form-item--bare">
        <div class="form-item__control">
          <button type="button" class="primary mini-lg" :disabled="busy || !effectiveDeviceId" @click="issuePairing">
            {{ $t('crossPlatform.pairIssueBtn') }}
          </button>
          <span v-if="copiedFlash" class="tip cross-copied-ok">{{ $t('crossPlatform.copiedTip') }}</span>
        </div>
      </div>

      <!-- Pairing result card: scannable QR + big 6-digit code + 1-click Copy Pairing Bundle -->
      <div v-if="pairing" class="cross-pair-card">
        <div v-if="qrSvg" class="cross-qr-box" v-html="qrSvg"></div>
        <div class="cross-pair-info">
          <div class="cross-pair-code-row">
            <span class="cross-pair-code">{{ pairing.code }}</span>
            <span class="tip cross-pair-ttl">{{ $t('crossPlatform.pairExpiresIn', { n: pairSecondsLeft }) }}</span>
          </div>
          <div v-if="primaryEndpoint" class="cross-endpoint-line">
            <span class="cross-endpoint-label">{{ $t('crossPlatform.endpointLabel') }}:</span>
            <code class="cross-endpoint-url">{{ primaryEndpoint }}</code>
          </div>
          <div class="cross-pair-actions">
            <button type="button" class="primary mini" @click="copyText(pairingBundleJson)">
              {{ $t('crossPlatform.copyBundleBtn') }}
            </button>
            <button v-if="primaryEndpoint" type="button" class="mini" @click="copyText(primaryEndpoint)">
              {{ $t('crossPlatform.copyUrlBtn') }}
            </button>
          </div>
          <p class="tip cross-pair-tip">{{ $t('crossPlatform.pairCodeTip') }}</p>
        </div>
      </div>

      <div class="cross-steps">
        <div class="cross-steps__title">{{ $t('crossPlatform.stepsTitle') }}</div>
        <div class="tip">{{ $t('crossPlatform.step1') }}</div>
        <div class="tip">{{ $t('crossPlatform.step2') }}</div>
        <div class="tip">{{ $t('crossPlatform.step3') }}</div>
      </div>
    </div>

    <!-- Connected devices + disconnect -->
    <div class="form" v-if="status.enabled">
      <div class="form-label">{{ $t('crossPlatform.devicesSection') }}</div>
      <span class="tip" v-if="liveDevices.length === 0">{{ $t('crossPlatform.noDevices') }}</span>
      <div class="sync-devices" v-if="liveDevices.length > 0">
        <div v-for="d in liveDevices" :key="d.deviceId" class="sync-device-card" :data-device-id="d.deviceId">
          <span class="sync-dot sync-dot--ok"></span>
          <span class="sync-device-name">{{ d.deviceId }}</span>
          <span class="tip sync-device-meta">{{ $t('crossPlatform.deviceScope', { scope: d.scope === 'WRITE' ? $t('crossPlatform.pairScopeWrite') : $t('crossPlatform.pairScopeRead') }) }}</span>
          <span class="tip sync-device-meta">{{ $t('crossPlatform.devicePairedAt', { time: fmtTime(d.pairedAt) }) }}</span>
          <button type="button" class="mini sync-unpair-btn" :disabled="busy" @click="revoke(d.deviceId)">{{ $t('crossPlatform.revokeBtn') }}</button>
        </div>
      </div>
      <div class="form-item form-item--bare">
        <div class="form-item__control"><span class="tip">{{ $t('crossPlatform.securityNote') }}</span></div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { qrToSvg } from '../../utils/qrSvg.js'

/** Phone & Web Companion Sync panel. Talks ONLY through window.crossPlatformAPI. */
export default {
  name: 'SettingsCrossTab',
  data () {
    return {
      status: { running: false, locked: false, enabled: false, lanEnabled: false, lanReachable: false, lanAddresses: [], port: null, devices: [], lastError: null },
      busy: false,
      pairDeviceId: '',
      pairScope: 'WRITE',
      pairing: null,
      pairSecondsLeft: 0,
      copiedFlash: false,
      copiedTimer: null,
      countdownTimer: null,
      refreshTimer: null
    }
  },
  computed: {
    liveDevices () { return (this.status.devices || []).filter(d => !d.revokedAt) },
    effectiveDeviceId () { return (this.pairDeviceId || '').trim() },
    primaryEndpoint () {
      if (!this.status.running || !this.status.port) return ''
      const ips = Array.isArray(this.status.lanAddresses) ? this.status.lanAddresses : []
      if (this.status.lanReachable && ips.length > 0) return `http://${ips[0]}:${this.status.port}`
      return `http://127.0.0.1:${this.status.port}`
    },
    statusDotClass () {
      if (this.status.locked) return 'cross-status-dot--warn'
      if (this.status.running) return 'cross-status-dot--ok'
      return 'cross-status-dot--off'
    },
    statusSummary () {
      if (!this.status.running) return this.$t('crossPlatform.statusStopped')
      if (this.status.locked) return this.$t('crossPlatform.statusLocked')
      if (this.status.lanReachable) return this.$t('crossPlatform.statusRunningLan', { url: this.primaryEndpoint })
      return this.$t('crossPlatform.statusRunningLocal', { url: this.primaryEndpoint })
    },
    pairingBundleJson () {
      if (!this.pairing) return ''
      return JSON.stringify({
        endpoint: this.primaryEndpoint,
        challengeId: this.pairing.challengeId,
        code: this.pairing.code,
        deviceId: this.effectiveDeviceId || this.$t('crossPlatform.pairPresetPhone')
      })
    },
    qrSvg () {
      return this.pairingBundleJson ? qrToSvg(this.pairingBundleJson, 148) : ''
    }
  },
  mounted () {
    if (!this.pairDeviceId) this.pairDeviceId = this.$t('crossPlatform.pairPresetPhone')
    this.refresh()
  },
  beforeUnmount () {
    if (this.countdownTimer) clearInterval(this.countdownTimer)
    if (this.refreshTimer) clearInterval(this.refreshTimer)
    if (this.copiedTimer) clearTimeout(this.copiedTimer)
  },
  methods: {
    async refresh () {
      try { this.status = await window.crossPlatformAPI.status() } catch { /* main not ready */ }
      if (!this.refreshTimer) this.refreshTimer = setInterval(() => this.refresh(), 5000)
    },
    startCountdown (expiresAt) {
      if (this.countdownTimer) clearInterval(this.countdownTimer)
      const tick = () => {
        this.pairSecondsLeft = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
        if (this.pairSecondsLeft <= 0) { clearInterval(this.countdownTimer); this.pairing = null }
      }
      tick()
      this.countdownTimer = setInterval(tick, 1000)
    },
    async copyText (text) {
      if (!text) return
      try {
        await navigator.clipboard.writeText(text)
        this.copiedFlash = true
        if (this.copiedTimer) clearTimeout(this.copiedTimer)
        this.copiedTimer = setTimeout(() => { this.copiedFlash = false }, 2200)
      } catch { /* clipboard unavailable */ }
    },
    async onToggleEnabled (v) {
      this.busy = true
      try {
        this.status = await window.crossPlatformAPI.setEnabled(!!v)
        if (!v) this.pairing = null
      } catch (e) { this.$message && this.$message.error(String(e && e.message || e).slice(0, 120)) }
      this.busy = false
    },
    async onToggleLan (v) {
      this.busy = true
      try { this.status = await window.crossPlatformAPI.setLan(!!v) } catch (e) { this.$message && this.$message.error(String(e && e.message || e).slice(0, 120)) }
      this.busy = false
    },
    async issuePairing () {
      const id = this.effectiveDeviceId || this.$t('crossPlatform.pairPresetPhone')
      if (!id || this.busy) return
      this.pairDeviceId = id
      this.busy = true
      try {
        this.pairing = await window.crossPlatformAPI.issuePairing(id, this.pairScope)
        this.startCountdown(this.pairing.expiresAt)
        this.status = await window.crossPlatformAPI.status()
      } catch (e) { this.$message && this.$message.error(String(e && e.message || e).slice(0, 120)) }
      this.busy = false
    },
    async revoke (deviceId) {
      if (this.busy) return
      this.busy = true
      try { this.status = await window.crossPlatformAPI.revoke(deviceId) } catch (e) { this.$message && this.$message.error(String(e && e.message || e).slice(0, 120)) }
      this.busy = false
    },
    fmtTime (ms) {
      if (!ms) return ''
      try { return new Date(ms).toLocaleString() } catch { return String(ms) }
    }
  }
}
</script>

<style>
.cross-status-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cross-status-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
.cross-status-dot--ok { background: #269f68; box-shadow: 0 0 0 3px rgba(38, 159, 104, .18); }
.cross-status-dot--warn { background: #d98a2b; box-shadow: 0 0 0 3px rgba(217, 138, 43, .18); }
.cross-status-dot--off { background: var(--text-4, #7f8c9b); }
.cross-status-text { flex-basis: auto !important; margin-top: 0 !important; text-align: left !important; }
.cross-device-ctl { flex-direction: column; align-items: flex-end; gap: 6px; }
.cross-presets { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
.cross-pair-card {
  display: flex; align-items: flex-start; gap: 16px; flex-wrap: wrap;
  margin: 12px 0; padding: 14px;
  border-radius: var(--radius-md, 8px);
  background: var(--gray-bg, #f5f7f7);
  border: 1px solid var(--line);
}
.cross-qr-box {
  padding: 6px; border-radius: 8px; background: #fff; /* cross-qr-box: white quiet zone for QR scanning */ flex-shrink: 0;
  box-shadow: 0 1px 4px rgba(0,0,0,.1); line-height: 0;
}
.cross-pair-info { flex: 1 1 220px; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.cross-pair-code-row { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.cross-pair-code { font-size: 26px; letter-spacing: 5px; font-weight: 700; color: var(--brand); user-select: text; font-variant-numeric: tabular-nums; }
.cross-pair-ttl { flex-basis: auto !important; margin-top: 0 !important; }
.cross-endpoint-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: var(--fs-sm); color: var(--text-2); }
.cross-endpoint-url { padding: 2px 7px; border-radius: 4px; background: var(--panel); border: 1px solid var(--line); font-family: monospace; font-size: 12px; color: var(--text-1); user-select: text; }
.cross-pair-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.cross-pair-tip { margin: 0; line-height: 1.5; }
.cross-copied-ok { color: #269f68 !important; font-weight: 500; flex-basis: auto !important; margin-top: 0 !important; }
.cross-steps {
  margin-top: 10px; padding: 10px 12px; border-radius: var(--radius-md, 8px);
  background: var(--gray-bg, #f5f7f7); display: flex; flex-direction: column; gap: 4px;
}
.cross-steps__title { font-size: var(--fs-sm); font-weight: 600; color: var(--text-1); margin-bottom: 2px; }
</style>
