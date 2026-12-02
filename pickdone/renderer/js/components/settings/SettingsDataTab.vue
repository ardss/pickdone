<template>
  <div class="tab-panel">
    <!-- The root must stay a single element (no comment before the root div): a comment sibling
         before the root makes the component root a Fragment and Vue cannot apply the parent's
         v-show directive in dev builds (dev compiler keeps comments; prod strips them). -->
    <!-- Data management tab (extracted from SettingsModal.vue, W5 wave 1; zero behavior change) -->
    <div class="form">
      <div class="form-label">{{ $t('statsE.SettingsModal.autoBackupSection') }}</div>
      <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.autoBackupLabel') }}</span><div class="form-item__control"><el-switch :model-value="st.autoBackupEnabled !== false" @change="v=>set({autoBackupEnabled:v})"/></div></div>
      <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.backupIntervalLabel') }}</span>
        <div class="form-item__control">
          <el-radio-group size="small" :model-value="String(st.autoBackupIntervalMin || 30)" @change="v=>set({autoBackupIntervalMin:+v})" :aria-label="$t('statsE.SettingsModal.backupIntervalLabel')">
            <el-radio-button v-for="o in ['10','30','60','180','360']" :key="o" :value="o">{{ (Number(o)>=60 ? (Number(o)/60)+(Number(o)===60 ? $t('statsE.SettingsModal.hourUnitSingular') : $t('statsE.SettingsModal.hoursUnit')) : $t('statsH.SettingsModal.minutesUnit', { n: o })) }}</el-radio-button>
          </el-radio-group>
        </div></div>
      <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.recentCopiesLabel') }}</span>
        <div class="form-item__control">
          <el-select size="small" :model-value="String(st.autoBackupKeep || 10)" @change="v=>set({autoBackupKeep:+v})" class="ctl-sm">
            <el-option v-for="o in ['5','10','20','30']" :key="o" :label="o+$t('statsE.SettingsModal.copiesUnit')" :value="o"/>
          </el-select>
        </div></div>
      <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.autoPurgeBinLabel') }}</span>
        <div class="form-item__control">
          <el-radio-group size="small" :model-value="String(st.recycleBinAutoDeleteDays)" @change="v=>set({recycleBinAutoDeleteDays:+v})" :aria-label="$t('statsE.SettingsModal.autoPurgeBinLabel')">
            <el-radio-button v-for="o in [7,15,30,60,90,0]" :key="o" :value="String(o)">{{ o===0 ? $t('statsH.SettingsModal.never') : $t('statsH.SettingsModal.dayUnit', { n: o }) }}</el-radio-button>
          </el-radio-group>
        </div></div>
      <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.backupLocationLabel') }}</span>
        <div class="form-item__control">
          <span class="tip">{{ backupDirDisplay }}</span>
          <button class="mini" @click="pickBackupDir">{{ $t('statsE.SettingsModal.changeBtn') }}</button>
          <button v-if="st.backupDir" class="mini" @click="resetBackupDir">{{ $t('statsE.SettingsModal.resetDefaultBtn') }}</button>
        </div></div>
      <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.backUpNowLabel') }}</span>
        <div class="form-item__control">
          <button class="mini" :disabled="backingUp" @click="runAutoBackupNow">{{ $t('statsE.SettingsModal.autoBackUpNowBtn') }}</button>
          <span class="tip">{{ autoBackupStatusLine + eventBackupFailSuffix }} · {{ $t('statsH.SettingsModal.backupRetentionTip') }}</span>
        </div></div>
    </div>
    <div class="form">
      <div class="form-label">{{ $t('statsE.SettingsModal.dataLocationSection') }}</div>
      <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.dataLocationCurrent') }}</span>
        <div class="form-item__control">
          <span class="tip">{{ dataDirShown || $t('statsE.SettingsModal.loadingPlaceholder') }}<template v-if="dataDirRedirected"> · {{ $t('statsE.SettingsModal.dataLocationRedirected') }}</template></span>
          <button class="mini" :disabled="relocating" @click="relocateData">{{ $t('statsE.SettingsModal.dataLocationChangeBtn') }}</button>
        </div></div>
    </div>
    <div class="form">
      <div class="form-label">{{ $t('statsE.SettingsModal.dataManagementSection') }}</div>
      <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.exportExcelLabel') }}</span>
        <div class="form-item__control"><button class="primary mini-lg" :disabled="exporting" @click="exportXlsx">{{ $t('statsE.SettingsModal.exportXlsxBtn') }}</button>
          <!-- B2 (2026-09-25): the tip now promises only "viewing / archive". The old "to migrate
               data back use CSV import" pointed at an impossible round-trip: CSV import reads
               TickTick/dida365/Todoist vendor exports only, NOT this app's own xlsx (and an
               own-format CSV/CLI export capability does not exist yet — tracked as a legacy item). -->
          <span class="tip">{{ $t('statsE.SettingsModal.exportXlsxTip') }}</span></div></div>
      <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.importCsvLabel') }}</span>
        <div class="form-item__control"><button class="mini-lg" :disabled="importing" @click="importFromCsv">{{ $t('statsE.SettingsModal.importCsvBtn') }}</button></div></div>
      <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.snapshotWriteLabel') }}</span>
        <div class="form-item__control">
          <button class="mini-lg" :disabled="backingUp" @click="writeBackupNow">{{ $t('statsE.SettingsModal.snapshotBackUpNowBtn') }}</button>
          <span class="tip">{{ $t('statsE.SettingsModal.snapshotStructureHint') }}</span>
        </div></div>
    </div>
    <div class="form">
      <div class="form-label">{{ $t('statsE.SettingsModal.dangerZone') }}</div>
      <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.restoreSnapshotLabel') }}</span>
        <div class="form-item__control"><button class="danger-btn" :disabled="restoring" @click="restoreFromBackup">{{ $t('statsE.SettingsModal.restoreEllipsis') }}</button></div></div>
      <div class="form-item"><span class="form-item__label">{{ $t('statsE.SettingsModal.autoRestoreLabel') }}</span>
        <div class="form-item__control" style="display:flex;gap:8px">
          <!-- round3-ux-perf-11: @focus removed — visible-change(true) already refreshes on every
               dropdown open (the only moment the list renders); focus+visible-change doubled the
               listAutoBackups IPC per open. -->
          <el-select size="small" v-model="autoBackupPick" filterable style="max-width:260px" @visible-change="v => v && loadAutoBackupList()">
            <el-option v-for="f in autoBackupFiles" :key="f" :label="f" :value="f" />
          </el-select>
          <button class="mini" :disabled="restoring" @click="restoreFromAutoBackup">{{ $t('statsE.SettingsModal.autoRestoreBtn') }}</button>
        </div></div>
      <div class="form-item danger-row"><span class="form-item__label">{{ $t('statsE.SettingsModal.clearDemoDataLabel') }}</span>
        <div class="form-item__control"><button class="danger-btn" :disabled="purging" @click="purgeSeed">{{ $t('statsE.SettingsModal.clearBtn') }}</button></div></div>
      <div class="form-item danger-row"><span class="form-item__label">{{ $t('statsE.SettingsModal.emptyBinLabel') }}</span>
        <div class="form-item__control"><button class="danger-btn" :disabled="purging" @click="purgeRecycle">{{ $t('statsE.SettingsModal.emptyBinBtn') }}</button></div></div>
    </div>
    <!-- Migration modal: shown for the whole close→copy→verify→boot→relaunch window. Unclosable
         on purpose — closing the settings tab is harmless, but the copy must not be second-guessed;
         main keeps the DB closed and flips the boot file only after full verification. -->
    <el-dialog :model-value="relocating" :title="$t('statsE.SettingsModal.dataLocProgressTitle')" width="420px" :show-close="false" :close-on-click-modal="false" :close-on-press-escape="false">
      <el-progress :percentage="migratePct" :status="migratePct >= 100 ? 'success' : undefined" />
      <p class="tip" style="margin-top:8px">{{ migratePhaseText }}</p>
    </el-dialog>
  </div>
</template>

<script lang="ts">
/** Data-management tab of the settings center: auto-backup config, export/import,
 *  snapshot write + both restore paths, demo-data purge and recycle-bin purge.
 *  Extracted verbatim from SettingsModal.vue (W5 wave 1) — talks to the settings store
 *  directly (no props). The patch goes through settings/update exactly like the parent's
 *  set(): none of this tab's keys are dual-store tomato keys, so the tomato mirror in the
 *  parent's set() is not reachable from here (zero behavior change). Generic form-control
 *  styles stay in the parent's global stylesheet. */
import { dayjs, FMT } from '../../utils/core.js'
import { confirmRecycleClear } from '../../utils/confirm.js'
import { loadRuntime } from '../../store/helpers/runtimeState.js'
import { commit as commitCommand } from "../../utils/commandBus.js"
import { SCHEMA_V, describeDegradedSegments } from '../../store/helpers/todoBackup.js'
import { repeatRuleMetaKeys, ruleMapFromMetaRows, repeatRuleCell } from '../../utils/exportRepeatRules.js'
import { invalidateEstimateCache } from '../../utils/tomatoEstimate.js'

/** Restore = the user wants the backup's data to win. Live rows carry their backup-time
 *  updateTime + status:'sync', so LAN LWW instantly reverts the restore against any peer
 *  holding newer rows — LIVE rows are stamped dirty ('update') with a fresh updateTime so
 *  restored data wins. TOMBSTONES follow the Sync-14 doctrine implemented by the startup
 *  recovery path (src/main/dbRecovery.cjs restoreTodoRowsFromCriticalBackup): a restored
 *  tombstone KEEPS its backup deletedAt (epoch-oldest 1 when absent) and gets updateTime:1,
 *  so a peer that legitimately re-created the task after the backup wins the next LWW round.
 *  Stamping tombstones fresh (updateTime:now) used to make the UI restore win LWW and flip
 *  the peer's re-created task back to deleted — cross-device data loss.
 *  (Only todo rows carry the sync ledger; settings/category/habits restore via store commits.) */
function restoreStampRow (row, now = null) {
  if (!row || typeof row !== 'object') return row
  const deleted = !!(row.delete || row.deleted)
  return deleted
    ? { ...row, delete: 1, deletedAt: row.deletedAt || 1, updateTime: 1 }
    : { ...row, status: 'update', updateTime: now || Date.now() }
}

/** B2 (2026-09-26): filter/plan rows keep their backup-time updatedAt in the DB, and filterUpsert/
 *  planAddMany preserve explicit stamps — on a LAN-sync peer holding newer rows the restore lost
 *  LWW instantly. Re-stamp the row's updatedAt fresh (batched per restore) so restored rows win.
 *  filterUpsert's content no-op suppression keeps unchanged rows untouched; changed rows land
 *  fresh and win, matching the restore-wins semantics above. */
function restoreStampLww (row, now) {
  if (!row || typeof row !== 'object') return row
  return { ...row, updatedAt: now }
}

/** metaState (2026-09-26): only these meta-key surfaces are restorable — same whitelist as the
 *  startup path (dbRecovery.META_RESTORE_PREFIXES) and the same families the collector
 *  (todoBackup.metaStateKeys) gathers. D15-B3/B4 added `userTags` + `projectDocs:` to all three
 *  sites in lockstep; tests/unit/main/d15-backup-restore-chain.test.mjs drift-guards the trio.
 *  Transient keys (catProjectMetaBak.*, catFiltersBak.*, pending markers, todosVersion) are
 *  deliberately excluded. */
const META_RESTORE_PREFIXES = [
  'repeatRule:',
  'tomatoEstimateState:',
  'planChipsSnapshot:',
  'projectDeadline:',
  'projectStatus:',
  'projectCategoryFlag:',
  'projectMilestones:',
  'projectDocs:',
  'projectCategoryIds',
  'userTags',
  // W80-F4: project-v2 identity + membership keys restore in lockstep with the main-side whitelist
  'pd.project.v2:',
  'pd.taskProject.v2:'
]

export default {
  name: 'SettingsDataTab',
  data () {
    return {
      exporting: false,
      importing: false,
      backingUp: false,
      // round3-ux-perf-finding-3: the four danger operations lacked the busy-flag contract
      // importFromCsv/writeBackupNow already follow — a second confirmed click while a
      // restore/purge pipeline awaited IPC re-entered commitCommand with interleaved refreshes.
      restoring: false,
      purging: false,
      backupDirDefault: '',
      autoBackupLastAt: 0,
      autoBackupLastFailAt: 0,
      autoBackupLastError: '',
      eventBackupLastFailAt: 0,
      eventBackupLastError: '',
      backupDirShown: '',
      autoBackupFiles: [] as any,
      autoBackupPick: '',
      // F-RELOC: data storage location display + migration busy flag
      dataDirShown: '',
      dataDirRedirected: false,
      relocating: false,
      // migration progress modal state (data-migrate-progress push; 0/-1 = indeterminate)
      migrateDone: 0,
      migrateTotal: -1,
      migratePhase: '' as string
    }
  },
  computed: {
    st () { return this.$store.state.settings },
    backupDirDisplay () { return this.backupDirShown || this.$t('statsE.SettingsModal.loadingPlaceholder') },
    // Honest backup status: a recent failure outranks the "never ran" fallback so a persistently
    // failing backup (unwritable dir / offline disk) is not mislabeled as "not run yet"
    // F3 (dw wave6 adversarial round): event-snapshot (pre-purge) failures were stamped into
    // runtimeState by writeEventBackupCore but rendered NOWHERE — the lastBackupFailPrefix channel
    // only read autoBackupLast*. Surface the last failed evt snapshot through the same channel.
    eventBackupFailSuffix () {
      if (!this.eventBackupLastFailAt) return ''
      return ' · ' + this.$t('statsH.SettingsModal.lastBackupFailPrefix') + (this.eventBackupLastError || this.$t('statsH.SettingsModal.backupFailed')) + ' (evt ' + this.dfmt(this.eventBackupLastFailAt) + ')'
    },
    autoBackupStatusLine () {
      if (this.autoBackupLastFailAt && this.autoBackupLastFailAt >= this.autoBackupLastAt) {
        return this.$t('statsH.SettingsModal.lastBackupFailPrefix') + (this.autoBackupLastError || this.$t('statsH.SettingsModal.backupFailed')) + ' (' + this.dfmt(this.autoBackupLastFailAt) + ')'
      }
      return this.autoBackupLastAt ? this.$t('statsE.SettingsModal.lastRunPrefix') + this.dfmt(this.autoBackupLastAt) : this.$t('statsH.SettingsModal.notRunYet')
    },
    // Migration modal: percentage (0 before the first copy tick, 100 through verify/boot) and
    // the phase line under the bar
    migratePct () {
      if (this.migratePhase === 'verify' || this.migratePhase === 'boot') return 100
      if (this.migrateTotal <= 0) return 0
      return Math.min(100, Math.round(this.migrateDone / this.migrateTotal * 100))
    },
    migratePhaseText () {
      if (this.migratePhase === 'verify') return this.$t('statsE.SettingsModal.dataLocProgressVerify')
      if (this.migratePhase === 'boot') return this.$t('statsE.SettingsModal.dataLocProgressBoot')
      return this.$t('statsE.SettingsModal.dataLocProgressCopy')
    }
  },
  mounted () {
    this.loadBackupDirDisplay()
    this.loadDataDir()
    // Migration progress push — subscribed for the component lifetime; the disposer pattern
    // matches onShortcutConflict/onReminderOpenTask in preload.
    // [W72-F1] guarded like sibling getDataLocationInfo: the todoAPI-less debug host crashed the
    // Data tab on mount (bare deref of window.todoAPI.onMigrateProgress).
    if (window.todoAPI && typeof window.todoAPI.onMigrateProgress === 'function') {
      this._disposeMigrateProgress = window.todoAPI.onMigrateProgress((p: any) => {
        if (!p || typeof p !== 'object') return
        this.migratePhase = p.phase || ''
        if (p.phase === 'copy') { this.migrateDone = p.done || 0; this.migrateTotal = p.total || -1 }
      })
    }
  },
  unmounted () {
    if (this._disposeMigrateProgress) this._disposeMigrateProgress()
  },
  methods: {
    dfmt (ts) { return dayjs(ts).format(FMT.dateTime) },
    // F-RELOC: read-only data-location info (current dir + boot-redirect state); a lookup
    // failure degrades to the loading placeholder, never a crash.
    async loadDataDir () {
      try {
        const info = await window.todoAPI.getDataLocationInfo()
        this.dataDirShown = (info && info.currentDir) || ''
        this.dataDirRedirected = !!(info && info.bootRedirect)
      } catch (e) {
        console.error('[settings] getDataLocationInfo failed:', e)
        this.dataDirShown = ''
      }
    },
    // F-RELOC: relocate data storage. The main process pops the directory picker (targetDir
    // omitted), validates, confirms via a native dialog disclosing what moves + source-kept
    // rollback, closes the DB, copies, writes the boot file and relaunches. Failures come back
    // as { ok:false, error } with the app re-inited on the untouched source dir.
    async relocateData () {
      if (this.relocating) return
      this.relocating = true
      try {
        const r = await window.todoAPI.relocateDataDir()
        if (r && r.ok === false) {
          if (r.canceled) return // user cancelled picker or confirm dialog — not an error
          this.$message.error(this.$t('statsE.SettingsModal.dataLocationFailPrefix') + (r.error || ''))
        } else if (r && r.ok) {
          this.$message.success(this.$t('statsE.SettingsModal.dataLocationDoneToast'))
        }
      } catch (e) {
        this.$message.error(this.$t('statsE.SettingsModal.dataLocationFailPrefix') + ((e && e.message) || String(e)))
      } finally { this.relocating = false }
    },
    set (patch) {
      this.$store.dispatch('settings/update', patch).then(r => { if (r && r.ok === false) this.$message.error(this.$t('statsE.SettingsModal.settingsSaveFailed')) }) // goes through the action to sync to config.json (same ledger as the parent's set()); ok:false = config write failed — honest error toast
    },
    /** Unified double confirmation for dangerous operations: a regular confirm first, then an irreversible final confirm */
    async confirmDanger (msg, title, type) {
      await this.$confirm(msg, title, { type: type || 'warning' })
      // Final confirm must use its own copy, not unrelated settings labels (P1: was panelSyncHint/breakLengthLabel)
      await this.$confirm(this.$t('statsE.SettingsModal.finalConfirmMsg'), title, { type: 'error', confirmButtonText: this.$t('statsE.SettingsModal.finalConfirmBtn') })
    },
    // CSV one-click migration (other todo apps → Pickdone): main process picks file + preview, executes on confirm; repeating tasks deduped by engine fingerprint
    async importFromCsv () {
      if (this.importing) return
      this.importing = true
      try {
        const picked = await window.todoAPI.importCsvPickPreview()
        if (!picked) return // user canceled the file dialog
        // P3 (2026-09-12): expected failures arrive as { ok:false, code, message } instead of an
        // invoke() rejection (whose custom Error props never survive the context bridge). The
        // catch below keeps the '[CODE]' message-regex as a legacy-format fallback.
        if (picked.ok === false) {
          if (picked.code === 'FORMAT_UNKNOWN') this.$message.error(this.$t('statsE.SettingsModal.importErrFormatUnknown'))
          else if (picked.code === 'EMPTY_FILE') this.$message.error(this.$t('statsE.SettingsModal.importErrEmptyFile'))
          else this.$message.error(this.$t('statsE.SettingsModal.importFailedMsg') + (picked.message || ''))
          return
        }
        const r = picked.report
        const msg = this.$t('statsE.SettingsModal.importPreviewMsg', { f: r.format, n: r.wouldImport, d: r.duplicates, s: r.skipped })
        try { await this.$confirm(msg, this.$t('statsH.SettingsModal.importTitle'), { type: 'info' }) } catch { return }
        // S4 (2026-09-12): event snapshot before the bulk import, same renderer-side channel as
        // purge/purge-all (store/todo.js writeEventBackup). Main-process-side dumping would need a
        // second dump builder and risk diverging from the restore format; this reuses
        // buildBackupDump verbatim so the snapshot restores identically.
        // Domain-2 review (2026-09-24): writeEventBackupCore now returns a boolean (todoBackup.js
        // F3) — a failed pre-import snapshot must at least warn the user (no rollback point), same
        // contract as todo.js purge/purge-all.
        if (!(await this.$store.dispatch('todo/writeEventBackup', 'import'))) this.$message.warning(this.$t('statsE.SettingsModal.snapshotFailWarnMsg'))
        const done = await window.todoAPI.importCsvRun(picked.file)
        await this.$store.dispatch('_rt/refreshFromDb')
        // B1 (2026-09-25): import:run now returns the structured { ok:false, code, message } contract
        // (AUTH_EXPIRED / HASH_MISMATCH / FILE_MISSING / USAGE / FORMAT_UNKNOWN instead of throws).
        // The result used to be fed straight into the success toast — a failed run reported
        // "imported N" with N=undefined. Same code branch shape as the preview stage above.
        if (done && done.ok === false) {
          if (done.code === 'FORMAT_UNKNOWN') this.$message.error(this.$t('statsE.SettingsModal.importErrFormatUnknown'))
          else if (done.code === 'EMPTY_FILE') this.$message.error(this.$t('statsE.SettingsModal.importErrEmptyFile'))
          else this.$message.error(this.$t('statsE.SettingsModal.importFailedMsg') + (done.message || done.code || ''))
          return
        }
        this.$message.success(this.$t('statsH.SettingsModal.importDone', { n: done.imported, d: done.duplicates }))
      } catch (e) {
        // H8 (2026-09-12): worker error codes (FORMAT_UNKNOWN/EMPTY_FILE/USAGE) arrive as a
        // '[CODE] message' prefix — Electron's invoke() rejection strips custom Error props,
        // so the message prefix is the only channel that survives the context bridge.
        const msg = (e && e.message) || String(e)
        const code = (msg.match(/^\[(FORMAT_UNKNOWN|EMPTY_FILE|USAGE)\]/) || [])[1]
        if (code === 'FORMAT_UNKNOWN') this.$message.error(this.$t('statsE.SettingsModal.importErrFormatUnknown'))
        else if (code === 'EMPTY_FILE') this.$message.error(this.$t('statsE.SettingsModal.importErrEmptyFile'))
        else this.$message.error(this.$t('statsE.SettingsModal.importFailedMsg') + msg)
      } finally { this.importing = false }
    },
    async pickBackupDir () {
      // P3-8 (maint/dw 2026-09-23): the dialog/IPC rejection used to escape as an unhandled
      // rejection with zero user feedback (importFromCsv / runAutoBackupNow both report).
      try {
        const dir = await window.todoAPI.pickBackupDir()
        if (!dir) return
        this.set({ backupDir: dir })
        this.loadBackupDirDisplay()
        this.$message.success(this.$t('statsE.SettingsModal.backupLocationUpdatedMsg'))
      } catch (e) {
        this.$message.error(this.$t('statsE.SettingsModal.backupFail'))
      }
    },
    resetBackupDir () {
      this.set({ backupDir: '' })
      this.loadBackupDirDisplay()
    },
    async loadBackupDirDisplay () {
      const rt = loadRuntime()
      this.autoBackupLastAt = rt.autoBackupLastAt || 0
      this.autoBackupLastFailAt = rt.autoBackupLastFailAt || 0
      this.autoBackupLastError = rt.autoBackupLastError || ''
      this.eventBackupLastFailAt = rt.eventBackupLastFailAt || 0
      this.eventBackupLastError = rt.eventBackupLastError || ''
      try {
        const def = await window.todoAPI.getDefaultBackupDir()
        this.backupDirDefault = def
        this.backupDirShown = this.st.backupDir || def
      } catch (e) {
        // [d21-A13] a failed lookup used to leave the display blank/stale silently. Fall back to
        // the stored setting value (so a configured dir still shows) and surface the failure with
        // the shared actionFailedMsg pattern — no silent blank state.
        console.error('[settings] getDefaultBackupDir failed:', e)
        this.backupDirDefault = ''
        this.backupDirShown = this.st.backupDir || ''
        this.$message.warning(this.$t('statsH.main.actionFailedMsg') + ((e && e.message) || ''))
      }
    },
    async runAutoBackupNow () {
      // D14-A13: the busy-flag guard every sibling has (writeBackupNow/importFromCsv/purgeRecycle) —
      // a double-click used to launch concurrent full dumps
      if (this.backingUp) return
      this.backingUp = true
      try {
        const ok = await this.$store.dispatch('todo/writeAutoBackup')
        const rt = loadRuntime()
        this.autoBackupLastAt = rt.autoBackupLastAt || (ok ? Date.now() : 0)
        this.autoBackupLastFailAt = rt.autoBackupLastFailAt || 0
        this.autoBackupLastError = rt.autoBackupLastError || ''
        // Failures must be reported honestly (an unwritable backupDir / an offline disk once silently faked success for a long time)
        ok === false ? this.$message.error(this.$t('statsE.SettingsModal.backupFail')) : this.$message.success(this.$t('statsE.SettingsModal.autoBackupWrittenMsg'))
      } finally { this.backingUp = false }
    },
    async exportXlsx () {
      if (this.exporting) return
      this.exporting = true
      try {
        // Export active tasks only: recycle bin rows mixed in would lack the deleted marker (and would inevitably revive on a future import)
        const list = this.$store.state.todo.todoList
        if (!list.length) return this.$message.info(this.$t('statsE.SettingsModal.noDataYet'))
        const catName = id => (this.$store.state.category.list.find(c => c.categoryId === id) || {}).categoryName || ''
        // B7 (2026-09-25): fill column 11 with the repeat rule BODY (serialized repeatSettingsV2 JSON
        // from meta 'repeatRule:<rid>'), not just the bare repeatId — one batched meta read before
        // mapping; a read failure degrades to the old bare-repeatId cell instead of killing the export
        let ruleMap = {}
        const ruleKeys = repeatRuleMetaKeys(list)
        if (ruleKeys.length) {
          try { ruleMap = ruleMapFromMetaRows(await window.todoAPI.getMetaMany(ruleKeys)) } catch { /* export without rule bodies */ }
        }
        const rows = list.map(t => [
          t.taskId,
          t.dayStart ? dayjs(t.dayStart).format(FMT.date) : '',
          catName(t.categoryId),
          t.taskContent, t.taskDescribe || '',
          this.subtaskLines(t.subtasks),
          t.complete ? this.$t('statsE.SettingsModal.yesLabel') : this.$t('statsH.SettingsModal.exportNo'),
          String(t.estimate || 0),
          t.reminderTime ? dayjs(t.reminderTime).format(FMT.dateTime) : '',
          (t.reminderOffsets || []).join(','),
          // B7: rule body (serialized repeatSettingsV2) when the meta row exists, else the bare repeatId
          repeatRuleCell(t, ruleMap),
          t.deadlineTs ? dayjs(t.deadlineTs).format(FMT.date) : '',
          t.important === 1 || t.important === true ? 'Y' : 'N',
          t.urgent === 1 || t.urgent === true ? 'Y' : 'N',
          t.difficulty || 0, // DB row-set field is `difficulty` (db-rows.js rowToTodo); todoDifficultyLevel never existed and always exported 0
          // D6-F15: priority (0 none / 1 low / 3 high, matching the EditPanel two-tier ledger) and
          // completion time were never exported — the Excel snapshot lost the quadrant + completion data
          t.priority || 0,
          t.completedAt ? dayjs(t.completedAt).format(FMT.dateTime) : ''
        ])
        const r = await window.todoAPI.exportXlsx({ fileName: this.$t('statsH.SettingsModal.exportFileName', { ts: dayjs().format('YYYYMMDD_HHmmss') }), rows })
        if (!r.canceled && !r.error) this.$message.success(this.$t('statsE.SettingsModal.exportedPrefix') + r.filePath)
        // W60 F1: a main-process failure (e.g. `EPERM: operation not permitted, open 'C:\...'`) must
        // adopt the same i18n-prefixed contract as the catch branch below, not a raw error string
        else if (r.error) this.$message.error(this.$t('statsE.SettingsModal.exportFailedMsg') + r.error)
      } catch (e) {
        // Dirty subtask JSON / IPC failure must not escape as an unhandled rejection (same contract as importFromCsv)
        this.$message.error(this.$t('statsE.SettingsModal.exportFailedMsg') + (e && e.message ? e.message : String(e)))
      } finally { this.exporting = false }
    },
    /** Dirty subtask JSON must not kill the whole export: a broken row exports without its checklist */
    subtaskLines (raw) {
      try { return (JSON.parse(raw || '[]')).map(s => (s.checked ? '[x] ' : '[ ] ') + s.text).join('\n') } catch { return '' }
    },
    /** F6 (2026-09-24): write→poll→verdict as ONE async helper (extracted from writeBackupNow's
     *  confirm callback so the timeout logic has a single home). The old verdict treated
     *  "content never changed within the window" as FAILURE, but the main process rewrites the
     *  snapshot unconditionally (no dedup) — identical content IS a successful write, and the
     *  store's 5s debounce could legitimately land right after the old 5s poll deadline.
     *  Verdict: content CHANGED within the window → written; timeout with content readable and
     *  IDENTICAL to before → already up to date (success); only an unreadable snapshot (null,
     *  i.e. real IPC/write failure) reports failure. Window widened to 7.5s to cover the
     *  debounce + write latency. */
    async verifySnapshotWritten () {
      const before = await window.todoAPI.readCriticalStateBackup().catch(() => null)
      this.$store.dispatch('todo/writeCriticalBackup')
      const deadline = Date.now() + 7500
      let txt = null
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 200))
        txt = await window.todoAPI.readCriticalStateBackup().catch(() => null)
        // done as soon as the snapshot differs from the pre-write content
        if (txt && txt !== before) return { ok: true }
      }
      // Post-deadline verdict: identical readable content is NOT a proven failure (no-dedup rewrite
      // + 5s debounce), but it is NOT a proven success either — writeCriticalBackupCore is
      // fire-and-forget and swallows write errors (p.catch → console.error), so a REAL failure
      // (disk full / permission) also leaves the content identical. Review 2026-09-24: the caller
      // reports unchanged as a NEUTRAL info toast, never a success toast. Only null (unreadable)
      // is a hard failure.
      if (txt && txt === before) return { ok: true, unchanged: true }
      return { ok: false }
    },
    async writeBackupNow () {
      // Trigger a critical-state backup immediately and point out its location.
      // Poll via verifySnapshotWritten (see there for the change-vs-identical verdict); the busy
      // flag blocks double-click re-entry.
      if (this.backingUp) return
      this.backingUp = true
      try {
        const r = await this.verifySnapshotWritten()
        if (r.ok) {
          // unchanged = NEUTRAL info, never success: identical content can mean "already up to
          // date" OR a silently failed fire-and-forget write — a false success on a disaster-
          // recovery action is worse than the old false failure.
          r.unchanged
            ? this.$message.info(this.$t('statsE.SettingsModal.snapshotUpToDateMsg'))
            : this.$message.success(this.$t('statsE.SettingsModal.criticalBackupWrittenMsg'))
        } else {
          this.$message.error(this.$t('statsH.SettingsModal.backupFailed'))
        }
      } catch (e) {
        // P3-8: readCriticalStateBackup/writeCriticalBackup IPC failures used to escape as an
        // unhandled rejection — same honest-failure contract as runAutoBackupNow.
        this.$message.error(this.$t('statsE.SettingsModal.backupFail'))
      } finally { this.backingUp = false }
    },
    async loadAutoBackupList () {
      try {
        const r = await window.todoAPI.listAutoBackups(this.st.backupDir || '')
        this.autoBackupFiles = (r && r.files) || []
        // 主进程区分了「目录不存在(正常空态)」与「读取失败」:失败时不再静默清空,一行提示告知用户
        if (r && r.ok === false) this.$message.error(this.$t('statsH.SettingsModal.backupFailed') + ': ' + (r.error || ''))
        if (!this.autoBackupPick && this.autoBackupFiles.length) this.autoBackupPick = this.autoBackupFiles[0]
      } catch (e) { this.autoBackupFiles = []; this.$message.error(this.$t('statsH.SettingsModal.backupFailed') + ((e && e.message) || '')) } // IPC rejection must not silently empty the list
    },
    async restoreFromAutoBackup () {
      // round3-ux-perf-finding-3: busy flag blocks double-click re-entry (same contract as importFromCsv)
      if (this.restoring) return
      this.restoring = true
      try {
        if (!this.autoBackupPick) return this.$message.info(this.$t('statsE.SettingsModal.autoRestoreEmpty'))
        await this.confirmDanger(this.$t('statsE.SettingsModal.autoRestoreConfirm', { f: this.autoBackupPick }), this.$t('statsH.SettingsModal.restoreTitle'), 'warning')
          .then(async () => {
            try {
              const r = await window.todoAPI.readAutoBackup(this.st.backupDir || '', this.autoBackupPick)
              // read-auto-backup 现在返回 { ok, text?, error? }:读取失败显式报错,不再与「文件不存在」混为空串
              if (!r || !r.ok) return this.$message.error(this.$t('statsE.SettingsModal.backupFileNotFoundMsg') + ((r && r.error) ? ': ' + r.error : ''))
              // Domain-2 review (2026-09-24): boolean return is checked — a failed pre-restore
              // snapshot means NO rollback point; warn loudly but let the user's confirmed restore
              // proceed (aborting on a warning would need its own confirmation round).
              if (!(await this.$store.dispatch('todo/writeEventBackup', 'restore'))) this.$message.warning(this.$t('statsE.SettingsModal.snapshotFailWarnMsg'))
              await this.applyRestoreDump(JSON.parse(r.text))
            } catch (e) { this.$message.error(this.$t('statsE.SettingsModal.backupParseFailedMsg') + e.message) }
          }).catch(() => {})
      } finally { this.restoring = false }
    },
    // dump.todoState 解析 + 版本守卫:schemaV 高于本版支持的备份静默误读=降级导入事故,显式报错
    parseTodoState (raw) {
      const td = typeof raw === 'string' ? JSON.parse(raw) : raw
      // B13 (2026-09-26): guard against the shared SCHEMA_V constant (mirror parseStampedSeg) —
      // the hardcoded literal `> 1` drifted from the single source the moment SCHEMA_V moves.
      if (td && Number(td.schemaV) > SCHEMA_V) throw new Error('schemaV ' + td.schemaV + ' > ' + SCHEMA_V + ' (backup from a newer app version)')
      return td || {}
    },
    // Review P2 (2026-09-22): shared schemaV guard over EVERY stamped segment. parseTodoState covered
    // only todoState — a newer-app backup's category/habits/filter/plan segments were restored
    // unchecked (silent downgrade misreads). Absent/0 schemaV = legacy v1, allowed.
    parseStampedSeg (raw) {
      const seg = typeof raw === 'string' ? JSON.parse(raw) : raw
      if (seg && Number(seg.schemaV) > SCHEMA_V) throw new Error('schemaV ' + seg.schemaV + ' > ' + SCHEMA_V + ' (backup from a newer app version)')
      return seg || {}
    },
    // H8 (2026-09-12): honest completion toast — every failed segment is named instead of a
    // blanket "parse failed" after other segments already committed
    reportRestoreResult (n, failed) {
      if (failed && failed.length) this.$message.error(this.$t('statsE.SettingsModal.restorePartialFail', { n, s: failed.join(', ') }))
      else this.$message.success(this.$t('statsH.SettingsModal.restoredCount', { n }))
    },
    /** Shared restore pipeline for both paths (auto-backup file and critical-state): per-segment
     *  isolation — a failure in one (e.g. parseTodoState rejecting a newer schemaV) no longer
     *  aborts the rest AFTER earlier segments were already committed. The heaviest segment (todo
     *  rows) runs LAST; failed segments are reported honestly in the toast. */
    async applyRestoreDump (dump) {
      const b = (dump && dump.backup) || {}
      const failed = []
      // [D22 P2] CLI evt-purge snapshots (cli/lib-eventbackup.cjs shape) carry ONLY
      // backup.{purgedRows, liveRows, metaEntries} — none of the stamped segments below — so the
      // old path recognized nothing, restored zero rows and still toasted "restored". Route these
      // dumps through a dedicated branch instead of falling through to a fake success.
      if (!b.todoState && (Array.isArray(b.liveRows) || Array.isArray(b.purgedRows))) {
        return this.applyEvtPurgeDump(b, failed)
      }
      const seg = (name, fn) => { try { fn() } catch (e) { console.error('[settings] restore segment failed: ' + name, e); failed.push(name) } }
      // W12 fix (2026-10-26): the settings segment is a stamped segment too (the settings module
      // stamps schemaV on its persisted blobs, see settings.js persist/initFromDb) but it was
      // restored via a bare JSON.parse, skipping the parseStampedSeg downgrade guard every sibling
      // applies — a backup from a NEWER build was silently downgrade-read and the misread values
      // re-persisted on the next persist. Route it through the same shared guard (absent/0
      // schemaV = legacy blob, allowed — same contract as category/habits/filter/plan).
      if (b.settingsState) seg('settings', () => { const st = this.parseStampedSeg(b.settingsState); this.$store.commit('settings/restore', st) })
      // setListRestore: backup-time tombstones must not win category LWW and re-delete peer-recovered
      // categories (round-6 P2) — live restored rows still take the fresh stamp (backup wins locally)
      if (b.categoryState) seg('category', () => { const c = this.parseStampedSeg(b.categoryState); if (c.list) this.$store.commit('category/setListRestore', c.list) })
      let habitCount = 0
      if (b.habitsState) seg('habits', () => {
        // Single writer via the store only: replaceAll already dual-writes LS+meta; writing LS directly from the component would create a second writer (dual-write ledger discipline)
        const hb = this.parseStampedSeg(b.habitsState)
        // F6 (round-2 P1 2026-09-21): force bypasses the stale-savedAt guard and persists the
        // restored blob to the DB meta row (reaching sync); count habits honestly in the report.
        if (hb && Array.isArray(hb.habits)) { this.$store.commit('habits/replaceAll', { ...hb, force: true }); habitCount = hb.habits.length }
      })
      let rows = []
      if (b.todoState) {
        try {
          const td = this.parseTodoState(b.todoState); (td.todoList || []).forEach(r => rows.push(restoreStampRow(r))); (td.recycleList || []).forEach(r => rows.push(restoreStampRow(r)))
          if (rows.length) await commitCommand("todo", "putMany", rows)
        } catch (e) { console.error('[settings] restore segment failed: todo', e); failed.push('todo'); rows = [] }
      }
      // 回收站行与专注账本同份同回(此前 UI 恢复只进 todoList,同一份 dump 走启动灾备却能全回——两端语义割裂)
      try { await this.restoreTomatoLedger(b) } catch (e) { console.error('[settings] restore segment failed: tomato', e); failed.push('tomato') }
      // D6-F14: saved filters + schedule chips ride the same dump (id-keyed idempotent re-put, like
      // the tomato ledger) — a JSON disaster restore used to wipe every smart list and plan chip
      try { await this.restoreSavedFilters(b) } catch (e) { console.error('[settings] restore segment failed: filters', e); failed.push('filters') }
      try { await this.restorePlanChips(b) } catch (e) { console.error('[settings] restore segment failed: planChips', e); failed.push('planChips') }
      try { await this.restoreMetaState(b) } catch (e) { console.error('[settings] restore segment failed: metaState', e); failed.push('metaState') }
      // [Sync-13 reader, restore-degraded-segments-marker-never-consumed]: dump.backup.degradedSegments
      // non-empty = the collector FAILED for the named segments when the backup was WRITTEN, so those
      // data surfaces are simply absent from the dump. Honesty surface, never a gate — the restore
      // itself is still a success; warn non-blocking after reportRestoreResult so the toast chain
      // stays intact. (Clean dumps and pre-Sync-13 backups: marker absent, nothing is shown.)
      const degraded = describeDegradedSegments(b.degradedSegments)
      if (degraded) {
        console.warn('[settings] restore: backup was written with degraded collection — missing segments:', degraded)
        this.$message.warning(this.$t('statsE.SettingsModal.backupDegradedWarn', { s: degraded }))
      }
      this.$store.dispatch('_rt/refreshFromDb')
      this.$store.dispatch('tomato/recordsReload').catch(e => console.error('[settings] tomato/recordsReload after restore failed:', e))
      this.reportRestoreResult(rows.length + habitCount, failed) // F6: habits counted honestly
    },
    // [D22 P2] CLI evt-purge snapshot restore: liveRows come back as ACTIVE todo rows, purgedRows
    // stay tombstoned (delete:true — they were permanently purged; like the app snapshot's
    // recycleList they land in the recycle bin, never silently revived as active tasks).
    // metaEntries re-put through the same whitelist as metaState. The report reflects the real
    // row count instead of a constant zero "success".
    async applyEvtPurgeDump (b, failed) {
      let n = 0
      try {
        // liveRows come back ACTIVE; purgedRows stay tombstoned (bin, never revived)
        const live = (b.liveRows || []).filter(r => r && r.taskId).map(r => restoreStampRow({ ...r, delete: false }))
        const purged = (b.purgedRows || []).filter(r => r && r.taskId).map(r => restoreStampRow({ ...r, delete: true, deletedAt: r.deletedAt || Date.now() }))
        // B5 parity: demote dangling repeatIds pre-put
        const dangling = await this.danglingRepeatIds(live)
        const rows = [...live.map(r => (r.repeatId && dangling.has(r.repeatId) ? { ...r, repeatId: null } : r)), ...purged]
        if (rows.length) await commitCommand('todo', 'putMany', rows)
        n = rows.length
        // W55-F1: B5 repeatId demotion is BY DESIGN (dangling ids are nulled pre-put), not a
        // restore failure — counting it into `failed` made every dump with a dangling repeatId
        // toast "partial failure" in red. Report it on a neutral warn channel instead.
        if (dangling.size) console.warn('[settings] evtRows: demoted ' + dangling.size + ' dangling repeatId(s) to manual (by design)')
      } catch (e) { console.error('[settings] evtRows restore failed:', e); failed.push('evtRows') }
      this.$store.dispatch('_rt/refreshFromDb')
      this.$store.dispatch('tomato/recordsReload').catch(e => console.error('[settings] evt tomato reload failed:', e))
      let entries = []
      try {
        entries = (b.metaEntries || []).filter(e =>
          e && typeof e.key === 'string' && e.value != null && e.value !== '' &&
          META_RESTORE_PREFIXES.some(p => e.key.startsWith(p)))
        for (const e of entries) await commitCommand('meta', 'put', [e.key, e.value])
      } catch (e) { console.error('[settings] evtMeta restore failed:', e); failed.push('evtMeta') }
      this.reportRestoreResult(n, failed)
      // restoreMetaState parity: the estimate cache is memoized — invalidate after the re-put
      if (entries.some(e => e.key.startsWith('tomatoEstimateState:'))) { try { invalidateEstimateCache() } catch { /* degraded host */ } }
    },
    /** B5 parity helper: repeatIds among the given rows whose `repeatRule:<rid>` meta is gone
     *  (startup meta GC legitimately purges rules referenced only by recycle-bin rows). */
    async danglingRepeatIds (rows) {
      const dead = new Set()
      for (const rid of [...new Set(rows.filter(r => r.repeatId).map(r => r.repeatId))]) {
        let rule = null
        try { rule = JSON.parse(await window.todoAPI.dbCall('getMeta', 'repeatRule:' + rid) || 'null') } catch { /* treated as gone */ }
        if (!rule) dead.add(rid)
      }
      return dead
    },
    // D6-F14: saved filters 回灌——按 id 幂等 re-put(filter.putMany upsert),随后以 DB 行表为准刷新内存列表
    // B2 (2026-09-26): rows are re-stamped fresh (restoreStampLww) so LAN LWW cannot self-revert the restore.
    async restoreSavedFilters (b) {
      if (!b.filterState) return
      const fseg = this.parseStampedSeg(b.filterState)
      const list = (Array.isArray(fseg.list) ? fseg.list : []).filter(f => f && f.id != null)
      if (list.length) {
        const now = Date.now()
        await commitCommand('filter', 'putMany', list.map(f => restoreStampLww(f, now)))
        this.$store.commit('filters/setList', await window.todoAPI.dbCall('filterList'))
      }
    },
    // D6-F14: schedule chips 回灌——行级幂等 re-put(plan.putMany upsert),缺 taskId/day/id 的行跳过不拖批
    // B2 (2026-09-26): chips are re-stamped fresh for the same LWW reason as filters.
    async restorePlanChips (b) {
      if (!b.planState) return
      const pseg = this.parseStampedSeg(b.planState)
      const chips = (Array.isArray(pseg.chips) ? pseg.chips : []).filter(c => c && c.id != null && c.taskId && c.day)
      if (chips.length) {
        const now = Date.now()
        await commitCommand('plan', 'putMany', chips.map(c => restoreStampLww(c, now)))
        try { window.dispatchEvent(new CustomEvent('day-plans-changed')) } catch { /* DayRail refresh is cosmetic */ }
      }
    },
    // metaState 回灌 (2026-09-26, meta-keys-omitted): repeat rules / tomato estimates / project
    // deadline+status+flag+milestones live only in the meta table — idempotent whole-key re-put
    // through the same 'meta','put' command door the habits blob uses, whitelist-filtered.
    async restoreMetaState (b) {
      if (!b.metaState) return
      const seg = this.parseStampedSeg(b.metaState)
      const entries = (Array.isArray(seg.entries) ? seg.entries : []).filter(e =>
        e && typeof e.key === 'string' && e.value != null && e.value !== '' &&
        META_RESTORE_PREFIXES.some(p => e.key.startsWith(p)))
      for (const e of entries) await commitCommand('meta', 'put', [e.key, e.value])
      if (entries.some(e => e.key.startsWith('tomatoEstimateState:'))) {
        // the per-task estimate cache is memoized — invalidate so the next read re-fetches from meta
        try { invalidateEstimateCache() } catch { /* degraded host */ }
      }
    },
    // 账本回灌:行表幂等 UPSERT,缺 tomatoId/endTime 的行跳过不拖批(与主进程 dbRecovery 同规则)
    async restoreTomatoLedger (b) {
      if (!b.tomatoRecords) return
      const recs = typeof b.tomatoRecords === 'string' ? JSON.parse(b.tomatoRecords) : b.tomatoRecords
      const ok = (Array.isArray(recs) ? recs : []).filter(r => r && r.tomatoId && r.endTime)
      if (ok.length) await commitCommand("tomato", "appendMany", ok)
    },
    restoreFromBackup () {
      // round3-ux-perf-finding-3: busy flag blocks double-click re-entry; the reset is chained
      // (not a sync finally) so the flag stays set until the full confirm→read→apply pipeline ends.
      if (this.restoring) return
      this.restoring = true
      this.confirmDanger(this.$t('statsE.SettingsModal.criticalRestoreConfirmMsg'), this.$t('statsH.SettingsModal.restoreTitle'), 'warning').then(async () => {
        // F2 (2026-09-24): the dispatch MUST be awaited — writeEventBackupCore's dump builder reads
        // the live state only after an internal IPC await, so an un-awaited dispatch raced the
        // applyRestoreDump commits below and the "pre-restore rollback snapshot" could capture
        // mid/post-restore state. Same contract as restoreFromAutoBackup and importFromCsv.
        // Domain-2 review (2026-09-24): the boolean return is now CHECKED — a failed pre-restore
        // snapshot means NO rollback point; warn loudly, let the confirmed restore proceed.
        if (!(await this.$store.dispatch('todo/writeEventBackup', 'restore'))) this.$message.warning(this.$t('statsE.SettingsModal.snapshotFailWarnMsg'))
        let txt = null
        try { txt = await window.todoAPI.readCriticalStateBackup() } catch (e) { return this.$message.error(this.$t('statsE.SettingsModal.backupParseFailedMsg') + e.message) }
        if (!txt) return this.$message.error(this.$t('statsE.SettingsModal.backupFileNotFoundMsg'))
        try {
          await this.applyRestoreDump(JSON.parse(txt))
        } catch (e) { this.$message.error(this.$t('statsE.SettingsModal.backupParseFailedMsg') + e.message) }
      }).catch(() => {}).finally(() => { this.restoring = false })
    },
    async purgeRecycle () {
      // round3-ux-perf-finding-3: busy flag blocks double-click re-entry (same contract as importFromCsv)
      if (this.purging) return
      this.purging = true
      try {
        const n = this.$store.state.todo.recycleList.length
        // Same strength as the recycle bin page: unified triple confirm confirmRecycleClear (previously only single confirm, inconsistent protection)
        await confirmRecycleClear(this, n)
        // dispatch must be awaited: the async purge can fail (db write error); success toast only after it resolves
        // QC r1: purgeAllRecycle now returns a success flag — it RESOLVES (not rejects) on IPC
        // failure, so the flag must be checked or the success toast fires on a failed purge.
        const ok = await this.$store.dispatch('todo/purgeAllRecycle')
        if (ok) this.$message.success(this.$t('statsC.RecycleBin.cleared', { n }))
        else this.$message.error(this.$t('statsE.SettingsModal.purgeFailedMsg'))
      } catch (e) {
        // Element confirm rejects with the 'cancel'/'close' string on user cancel — swallow those only
        if (e !== 'cancel' && e !== 'close') this.$message.error(this.$t('statsE.SettingsModal.purgeFailedMsg') + (e && e.message ? e.message : e))
      } finally { this.purging = false }
    },
    async purgeSeed () {
      // round3-ux-perf-finding-3: busy flag blocks double-click re-entry (same contract as importFromCsv)
      if (this.purging) return
      this.purging = true
      try {
        const n = await window.todoAPI.dbCall('countSeedTodos')
        if (!n) return this.$message.info(this.$t('statsE.SettingsModal.noDemoDataMsg'))
        await this.confirmDanger(this.$t('statsH.SettingsModal.purgeSeedConfirm', { n }), this.$t('statsE.SettingsModal.clearDemoDataMsg'), 'warning')
        // B8 (2026-09-25): event snapshot BEFORE the purge, same channel + boolean contract as
        // import/restore above (writeEventBackup 'purge-seed' tags the evt- snapshot) — a demo-data
        // purge used to be the only destructive op with NO rollback point.
        if (!(await this.$store.dispatch('todo/writeEventBackup', 'purge-seed'))) this.$message.warning(this.$t('statsE.SettingsModal.snapshotFailWarnMsg'))
        await window.todoAPI.purgeSeedTodos()
        // W55-F1: both post-purge dispatches used to be bare fire-and-forget — a rejected
        // tomato/removeRecordsByIdPrefix left stale seed_* records while the "cleared" success
        // toast fired anyway. Await both (writeEventBackup/purgeAllRecycle caliber): a
        // rejection now falls into the honest purgeFailedMsg catch instead of a fake success.
        await this.$store.dispatch('tomato/removeRecordsByIdPrefix', 'seed_')
        await this.$store.dispatch('_rt/refreshFromDb')
        this.$message.success(this.$t('statsE.SettingsModal.demoDataClearedMsg'))
      } catch (e) {
        // Element confirm rejects with the 'cancel'/'close' string on user cancel — only those mean "cancelled";
        // anything else is a real failure (countSeed/purgeSeed/refresh) and must not be reported as a silent success
        if (e !== 'cancel' && e !== 'close') this.$message.error(this.$t('statsE.SettingsModal.purgeFailedMsg') + (e && e.message ? e.message : e))
      } finally { this.purging = false }
    }
  }
}
</script>
