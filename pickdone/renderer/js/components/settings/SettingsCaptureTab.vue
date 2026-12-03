<template>
  <div class="sync-ext-fields">
    <!-- 2026-12-04: the standalone Capture tab was merged into the Connections tab. This component
         now renders ONLY the field rows; it is embedded inside the "Browser & editor extensions"
         section of SettingsSyncTab.vue (which owns the section shell + heading). -->
    <!-- Capture endpoint rows (S4 browser-extension track, P0). DEFAULT OFF: the switch below
         starts at false and nothing in the app exposes the endpoint until the user turns it on. -->
    <div class="form-item">
      <div class="form-item__meta">
        <span class="form-item__label">{{ $t('captureSettings.enableLabel') }}</span>
        <span class="tip">{{ $t('captureSettings.enableTip') }}</span>
      </div>
      <div class="form-item__control">
        <el-switch :model-value="captureEnabled" :disabled="!loaded" @change="toggleCapture"/>
      </div>
    </div>

    <!-- Key visible only while it exists in plaintext (just minted, or plaintext fallback).
         Once the main process has encrypted it at rest (safeStorage), the raw meta value is
         the 'enc1:' blob — shown as protected instead of ciphertext. -->
    <div class="form-item" v-if="captureEnabled && captureKey">
      <div class="form-item__meta">
        <span class="form-item__label">{{ $t('captureSettings.keyLabel') }}</span>
        <code class="capture-key-text">{{ captureKey }}</code>
        <span class="tip">{{ $t('captureSettings.keyHint') }}</span>
      </div>
      <div class="form-item__control form-item__control--inline">
        <button type="button" class="mini capture-copy-btn" @click="copyKey">{{ $t('captureSettings.copyBtn') }}</button>
        <button type="button" class="mini capture-regen-btn" @click="regenKey">{{ $t('captureSettings.regenBtn') }}</button>
      </div>
    </div>

    <div class="form-item" v-if="captureEnabled && storedEncrypted">
      <div class="form-item__meta">
        <span class="form-item__label">{{ $t('captureSettings.keyLabel') }}</span>
        <span class="tip capture-key-text">{{ $t('captureSettings.keyEncrypted') }}</span>
      </div>
      <div class="form-item__control form-item__control--inline">
        <button type="button" class="mini capture-regen-btn" @click="regenKey">{{ $t('captureSettings.regenBtn') }}</button>
      </div>
    </div>

    <!-- Plaintext fallback notice: shown only when keyring storage is genuinely unavailable -->
    <div class="form-item form-item--bare" v-if="captureEnabled && plaintextFallback">
      <div class="form-item__meta">
        <span class="tip capture-plaintext-warning">⚠ {{ $t('captureSettings.plaintextWarn') }}</span>
      </div>
    </div>

    <div class="form-item" v-if="captureEnabled">
      <div class="form-item__meta">
        <span class="form-item__label">{{ $t('captureSettings.endpointLabel') }}</span>
        <code class="capture-endpoint-text">{{ captureEndpoint }}</code>
        <span class="tip">{{ $t('captureSettings.endpointHint') }}</span>
      </div>
      <div class="form-item__control form-item__control--inline">
        <button type="button" class="mini capture-copy-btn" @click="copyEndpoint">{{ $t('captureSettings.copyBtn') }}</button>
      </div>
    </div>

    <div class="form-item form-item--bare" v-if="captureEnabled">
      <div class="form-item__meta">
        <span class="tip">{{ $t('captureSettings.howToTip') }}</span>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/** Capture-endpoint settings rows (S4 browser-extension track). Embedded since 2026-12-04 in the
 *  Connections tab's "Browser & editor extensions" section (SettingsSyncTab.vue owns the section
 *  shell + heading). Talks to the machine-local meta
 *  rows directly: '_captureEndpointEnabled' / '_captureEndpointSecret' — both '_'-prefixed so
 *  they stay machine-local. The single import is the commandBus facade (asserted by contract tests). */
import { commit } from '../../utils/commandBus.js'

const META_ENABLED_KEY = '_captureEndpointEnabled'
const META_SECRET_KEY = '_captureEndpointSecret'
const META_PORT_KEY = '_captureEndpointPort'
// MUST equal src/main/capture-endpoint/contract.cjs DEFAULT_CAPTURE_ENDPOINT
const CAPTURE_ENDPOINT_URL = 'http://127.0.0.1:7789/capture'
const SECRET_ENC_PREFIX = 'enc1:'

async function encryptForStorage (raw) {
  try {
    if (typeof window !== 'undefined' && window.todoAPI && typeof window.todoAPI.encryptSecret === 'function') {
      const enc = await window.todoAPI.encryptSecret(raw)
      if (typeof enc === 'string' && enc.startsWith(SECRET_ENC_PREFIX)) return enc
    }
  } catch { /* fall back to plaintext when OS keyring is unavailable */ }
  return raw
}

function randomKey () {
  const bytes = new Uint8Array(24)
  const c = (typeof crypto !== 'undefined' && crypto.getRandomValues) ? crypto : window.crypto
  c.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export default {
  name: 'SettingsCaptureTab',
  data () {
    return {
      loaded: false,
      captureEnabled: false,
      captureKey: '',
      storedEncrypted: false,
      justMinted: false,
      captureEndpoint: CAPTURE_ENDPOINT_URL,
      copied: false
    }
  },
  computed: {
    plaintextFallback () {
      return this.captureEnabled && !this.storedEncrypted && !!this.captureKey && !this.justMinted
    }
  },
  mounted () { this.refresh() },
  beforeUnmount () { if (this._copiedTimer) clearTimeout(this._copiedTimer) },
  methods: {
    async refresh () {
      try {
        const rows = await window.todoAPI.getMetaMany([META_ENABLED_KEY, META_SECRET_KEY, META_PORT_KEY])
        const map = {}
        for (const r of (rows || [])) map[r.key] = r.value
        const livePort = Number(map[META_PORT_KEY])
        this.captureEndpoint = (Number.isInteger(livePort) && livePort > 0 && livePort < 65536)
          ? `http://127.0.0.1:${livePort}/capture`
          : CAPTURE_ENDPOINT_URL
        this.captureEnabled = map[META_ENABLED_KEY] === '1'
        const raw = map[META_SECRET_KEY] || ''
        this.storedEncrypted = raw.startsWith(SECRET_ENC_PREFIX)
        this.captureKey = this.storedEncrypted ? '' : raw
        this.justMinted = false
        if (this.captureEnabled && !raw) {
          const fresh = randomKey()
          const toStore = await encryptForStorage(fresh)
          this.captureKey = fresh
          this.storedEncrypted = false
          this.justMinted = true
          await commit('meta', 'put', [META_SECRET_KEY, toStore])
        }
      } finally {
        this.loaded = true
      }
    },
    async toggleCapture (v) {
      const prev = this.captureEnabled
      this.captureEnabled = !!v
      try {
        await commit('meta', 'put', [META_ENABLED_KEY, v ? '1' : '0'])
        if (v && !this.captureKey && !this.storedEncrypted) {
          const fresh = randomKey()
          const toStore = await encryptForStorage(fresh)
          this.captureKey = fresh
          this.justMinted = true
          await commit('meta', 'put', [META_SECRET_KEY, toStore])
        }
      } catch (e) {
        this.captureEnabled = prev
        if (this.$message && this.$t) this.$message.error(this.$t('statsE.SettingsModal.settingsSaveFailed'))
      }
    },
    async regenKey () {
      if (typeof this.$confirm === 'function' && (this.captureKey || this.storedEncrypted)) {
        try {
          await this.$confirm(
            this.$t('captureSettings.regenConfirmMsg'),
            this.$t('captureSettings.regenConfirmTitle'),
            { type: 'warning', confirmButtonText: this.$t('captureSettings.regenBtn'), cancelButtonText: this.$t('sync.confirmCancelBtn') }
          )
        } catch {
          return
        }
      }
      try {
        const fresh = randomKey()
        const toStore = await encryptForStorage(fresh)
        await commit('meta', 'put', [META_SECRET_KEY, toStore])
        this.captureKey = fresh
        this.storedEncrypted = false
        this.justMinted = true
        if (this.$message && this.$t) this.$message.success(this.$t('captureSettings.regenDone'))
      } catch (e) {
        if (this.$message && this.$t) this.$message.error(this.$t('statsE.SettingsModal.settingsSaveFailed'))
      }
    },
    async copyKey () {
      if (!this.captureKey) return
      try {
        await navigator.clipboard.writeText(this.captureKey)
        this.copied = true
        if (this.$message && this.$t) this.$message.success(this.$t('captureSettings.copiedKey'))
        if (this._copiedTimer) clearTimeout(this._copiedTimer)
        this._copiedTimer = setTimeout(() => { this.copied = false }, 1500)
      } catch {
        if (this.$message && this.$t) this.$message.error(this.$t('aiSettings.copyFailedMsg'))
      }
    },
    async copyEndpoint () {
      try {
        await navigator.clipboard.writeText(this.captureEndpoint)
        if (this.$message && this.$t) this.$message.success(this.$t('captureSettings.copiedEndpoint'))
      } catch {
        if (this.$message && this.$t) this.$message.error(this.$t('aiSettings.copyFailedMsg'))
      }
    }
  }
}
</script>

<style>
.capture-key-text,
.capture-endpoint-text {
  display: inline-block;
  margin-top: 4px;
  padding: 2px 7px;
  border-radius: 4px;
  background: var(--hover-bg);
  border: 1px solid var(--line);
  font-family: monospace;
  font-size: 12px;
  color: var(--text-1);
  user-select: text;
  word-break: break-all;
}
.capture-plaintext-warning { color: #d98a2b !important; }
</style>
