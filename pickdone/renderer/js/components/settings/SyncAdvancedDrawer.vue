<template>
  <!-- Security alerts (only shown when blocked attempts occurred) -->
  <div class="form sync-searchable" v-if="securityStripVisible">
    <div class="sync-security-strip" role="alert">
      <span>{{ $t('sync.securityWarn') }}</span>
      <button type="button" class="mini" @click="securityOpen = !securityOpen">{{ $t('sync.securityDetail') }}</button>
      <div class="sync-security-list" v-if="securityOpen">
        <div v-for="(s, i) in securityList" :key="i" class="sync-security-item">
          <span class="tip">{{ fmtFull(s.at) }} · {{ s.ip }} · {{ s.reason }}</span>
        </div>
      </div>
    </div>
  </div>

  <!-- Conflict backups (hidden when 0) -->
  <div class="form sync-searchable" v-if="conflictBackups && conflictBackups.length">
    <div class="sync-collapse-head">
      <button type="button" class="sync-collapse-toggle" @click="conflictOpen = !conflictOpen">
        <span>{{ $t('sync.conflictSection') }} ({{ conflictBackups.length }})</span>
        <span class="sync-collapse-caret">{{ conflictOpen ? '▾' : '▸' }}</span>
      </button>
    </div>
    <div v-if="conflictOpen" class="sync-conflict-list">
      <div class="tip sync-conflict-hint">{{ $t('sync.conflictHint') }}</div>
      <div v-for="b in conflictBackups" :key="b.key" class="sync-conflict-item">
        <div class="sync-conflict-meta">
          <span class="sync-conflict-key">{{ b.originalKey || b.key }}</span>
          <span class="tip" v-if="b.lostAt">{{ $t('sync.conflictLostAt', { time: fmtFull(b.lostAt) }) }}</span>
          <span class="tip sync-conflict-preview" v-if="b.preview">{{ b.preview }}</span>
        </div>
        <button type="button" class="mini" :disabled="conflictBusy === b.key" @click="$emit('restore-conflict', b)">{{ $t('sync.conflictRestore') }}</button>
      </div>
    </div>
  </div>

  <!-- Collapsed Advanced & Diagnostics drawer -->
  <div class="form sync-searchable" v-if="masterEnabled">
    <div class="sync-collapse-head">
      <button type="button" class="sync-collapse-toggle" @click="advancedOpen = !advancedOpen">
        <span>{{ $t('sync.advancedSection') }}</span>
        <span class="sync-collapse-caret">{{ advancedOpen ? '▾' : '▸' }}</span>
      </button>
    </div>
    <div v-if="advancedOpen" class="sync-advanced-body">
      <div class="form-item">
        <div class="form-item__meta">
          <span class="form-item__label">{{ $t('sync.localOnlyLabel') }}</span>
          <span class="tip">{{ $t('sync.localOnlyTip') }}</span>
        </div>
        <div class="form-item__control">
          <el-switch :model-value="crossStatus.running && !crossStatus.lanEnabled" :disabled="busy || !crossStatus.running" @change="v => $emit('toggle-local-only', v)"/>
        </div>
      </div>

      <div class="form-item" v-if="crossStatus.running && activeEndpoint">
        <div class="form-item__meta">
          <span class="form-item__label">{{ $t('crossPlatform.endpointLabel') }}</span>
          <code class="cross-endpoint-url">{{ activeEndpoint }}</code>
        </div>
        <div class="form-item__control form-item__control--inline">
          <button type="button" class="mini" @click="$emit('copy', activeEndpoint)">{{ $t('crossPlatform.copyUrlBtn') }}</button>
        </div>
      </div>

      <div class="form-item" v-if="shortId || port">
        <div class="form-item__meta">
          <span class="form-item__label">{{ $t('sync.thisDevice') }}</span>
          <span class="tip" :title="fullDeviceId">{{ $t('sync.deviceIdShort', { id: shortId }) }}<template v-if="port"> · {{ $t('sync.portLabel') }} {{ port }}</template></span>
        </div>
      </div>

      <div v-if="enabled && flushQuarantine.length" class="sync-sub-block">
        <div class="sync-collapse-head">
          <button type="button" class="sync-collapse-toggle" @click="quarantineOpen = !quarantineOpen">
            <span>{{ $t('sync.quarantineSection') }} ({{ quarantineCount }})</span>
            <span class="sync-collapse-caret">{{ quarantineOpen ? '▾' : '▸' }}</span>
          </button>
        </div>
        <div v-if="quarantineOpen" class="sync-conflict-list">
          <div v-for="q in flushQuarantine" :key="q.key" class="sync-conflict-item">
            <div class="sync-conflict-meta">
              <span class="sync-conflict-key">{{ q.op }}</span>
              <span class="tip">{{ $t('sync.quarantineRows', { n: q.count }) }}</span>
              <span class="tip" v-if="q.lastAt">{{ $t('sync.conflictLostAt', { time: fmtFull(q.lastAt) }) }}</span>
              <span class="tip sync-conflict-preview" v-if="q.lastError">{{ String(q.lastError).slice(0, 80) }}</span>
            </div>
          </div>
          <div class="tip sync-feed-hint">{{ $t('sync.quarantineHint') }}</div>
        </div>
      </div>

      <div class="sync-sub-block">
        <div class="sync-collapse-head">
          <button type="button" class="sync-collapse-toggle" @click="feedOpen = !feedOpen">
            <span>{{ $t('sync.activitySection') }}</span>
            <span class="sync-collapse-caret">{{ feedOpen ? '▾' : '▸' }}</span>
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

      <div class="tip sync-security-note">{{ $t('crossPlatform.securityNote') }}</div>
    </div>
  </div>
</template>

<script lang="ts">
export default {
  name: 'SyncAdvancedDrawer',
  props: {
    masterEnabled: { type: Boolean, default: false },
    enabled: { type: Boolean, default: false },
    busy: { type: Boolean, default: false },
    crossStatus: { type: Object, required: true },
    activeEndpoint: { type: String, default: '' },
    shortId: { type: String, default: '' },
    fullDeviceId: { type: String, default: '' },
    port: { type: [String, Number], default: '' },
    securityStripVisible: { type: Boolean, default: false },
    securityList: { type: Array as () => Array<Record<string, any>>, default: () => [] },
    conflictBackups: { type: Array as () => Array<Record<string, any>> | null, default: null },
    conflictBusy: { type: String, default: null },
    flushQuarantine: { type: Array as () => Array<Record<string, any>>, default: () => [] },
    quarantineCount: { type: Number, default: 0 },
    feedDisplay: { type: Array as () => Array<Record<string, any>>, default: () => [] },
    fmtFull: { type: Function, required: true },
    relTime: { type: Function, required: true },
    feedIcon: { type: Function, required: true },
    feedLine: { type: Function, required: true }
  },
  emits: ['restore-conflict', 'toggle-local-only', 'copy'],
  data () {
    return {
      securityOpen: false,
      conflictOpen: false,
      advancedOpen: false,
      quarantineOpen: false,
      feedOpen: false
    }
  }
}
</script>
