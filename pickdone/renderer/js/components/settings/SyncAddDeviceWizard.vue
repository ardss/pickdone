<template>
  <!-- Unified + Add Device Modal Wizard (extracted from SettingsSyncTab.vue) -->
  <div class="sync-pair-overlay" v-if="wizardStep" @click.self="$emit('close')">
    <div class="sync-pair-dialog sync-wizard-dialog" role="dialog" aria-modal="true" :aria-label="$t('sync.wizardTitle')"
         tabindex="-1" ref="wizardDialog" @keydown.esc.stop.prevent="$emit('close')" @keydown.tab="onWizardTab">
      <div class="sync-wizard-head">
        <div class="sync-pair-dialog__title">{{ $t('sync.wizardTitle') }}</div>
        <button type="button" class="sync-wizard-close" :aria-label="$t('sync.wizardClose')" @click="$emit('close')"><app-icon name="x" :size="16"/></button>
      </div>

      <!-- Step 1: Pick device type. 2026-12-04: the browser/editor extensions are NOT a device
           type — the former 4th tile is now a plain text link below the tiles that closes the
           wizard and scrolls to the extensions section of the Connections tab. -->
      <template v-if="wizardStep === 'pick'">
        <p class="tip sync-wizard-lead">{{ $t('sync.wizardPickPrompt') }}</p>
        <div class="sync-wizard-grid">
          <button type="button" class="sync-wizard-tile" @click="$emit('start-mobile', 'phone')">
            <span class="sync-wizard-tile__icon" aria-hidden="true"><app-icon name="smartphone" :size="20"/></span>
            <span class="sync-wizard-tile__body">
              <strong>{{ $t('sync.wizardPhoneTitle') }}</strong>
              <span class="tip">{{ $t('sync.wizardPhoneDesc') }}</span>
            </span>
          </button>
          <button type="button" class="sync-wizard-tile" @click="$emit('start-mobile', 'web')">
            <span class="sync-wizard-tile__icon" aria-hidden="true"><app-icon name="globe" :size="20"/></span>
            <span class="sync-wizard-tile__body">
              <strong>{{ $t('sync.wizardWebTitle') }}</strong>
              <span class="tip">{{ $t('sync.wizardWebDesc') }}</span>
            </span>
          </button>
          <button type="button" class="sync-wizard-tile" @click="$emit('start-pc')">
            <span class="sync-wizard-tile__icon" aria-hidden="true"><app-icon name="monitor" :size="20"/></span>
            <span class="sync-wizard-tile__body">
              <strong>{{ $t('sync.wizardPcTitle') }}</strong>
              <span class="tip">{{ $t('sync.wizardPcDesc') }}</span>
            </span>
          </button>
        </div>
        <div class="sync-wizard-ext-link">
          <button type="button" class="sync-wizard-ext-link__btn" @click="$emit('open-extensions')">
            {{ $t('sync.wizardExtLink') }}
          </button>
        </div>
      </template>

      <!-- Step 2a: Phone / Web pairing (auto-issued compact QR + 1-click Copy) -->
      <template v-else-if="wizardStep === 'mobile'">
        <div v-if="wizardPairedSuccess" class="sync-wizard-success">
          <span class="sync-wizard-success__badge"><app-icon name="check" :size="20"/></span>
          <strong>{{ $t('sync.wizardSuccess') }}</strong>
          <div class="sync-pair-dialog__actions">
            <button type="button" class="primary mini" @click="$emit('close')">{{ $t('sync.wizardClose') }}</button>
          </div>
        </div>
        <template v-else>
          <div class="sync-wizard-controls">
            <div class="sync-wizard-field">
              <span class="form-item__label">{{ $t('crossPlatform.pairDeviceIdLabel') }}</span>
              <el-input size="small" class="ctl-md" maxlength="40" :model-value="pairLabel"
                        :aria-label="$t('crossPlatform.pairDeviceIdLabel')"
                        @update:model-value="v => $emit('update:pairLabel', v)" @change="$emit('issue-pairing')"/>
            </div>
          </div>
          <!-- 2026-12-04: the READ/WRITE scope selector is gone from the product (pairing is
               always WRITE). Instead one plain sentence about what pairing does to data —
               accurate per shared/cross-platform LWW semantics: the newer change wins and
               deletions propagate as tombstones. -->
          <p class="tip sync-wizard-data-note">{{ $t('sync.pairDataNote') }}</p>

          <div v-if="wizardKind === 'web'" class="sync-wizard-web-hint">
            <span>{{ $t('sync.webOpenHint') }}</span>
            <a href="https://pickdone.app/app/" target="_blank" rel="noopener" @click.prevent="$emit('open-web')">{{ $t('sync.webOpenBtn') }}</a>
          </div>

          <div v-if="wizardKind === 'phone' && crossStatus.running && !crossStatus.lanReachable" class="sync-notice-banner sync-notice-banner--warn">
            <span class="sync-notice-banner__text">{{ $t('sync.localOnlyPhoneWarn') }}</span>
            <button type="button" class="primary mini" :disabled="busy" @click="$emit('enable-lan')">{{ $t('sync.allowLanBtn') }}</button>
          </div>

          <div v-else-if="crossStatus.lanEnabled && lanAddressChoices.length === 0" class="sync-notice-banner sync-notice-banner--warn">
            <span class="sync-notice-banner__text">{{ $t('sync.noLanQrWarn') }}</span>
          </div>

          <div v-if="crossPairing && !crossPairingExpired" class="cross-pair-card">
            <div v-if="qrSvg" class="cross-qr-box" v-html="qrSvg"></div>
            <div class="cross-pair-info">
              <div class="cross-pair-code-row">
                <span class="cross-pair-code">{{ crossPairing.code }}</span>
                <span class="tip cross-pair-ttl">{{ $t('crossPlatform.pairExpiresIn', { n: crossPairSecondsLeft }) }}</span>
              </div>
              <div v-if="crossPairing.endpoint" class="cross-endpoint-line">
                <span class="cross-endpoint-label">{{ $t('crossPlatform.endpointLabel') }}:</span>
                <code class="cross-endpoint-url">{{ crossPairing.endpoint }}</code>
              </div>
              <div class="cross-pair-actions">
                <button type="button" class="primary mini" @click="$emit('copy', pairingCompactUri)">
                  {{ $t('crossPlatform.copyBundleBtn') }}
                </button>
                <button type="button" class="mini" :disabled="busy" @click="$emit('issue-pairing')">
                  {{ $t('sync.wizardRegen') }}
                </button>
              </div>
              <p class="tip cross-pair-tip">{{ $t('crossPlatform.pairCodeTip') }}</p>
            </div>
          </div>

          <div v-else class="sync-wizard-expired">
            <p class="tip">{{ $t('sync.wizardExpired') }}</p>
            <button type="button" class="primary mini" :disabled="busy" @click="$emit('issue-pairing')">
              {{ $t('sync.wizardRegen') }}
            </button>
          </div>

          <div v-if="lanAddressChoices.length > 1" class="sync-wizard-field sync-wizard-alt-ip">
            <span class="form-item__label">{{ $t('sync.altAddressLabel') }}</span>
            <el-select size="small" class="ctl-md" :model-value="selectedLanIp"
                       @update:model-value="v => $emit('update:selectedLanIp', v)" @change="$emit('issue-pairing')">
              <el-option v-for="ip in lanAddressChoices" :key="ip" :value="ip" :label="ip"/>
            </el-select>
          </div>

          <details class="sync-troubleshoot">
            <summary>{{ $t('sync.troubleshootTitle') }}</summary>
            <ul>
              <li>{{ $t('sync.troubleshoot1') }}</li>
              <li>{{ $t('sync.troubleshoot2') }}</li>
              <li v-if="lanAddressChoices.length > 1">{{ $t('sync.troubleshoot3') }}</li>
            </ul>
          </details>

          <div class="sync-pair-dialog__actions">
            <button type="button" class="mini" @click="$emit('back')">{{ $t('sync.wizardBack') }}</button>
            <button type="button" class="mini" @click="$emit('close')">{{ $t('sync.wizardClose') }}</button>
          </div>
        </template>
      </template>

      <!-- Step 2b: Another Computer (LAN discovery + wide IP input + manual fallback) -->
      <template v-else-if="wizardStep === 'pc'">
        <div v-if="discovered.length" class="sync-wizard-discovered">
          <div class="sync-group-label">{{ $t('sync.discoveredSection') }}</div>
          <div v-for="d in discovered" :key="'w:' + d.deviceId" class="sync-device-card">
            <span class="sync-dot sync-dot--ok"></span>
            <div class="sync-device-info">
              <span class="sync-device-name">{{ d.deviceName || d.deviceId }}</span>
              <span class="tip sync-device-meta">{{ d.host }} · {{ $t('sync.portLabel') }} {{ d.port }}</span>
            </div>
            <div class="sync-device-actions">
              <button type="button" class="primary mini" :disabled="busy || connecting" @click="$emit('pair-discovered', d)">
                {{ $t('sync.discoverPairBtn') }}
              </button>
            </div>
          </div>
        </div>

        <div class="form-item sync-wizard-row">
          <div class="form-item__meta">
            <span class="form-item__label">{{ $t('sync.addPeerLabel') }}</span>
            <span class="tip" v-if="!connecting">{{ $t('sync.addPeerTip') }}</span>
            <span class="tip" v-if="connecting">{{ $t('sync.pairWaiting') }}</span>
          </div>
          <div class="form-item__control form-item__control--inline">
            <el-input size="small" class="ctl-lg" :placeholder="$t('sync.addPeerHostPh')" :aria-label="$t('sync.addPeerLabel')" :model-value="connectHost"
                      @update:model-value="v => $emit('update:connectHost', v)"
                      @keydown.enter="e => { if (e.isComposing || e.keyCode === 229) return; if (!busy && !connecting && connectHost) $emit('connect-peer') }"/>
            <button type="button" class="primary mini" :class="{ 'sync-connecting': connecting }" :disabled="busy || connecting || !connectHost" @click="$emit('connect-peer')">
              {{ $t('sync.connectBtn') }}
            </button>
          </div>
        </div>

        <div class="sync-collapse-head">
          <button type="button" class="sync-collapse-toggle" @click="manualOpen = !manualOpen">
            <span>{{ $t('sync.manualPairLabel') }}</span>
            <app-icon class="sync-collapse-caret" :name="manualOpen ? 'chevron-down' : 'chevron-right'" :size="14"/>
          </button>
        </div>
        <div v-if="manualOpen" class="sync-manual-box">
          <div class="form-item sync-wizard-row">
            <div class="form-item__meta">
              <span class="form-item__label">{{ $t('sync.pairingLabel') }}</span>
              <span class="tip" v-if="pairingCode">{{ $t('sync.pairingExpiresIn', { n: pairingLeftSec }) }}</span>
            </div>
            <div class="form-item__control form-item__control--inline">
              <button type="button" class="mini" :disabled="busy" @click="$emit('show-pairing')">{{ pairingCode || $t('sync.pairingBtn') }}</button>
            </div>
          </div>
          <div class="form-item sync-wizard-row">
            <div class="form-item__meta">
              <span class="form-item__label">{{ $t('sync.pairInputLabel') }}</span>
            </div>
            <div class="form-item__control form-item__control--inline">
              <el-select v-if="manualPairTargets.length" size="small" class="ctl-sm" :model-value="pairTarget" :aria-label="$t('sync.pairTargetLabel')"
                         @update:model-value="v => $emit('update:pairTarget', v)">
                <el-option v-for="t in manualPairTargets" :key="t.deviceId" :value="t.deviceId" :label="t.name"/>
              </el-select>
              <el-input size="small" class="ctl-sm" maxlength="6" :placeholder="$t('sync.pairInputPh')"
                        :aria-label="$t('sync.pairInputLabel')" :model-value="pairDraft"
                        @update:model-value="v => $emit('update:pairDraft', v)"
                        @keydown.enter="e => { if (e.isComposing || e.keyCode === 229) return; if (!busy && pairDraftOk) $emit('submit-pairing') }"/>
              <button type="button" class="primary mini" :disabled="busy || !pairDraftOk" @click="$emit('submit-pairing')">{{ $t('sync.pairSubmitBtn') }}</button>
            </div>
          </div>
        </div>

        <div class="sync-pair-dialog__actions">
          <button type="button" class="mini" @click="$emit('back')">{{ $t('sync.wizardBack') }}</button>
          <button type="button" class="mini" @click="$emit('close')">{{ $t('sync.wizardClose') }}</button>
        </div>
      </template>
    </div>
  </div>
</template>

<script lang="ts">
export default {
  name: 'SyncAddDeviceWizard',
  props: {
    wizardStep: { type: String, default: null },
    wizardKind: { type: String, default: 'phone' },
    wizardPairedSuccess: { type: Boolean, default: false },
    busy: { type: Boolean, default: false },
    connecting: { type: Boolean, default: false },
    crossStatus: { type: Object, required: true },
    crossPairing: { type: Object, default: null },
    crossPairingExpired: { type: Boolean, default: false },
    crossPairSecondsLeft: { type: Number, default: 0 },
    pairingCompactUri: { type: String, default: '' },
    qrSvg: { type: String, default: '' },
    lanAddressChoices: { type: Array as () => string[], default: () => [] },
    selectedLanIp: { type: String, default: '' },
    pairLabel: { type: String, default: '' },
    discovered: { type: Array as () => Array<Record<string, any>>, default: () => [] },
    connectHost: { type: String, default: '' },
    pairingCode: { type: String, default: '' },
    pairingLeftSec: { type: Number, default: 0 },
    manualPairTargets: { type: Array as () => Array<Record<string, any>>, default: () => [] },
    pairTarget: { type: String, default: '' },
    pairDraft: { type: String, default: '' },
    pairDraftOk: { type: Boolean, default: false }
  },
  emits: [
    'close', 'back', 'start-mobile', 'start-pc', 'open-extensions', 'open-web',
    'enable-lan', 'issue-pairing', 'copy', 'pair-discovered', 'connect-peer',
    'show-pairing', 'submit-pairing', 'update:pairLabel',
    'update:selectedLanIp', 'update:connectHost', 'update:pairTarget', 'update:pairDraft'
  ],
  data () {
    return { manualOpen: false }
  },
  watch: {
    wizardStep (v) {
      if (v) {
        this.$nextTick(() => {
          const dlg = this.$refs.wizardDialog as HTMLElement | undefined
          if (dlg && typeof dlg.focus === 'function') dlg.focus()
        })
      }
    }
  },
  methods: {
    onWizardTab (e: KeyboardEvent) {
      const dlg = this.$refs.wizardDialog as HTMLElement | undefined
      if (!dlg) return
      const focusables = [...dlg.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')] as HTMLElement[]
      if (!focusables.length) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === dlg)) {
        e.preventDefault(); last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault(); first.focus()
      }
    }
  }
}
</script>
