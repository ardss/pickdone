<template>
  <div class="tab-panel">
    <!-- Unified Sync & Devices Hub: ONE status, ONE master switch, ONE + Add device wizard,
         ONE connected-devices list (phones, web browsers, and LAN computers together), with
         technical plumbing tucked into a collapsed Advanced drawer. -->
    <div class="form">
      <div class="form-label sync-section-head">
        <span>{{ $t('sync.section') }}</span>
        <span class="tip sync-free-tip">{{ $t('sync.freeForever') }}</span>
      </div>
      <div class="form-item">
        <div class="form-item__meta">
          <span class="form-item__label">{{ $t('sync.enableLabel') }}</span>
          <span class="tip">{{ $t('sync.enableTip') }}</span>
        </div>
        <div class="form-item__control">
          <el-switch :model-value="masterEnabled" :disabled="busy" @change="onToggle"/>
        </div>
      </div>

      <!-- Unified live status strip -->
      <div class="form-item form-item--bare">
        <div class="sync-status-banner">
          <span class="sync-dot" :class="unifiedStatusDot"></span>
          <span class="sync-status-banner__text">{{ unifiedStatusText }}</span>
        </div>
      </div>

      <div class="form-item" v-if="masterEnabled">
        <div class="form-item__meta">
          <span class="form-item__label">{{ $t('sync.deviceNameLabel') }}</span>
        </div>
        <div class="form-item__control">
          <el-input size="small" class="ctl-md" maxlength="40" :aria-label="$t('sync.deviceNameLabel')"
                    v-model="nameDraft" @keydown.enter="e => { if (e.isComposing || e.keyCode === 229) return; saveName() }" @blur="saveName"/>
        </div>
      </div>
    </div>

    <!-- Unified Connected Devices card + primary + Add device entry -->
    <div class="form sync-searchable" v-if="masterEnabled">
      <div class="form-label sync-devices-head">
        <span>{{ $t('sync.devicesSection') }}</span>
        <button type="button" class="primary mini" :disabled="busy" @click="openAddWizard('pick')">
          {{ $t('sync.addDeviceBtn') }}
        </button>
      </div>

      <div class="sync-devices">
        <!-- This computer -->
        <div class="sync-device-card sync-device-card--self">
          <span class="sync-dot sync-dot--ok" :aria-label="$t('sync.onlineTip')"></span>
          <span class="sync-device-icon" aria-hidden="true">💻</span>
          <span class="sync-device-name">{{ selfName }}</span>
          <span class="sync-type-pill">{{ $t('sync.thisDevice') }}</span>
        </div>

        <!-- Paired Phone / Web devices. 2026-12-04: alias rename uses the standard name↔input swap
             (v-if/v-else — the old name span used to stay visible beside the pre-filled input while
             editing); the per-device READ/WRITE scope dropdown is removed (pairing is always WRITE);
             the type pill shows the real phone/web kind instead of a blanket "Phone / Web". -->
        <div v-for="d in liveCrossDevices" :key="'cp:' + d.deviceId" class="sync-device-card" :data-device-id="d.deviceId">
          <span class="sync-dot" :class="crossDeviceFresh(d) ? 'sync-dot--ok' : 'sync-dot--off'" :aria-label="dotTipForCross(d)"></span>
          <span class="sync-device-icon" aria-hidden="true">{{ crossDeviceKind(d) === 'web' ? '🌐' : '📱' }}</span>
          <div class="sync-device-info">
            <div class="sync-device-title-row">
              <template v-if="aliasEditingId !== 'cp:' + d.deviceId">
                <span class="sync-device-name">{{ d.label || d.deviceId }}</span>
                <button class="mini sync-alias-btn"
                        :aria-label="$t('sync.aliasEdit')" :title="$t('sync.aliasEdit')"
                        :disabled="busy" @click="startCrossAlias(d)"><app-icon name="edit" :size="11"/></button>
              </template>
              <el-input v-else size="small" class="ctl-sm sync-alias-input"
                        maxlength="40" v-model="aliasDraft" :placeholder="$t('sync.aliasPh')"
                        :aria-label="$t('sync.aliasEdit')"
                        @keydown.enter="e => { if (e.isComposing || e.keyCode === 229) return; saveCrossAlias(d) }"
                        @keydown.esc.prevent="cancelAlias" @blur="saveCrossAlias(d)"/>
              <span class="sync-type-pill">{{ crossDeviceTypeLabel(d) }}</span>
            </div>
            <span class="tip sync-device-meta">
              {{ d.lastSeenAt ? $t('sync.lastSyncedAt', { time: relTime(d.lastSeenAt) }) : (d.pairedAt ? $t('sync.waitingFirstSync') : $t('sync.waitingFirstSync')) }}
            </span>
          </div>
          <div class="sync-device-actions">
            <button type="button" class="mini sync-unpair-btn" :disabled="busy" @click="askRevokeCross(d)">
              {{ $t('sync.unpairBtn') }}
            </button>
          </div>
        </div>

        <!-- Paired Desktop LAN peers -->
        <div v-for="p in peers" :key="'lan:' + p.deviceId" class="sync-device-card" :data-device-id="p.deviceId">
          <span class="sync-dot" :class="peerStatusInfo(p).dot" :title="dotTip(p)" :aria-label="dotTip(p)"></span>
          <span class="sync-device-icon" aria-hidden="true">💻</span>
          <div class="sync-device-info">
            <div class="sync-device-title-row">
              <!-- 2026-12-04: standard name↔input swap (same pattern as SnCategoryItem/HabitView) —
                   the old name span stayed visible beside the pre-filled input while editing -->
              <template v-if="aliasEditingId !== p.deviceId">
                <span class="sync-device-name">{{ peerDisplayName(p) }}</span>
                <button class="mini sync-alias-btn"
                        :aria-label="$t('sync.aliasEdit')" :title="$t('sync.aliasEdit')"
                        :disabled="busy" @click="startAlias(p)">✎</button>
              </template>
              <el-input v-else size="small" class="ctl-sm sync-alias-input"
                        maxlength="40" v-model="aliasDraft" :placeholder="$t('sync.aliasPh')"
                        :aria-label="$t('sync.aliasEdit')"
                        @keydown.enter="e => { if (e.isComposing || e.keyCode === 229) return; saveAlias(p) }"
                        @keydown.esc.prevent="cancelAlias" @blur="saveAlias(p)"/>
              <span class="sync-type-pill">{{ $t('sync.deviceTypePc') }}</span>
              <span class="sync-pending" v-if="pendingBadge(p)">{{ pendingBadge(p) }}</span>
            </div>
            <div class="sync-device-sub">
              <span class="tip sync-device-meta">{{ p.host }}</span>
              <span v-if="p.appVersion" class="tip sync-device-meta">· {{ $t('sync.peerBuild', { v: p.appVersion }) }}</span>
              <span class="tip sync-device-meta" v-if="p.lastRoundAt">· {{ $t('sync.lastRound', { time: relTime(p.lastRoundAt) }) }}</span>
              <span class="tip sync-device-meta" v-else>· {{ $t('sync.neverRan') }}</span>
            </div>
            <span v-if="p.appVersion && selfInfo.appVersion && p.appVersion !== selfInfo.appVersion" class="tip sync-device-error">
              {{ $t('sync.buildMismatch') }} <button type="button" class="mini" @click="$emit('open-updates')">{{ $t('sync.viewUpdates') }}</button>
            </span>
            <span class="tip sync-device-error" v-if="peerStatusInfo(p).labelKey === 'sync.unpairedByRemote'">{{ $t('sync.unpairedByRemote') }}</span>
            <span class="tip sync-device-error" v-else-if="peerStatusInfo(p).labelKey">{{ peerStatusLabel(p) }}</span>
          </div>
          <div class="sync-device-actions">
            <button type="button" class="mini sync-unpair-btn" v-if="!isUnpairedByRemote(p)" :disabled="busy || connecting" @click="askUnpair(p)">
              {{ $t('sync.unpairBtn') }}
            </button>
            <button type="button" class="mini" v-else :disabled="busy || connecting" @click="forgetDeadPeer(p)">
              {{ $t('sync.removeDeadPeerBtn') }}
            </button>
          </div>
        </div>

        <!-- Empty state when no other devices are connected yet -->
        <div v-if="liveCrossDevices.length === 0 && peers.length === 0" class="sync-empty-hint tip">
          {{ $t('sync.noConnectedDevices') }}
        </div>

        <!-- Nearby auto-discovered computers -->
        <template v-if="discovered.length">
          <div class="sync-group-label">{{ $t('sync.discoveredSection') }}<span class="tip sync-group-hint">{{ $t('sync.discoveredHint') }}</span></div>
          <div v-for="d in discovered" :key="d.deviceId" class="sync-device-card" :data-device-id="d.deviceId">
            <span class="sync-dot sync-dot--ok" :title="$t('sync.onlineTip')"></span>
            <span class="sync-device-icon" aria-hidden="true">💻</span>
            <div class="sync-device-info">
              <span class="sync-device-name">{{ d.deviceName || d.deviceId }}</span>
              <span class="tip sync-device-meta">{{ d.host }} · {{ $t('sync.portLabel') }} {{ d.port }}</span>
            </div>
            <div class="sync-device-actions">
              <button type="button" class="primary mini" :disabled="busy || connecting" @click="pairDiscovered(d)">
                {{ $t('sync.discoverPairBtn') }}
              </button>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- Browser & editor extensions (2026-12-04: the standalone Capture tab merged into the
         Connections tab as this second section, below the devices list). The same access key
         serves BOTH the PickDone browser extension and the VS Code extension; drag-drop into
         the window needs no setup. The primary button runs the one-click loopback handshake
         (extensionConnect:connect -> /connect?n=... in the default browser); the manual
         key/endpoint fields below stay as the fallback. -->
    <div class="form" ref="extensionsSection">
      <div class="form-label">{{ $t('sync.extensionsSection') }}</div>
      <div class="form-item form-item--bare">
        <div class="sync-ext-lead">
          <span class="tip">{{ $t('sync.extensionsLead') }}</span>
          <button type="button" class="primary mini" @click="connectBrowserExtension">{{ $t('sync.connectExtensionBtn') }}</button>
        </div>
      </div>
      <settings-capture-tab/>
    </div>

    <SyncAdvancedDrawer
      :master-enabled="masterEnabled"
      :enabled="enabled"
      :busy="busy"
      :cross-status="crossStatus"
      :active-endpoint="activeEndpoint"
      :short-id="shortId"
      :full-device-id="String(selfInfo.deviceId || deviceId || '')"
      :port="port"
      :security-strip-visible="securityStripVisible"
      :security-list="securityList"
      :conflict-backups="conflictBackups"
      :conflict-busy="conflictBusy"
      :flush-quarantine="flushQuarantine"
      :quarantine-count="quarantineCount"
      :feed-display="feedDisplay"
      :fmt-full="fmtFull"
      :rel-time="relTime"
      :feed-icon="feedIcon"
      :feed-line="feedLine"
      :relay-status="relayStatus"
      :relay-busy="relayBusy"
      @restore-conflict="askRestoreConflict"
      @toggle-local-only="onToggleLocalOnly"
      @copy="copyText"
      @relay-docs="openRelayDocs"
      @relay-save="saveRelayConfig"
      @relay-toggle="toggleRelay"
      @relay-sync="relaySyncNow"
      @relay-forget="askRelayForget"
    />

    <SyncAddDeviceWizard
      :wizard-step="wizardStep"
      :wizard-kind="wizardKind"
      :wizard-paired-success="wizardPairedSuccess"
      :busy="busy"
      :connecting="connecting"
      :cross-status="crossStatus"
      :cross-pairing="crossPairing"
      :cross-pairing-expired="crossPairingExpired"
      :cross-pair-seconds-left="crossPairSecondsLeft"
      :pairing-compact-uri="pairingCompactUri"
      :qr-svg="qrSvg"
      :lan-address-choices="lanAddressChoices"
      v-model:selected-lan-ip="selectedLanIp"
      v-model:pair-label="pairLabel"
      :discovered="discovered"
      v-model:connect-host="connectHost"
      :pairing-code="pairingCode"
      :pairing-left-sec="pairingLeftSec"
      :manual-pair-targets="manualPairTargets"
      v-model:pair-target="pairTarget"
      v-model:pair-draft="pairDraft"
      :pair-draft-ok="pairDraftOk"
      @close="closeAddWizard"
      @back="backToWizardPick"
      @start-mobile="startMobileWizard"
      @start-pc="startPcWizard"
      @open-extensions="openExtensionsFromWizard"
      @open-web="openWebCompanion"
      @enable-lan="enableLanForWizard"
      @issue-pairing="issueCrossPairing"
      @copy="copyText"
      @pair-discovered="pairDiscovered"
      @connect-peer="connectPeer"
      @show-pairing="showPairing"
      @submit-pairing="submitPairing"
    />

    <!-- Inbound desktop pair-request dialog -->
    <div class="sync-pair-overlay" v-if="incomingPair" @keydown="onPairKeydown">
      <div class="sync-pair-dialog" role="dialog" aria-modal="true" :aria-label="$t('sync.pairRequestTitle')" ref="pairDialog">
        <div class="sync-pair-dialog__title">{{ $t('sync.pairRequestTitle') }}</div>
        <div class="sync-pair-dialog__body">{{ $t('sync.pairRequestFrom', { name: incomingPair.deviceName || incomingPair.deviceId || '?', host: incomingPair.host }) }}</div>
        <div class="tip" v-if="!pairExpired">{{ $t('sync.pairCountdown', { n: incomingPair.leftSec }) }}</div>
        <div class="tip sync-pair-expired" v-if="pairExpired">{{ $t('sync.pairExpiredHint') }}</div>
        <div class="sync-pair-dialog__actions" v-if="!pairExpired">
          <button type="button" class="mini" ref="pairRejectBtn" @click="respondPair(false)">{{ $t('sync.rejectBtn') }}</button>
          <button type="button" class="primary mini" @click="respondPair(true)">{{ $t('sync.acceptBtn') }}</button>
        </div>
      </div>
    </div>

    <!-- Destructive-action confirm dialog -->
    <div class="sync-pair-overlay" v-if="confirmBox" @keydown="onConfirmKeydown">
      <div class="sync-pair-dialog" role="dialog" aria-modal="true" :aria-label="$t(confirmBox.titleKey)" ref="confirmDialog">
        <div class="sync-pair-dialog__title">{{ $t(confirmBox.titleKey) }}</div>
        <div class="sync-pair-dialog__body">{{ $t(confirmBox.textKey, confirmBox.params || {}) }}</div>
        <div class="sync-pair-dialog__actions">
          <button type="button" class="mini" ref="confirmCancelBtn" @click="cancelConfirm">{{ $t('sync.confirmCancelBtn') }}</button>
          <button type="button" class="danger-btn" @click="okConfirm">{{ $t('sync.confirmOkBtn') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/** Unified Connections settings tab: combines Phone/Web Companion bridge (window.crossPlatformAPI),
 *  Desktop-to-Desktop LAN sync (lanSync), and the browser/editor extensions section (the former
 *  Capture tab, merged 2026-12-04) behind ONE master switch, ONE + Add device wizard, and ONE
 *  connected-devices list. All existing LAN sync contracts & event handlers stay intact. */
import { getSyncSettings, getSyncStatus, setSyncEnabled, getPairingCode, setSyncDeviceName } from '../../utils/lanSync.js'
import { PAIRING_CODE_TTL_MS } from '../../../../shared/pairing-ttl.mjs'
import { qrToSvg } from '../../utils/qrSvg.js'
import SyncAddDeviceWizard from './SyncAddDeviceWizard.vue'
import SyncAdvancedDrawer from './SyncAdvancedDrawer.vue'
import SettingsCaptureTab from './SettingsCaptureTab.vue'
import { syncCrossPlatformMethods } from './syncCrossPlatformMethods.js'
import { syncLanPairMethods } from './syncLanPairMethods.js' // 2026-12-04 size split: LAN pairing flows
import { syncRelayMethods } from './syncRelayMethods.js'

const dbCallLoose = (op: string, params?: unknown) => (window.todoAPI.dbCall as unknown as (o: string, p?: unknown) => Promise<unknown>)(op, params)
const syncPairRespond = (opts: { accept: boolean }) => dbCallLoose('syncPairRespond', opts)

import { buildIncomingPairState, handlePairDialogKeydown, mapSyncFeedEvent, peerDotClass, peerPendingKind, capFeed, feedIcon, relTimeParts, securityVisible, peerFlushStalled, peerDisplayName, peerStatusInfo } from './sync-tab-helpers.js'

/** W16 (2026-10-28): sync version-gate structured codes → i18n copy. */
const SYNC_GATE_NOTICE_KEYS: Record<string, string> = {
  'peer-too-new': 'sync.peerTooNewNotice',
  'peer-too-old': 'sync.peerTooOldNotice',
  'snapshot-schema-too-new': 'sync.snapshotSchemaTooNewNotice'
}

export default {
  name: 'SettingsSyncTab',
  components: { SyncAddDeviceWizard, SyncAdvancedDrawer, SettingsCaptureTab },
  emits: ['open-updates'],
  data () {
    return {
      // Desktop LAN state
      enabled: false,
      deviceId: '',
      status: null,
      nameDraft: '',
      busy: false,
      pairingCode: '',
      pairDraft: '',
      pairTarget: '',
      connectHost: '',
      pairingExpiresAt: 0,
      pairingLeftSec: 0,
      connecting: false,
      incomingPair: null,
      pairExpired: false,
      relTick: 0,
      feedLive: [],
      throttledAlert: false,
      confirmBox: null,
      aliasEditingId: null,
      aliasDraft: '',
      conflictBackups: null,
      conflictBusy: null,

      // Phone / Web Companion bridge state (unified into the same hub)
      crossStatus: { running: false, locked: false, enabled: false, lanEnabled: false, lanReachable: false, lanAddresses: [], port: null, devices: [], challenge: null, lastError: null },
      selectedLanIp: '',
      wizardStep: null, // null | 'pick' | 'mobile' | 'pc'
      wizardKind: 'phone', // 'phone' | 'web'
      wizardPairedSuccess: false,
      pairLabel: '',
      // 2026-12-04: the READ/WRITE scope option was removed from the product — pairing is
      // ALWAYS WRITE. The field stays (the IPC contract still takes a scope argument) but
      // nothing in the UI can flip it anymore.
      pairScope: 'WRITE',
      crossPairing: null, // snapshot { challengeId, code, deviceId, endpoint, expiresAt, scope }
      crossPairSecondsLeft: 0,
      crossPairingExpired: false,

      // Self-hosted relay sync (Sync v2): sanitized adapter.status() snapshot + op-in-flight flag
      relayStatus: null,
      relayBusy: false
    }
  },
  computed: {
    masterEnabled () { return !!(this.enabled || this.crossStatus.enabled) },
    liveCrossDevices () { return (this.crossStatus.devices || []).filter(d => !d.revokedAt) },
    lanAddressChoices () {
      return Array.isArray(this.crossStatus.lanAddresses) ? this.crossStatus.lanAddresses : []
    },
    activeEndpoint () {
      if (!this.crossStatus.running || !this.crossStatus.port) return ''
      const ips = this.lanAddressChoices
      if (this.crossStatus.lanReachable && ips.length > 0) {
        const chosen = (this.selectedLanIp && ips.includes(this.selectedLanIp)) ? this.selectedLanIp : ips[0]
        return `http://${chosen}:${this.crossStatus.port}`
      }
      return `http://127.0.0.1:${this.crossStatus.port}`
    },
    unifiedStatusDot () {
      if (!this.masterEnabled) return 'sync-dot--off'
      if (this.crossStatus.lastError) return 'sync-dot--err'
      if (this.crossStatus.locked) return 'sync-dot--warn'
      if (!this.crossStatus.running) return 'sync-dot--warn'
      if (this.crossStatus.lanEnabled && this.lanAddressChoices.length === 0) return 'sync-dot--warn'
      return 'sync-dot--ok'
    },
    unifiedStatusText () {
      if (!this.masterEnabled) return this.$t('sync.statusOff')
      if (this.crossStatus.lastError) return this.$t('sync.statusBridgeError', { msg: String(this.crossStatus.lastError).slice(0, 80) })
      if (this.crossStatus.locked) return this.$t('sync.statusLocked')
      if (!this.crossStatus.running) return this.$t('sync.statusLanOnly')
      if (!this.crossStatus.lanEnabled) return this.$t('sync.statusLocalOnly')
      if (this.lanAddressChoices.length === 0) return this.$t('sync.statusNoLan')
      return this.$t('sync.statusReady')
    },
    pairingCompactUri () {
      const p = this.crossPairing
      if (!p) return ''
      const qs = new URLSearchParams()
      if (p.endpoint) qs.set('e', p.endpoint)
      qs.set('c', p.challengeId)
      qs.set('k', String(p.code))
      qs.set('d', p.deviceId)
      return `pickdone://pair?${qs.toString()}`
    },
    qrSvg () {
      return this.pairingCompactUri ? qrToSvg(this.pairingCompactUri, 184) : ''
    },
    peers () { return (this.status && this.status.peers) || [] },
    discovered () { return (this.status && this.status.discovered) || [] },
    manualPairTargets () {
      const seen = new Set()
      const out = []
      for (const d of this.discovered) {
        if (!d || !d.deviceId || seen.has(d.deviceId)) continue
        seen.add(d.deviceId)
        out.push({ deviceId: d.deviceId, name: d.deviceName || d.deviceId })
      }
      for (const p of this.peers) {
        if (!p || !p.deviceId || seen.has(p.deviceId)) continue
        seen.add(p.deviceId)
        out.push({ deviceId: p.deviceId, name: peerDisplayName(p) })
      }
      return out
    },
    selfInfo () { return (this.status && this.status.self) || {} },
    selfName () { return this.selfInfo.deviceName || this.nameDraft || 'PickDone' },
    shortId () { return String(this.selfInfo.deviceId || this.deviceId || '').slice(0, 8) },
    port () { return this.selfInfo.port || (this.status && this.status.port) || '' },
    securityList () { return (this.status && this.status.security) || [] },
    securityStripVisible () { return securityVisible(this.securityList, this.throttledAlert) },
    feedDisplay () {
      const stored = capFeed((this.status && this.status.recent) || [], 20)
      const live = capFeed(this.feedLive, 20)
      const merged = live.concat(stored).sort((a, b) => (b.at || 0) - (a.at || 0))
      return capFeed(merged, 20)
    },
    pairDraftOk () { return /^\d{6}$/.test(String(this.pairDraft || '')) },
    flushQuarantine () { return (this.status && this.status.flushQuarantine) || [] },
    quarantineCount () { return this.flushQuarantine.reduce((n, q) => n + ((q && q.count) || 0), 0) }
  },
  methods: {
    ...syncCrossPlatformMethods,
    ...syncLanPairMethods,
    ...syncRelayMethods,
    async forgetDeadPeer (p) {
      if (!p || !p.deviceId || this.busy) return
      this.busy = true
      try {
        await dbCallLoose('syncForgetPeer', { deviceId: p.deviceId })
        await this.refresh()
      } catch {
        this.$message && this.$message.error(this.$t('sync.unpairFailMsg'))
      } finally {
        this.busy = false
      }
    },
    async loadConflictBackups () {
      try {
        const list = await dbCallLoose('syncConflictBackupsList')
        this.conflictBackups = Array.isArray(list) ? list : []
      } catch (e) { this.conflictBackups = null }
    },
    askRestoreConflict (b) {
      if (!b || !b.key || this.conflictBusy === b.key) return
      this.askConfirm('sync.conflictRestoreTitle', 'sync.conflictRestoreConfirm', { key: b.originalKey || b.key }, () => this.restoreConflict(b))
    },
    async restoreConflict (b) {
      this.conflictBusy = b.key
      try {
        await dbCallLoose('syncConflictBackupRestore', { key: b.key })
        this.$message.success(this.$t('sync.conflictRestored'))
      } catch (e) {
        this.$message.error(this.$t('sync.conflictRestoreFail'))
      } finally {
        this.conflictBusy = null
        this.loadConflictBackups()
      }
    },
    dotClass (p) {
      void this.relTick
      return peerDotClass(p)
    },
    peerDisplayName (p) { return peerDisplayName(p) },
    startAlias (p) {
      if (!p || !p.deviceId) return
      this.aliasEditingId = p.deviceId
      this.aliasDraft = p.alias || ''
      this.focusAliasInput()
    },
    async saveAlias (p) {
      if (!p || this.aliasEditingId !== p.deviceId) return
      this.aliasEditingId = null
      const alias = String(this.aliasDraft || '').trim()
      // 2026-12-04 alias-rename fix (standard edit pattern): an EMPTY input CANCELS the edit —
      // it must not wipe the alias back to the raw device id; an unchanged draft is a silent no-op.
      if (!alias || alias === String(p.alias || '')) return
      try {
        await dbCallLoose('syncSetPeerAlias', { deviceId: p.deviceId, alias })
        this.$message.success(this.$t('sync.aliasSaved'))
        this.refresh()
      } catch (e) { this.$message.error(this.$t('sync.aliasSaveFail')) }
    },
    /* Esc in the inline alias input: discard the draft (blur then early-returns in save*) */
    cancelAlias () { this.aliasEditingId = null },
    /* Select-all on open: focus + select the freshly mounted inline alias input */
    focusAliasInput () {
      this.$nextTick(() => {
        const input = this.$el && this.$el.querySelector('.sync-alias-input input')
        if (input) { input.focus(); if (typeof input.select === 'function') input.select() }
      })
    },
    feedIcon (k) { return feedIcon(k) },
    isUnpairedByRemote (p) { return this.peerStatusInfo(p).labelKey === 'sync.unpairedByRemote' },
    isFlushStalled (p) { return peerFlushStalled(p) },
    peerStatusLabel (p) {
      void this.relTick
      const info = this.peerStatusInfo(p)
      if (!info || !info.labelKey) return ''
      if (info.labelKey === 'sync.errorPrefix') return this.$t('sync.errorPrefix', { msg: String(p.lastError || '').slice(0, 60) })
      if (info.labelKey === 'sync.hibernatingNotice') return this.$t('sync.hibernatingNotice', { n: info.retryInSec != null ? info.retryInSec : 0 })
      return this.$t(info.labelKey)
    },
    peerStatusInfo (p) {
      void this.relTick
      return peerStatusInfo(p)
    },
    dotTip (p) {
      void this.relTick
      if (p && p.lastError && p.lastErrorAt && (Date.now() - p.lastErrorAt) < 5 * 60 * 1000) return this.$t('sync.errTip')
      return this.$t(p && p.online ? 'sync.onlineTip' : 'sync.offlineTip')
    },
    pendingBadge (p) {
      const kind = peerPendingKind(p && p.pendingCount)
      if (!kind) return ''
      return kind === 'behind' ? this.$t('sync.behindN', { n: p.pendingCount }) : this.$t('sync.synced')
    },
    feedLine (it) {
      const kindKey = { push: 'sync.kindPush', pull: 'sync.kindPull', error: 'sync.kindError', pair: 'sync.kindPair', snapshot: 'sync.kindSnapshot' }[it.kind] || 'sync.kindPush'
      const who = it.peer ? `${it.peer} · ` : ''
      const detail = it.detail ? ` ${it.detail}` : ''
      return `${this.$t(kindKey)} · ${who}${detail}`.trim()
    },
    relTime (ts) {
      void this.relTick
      const { n, unit } = relTimeParts(ts)
      if (unit === 'now') return this.$t('sync.relJustNow')
      return this.$t(unit === 'min' ? 'sync.relMinutes' : unit === 'hour' ? 'sync.relHours' : 'sync.relDays', { n })
    },
    fmt (ts) {
      try { return window.dayjs ? window.dayjs(ts).format('HH:mm') : new Date(ts).toLocaleTimeString() } catch (e) { return '' }
    },
    fmtFull (ts) {
      try { return window.dayjs ? window.dayjs(ts).format('YYYY-MM-DD HH:mm') : new Date(ts).toLocaleString() } catch (e) { return '' }
    },
    async refresh () {
      await this.refreshCross()
      this.refreshRelay()
      try {
        const s = await getSyncSettings()
        this.enabled = !!s.enabled
        this.deviceId = s.deviceId || ''
        if (!this.nameDraft) this.nameDraft = s.deviceName || ''
        if (this.enabled) {
          this.status = await getSyncStatus()
        }
      } catch (e) { /* main process without LAN sync (CLI/test host) */ }
    },
    onSyncEvent (evt) {
      if (!evt || !evt.type) return
      if (evt.type === 'pair-request') this.showIncomingPair(evt)
      else if (evt.type === 'pair-accepted') this.$message.success(this.$t('sync.pairOkMsg'))
      else if (evt.type === 'pair-rejected') this.$message.error(this.$t('sync.pairRejectedMsg'))
      else if (evt.type === 'pair-throttled') this.throttledAlert = true
      else if (evt.type === 'round-done' || evt.type === 'round-error') {
        const kind = evt.type === 'round-error' ? 'error' : (evt.kind === 'snapshot' ? 'snapshot' : (evt.dir === 'pull' ? 'pull' : 'push'))
        const gateKey = evt.type === 'round-error' && SYNC_GATE_NOTICE_KEYS[evt.code as string]
        const detail = gateKey ? this.$t(gateKey) : (evt.detail || evt.error || '')
        this.feedLive = [{ at: Date.now(), kind, peer: evt.deviceName || evt.deviceId || '', detail }].concat(this.feedLive).slice(0, 50)
        if (gateKey) this.$message.warning(this.$t(gateKey))
      } else if (evt.type === 'egress-hydration-failed') {
        const n = evt.count || (Array.isArray(evt.failures) ? evt.failures.length : 0)
        this.feedLive = [{ at: Date.now(), kind: 'error', peer: '', detail: this.$t('sync.egressHydrationFailed', { n }) }].concat(this.feedLive).slice(0, 50)
        this.$message.warning(this.$t('sync.egressHydrationFailed', { n }))
      } else if (evt.type === 'oplog-append-failed') {
        this.feedLive = [{ at: Date.now(), kind: 'error', peer: '', detail: evt.error || this.$t('sync.oplogAppendFailed') }].concat(this.feedLive).slice(0, 50)
        this.$message.warning(this.$t('sync.oplogAppendFailed'))
      } else if (evt.type === 'peer-unauthorized') {
        const who = evt.deviceName || evt.deviceId || ''
        const gateKey = SYNC_GATE_NOTICE_KEYS[evt.code as string]
        const notice = gateKey ? this.$t(gateKey) : this.$t('sync.peerUnauthorizedNotice')
        this.feedLive = [{ at: Date.now(), kind: 'error', peer: who, detail: notice }].concat(this.feedLive).slice(0, 50)
        this.$message.warning(notice)
      } else {
        const mapped = mapSyncFeedEvent(evt, (k, p) => this.$t(k, p))
        if (mapped) {
          this.feedLive = [mapped.entry].concat(this.feedLive).slice(0, 50)
          if (mapped.toast) this.$message[mapped.toast.level](mapped.toast.text)
        }
      }
      this.refresh()
    },
    bindSyncEvents () {
      if (this._syncEventBound) return
      const api = (typeof window !== 'undefined' && window.todoAPI) as unknown as Record<string, unknown> | null
      if (api && typeof api.onSyncEvent === 'function') {
        const off = (api.onSyncEvent as (cb: (evt: { type?: string }) => void) => (void | (() => void)))(this.onSyncEvent)
        this._syncEventDisposer = typeof off === 'function' ? off : null
        this._syncEventBound = true
      }
    },
    checkPendingPair () {
      const pp = this.status && this.status.pendingPair
      if (pp && !this.incomingPair) this.showIncomingPair({ deviceName: pp.deviceName, deviceId: pp.deviceId, host: pp.host, at: pp.at })
    },
    showIncomingPair (evt) {
      if (this._pairExpiryTimer) { clearTimeout(this._pairExpiryTimer); this._pairExpiryTimer = null }
      this.pairExpired = false
      this.incomingPair = buildIncomingPairState(evt)
      if (this.incomingPair.leftSec === 0) this.tickIncomingPair()
      if (!this._pairReqTimer) this._pairReqTimer = setInterval(() => this.tickIncomingPair(), 1000)
      this.focusPairDialog()
    },
    focusPairDialog () {
      if (typeof document === 'undefined') return
      this._pairPrevFocus = document.activeElement
      this.$nextTick(() => {
        const btn = this.$refs.pairRejectBtn as HTMLButtonElement | undefined
        if (btn && btn.focus) btn.focus()
      })
    },
    onPairKeydown (e) {
      handlePairDialogKeydown(e, this.$refs.pairDialog, () => this.respondPair(false))
    },
    tickIncomingPair () {
      if (!this.incomingPair) { clearInterval(this._pairReqTimer); this._pairReqTimer = null; return }
      this.incomingPair.leftSec = Math.max(0, Math.floor((this.incomingPair.expiresAt - Date.now()) / 1000))
      if (this.incomingPair.leftSec === 0 && !this.pairExpired) {
        this.pairExpired = true
        if (!this._pairExpiryTimer) this._pairExpiryTimer = setTimeout(() => this.dismissIncomingPair(), 2500)
      }
    },
    dismissIncomingPair () {
      this.incomingPair = null
      if (this._pairReqTimer) { clearInterval(this._pairReqTimer); this._pairReqTimer = null }
      if (this._pairExpiryTimer) { clearTimeout(this._pairExpiryTimer); this._pairExpiryTimer = null }
      const prev = this._pairPrevFocus
      if (prev && prev.focus && document.contains(prev)) { try { prev.focus() } catch (e) { /* gone */ } }
      this._pairPrevFocus = null
    },
    async respondPair (accept) {
      const req = this.incomingPair
      this.dismissIncomingPair()
      try {
        const r = (await syncPairRespond({ accept: !!accept })) as { ok?: boolean } | null
        if (accept) (r && r.ok) ? this.$message.success(this.$t('sync.pairOkMsg')) : this.$message.warning(this.$t('sync.pairExpiredMsg'))
      } catch (e) { this.$message.error(this.$t('sync.pairFailMsg')) }
      if (req) this.refresh()
    },
    // pairDiscovered / connectPeer / submitPairing moved to syncLanPairMethods.js (2026-12-04
    // size split — identical `this` bindings via the methods mixin convention).
    askConfirm (titleKey, textKey, params, onOk) {
      this.confirmBox = { titleKey, textKey, params: params || {}, onOk }
      if (typeof document !== 'undefined') this._confirmPrevFocus = document.activeElement
      this.$nextTick(() => {
        const btn = this.$refs.confirmCancelBtn as HTMLButtonElement | undefined
        if (btn && btn.focus) btn.focus()
      })
    },
    restoreConfirmFocus () {
      const prev = this._confirmPrevFocus
      if (prev && prev.focus && document.contains(prev)) { try { prev.focus() } catch (e) { /* gone */ } }
      this._confirmPrevFocus = null
    },
    cancelConfirm () { this.confirmBox = null; this.restoreConfirmFocus() },
    okConfirm () {
      const box = this.confirmBox
      this.confirmBox = null
      this.restoreConfirmFocus()
      if (box && typeof box.onOk === 'function') box.onOk()
    },
    onConfirmKeydown (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.cancelConfirm() }
    },
    askUnpair (p) {
      if (!p || !p.deviceId || this.busy || this.connecting) return
      const name = p.deviceName || p.deviceId
      this.askConfirm('sync.unpairTitle', 'sync.unpairConfirm', { name }, async () => {
        this.busy = true
        try {
          await dbCallLoose('syncUnpairPeer', { deviceId: p.deviceId })
          this.$message.success(this.$t('sync.unpairDoneMsg', { name }))
        } catch (e) { this.$message.error(this.$t('sync.unpairFailMsg')) } finally {
          this.busy = false
          this.refresh()
        }
      })
    },
    async onToggle (v) {
      this.busy = true
      const on = !!v
      let crossErr = null
      let lanErr = null
      let crossAttempted = false
      try {
        const api = typeof window !== 'undefined' ? window.crossPlatformAPI : null
        if (api && typeof api.setEnabled === 'function') {
          crossAttempted = true
          try {
            this.crossStatus = await api.setEnabled(on, { lan: on })
          } catch (err) {
            crossErr = err
            console.warn('[sync] crossPlatform toggle failed:', err)
          }
        }
        try {
          const s = await setSyncEnabled(on)
          this.enabled = !!s.enabled
          this.status = this.enabled ? await getSyncStatus() : null
        } catch (err) {
          lanErr = err
          // If LAN sync backend is absent (e.g. isolated env), rely on crossPlatform state
          if (!this.crossStatus.enabled) this.enabled = false
        }
        if (!on) {
          this.closeAddWizard()
          if (this.$store) { try { this.$store.commit('tomatoAnnounce/clearRemote') } catch (e) { /* store absent */ } }
        }
        if ((crossAttempted && crossErr && lanErr) || (!crossAttempted && lanErr)) {
          this.$message.error(this.$t('sync.toggleFailed'))
        } else if (on && (crossErr || lanErr)) {
          this.$message.warning(this.$t('sync.togglePartialWarn'))
        } else if (on && !this.masterEnabled) {
          this.$message.error(this.$t('sync.toggleFailed'))
        } else {
          this.$message.success(this.$t(this.masterEnabled ? 'sync.enabledMsg' : 'sync.disabledMsg'))
        }
      } catch (e) {
        this.$message.error(this.$t('sync.toggleFailed'))
      } finally {
        this.busy = false
      }
    },
    async saveName () {
      if (this._nameSaving) return
      const name = String(this.nameDraft || '').trim()
      if (!name) { await this.refresh(); return }
      if (name === this._lastNameSaved) return
      this._lastNameSaved = name
      this._nameSaving = true
      try {
        const s = await setSyncDeviceName(name)
        this.nameDraft = s.deviceName || name
        this._lastNameSaved = s.deviceName || name
        this.$message.success(this.$t('sync.nameSavedMsg'))
      } catch (e) {
        this._lastNameSaved = null
        this.$message.error(this.$t('sync.nameSaveFailed'))
      } finally { this._nameSaving = false }
    },
    async showPairing () {
      try {
        const r = await getPairingCode()
        if (!r || !r.code) { this.$message.error(this.$t('sync.pairingUnavailable')); return }
        this.pairingCode = r.code
        this.pairingExpiresAt = r.expiresAt || (Date.now() + PAIRING_CODE_TTL_MS)
        this.tickPairing()
        if (!this._pairTimer) this._pairTimer = setInterval(() => this.tickPairing(), 1000)
      } catch (e) { this.$message.error(this.$t('sync.pairingUnavailable')) }
    },
    tickPairing () {
      this.pairingLeftSec = Math.max(0, Math.floor((this.pairingExpiresAt - Date.now()) / 1000))
      if (this.pairingLeftSec === 0) { this.pairingCode = ''; clearInterval(this._pairTimer); this._pairTimer = null }
    },
    startRelTicker () {
      if (this._relTimer) return
      this._relTimer = setInterval(() => { this.relTick++ }, 30 * 1000)
    }
  },
  beforeUnmount () {
    if (this._pairTimer) { clearInterval(this._pairTimer); this._pairTimer = null }
    if (this._pairReqTimer) { clearInterval(this._pairReqTimer); this._pairReqTimer = null }
    if (this._pairExpiryTimer) { clearTimeout(this._pairExpiryTimer); this._pairExpiryTimer = null }
    if (this._crossCountdownTimer) { clearInterval(this._crossCountdownTimer); this._crossCountdownTimer = null }
    if (this._wizardPollTimer) { clearInterval(this._wizardPollTimer); this._wizardPollTimer = null }
    if (this._relTimer) { clearInterval(this._relTimer); this._relTimer = null }
    if (this._syncEventDisposer) { try { this._syncEventDisposer() } catch (e) { /* already gone */ } this._syncEventDisposer = null }
    this._syncEventBound = false
  },
  mounted () {
    this.refresh().then(() => this.checkPendingPair())
    this.loadConflictBackups()
    this.bindSyncEvents()
    this.startRelTicker()
  }
}
</script>

<style>
@import "./settingsSyncTab.css";
</style>
