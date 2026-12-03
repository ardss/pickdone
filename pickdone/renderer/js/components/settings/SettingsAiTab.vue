<template>
  <div class="tab-panel ai-tab">
    <!-- AI & CLI integration tab (Settings -> AI). Single root div for parent v-show compatibility.
         Controls the user's explicit local-DB write authorization (config.json aiAllowWrite),
         per-platform SKILL.md lifecycle (install / update / uninstall even if skipped during setup),
         copyable MCP server configs (Claude / Codex / Cursor / OpenCode / ZCode), and the audit log. -->

    <div class="form">
      <div class="form-label">{{ $t('aiSettings.policySection') }}</div>
      <div class="form-item">
        <div class="form-item__meta">
          <span class="form-item__label">{{ $t('aiSettings.allowWriteLabel') }}</span>
          <span class="tip">{{ $t('aiSettings.allowWriteTip') }}</span>
        </div>
        <div class="form-item__control">
          <span class="ai-pill" :class="aiAllowWrite ? 'ai-pill--write' : 'ai-pill--ro'">
            {{ aiAllowWrite ? $t('aiSettings.modeWrite') : $t('aiSettings.modeReadOnly') }}
          </span>
          <el-switch :model-value="aiAllowWrite" :disabled="busy" :aria-label="$t('aiSettings.allowWriteLabel')" @change="onToggleWrite"/>
        </div>
      </div>
      <div class="form-item form-item--bare">
        <div class="form-item__control">
          <span class="tip">{{ $t('aiSettings.localOnlyNote') }}</span>
        </div>
      </div>
    </div>

    <div class="form">
      <div class="form-label">{{ $t('aiSettings.skillsSection') }}</div>
      <div class="form-item">
        <div class="form-item__meta">
          <span class="form-item__label">{{ $t('aiSettings.skillsManageLabel') }}</span>
          <span class="tip">{{ $t('aiSettings.skillsManageTip') }}</span>
        </div>
        <div class="form-item__control">
          <button type="button" class="primary mini" :disabled="busy || !hasInstallableDetected" @click="installDetected">
            {{ $t('aiSettings.installDetectedBtn') }}
          </button>
          <button type="button" class="mini" :disabled="busy" @click="refresh">
            {{ $t('aiSettings.refreshBtn') }}
          </button>
        </div>
      </div>

      <div class="ai-targets">
        <div v-for="t in targets" :key="t.id" class="ai-target-row" :data-agent-id="t.id">
          <div class="ai-target-info">
            <div class="ai-target-title">
              <span class="ai-target-badge">{{ shortBadge(t.id) }}</span>
              <span class="ai-target-name">{{ t.label }}</span>
              <span v-if="t.upToDate" class="ai-pill ai-pill--ok">{{ $t('aiSettings.statusInstalled') }}</span>
              <span v-else-if="t.installed" class="ai-pill ai-pill--warn">{{ $t('aiSettings.statusUpdate') }}</span>
              <span v-else-if="t.detected" class="ai-pill ai-pill--det">{{ $t('aiSettings.statusDetected') }}</span>
              <span v-else class="ai-pill ai-pill--muted">{{ $t('aiSettings.statusNotInstalled') }}</span>
            </div>
            <div class="ai-target-path" :title="t.dest || ''">{{ displayDest(t.dest) }}</div>
          </div>
          <div class="ai-target-actions">
            <button v-if="t.installed && !t.upToDate" type="button" class="mini" :disabled="busy" @click="installTarget(t.id)">
              {{ $t('aiSettings.updateBtn') }}
            </button>
            <el-switch :model-value="t.installed" :disabled="busy" :aria-label="t.label" @change="v => toggleTarget(t.id, v)"/>
          </div>
        </div>
      </div>
    </div>

    <div class="form">
      <div class="form-label">{{ $t('aiSettings.mcpSection') }}</div>
      <div class="form-item">
        <div class="form-item__meta">
          <span class="form-item__label">{{ $t('aiSettings.mcpClientLabel') }}</span>
          <span class="tip">{{ $t('aiSettings.mcpClientTip') }}</span>
        </div>
        <div class="form-item__control form-item__control--inline">
          <el-select size="small" class="ctl-md" v-model="mcpClient" :aria-label="$t('aiSettings.mcpClientLabel')" @change="loadMcpConfig">
            <el-option v-for="c in mcpClients" :key="c.id" :label="c.label" :value="c.id"/>
          </el-select>
          <button type="button" class="mini" :disabled="!mcpSnippet" @click="copyMcpConfig">{{ $t('aiSettings.copyConfigBtn') }}</button>
        </div>
      </div>
      <div class="ai-mcp-box" v-if="mcpSnippet">
        <div class="ai-mcp-head">
          <span class="ai-mcp-hint">{{ mcpFileHint }}</span>
          <span class="ai-mcp-tools">{{ $t('aiSettings.mcpToolsCount', { n: 11 }) }}</span>
        </div>
        <pre class="ai-mcp-code"><code>{{ mcpSnippet }}</code></pre>
      </div>
    </div>

    <div class="form">
      <div class="form-label">{{ $t('aiSettings.auditSection') }}</div>
      <div class="form-item">
        <div class="form-item__meta">
          <span class="form-item__label">{{ $t('aiSettings.auditLabel') }}</span>
          <span class="tip">{{ $t('aiSettings.auditTip') }}</span>
        </div>
        <div class="form-item__control">
          <button type="button" class="mini" :disabled="loadingAudit" @click="loadAudit">{{ $t('aiSettings.refreshBtn') }}</button>
        </div>
      </div>
      <div v-if="!auditEntries.length" class="ai-audit-empty tip">{{ $t('aiSettings.auditEmpty') }}</div>
      <div v-else class="ai-audit-list">
        <div v-for="(entry, idx) in auditEntries" :key="idx" class="ai-audit-row">
          <span class="ai-audit-time">{{ entry.time || '' }}</span>
          <span class="ai-audit-act">{{ entry.action || 'write' }}</span>
          <span class="ai-audit-summary">{{ summarizeEntry(entry) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/** AI & CLI settings tab: manages real-DB write authorization, multi-agent SKILL.md install/uninstall,
 *  MCP config snippets, and the external write audit trail through main-window-gated IPC channels. */
const MCP_CLIENTS = [
  { id: 'claude', label: 'Claude Code / Desktop' },
  { id: 'codex', label: 'Codex' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'zcode', label: 'ZCode' }
]
const BADGES: Record<string, string> = {
  claude: 'CC',
  codex: 'CX',
  cursor: 'CU',
  opencode: 'OC',
  zcode: 'ZC',
  agents: 'AG'
}

export default {
  name: 'SettingsAiTab',
  data () {
    return {
      busy: false,
      loadingAudit: false,
      aiAllowWrite: false,
      targets: [] as Array<{ id: string, label: string, dest: string | null, detected: boolean, installed: boolean, upToDate: boolean }>,
      mcpClient: 'claude',
      mcpClients: MCP_CLIENTS,
      mcpFileHint: '',
      mcpSnippet: '',
      auditEntries: [] as any[]
    }
  },
  computed: {
    hasInstallableDetected (): boolean {
      return this.targets.some(t => t.detected && !t.upToDate)
    }
  },
  mounted () {
    this.refresh()
  },
  methods: {
    shortBadge (id: string) {
      return BADGES[id] || id.slice(0, 2).toUpperCase()
    },
    displayDest (dest: string | null) {
      if (!dest) return ''
      return String(dest).replace(/^[A-Za-z]:\\Users\\[^\\]+/i, '~').replace(/^\/(?:Users|home)\/[^/]+/, '~')
    },
    async refresh () {
      this.busy = true
      try {
        const st = await window.todoAPI.aiGetStatus()
        if (st) {
          this.aiAllowWrite = st.aiAllowWrite === true
          this.targets = (st.skill && Array.isArray(st.skill.targets)) ? st.skill.targets : []
        }
      } catch (e) {
        this.$message && this.$message.error(this.$t('aiSettings.loadFailed'))
      }
      this.busy = false
      this.loadMcpConfig()
      this.loadAudit()
    },
    async onToggleWrite (v: boolean) {
      this.busy = true
      try {
        const res = await window.todoAPI.aiSetWritePolicy(!!v)
        this.aiAllowWrite = !!(res && res.aiAllowWrite)
        this.$message && this.$message.success(this.$t(this.aiAllowWrite ? 'aiSettings.writeEnabledMsg' : 'aiSettings.writeDisabledMsg'))
        await this.loadMcpConfig()
      } catch (e) {
        this.$message && this.$message.error(this.$t('statsE.SettingsModal.settingsSaveFailed'))
      }
      this.busy = false
    },
    async toggleTarget (id: string, enable: boolean) {
      this.busy = true
      try {
        if (enable) {
          await window.todoAPI.aiSkillInstall([id])
          this.$message && this.$message.success(this.$t('aiSettings.skillInstalledMsg'))
        } else {
          await window.todoAPI.aiSkillUninstall([id])
          this.$message && this.$message.success(this.$t('aiSettings.skillRemovedMsg'))
        }
        const st = await window.todoAPI.aiGetStatus()
        if (st && st.skill && Array.isArray(st.skill.targets)) this.targets = st.skill.targets
      } catch (e) {
        this.$message && this.$message.error(String((e && (e as Error).message) || this.$t('aiSettings.skillOpFailed')).slice(0, 120))
      }
      this.busy = false
    },
    async installTarget (id: string) {
      return this.toggleTarget(id, true)
    },
    async installDetected () {
      const ids = this.targets.filter(t => t.detected && !t.upToDate).map(t => t.id)
      if (!ids.length) return
      this.busy = true
      try {
        await window.todoAPI.aiSkillInstall(ids)
        this.$message && this.$message.success(this.$t('aiSettings.skillInstalledMsg'))
        const st = await window.todoAPI.aiGetStatus()
        if (st && st.skill && Array.isArray(st.skill.targets)) this.targets = st.skill.targets
      } catch (e) {
        this.$message && this.$message.error(String((e && (e as Error).message) || this.$t('aiSettings.skillOpFailed')).slice(0, 120))
      }
      this.busy = false
    },
    async loadMcpConfig () {
      try {
        const res = await window.todoAPI.aiMcpConfig(this.mcpClient, this.aiAllowWrite)
        if (!res) return
        this.mcpFileHint = res.fileHint || ''
        this.mcpSnippet = res.toml ? res.toml : JSON.stringify(res.config, null, 2)
      } catch {
        this.mcpSnippet = ''
      }
    },
    async copyMcpConfig () {
      if (!this.mcpSnippet) return
      try {
        await navigator.clipboard.writeText(this.mcpSnippet)
        this.$message && this.$message.success(this.$t('aiSettings.copiedMsg'))
      } catch {
        this.$message && this.$message.error(this.$t('aiSettings.copyFailedMsg'))
      }
    },
    async loadAudit () {
      this.loadingAudit = true
      try {
        const res = await window.todoAPI.aiAuditLog({ n: 12 })
        const list = (res && Array.isArray(res.entries)) ? res.entries : []
        this.auditEntries = list.slice().reverse()
      } catch {
        this.auditEntries = []
      }
      this.loadingAudit = false
    },
    summarizeEntry (entry: any) {
      if (entry && Array.isArray(entry.targets) && entry.targets.length) {
        return entry.targets.map((t: any) => t.content || t.taskId || '').filter(Boolean).join(', ')
      }
      if (entry && entry.note) return String(entry.note)
      return (entry && Array.isArray(entry.argv)) ? entry.argv.slice(0, 4).join(' ') : ''
    }
  }
}
</script>

<style>
.ai-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: var(--fs-xs, 11px);
  font-weight: 500;
  line-height: 1.4;
}
.ai-pill--ro, .ai-pill--muted { background: var(--gray-bg); color: var(--text-3); }
.ai-pill--write, .ai-pill--ok { background: var(--brand-light); color: var(--brand-bright, var(--brand)); }
.ai-pill--det { background: var(--hover-bg); color: var(--text-2); border: 1px solid var(--line-strong); }
.ai-pill--warn { background: var(--danger-soft, rgba(240, 160, 78, .15)); color: var(--tt-rest-accent, #d9822b); }

.ai-tab .form > .form-item:has(+ .ai-targets),
.ai-tab .form > .form-item:has(+ .ai-mcp-box),
.ai-tab .form > .form-item:has(+ .ai-audit-empty),
.ai-tab .form > .form-item:has(+ .ai-audit-list) {
  border-bottom: 0;
  padding-bottom: 6px;
}
.ai-targets {
  display: flex;
  flex-direction: column;
  margin-top: 2px;
}
.ai-target-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid var(--line);
}
.ai-target-info { min-width: 0; flex: 1; }
.ai-target-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ai-target-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: var(--radius-sm, 6px);
  background: var(--gray-bg);
  border: 1px solid var(--line-strong);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: .02em;
  flex-shrink: 0;
}
.ai-target-name { font-size: var(--fs-md); font-weight: 500; color: var(--text-1); }
.ai-target-path {
  margin-top: 3px;
  padding-left: 32px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--fs-xs, 11px);
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-target-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.ai-client-select { width: 204px; }

.ai-mcp-box {
  margin-top: 8px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-md, 8px);
  background: var(--gray-bg);
  overflow: hidden;
}
.ai-mcp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  border-bottom: 1px solid var(--line);
  font-size: var(--fs-xs, 11px);
  color: var(--text-3);
}
.ai-mcp-hint { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.ai-mcp-code {
  margin: 0;
  padding: 10px 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-1);
  overflow-x: auto;
  max-height: 180px;
}

.ai-audit-empty { padding: 8px 0 4px; }
.ai-audit-list { display: flex; flex-direction: column; margin-top: 4px; }
.ai-audit-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 6px 0;
  border-top: 1px solid var(--line);
  font-size: var(--fs-sm, 12px);
}
.ai-audit-time {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--text-3);
  flex-shrink: 0;
}
.ai-audit-act {
  padding: 1px 6px;
  border-radius: var(--radius-xs, 4px);
  background: var(--gray-bg);
  color: var(--brand-bright, var(--brand));
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  flex-shrink: 0;
}
.ai-audit-summary {
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
</style>
