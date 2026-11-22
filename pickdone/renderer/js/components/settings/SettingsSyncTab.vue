<template>
  <div class="tab-panel">
    <!-- The root must stay a single element (no comment before the root div): a comment sibling
         before the root makes the component root a Fragment and Vue cannot apply the parent's
         v-show directive in dev builds (dev compiler keeps comments; prod strips them). -->
    <!-- LAN sync tab (P3a); lazily gated by the parent's v-if on local tab state. -->
    <!-- free-forever tip on the header line: a dedicated empty-label card read as clutter -->
    <div class="form">
      <div class="form-label sync-section-head">{{ $t('sync.section') }}<span class="tip sync-free-tip">{{ $t('sync.freeForever') }}</span></div>
      <div class="form-item"><span class="form-item__label">{{ $t('sync.enableLabel') }}</span>
        <div class="form-item__control">
          <el-switch :model-value="enabled" :disabled="busy" @change="onToggle"/>
          <span class="tip">{{ $t('sync.enableTip') }}</span>
        </div></div>
      <div class="form-item"><span class="form-item__label">{{ $t('sync.deviceNameLabel') }}</span>
        <div class="form-item__control">
          <el-input size="small" class="ctl-md" maxlength="40" :aria-label="$t('sync.deviceNameLabel')"
                    v-model="nameDraft" @keydown.enter="e => { if (e.isComposing || e.keyCode === 229) return; saveName() }" @blur="saveName"/>
        </div></div>
    </div>

    <!-- Device Center: this device + peers -->
    <div class="form" v-if="enabled">
      <div class="form-label">{{ $t('sync.devicesSection') }}</div>
      <div class="sync-devices">
        <div class="sync-device-card sync-device-card--self">
          <span class="sync-dot sync-dot--ok" :aria-label="$t('sync.onlineTip')"></span>
          <span class="sync-device-name">{{ selfName }}</span>
          <span class="tip sync-device-meta">{{ $t('sync.thisDevice') }}</span>
          <span class="tip sync-device-meta" :title="String(selfInfo.deviceId || deviceId || '')">{{ $t('sync.deviceIdShort', { id: shortId }) }} · {{ $t('sync.portLabel') }} {{ port }}</span>
        </div>
        <div v-for="p in peers" :key="p.deviceId" class="sync-device-card" :data-device-id="p.deviceId">
          <span class="sync-dot" :class="peerStatusInfo(p).dot" :title="dotTip(p)" :aria-label="dotTip(p)"></span>
          <!-- F1 (round-2 P1): alias wins display order, then the advertised deviceName (main now
               carries it — the payload used to only have `name`, so raw UUIDs were shown), then
               the raw record fields. Pencil icon = inline machine-local alias editor. -->
          <span class="sync-device-name">{{ peerDisplayName(p) }}</span>
          <button class="mini sync-alias-btn" v-if="aliasEditingId !== p.deviceId"
                  :aria-label="$t('sync.aliasEdit')" :title="$t('sync.aliasEdit')"
                  :disabled="busy" @click="startAlias(p)">✎</button>
          <el-input v-if="aliasEditingId === p.deviceId" size="small" class="ctl-sm sync-alias-input"
                    maxlength="40" v-model="aliasDraft" :placeholder="$t('sync.aliasPh')"
                    :aria-label="$t('sync.aliasEdit')" @keydown.enter="e => { if (e.isComposing || e.keyCode === 229) return; saveAlias(p) }" @blur="saveAlias(p)"/>
          <span class="tip sync-device-meta">{{ p.host }}</span>
          <span v-if="p.appVersion" class="tip sync-device-meta">{{ $t('sync.peerBuild', { v: p.appVersion }) }}</span>
          <span v-if="p.appVersion && selfInfo.appVersion && p.appVersion !== selfInfo.appVersion" class="tip sync-device-error">{{ $t('sync.buildMismatch') }} <button class="mini" @click="$emit('open-updates')">{{ $t('sync.viewUpdates') }}</button></span>
          <span class="tip sync-device-meta" v-if="p.lastRoundAt">{{ $t('sync.lastRound', { time: relTime(p.lastRoundAt) }) }}</span>
          <span class="tip sync-device-meta" v-else>{{ $t('sync.neverRan') }}</span>
          <span class="sync-pending" v-if="pendingBadge(p)">{{ pendingBadge(p) }}</span>
          <!-- 2026-10-10 work-package C: ONE structured status line per peer card — the mapper reads
               peerState/nextDialAt (main-owned truth), never error-text regex alone. -->
          <span class="tip sync-device-error" v-if="peerStatusInfo(p).labelKey === 'sync.unpairedByRemote'">{{ $t('sync.unpairedByRemote') }}</span>
          <span class="tip sync-device-error" v-else-if="peerStatusInfo(p).labelKey">{{ peerStatusLabel(p) }}</span>
          <button class="mini sync-unpair-btn" v-if="!isUnpairedByRemote(p)" :disabled="busy || connecting" @click="askUnpair(p)">{{ $t('sync.unpairBtn') }}</button>
        </div>
        <!-- discovery always ran; the tab never showed sightings, so users typed IPs by hand -->
        <template v-if="discovered.length">
          <div class="sync-group-label">{{ $t('sync.discoveredSection') }}<span class="tip sync-group-hint">{{ $t('sync.discoveredHint') }}</span></div>
          <div v-for="d in discovered" :key="d.deviceId" class="sync-device-card" :data-device-id="d.deviceId">
            <span class="sync-dot sync-dot--ok" :title="$t('sync.onlineTip')"></span>
            <span class="sync-device-name">{{ d.deviceName || d.deviceId }}</span>
            <span class="tip sync-device-meta">{{ d.host }} · {{ $t('sync.portLabel') }} {{ d.port }}</span>
            <button class="mini" :disabled="busy || connecting" @click="pairDiscovered(d)">{{ $t('sync.discoverPairBtn') }}</button>
          </div>
        </template>
      </div>
    </div>

    <!-- Security notices -->
    <div class="form" v-if="securityStripVisible">
      <div class="sync-security-strip" role="alert">
        <span>{{ $t('sync.securityWarn') }}</span>
        <button class="mini" @click="securityOpen = !securityOpen">{{ $t('sync.securityDetail') }}</button>
        <div class="sync-security-list" v-if="securityOpen">
          <div v-for="(s, i) in securityList" :key="i" class="sync-security-item">
            <span class="tip">{{ fmtFull(s.at) }} · {{ s.ip }} · {{ s.reason }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Y9 (sync-coverage-2): sync conflict backups (meta conflict lost-data snapshots, agent X's
         contract: syncConflictBackupsList -> [{key, lostAt, preview}], syncConflictBackupRestore({key})).
         Defensive: if the main process does not expose the ops yet (agent X not merged), the whole
         section stays hidden. -->
    <!-- hidden at 0 (an empty collapsible row read as clutter); hint explains the jargon -->
    <div class="form" v-if="conflictBackups && conflictBackups.length">
      <div class="sync-collapse-head">
        <button class="sync-collapse-toggle" @click="conflictOpen = !conflictOpen">
          <span>{{ $t('sync.conflictSection') }} ({{ conflictBackups.length }})</span><span class="sync-collapse-caret">{{ conflictOpen ? '▾' : '▸' }}</span>
        </button>
      </div>
      <div v-if="conflictOpen" class="sync-conflict-list">
        <div class="tip sync-conflict-hint">{{ $t('sync.conflictHint') }}</div>
        <div v-for="b in conflictBackups" :key="b.key" class="sync-conflict-item">
          <span class="tip sync-conflict-key">{{ b.originalKey || b.key }}</span>
          <span class="tip" v-if="b.lostAt">{{ $t('sync.conflictLostAt', { time: fmtFull(b.lostAt) }) }}</span>
          <span class="tip sync-conflict-preview" v-if="b.preview">{{ b.preview }}</span>
          <button class="mini" :disabled="conflictBusy === b.key" @click="askRestoreConflict(b)">{{ $t('sync.conflictRestore') }}</button>
        </div>
      </div>
    </div>

    <!-- 2026-09-27 sync wave: machine-local flush quarantine (rows a failed sync flush dropped are
         parked under the sync.flushQuarantine meta keys by main). READ-ONLY surfacing only —
         count + op names + last error; the re-apply action is a registered follow-up. Hidden
         entirely when main does not expose status.flushQuarantine (older main / CLI test host). -->
    <div class="form" v-if="enabled && flushQuarantine.length">
      <div class="sync-collapse-head">
        <button class="sync-collapse-toggle" @click="quarantineOpen = !quarantineOpen">
          <span>{{ $t('sync.quarantineSection') }} ({{ quarantineCount }})</span><span class="sync-collapse-caret">{{ quarantineOpen ? '▾' : '▸' }}</span>
        </button>
      </div>
      <div v-if="quarantineOpen" class="sync-conflict-list">
        <div v-for="q in flushQuarantine" :key="q.key" class="sync-conflict-item">
          <span class="tip sync-conflict-key">{{ q.op }}</span>
          <span class="tip">{{ $t('sync.quarantineRows', { n: q.count }) }}</span>
          <span class="tip" v-if="q.lastAt">{{ $t('sync.conflictLostAt', { time: fmtFull(q.lastAt) }) }}</span>
          <span class="tip sync-conflict-preview" v-if="q.lastError">{{ String(q.lastError).slice(0, 80) }}</span>
        </div>
        <div class="tip sync-feed-hint">{{ $t('sync.quarantineHint') }}</div>
      </div>
    </div>

    <!-- Outbound pairing: add device by host -->
    <div class="form" v-if="enabled">
      <div class="form-label">{{ $t('sync.addDeviceLabel') }}</div>
      <div class="form-item sync-addpeer-row"><span class="form-item__label">{{ $t('sync.addPeerLabel') }}</span>
        <div class="form-item__control">
          <el-input size="small" class="ctl-sm" :placeholder="$t('sync.addPeerHostPh')" :aria-label="$t('sync.addPeerLabel')" v-model="connectHost"/>
          <button class="mini" :class="{ 'sync-connecting': connecting }" :disabled="busy || connecting || !connectHost" @click="connectPeer">{{ $t('sync.connectBtn') }}</button>
          <span class="tip" v-if="connecting">{{ $t('sync.pairWaiting') }}</span>
        </div></div>
      <!-- own line: inline beside the button it squeezed the host input to ~90px -->
      <div class="tip sync-addpeer-tip" v-if="!connecting">{{ $t('sync.addPeerTip') }}</div>
      <div class="sync-collapse-head">
        <button class="sync-collapse-toggle" @click="manualOpen = !manualOpen">
          <span>{{ $t('sync.manualPairLabel') }}</span><span class="sync-collapse-caret">{{ manualOpen ? '▾' : '▸' }}</span>
        </button>
      </div>
      <div v-if="manualOpen">
        <div class="form-item"><span class="form-item__label">{{ $t('sync.pairingLabel') }}</span>
          <div class="form-item__control">
            <button class="mini" :disabled="busy" @click="showPairing">{{ pairingCode || $t('sync.pairingBtn') }}</button>
            <span class="tip" v-if="pairingCode">{{ $t('sync.pairingExpiresIn', { n: pairingLeftSec }) }}</span>
          </div></div>
        <div class="form-item"><span class="form-item__label">{{ $t('sync.pairInputLabel') }}</span>
          <div class="form-item__control">
            <select v-if="peers.length" class="ctl-sm" v-model="pairTarget" :aria-label="$t('sync.pairTargetLabel')">
              <option v-for="p in peers" :key="p.deviceId" :value="p.deviceId">{{ peerDisplayName(p) }}</option>
            </select>
            <el-input size="small" class="ctl-sm" maxlength="6" :placeholder="$t('sync.pairInputPh')"
                      :aria-label="$t('sync.pairInputLabel')" v-model="pairDraft"/>
            <button class="mini" :disabled="busy || !pairDraftOk" @click="submitPairing">{{ $t('sync.pairSubmitBtn') }}</button>
          </div></div>
      </div>
    </div>

    <!-- Activity feed -->
    <div class="form" v-if="enabled">
      <div class="sync-collapse-head">
        <button class="sync-collapse-toggle" @click="feedOpen = !feedOpen">
          <span>{{ $t('sync.activitySection') }}</span><span class="sync-collapse-caret">{{ feedOpen ? '▾' : '▸' }}</span>
        </button>
      </div>
      <div class="sync-feed" v-if="feedOpen">
        <div class="tip" v-if="!feedDisplay.length">{{ $t('sync.feedEmpty') }}</div>
        <div v-for="(it, i) in feedDisplay" :key="i" class="sync-feed-item" :data-feed-kind="it.kind">
          <span class="sync-feed-icon">{{ feedIcon(it.kind) }}</span>
          <span class="sync-feed-time tip">{{ relTime(it.at) }}</span>
          <span class="sync-feed-text">{{ feedLine(it) }}</span>
        </div>
        <div class="tip sync-feed-hint">{{ $t('sync.feedSessionHint') }}</div>
      </div>
    </div>

    <!-- Inbound pair-request dialog (custom inline modal, not ElMessageBox — this Element build
         exposes service components awkwardly; codebase prefers parent-v-if custom modals) -->
    <div class="sync-pair-overlay" v-if="incomingPair" @keydown="onPairKeydown">
      <div class="sync-pair-dialog" role="dialog" aria-modal="true" :aria-label="$t('sync.pairRequestTitle')" ref="pairDialog">
        <div class="sync-pair-dialog__title">{{ $t('sync.pairRequestTitle') }}</div>
        <div class="sync-pair-dialog__body">{{ $t('sync.pairRequestFrom', { name: incomingPair.deviceName || incomingPair.deviceId || '?', host: incomingPair.host }) }}</div>
        <div class="tip" v-if="!pairExpired">{{ $t('sync.pairCountdown', { n: incomingPair.leftSec }) }}</div>
        <div class="tip sync-pair-expired" v-if="pairExpired">{{ $t('sync.pairExpiredHint') }}</div>
        <div class="sync-pair-dialog__actions" v-if="!pairExpired">
          <button class="mini" ref="pairRejectBtn" @click="respondPair(false)">{{ $t('sync.rejectBtn') }}</button>
          <button class="mini sync-pair-accept" @click="respondPair(true)">{{ $t('sync.acceptBtn') }}</button>
        </div>
      </div>
    </div>

    <!-- Destructive-action confirm dialog: unpair a device (P1-3) / re-pair while other devices
         exist (P1-4 — one shared pairing secret means the new pair disconnects existing peers).
         Same custom-modal convention as the pair-request dialog above. -->
    <div class="sync-pair-overlay" v-if="confirmBox" @keydown="onConfirmKeydown">
      <div class="sync-pair-dialog" role="dialog" aria-modal="true" :aria-label="$t(confirmBox.titleKey)" ref="confirmDialog">
        <div class="sync-pair-dialog__title">{{ $t(confirmBox.titleKey) }}</div>
        <div class="sync-pair-dialog__body">{{ $t(confirmBox.textKey, confirmBox.params || {}) }}</div>
        <div class="sync-pair-dialog__actions">
          <button class="mini" ref="confirmCancelBtn" @click="cancelConfirm">{{ $t('sync.confirmCancelBtn') }}</button>
          <button class="mini sync-pair-accept" @click="okConfirm">{{ $t('sync.confirmOkBtn') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/** LAN sync settings tab: master toggle (off by default), device name, Device Center (peers,
 *  confirm-style pairing, activity feed, security notices). All state lives in the main-process
 *  DB (syncGetStatus / syncEvent channel) — no localStorage writes here. */
import { getSyncSettings, getSyncStatus, setSyncEnabled, getPairingCode, setSyncDeviceName, pairWithCode } from '../../utils/lanSync.js'
// r6: the pairing-code TTL fallback comes from the SHARED constant (shared/pairing-ttl.mjs) — // the old inline 5*60*1000 drifted from main's PAIRING_CODE_TTL_MS (10 min), so the UI cleared // the code at minute 5 while main still accepted it until minute 10.
import { PAIRING_CODE_TTL_MS } from '../../../../shared/pairing-ttl.mjs'

/** Device Center IPC ops (main-process agent's contract): answered pair-requests + outbound pairing.
 *  Kept inline (not in utils/lanSync.js) so the Device Center rework stays pathspec-scoped; the
 *  loose cast keeps vue-tsc green until contracts.d.ts grows the new op names. */
const dbCallLoose = (op: string, params?: unknown) => (window.todoAPI.dbCall as unknown as (o: string, p?: unknown) => Promise<unknown>)(op, params)
const syncPairRespond = (opts: { accept: boolean }) => dbCallLoose('syncPairRespond', opts)
const syncPairRequest = (host, port) => dbCallLoose('syncPairRequest', { host, port })

import { peerDotClass, peerPendingKind, capFeed, feedIcon, parseConnectAddress, pairFailureKey, relTimeParts, securityVisible, peerFlushStalled, peerDisplayName, peerStatusInfo } from './sync-tab-helpers.js'

/** W16 (2026-10-28): sync version-gate structured codes → i18n copy. peer-too-new/peer-too-old ride
 *  the peer-unauthorized syncEvent (97d541ca), snapshot-schema-too-new rides round-error; both
 *  branches below look the code up here and fall back to the event's raw detail text. Kept as a
 *  named module-scope const so the regression test can extract and evaluate the exact mapping
 *  from the SFC source (plain <script> blocks must not add named exports for the SFC compiler). */
const SYNC_GATE_NOTICE_KEYS: Record<string, string> = {
  'peer-too-new': 'sync.peerTooNewNotice',
  'peer-too-old': 'sync.peerTooOldNotice',
  'snapshot-schema-too-new': 'sync.snapshotSchemaTooNewNotice'
}

export default {
  name: 'SettingsSyncTab',
  data () {
    return {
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
      // Device Center state
      connecting: false, // outbound pair request in flight (60s await) — button disabled + inline hint
      incomingPair: null, // { deviceName, deviceId, host, expiresAt, leftSec }
      pairExpired: false, // pair-request countdown hit 0 — brief inline hint before auto-dismiss
      relTick: 0, // 30s-ticker counter; a render dependency of relTime so times stay fresh
      feedLive: [], // live-appended items from round-done/round-error while tab is open
      throttledAlert: false,
      securityOpen: false,
      manualOpen: false,
      feedOpen: false,
      confirmBox: null, // P1-3/P1-4: { titleKey, textKey, params, onOk } destructive-action confirm
      // F1 (round-2 P1): inline per-peer alias editor state (machine-local, sync.peerAlias.<id>)
      aliasEditingId: null, // deviceId currently being aliased (null = no editor open)
      aliasDraft: '',
      // Y9 conflict backups: null = ops unavailable (hide the section); array = list from main
      conflictBackups: null,
      conflictOpen: false,
      conflictBusy: null,
      quarantineOpen: false // 2026-09-27: flush-quarantine section collapse state (read-only view)
    }
  },
  computed: {
    peers () { return (this.status && this.status.peers) || [] },
    /** mDNS/UDP-announced devices not paired yet — one-click pair targets (main getStatus.discovered). */
    discovered () { return (this.status && this.status.discovered) || [] },
    selfInfo () { return (this.status && this.status.self) || {} },
    selfName () { return this.selfInfo.deviceName || this.nameDraft || this.$t('sync.thisDevice') },
    shortId () { return String(this.selfInfo.deviceId || this.deviceId || '').slice(0, 8) },
    port () { return this.selfInfo.port || (this.status && this.status.port) || '' },
    securityList () { return (this.status && this.status.security) || [] },
    securityStripVisible () { return securityVisible(this.securityList, this.throttledAlert) },
    /** status.recent (newest first from main) merged with live-appended items, display-capped. */
    feedDisplay () {
      const stored = capFeed((this.status && this.status.recent) || [], 20)
      const live = capFeed(this.feedLive, 20)
      const merged = live.concat(stored)
        .sort((a, b) => (b.at || 0) - (a.at || 0))
      return capFeed(merged, 20)
    },
    pairDraftOk () { return /^\d{6}$/.test(String(this.pairDraft || '')) },
    /** 2026-09-27: machine-local flush quarantine summary from status.flushQuarantine
     *  (main: lan-sync-bootstrap flushQuarantineSummary). [] when main does not expose it. */
    flushQuarantine () { return (this.status && this.status.flushQuarantine) || [] },
    quarantineCount () { return this.flushQuarantine.reduce((n, q) => n + ((q && q.count) || 0), 0) }
  },
  methods: {
    /** Y9: probe + list conflict backups. Missing/unavailable op (agent X not merged) => null
     *  (section hidden); any other failure also degrades to hidden — this UI must never block sync. */
    async loadConflictBackups () {
      try {
        const list = await dbCallLoose('syncConflictBackupsList')
        this.conflictBackups = Array.isArray(list) ? list : []
      } catch (e) { this.conflictBackups = null }
    },
    /** P3 UX: restoring overwrites the currently kept conflict winner — confirm first, matching
     *  the destructive-action convention (unpair / re-pair). Show the friendly originalKey
     *  (entity:id), not the raw metaConflictBackup meta key. */
    askRestoreConflict (b) {
      if (!b || !b.key || this.conflictBusy === b.key) return
      this.askConfirm('sync.conflictRestoreTitle', 'sync.conflictRestoreConfirm', { key: b.originalKey || b.key }, () => this.restoreConflict(b))
    },
    /** Y9/U6: restore one backup via the contract op, then refresh the list. Main expects a
     *  `{key}` payload object (src/main/sync-conflict-backups.js), not a bare key string — the
     *  old bare-string call made every restore throw "not a metaConflictBackup key". */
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
      void this.relTick // 30s ticker dependency: re-render ages out the red error dot past 5min
      return peerDotClass(p)
    },
    /** F1: alias-wins display name for a peer card / pairing target select. */
    peerDisplayName (p) { return peerDisplayName(p) },
    /** F1: open the inline alias editor pre-filled with the current alias. */
    startAlias (p) {
      if (!p || !p.deviceId) return
      this.aliasEditingId = p.deviceId
      this.aliasDraft = p.alias || ''
    },
    /** F1: persist the machine-local alias (empty clears it back to the advertised name).
     *  Blur+Enter can both fire — the editing-id reset makes the second call a no-op. */
    async saveAlias (p) {
      if (!p || this.aliasEditingId !== p.deviceId) return
      this.aliasEditingId = null
      const alias = String(this.aliasDraft || '').trim()
      try {
        await dbCallLoose('syncSetPeerAlias', { deviceId: p.deviceId, alias })
        this.$message.success(this.$t('sync.aliasSaved'))
        this.refresh()
      } catch (e) { this.$message.error(this.$t('sync.aliasSaveFail')) }
    },
    feedIcon (k) { return feedIcon(k) },
    /** P2c: peer card in the "unpaired by the other device" state — dedicated copy + no Unpair button. */
    isUnpairedByRemote (p) { return this.peerStatusInfo(p).labelKey === 'sync.unpairedByRemote' },
    /** 2026-09-27: peer card in the persistent 'flush-stalled' state (see peerFlushStalled). */
    isFlushStalled (p) { return peerFlushStalled(p) },
    /** 2026-10-10 work-package C: structured peer status line. Renders the mapper's i18n key with
     *  its real params — errorPrefix gets the sliced lastError, hibernatingNotice the backoff
     *  countdown from nextDialAt. relTick is a dependency so the retry countdown stays fresh. */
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
      void this.relTick // 30s ticker dependency: tooltip stays in sync with the dot's error window
      if (p && p.lastError && p.lastErrorAt && (Date.now() - p.lastErrorAt) < 5 * 60 * 1000) return this.$t('sync.errTip')
      return this.$t(p && p.online ? 'sync.onlineTip' : 'sync.offlineTip')
    },
    /** Rendered badge text: 落后 N 条 / 已同步; '' hides it. */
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
      void this.relTick // 30s ticker dependency: re-render refreshes relative times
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
      try {
        const s = await getSyncSettings()
        this.enabled = !!s.enabled
        this.deviceId = s.deviceId || ''
        if (!this.nameDraft) this.nameDraft = s.deviceName || ''
        if (this.enabled) {
          this.status = await getSyncStatus()
          // [UX r7] do NOT prefill connectHost from peers[0].host — auto-dialing a stale
          // paired host on the next click silently rotates the shared secret (repair flow).
        }
      } catch (e) { /* main process without LAN sync (CLI/test host) — leave defaults */ }
    },
    /** syncEvent channel listener: refresh status (cheap re-render) + handle pairing UX. */
    onSyncEvent (evt) {
      if (!evt || !evt.type) return
      if (evt.type === 'pair-request') this.showIncomingPair(evt)
      else if (evt.type === 'pair-accepted') this.$message.success(this.$t('sync.pairOkMsg'))
      else if (evt.type === 'pair-rejected') this.$message.error(this.$t('sync.pairRejectedMsg'))
      else if (evt.type === 'pair-throttled') this.throttledAlert = true
      else if (evt.type === 'round-done' || evt.type === 'round-error') {
        const kind = evt.type === 'round-error' ? 'error' : (evt.kind === 'snapshot' ? 'snapshot' : (evt.dir === 'pull' ? 'pull' : 'push'))
        // W16: a version-gate round failure (snapshot-schema-too-new) carries a structured code —
        // map it to localized copy instead of leaking the raw main-process error string.
        const gateKey = evt.type === 'round-error' && SYNC_GATE_NOTICE_KEYS[evt.code as string]
        const detail = gateKey ? this.$t(gateKey) : (evt.detail || evt.error || '')
        this.feedLive = [{ at: Date.now(), kind, peer: evt.deviceName || evt.deviceId || '', detail }].concat(this.feedLive).slice(0, 50)
        if (gateKey) this.$message.warning(this.$t(gateKey))
      }
      // r3 fix (2026-09-28): one-way data-loss alerts used to be emit-only — the event type had
      else if (evt.type === 'egress-hydration-failed') {
        const n = evt.count || (Array.isArray(evt.failures) ? evt.failures.length : 0)
        this.feedLive = [{ at: Date.now(), kind: 'error', peer: '', detail: this.$t('sync.egressHydrationFailed', { n }) }].concat(this.feedLive).slice(0, 50)
        this.$message.warning(this.$t('sync.egressHydrationFailed', { n }))
      } else if (evt.type === 'oplog-append-failed') {
        this.feedLive = [{ at: Date.now(), kind: 'error', peer: '', detail: evt.error || this.$t('sync.oplogAppendFailed') }].concat(this.feedLive).slice(0, 50)
        this.$message.warning(this.$t('sync.oplogAppendFailed'))
      }
      // r5 fix (2026-09-28): four more emit-only syncEvent types had zero renderer consumers —
      else if (evt.type === 'peer-unauthorized') {
        const who = evt.deviceName || evt.deviceId || ''
        // W16: 97d541ca routes the protoVer window gate through this event with a structured code
        // (peer-too-new / peer-too-old) — show the specific upgrade direction; unknown codes keep
        // the generic re-pair notice.
        const gateKey = SYNC_GATE_NOTICE_KEYS[evt.code as string]
        const notice = gateKey ? this.$t(gateKey) : this.$t('sync.peerUnauthorizedNotice')
        this.feedLive = [{ at: Date.now(), kind: 'error', peer: who, detail: notice }].concat(this.feedLive).slice(0, 50)
        this.$message.warning(notice)
      } else if (evt.type === 'peer-unpaired') {
        const who = evt.deviceName || evt.deviceId || ''
        this.feedLive = [{ at: Date.now(), kind: 'pair', peer: who, detail: this.$t('sync.peerUnpairedNotice') }].concat(this.feedLive).slice(0, 50)
      } else if (evt.type === 'snapshot-sync') {
        const who = evt.peer || ''
        const detail = `${evt.direction || ''} ${evt.rows != null ? this.$t('sync.snapshotRows', { n: evt.rows }) : ''}`.trim()
        this.feedLive = [{ at: Date.now(), kind: 'snapshot', peer: who, detail }].concat(this.feedLive).slice(0, 50)
      } else if (evt.type === 'server-error') {
        const detail = evt.detail || evt.code || ''
        this.feedLive = [{ at: Date.now(), kind: 'error', peer: '', detail: `${this.$t('sync.serverErrorNotice')} ${detail}`.trim() }].concat(this.feedLive).slice(0, 50)
        this.$message.error(this.$t('sync.serverErrorNotice'))
      }
      // r6 fix (2026-09-28): the last four emit-only syncEvent types — the r5 gate only proved
      else if (evt.type === 'peer-online') {
        const who = evt.deviceName || evt.deviceId || ''
        this.feedLive = [{ at: Date.now(), kind: 'pair', peer: who, detail: this.$t('sync.peerOnlineNotice', { name: who }) }].concat(this.feedLive).slice(0, 50)
      } else if (evt.type === 'peer-offline') {
        const who = evt.deviceName || evt.deviceId || ''
        this.feedLive = [{ at: Date.now(), kind: 'pair', peer: who, detail: this.$t('sync.peerOfflineNotice', { name: who }) }].concat(this.feedLive).slice(0, 50)
      } else if (evt.type === 'flush-quarantined') {
        const n = evt.count || (Array.isArray(evt.ops) ? evt.ops.length : 0)
        this.feedLive = [{ at: Date.now(), kind: 'error', peer: '', detail: this.$t('sync.flushQuarantined', { n }) }].concat(this.feedLive).slice(0, 50)
        this.$message.warning(this.$t('sync.flushQuarantined', { n }))
      } else if (evt.type === 'sync-conflict') {
        // Feed entry only — main.js owns the (rate-limited) toast; without a feed entry the
        // conflict was invisible once the 6s toast expired.
        const who = evt.name || evt.entity || ''
        this.feedLive = [{ at: Date.now(), kind: 'error', peer: '', detail: this.$t('sync.conflictFeedEntry', { name: who }) }].concat(this.feedLive).slice(0, 50)
      }
      this.refresh()
    },
    bindSyncEvents () {
      if (this._syncEventBound) return
      const api = (typeof window !== 'undefined' && window.todoAPI) as unknown as Record<string, unknown> | null
      if (api && typeof api.onSyncEvent === 'function') {
        // Keep the disposer: without it every tab remount stacks another listener (duplicate toasts/feed entries)
        const off = (api.onSyncEvent as (cb: (evt: { type?: string }) => void) => (void | (() => void)))(this.onSyncEvent)
        this._syncEventDisposer = typeof off === 'function' ? off : null
        this._syncEventBound = true
      }
    },
    /** Main holds an unanswered pair request for 60s and exposes it via syncGetStatus —
     *  recover the confirm dialog when the settings tab is (re)opened mid-request. */
    checkPendingPair () {
      const pp = this.status && this.status.pendingPair
      // A7: pass the main-stamped arrival time through — the recovery path must derive the
      // remaining window from it, not restart the countdown at a full 60s.
      if (pp && !this.incomingPair) this.showIncomingPair({ deviceName: pp.deviceName, deviceId: pp.deviceId, host: pp.host, at: pp.at })
    },
    showIncomingPair (evt) {
      // 2026-10-10 sync-ui state machine: a second pair-request while the EXPIRED first one is
      // inside its 2.5s auto-dismiss grace used to inherit the first request's _pairExpiryTimer
      // — 2.5s later dismissIncomingPair() closed the NEW dialog before the user could answer.
      // Each incoming request starts its own lifecycle: clear the stale expiry timer first.
      if (this._pairExpiryTimer) { clearTimeout(this._pairExpiryTimer); this._pairExpiryTimer = null }
      this.pairExpired = false
      // A7: the real 60s window is owned by the main-process transport, which stamps the
      const expiresAt = (evt.at || Date.now()) + 60 * 1000
      const leftSec = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)) // r6: floor — repo-wide remaining-seconds caliber
      this.incomingPair = {
        deviceName: evt.deviceName || '',
        deviceId: evt.deviceId || '',
        host: evt.host || '',
        expiresAt,
        leftSec
      }
      if (leftSec === 0) this.tickIncomingPair() // already expired: route into the expiry-hint path immediately
      if (!this._pairReqTimer) this._pairReqTimer = setInterval(() => this.tickIncomingPair(), 1000)
      this.focusPairDialog()
    },
    /** A11y: move focus into the dialog (safe default = 拒绝) and remember where to restore it. */
    focusPairDialog () {
      if (typeof document === 'undefined') return
      this._pairPrevFocus = document.activeElement
      this.$nextTick(() => {
        const btn = this.$refs.pairRejectBtn as HTMLButtonElement | undefined
        if (btn && btn.focus) btn.focus()
      })
    },
    /** Keydown on the overlay: Escape = reject (stopped — must not bubble up and close the
     *  whole settings modal); Tab = cycle focus inside the dialog (focus trap). */
    onPairKeydown (e) {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation()
        this.respondPair(false)
        return
      }
      if (e.key !== 'Tab') return
      const root = this.$refs.pairDialog
      if (!root || !root.querySelectorAll) return
      const focusables = [...root.querySelectorAll('button, [href], input, select, [tabindex]')].filter((el: HTMLButtonElement) => !el.disabled)
      if (!focusables.length) { e.preventDefault(); return }
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement
      if (!root.contains(active)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); return }
      if (e.shiftKey && active === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus() }
    },
    tickIncomingPair () {
      if (!this.incomingPair) { clearInterval(this._pairReqTimer); this._pairReqTimer = null; return }
      this.incomingPair.leftSec = Math.max(0, Math.floor((this.incomingPair.expiresAt - Date.now()) / 1000)) // r6: floor caliber
      // Expiry is not silent anymore: brief inline hint, then auto-dismiss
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
        // [d21-A6] ok:false = the 60s window already elapsed in main — say so instead of faking
        if (accept) (r && r.ok) ? this.$message.success(this.$t('sync.pairOkMsg')) : this.$message.warning(this.$t('sync.pairExpiredMsg'))
      } catch (e) { this.$message.error(this.$t('sync.pairFailMsg')) }
      if (req) this.refresh()
    },
    /** One-click pair a discovered (mDNS/UDP-announced) device: dials its advertised host/port.
     *  Same shared-secret repair warning as the IP path — pairing rotates the secret. */
    pairDiscovered (d) {
      if (!d || !d.host || this.busy || this.connecting) return
      const proceed = () => {
        this.busy = true
        this.connecting = true
        syncPairRequest(d.host, d.port).then(() => {
          // resolve = pairing accepted by peer — success, not "sent, awaiting" (was a race with the real await window)
          this.$message.success(this.$t('sync.pairOkMsg'))
        }).catch(e => {
          const key = pairFailureKey(e)
          this.$message.error(this.$t(key || 'sync.pairFailGenericMsg'))
        }).finally(() => { this.busy = false; this.connecting = false; this.refresh() })
      }
      if (this.peers.length) this.askConfirm('sync.repairTitle', 'sync.repairWarning', {}, proceed)
      else proceed()
    },
    async connectPeer () {      // D2-b: accept "host:port" (and bare host, which main defaults to 58471) — the combined
      const parsed = parseConnectAddress(this.connectHost)
      // P1-4: ONE in-flight guard for both pairing flows — submitPairing used `busy` while
      if (this.busy || this.connecting) return
      // [P2 fix] a malformed address used to return SILENTLY — the button appeared dead.
      if (!parsed || !parsed.host) { this.$message.warning(this.$t('sync.connectInvalidAddress')); return }
      // P1-4: pairing adopts a NEW single shared secret — existing peers are disconnected and
      const proceed = () => {
        this.busy = true
        this.connecting = true // immediate feedback: the 63s await must not leave the user staring at a dead button
        try {
          syncPairRequest(parsed.host, parsed.port).then(() => {
            // resolve = pairing accepted by peer — success, not "sent, awaiting" (was a race with the real await window)
            this.$message.success(this.$t('sync.pairOkMsg'))
            // 2026-10-10 sync-ui state machine: reset the input on success — a leftover host
            // made one more click re-dial the just-paired address straight into the secret-
            // rotation (repair) flow. Cleared to '' only, never populated from stored peers.
            this.connectHost = ''
          }).catch(e => {
            const key = pairFailureKey(e)
            this.$message.error(this.$t(key || 'sync.pairFailGenericMsg'))
          }).finally(() => { this.busy = false; this.connecting = false; this.refresh() })
        } catch (e) { this.busy = false; this.connecting = false }
      }
      if (this.peers.length) this.askConfirm('sync.repairTitle', 'sync.repairWarning', {}, proceed)
      else proceed()
    },
    async submitPairing () {
      // P1-4: shared in-flight guard (see connectPeer)
      if (this.busy || this.connecting) return
      const proceed = () => {
        this.busy = true
        pairWithCode(this.pairDraft, this.pairTarget || (this.peers[0] && this.peers[0].deviceId)).then(async () => {
          this.$message.success(this.$t('sync.pairOkMsg'))
          this.pairDraft = ''
          // W55-F1: the post-pair status refresh used to share the promise chain — a
          // getSyncStatus rejection fell into the pairFailureKey .catch and toasted "pairing
          // failed" right after the success toast, while the already-cleared pairDraft pushed
          // the user into a retry that re-dials straight into secret rotation (breaking the
          // fresh pair). Status refresh is non-fatal: warn only, next refresh() covers it
          // (d21-A7 filters/save caliber).
          try {
            this.status = await getSyncStatus()
          } catch (e) {
            console.warn('[sync] post-pair status refresh failed (non-fatal):', e)
          }
        // Map the failure through pairFailureKey like connectPeer — the main process rejects
        }).catch(e => {
          const key = pairFailureKey(e)
          this.$message.error(this.$t(key || 'sync.pairFailMsg'))
        }).finally(() => { this.busy = false })
      }
      if (this.peers.length) this.askConfirm('sync.repairTitle', 'sync.repairWarning', {}, proceed)
      else proceed()
    },
    /* ---------- P1-3/P1-4 confirm dialog ---------- */
    askConfirm (titleKey, textKey, params, onOk) {
      this.confirmBox = { titleKey, textKey, params: params || {}, onOk }
      // P2d (2026-09-19 UX review round 2): the overlay @keydown never fired because nothing inside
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
    /** P1-3: unpair a peer card — confirm first (revoking the shared pairing secret disconnects
     *  ALL previously paired devices; both sides must re-pair). */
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
      try {
        const s = await setSyncEnabled(v)
        this.enabled = !!s.enabled
        this.status = this.enabled ? await getSyncStatus() : null
        // P2f: sync off kills the remote running-tomato chip immediately (no stale announce)
        if (!this.enabled && this.$store) { try { this.$store.commit('tomatoAnnounce/clearRemote') } catch (e) { /* store absent in isolated mounts */ } }
        this.$message.success(this.$t(this.enabled ? 'sync.enabledMsg' : 'sync.disabledMsg'))
      } catch (e) { this.$message.error(this.$t('sync.toggleFailed')) } finally { this.busy = false }
    },
    async saveName () {
      // [W52 F1] Enter + blur both fire saveName (same shape as saveAlias below): without a
      // guard the second call re-issued the IPC and stacked a second success toast. Idempotency
      // guard — in-flight or unchanged value is a no-op; a failed write re-arms the retry.
      if (this._nameSaving) return
      const name = String(this.nameDraft || '').trim()
      if (!name) { await this.refresh(); return } // empty input echoes the stored name back
      if (name === this._lastNameSaved) return // Enter+blur double fire: second call is a no-op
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
        this.pairingExpiresAt = r.expiresAt || (Date.now() + PAIRING_CODE_TTL_MS) // r6: shared 10-min truth, was a drifted 5-min inline literal
        this.tickPairing()
        if (!this._pairTimer) this._pairTimer = setInterval(() => this.tickPairing(), 1000)
      } catch (e) { this.$message.error(this.$t('sync.pairingUnavailable')) }
    },
    tickPairing () {
      this.pairingLeftSec = Math.max(0, Math.floor((this.pairingExpiresAt - Date.now()) / 1000)) // r6: floor caliber
      if (this.pairingLeftSec === 0) { this.pairingCode = ''; clearInterval(this._pairTimer); this._pairTimer = null }
    },
    /** 30s ticker: relative times ("3 分钟前") are computed from Date.now() at render time, so a  light tick (bumps _relTick, a render dependency) refreshes them without a status round-trip. */
    startRelTicker () {
      if (this._relTimer) return
      // Instance-field timer (not data — vue/no-reserved-keys; timers need no reactivity)
      this._relTimer = setInterval(() => { this.relTick++ }, 30 * 1000)
    }
  },
  beforeUnmount () {
    if (this._pairTimer) { clearInterval(this._pairTimer); this._pairTimer = null }
    if (this._pairReqTimer) { clearInterval(this._pairReqTimer); this._pairReqTimer = null }
    if (this._pairExpiryTimer) { clearTimeout(this._pairExpiryTimer); this._pairExpiryTimer = null }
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
.sync-free-tip { color: var(--text-3); font-weight: 400; margin-left: 10px; }
.sync-section-head { display: flex; align-items: baseline; }
.sync-devices { display: flex; flex-direction: column; gap: 6px; width: 100%; }
.sync-device-card { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 6px 10px;
  background: var(--hover-bg); border-radius: 6px; }
.sync-device-card--self { border: 1px solid var(--brand); }
.sync-device-name { color: var(--text-0); font-weight: 500; }
.sync-device-meta { color: var(--text-2); }
/* collapse sections read as one intentional header row, not a near-blank card + tiny caret */
.sync-collapse-head { display: flex; margin: 2px 0; }
.sync-collapse-toggle { flex: 1; display: flex; align-items: center; justify-content: space-between;
  background: none; border: none; cursor: pointer; color: var(--text-0); padding: 6px 2px;
  font-size: var(--fs-base, 14px); }
.sync-collapse-toggle:hover { color: var(--brand); }
.sync-collapse-caret { color: var(--text-3); font-size: 12px; }
.sync-group-label { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; margin-top: 8px;
  color: var(--text-1); font-weight: 500; font-size: var(--fs-sm, 13px); }
.sync-group-hint { font-weight: 400; font-size: var(--fs-sm, 12px); color: var(--text-3); }
.sync-conflict-hint { color: var(--text-3); margin-bottom: 4px; }
.sync-device-error { color: var(--danger, var(--text-2)); width: 100%; }
.sync-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--text-3); }
.sync-dot--ok { background: var(--success, var(--brand)); }
.sync-dot--off { background: var(--text-3); }
.sync-dot--err { background: var(--danger, var(--brand)); }
.sync-pending { color: var(--brand); font-size: 12px; }
.sync-security-strip { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; width: 100%;
  padding: 6px 10px; border-radius: 6px; background: var(--hover-bg); color: var(--text-0); }
.sync-security-list { width: 100%; }
.sync-security-item { padding: 2px 0; }
.sync-collapse-toggle { background: none; border: none; cursor: pointer; color: var(--text-0); }
.sync-feed { display: flex; flex-direction: column; gap: 4px; width: 100%; }
.sync-feed-item { display: flex; align-items: baseline; gap: 8px; }
.sync-feed-icon { color: var(--brand); font-weight: 600; width: 14px; text-align: center; }
.sync-feed-time { color: var(--text-3); flex: none; min-width: 64px; }
.sync-feed-text { color: var(--text-1); }
.sync-pair-overlay { position: fixed; inset: 0; background: var(--mask, rgba(0, 0, 0, 0.35));
  display: flex; align-items: center; justify-content: center; }
.sync-pair-dialog { background: var(--bg-0, var(--hover-bg)); border-radius: 8px; padding: 16px 20px;
  min-width: 280px; box-shadow: var(--shadow, none); }
.sync-pair-dialog__title { color: var(--text-0); font-weight: 600; margin-bottom: 8px; }
.sync-pair-dialog__body { color: var(--text-1); margin-bottom: 6px; }
.sync-pair-dialog__actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.sync-connecting { opacity: 0.6; cursor: wait; }
.sync-feed-hint { color: var(--text-3); }
.sync-pair-expired { color: var(--danger, var(--text-2)); }
/* destructive action anchored right so the card scans name → meta → action */
.sync-unpair-btn { color: var(--danger, var(--text-2)); margin-left: auto; }
.sync-addpeer-tip { margin: -8px 0 6px; }
.sync-alias-btn { background: none; border: none; cursor: pointer; color: var(--text-3); padding: 0 2px; }
.sync-alias-btn:hover { color: var(--brand); }
.sync-alias-input { width: 160px; }
.sync-pair-dialog__body { white-space: pre-line; }
</style>
