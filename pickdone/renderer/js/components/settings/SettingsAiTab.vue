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
          <!-- The read-only/write mode pill lives next to the label (not in the switch cluster):
               it is a status, not a caption for the switch control. -->
          <span class="ai-meta-line">
            <span class="form-item__label">{{ $t('aiSettings.allowWriteLabel') }}</span>
            <span class="ai-pill" :class="aiAllowWrite ? 'ai-pill--write' : 'ai-pill--ro'">
              {{ aiAllowWrite ? $t('aiSettings.modeWrite') : $t('aiSettings.modeReadOnly') }}
            </span>
          </span>
          <span class="tip">{{ $t('aiSettings.allowWriteTip') }}</span>
        </div>
        <div class="form-item__control">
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

      <!-- data-search-alias feeds the settings search (settingsSearch.js) with the client names
           the target rows may not spell out; the localized tail comes from i18n so no raw CJK
           lands in this template. -->
      <div class="ai-targets" :data-search-alias="'Claude Codex Cursor OpenCode ZCode MCP ' + $t('statsE.aiTab.searchAlias')">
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
          <span class="ai-audit-act">{{ auditActionLabel(entry.action) }}</span>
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

/** Audit-row humanization: the audit log stores terse action codes (add/edit/done/delete,
 *  dotted families like tomato.append / plan.set / category.upsert). Raw codes read as a
 *  config dump in the UI — map the exact codes first, then the dotted family, and fall back
 *  to the raw code for anything unknown (never silently mislabeled). */
const AUDIT_ACT_KEYS: Record<string, string> = {
  add: 'actAdd',
  create: 'actAdd',
  update: 'actEdit',
  edit: 'actEdit',
  complete: 'actComplete',
  done: 'actComplete',
  undo: 'actUndo',
  delete: 'actDelete',
  restore: 'actRestore',
  purge: 'actPurge',
  subtask: 'actSubtask',
  write: 'actWrite',
  pomodoro: 'actTomato'
}
const AUDIT_FAMILY_KEYS: Record<string, string> = {
  tomato: 'actTomato',
  plan: 'actPlan',
  category: 'actCategory',
  view: 'actView',
  meta: 'actMeta',
  settings: 'actSettings',
  project: 'actProject',
  'project-v2': 'actProject',
  milestone: 'actMilestone',
  repeat: 'actRepeat',
  deps: 'actDeps',
  sync: 'actSync'
}

/** Launcher noise stripped from the argv fallback summary ('pickdone'/'node' head tokens). */
const AUDIT_ARGV_SKIP = new Set(['pickdone', 'node', 'npx', 'pnpm', 'npm'])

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
      // Separator normalization first: stored dests may carry forward slashes (legacy blobs),
      // and stacked rows must not mix `F:\...` with `F:/...`. Windows drive paths render with
      // the native backslash; everything else passes through untouched.
      const s = /^[A-Za-z]:\//.test(String(dest)) ? String(dest).replace(/\//g, '\\') : String(dest)
      return s.replace(/^[A-Za-z]:\\Users\\[^\\]+/i, '~').replace(/^\/(?:Users|home)\/[^/]+/, '~')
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
      // Uninstalling is destructive (the integration config file is removed) — confirm first.
      // A cancelled confirm must exit quietly (the rejection is the cancel signal, not an error).
      if (!enable) {
        const t = this.targets.find((x: any) => x && x.id === id)
        try {
          await this.$confirm(
            this.$t('statsE.aiTab.uninstallConfirmMsg', { name: (t && t.label) || id }),
            this.$t('statsE.aiTab.uninstallConfirmTitle'),
            { type: 'warning' }
          )
        } catch { return }
      }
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
    auditActionLabel (action: any) {
      const a = String(action || '').trim()
      if (!a) return this.$t('statsE.aiTab.actWrite')
      const direct = AUDIT_ACT_KEYS[a]
      if (direct) return this.$t('statsE.aiTab.' + direct)
      const family = AUDIT_FAMILY_KEYS[a.split(/[.-]/)[0]]
      if (family) return this.$t('statsE.aiTab.' + family)
      return a // unknown code: show it verbatim rather than guess
    },
    summarizeEntry (entry: any) {
      if (entry && Array.isArray(entry.targets) && entry.targets.length) {
        return entry.targets.map((t: any) => t.content || t.taskId || '').filter(Boolean).join(', ')
      }
      if (entry && entry.note) return String(entry.note)
      // argv fallback: drop the launcher head tokens so the row reads as a sentence, not a raw
      // process invocation ('node pickdone task add Buy milk' -> 'task add Buy milk')
      if (entry && Array.isArray(entry.argv)) {
        const parts = entry.argv
          .filter((a: any) => typeof a === 'string' && a.trim() && !AUDIT_ARGV_SKIP.has(a.trim().toLowerCase()))
        return parts.slice(0, 6).join(' ')
      }
      return ''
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
/* Uniform borderless soft pills: every state is a tinted background + matching text color. */
.ai-pill--ro, .ai-pill--muted { background: var(--gray-bg); color: var(--text-3); }
.ai-pill--write, .ai-pill--ok { background: var(--brand-light); color: var(--brand-bright, var(--brand)); }
.ai-pill--det { background: var(--hover-bg); color: var(--text-2); }
.ai-pill--warn { background: color-mix(in srgb, var(--warning, #b8721f) 14%, transparent); color: var(--warning, #b8721f); }

/* The mode pill rides inline next to the row label inside the column-flex meta. */
.ai-meta-line { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }

.ai-targets {
  display: flex;
  flex-direction: column;
  margin-top: 2px;
}
/* Row grammar unified with the rest of Settings: separators are BOTTOM borders, the last row
   of each list closes the card without a trailing line (same contract as .form-item). */
.ai-target-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--line);
}
.ai-target-row:last-child { border-bottom: 0; }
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
/* Scroll-trap fix: the config block must NEVER own vertical scrolling — a mouse wheel over the
   <pre> used to stall the whole AI tab once the snippet outgrew the 180px window. No max-height
   means the box grows with its content and the wheel keeps scrolling the tab; only long LINES
   scroll, horizontally. */
.ai-mcp-code {
  margin: 0;
  padding: 10px 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-1);
  max-height: none;
  overflow-y: visible;
  overflow-x: auto;
}

.ai-audit-empty { padding: 8px 0 4px; }
.ai-audit-list { display: flex; flex-direction: column; margin-top: 4px; }
.ai-audit-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 6px 0;
  border-bottom: 1px solid var(--line);
  font-size: var(--fs-sm, 12px);
}
.ai-audit-row:last-child { border-bottom: 0; }
.ai-audit-time {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--text-3);
  flex-shrink: 0;
}
.ai-audit-act {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--gray-bg);
  color: var(--brand-bright, var(--brand));
  font-size: 11px;
  flex-shrink: 0;
  white-space: nowrap;
}
.ai-audit-summary {
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
</style>
