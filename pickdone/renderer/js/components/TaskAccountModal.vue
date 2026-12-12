<template>

  <div v-if="taskId" class="modal-container" style="z-index: calc(var(--z-modal) + 20) !important; cursor: default;"
       @click="e => { if (e.target.classList && (e.target.classList.contains('modal-container') || e.target.classList.contains('modal-tablecloth'))) requestClose() }">
    <div class="modal-tablecloth">
      <div class="task-account" role="dialog" aria-modal="true" :aria-label="$t('statsK.TomatoAccount.title', { name: task ? task.taskContent : '' })" @keydown.esc="requestClose">
        <div class="task-account__head">
          <b>{{ $t('statsK.TomatoAccount.title', { name: task ? task.taskContent : '' }) }}</b>
          <button type="button" class="close-x close-x--sm ta-x" :aria-label="$t('statsK.TomatoAccount.close')" @click="requestClose"></button>
        </div>
        <div class="task-account__sum">
          <span v-if="records.length">{{ $t('statsK.TomatoAccount.sumLine', { n: actualTotal }) }}</span>
          <span v-else>{{ $t('statsK.TomatoAccount.emptyTitle') }}</span>
        </div>
        <div class="task-account__list">
          <div v-if="!records.length" class="task-account__empty">{{ $t('statsK.TomatoAccount.emptyDesc') }}</div>
          <div v-for="r in records" :key="r.tomatoId" class="ta-row">
            <div class="ta-row__main" role="button" tabindex="0" @click="toggleEdit(r)" @keydown="onRowKey(r, $event)">
              <span class="ta-row__date">{{ fmtDate(r) }}</span>
              <span class="ta-row__time">{{ fmtRange(r) }}</span>
              <span v-if="r.manual" class="ta-badge manual">{{ $t('statsK.TomatoAccount.manual') }}</span>
              <span v-if="r.abandoned" class="ta-badge giveup">{{ $t('statsK.TomatoAccount.givenUp') }}</span>
              <span class="ta-row__dur">{{ r.dur }}{{ $t('statsK.TomatoAccount.minUnit') }}</span>
            </div>
            <div v-if="editingId === r.tomatoId && draft" class="ta-edit">
              <div class="ta-edit-row"><span>{{ $t('statsK.TomatoAccount.start') }}</span>
                <el-time-picker size="small" format="HH:mm" :clearable="false" :model-value="minToDate(draft.startMin)" @update:model-value="v => { draft.startMin = dateToMin(v) }"/></div>
              <div class="ta-edit-row"><span>{{ $t('statsK.TomatoAccount.focusMin') }}</span>
                <el-input-number size="small" :min="1" :max="focusMax" :step="5" controls-position="right" :model-value="draft.dur" @update:model-value="v => { draft.dur = v }"/></div>
              <div v-if="!draft.abandoned" class="ta-edit-row"><span>{{ $t('statsK.TomatoAccount.restMin') }}</span>
                <el-input-number size="small" :min="0" :max="120" :step="5" controls-position="right" :model-value="draft.rest" @update:model-value="v => { draft.rest = v }"/></div>
              <div class="ta-edit-row"><span>{{ $t('statsK.TomatoAccount.givenUp') }}</span>
                <el-switch size="small" :model-value="draft.abandoned" @update:model-value="v => { draft.abandoned = !!v }"/></div>
              <div class="ta-btns">
                <button class="ta-btn-save" @click="saveEdit">{{ $t('statsK.TomatoAccount.save') }}</button>
                <button class="ta-btn-del" @click="delRecord(r)">{{ $t('statsK.TomatoAccount.delete') }}</button>
              </div>
            </div>
          </div>
        </div>
        <div class="task-account__foot">
          <div v-if="draft && draft.create" class="ta-form">
            <div class="ta-edit-row"><span>{{ $t('statsK.TomatoAccount.start') }}</span>
              <el-time-picker size="small" format="HH:mm" :clearable="false" :model-value="minToDate(draft.startMin)" @update:model-value="v => { draft.startMin = dateToMin(v) }"/></div>
            <div class="ta-edit-row"><span>{{ $t('statsK.TomatoAccount.focusMin') }}</span>
              <el-input-number size="small" :min="1" :max="focusMax" :step="5" controls-position="right" :model-value="draft.dur" @update:model-value="v => { draft.dur = v }"/></div>
            <div class="ta-edit-row"><span>{{ $t('statsK.TomatoAccount.restMin') }}</span>
              <el-input-number size="small" :min="0" :max="120" :step="5" controls-position="right" :model-value="draft.rest" @update:model-value="v => { draft.rest = v }"/></div>
            <div class="ta-hint">{{ $t('statsK.TomatoAccount.addHint') }}</div>
          </div>
          <button v-if="!(draft && draft.create)" class="task-account__add" @click="openAdd">{{ $t('statsK.TomatoAccount.addBtn') }}</button>
          <div v-else class="ta-btns">
            <button class="ta-btn-save" @click="saveCreate">{{ $t('statsK.TomatoAccount.addSave') }}</button>
            <button class="ta-btn-del" @click="draft = null">{{ $t('statsK.TomatoAccount.cancel') }}</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/* Pomodoro ledger · task posting detail dialog
   Product model: a task's "actual" is not an independent number — it equals the total of the focus records under this task (single source of truth).
   Changing "actual" = posting — add/remove/modify entries (vouchers) here and the total follows automatically. Ledger integrity is non-negotiable, yet no detour to the timeline is needed.
   The empty state teaches: users opening it for the first time learn the "actual" semantics right here. */
import { FMT, dayjs } from '../utils/core.js'
import { confirmDangerous } from '../utils/confirm.js' // [UX-B 2026-12-04] cancel-focused dangerous confirms (discard-unsaved / record delete)
import { splitRecordStart } from '../utils/recordAnchor.js'
import { FOCUS_MAX_MINUTES } from '../utils/limits.js'
import dialogA11y from '../utils/dialogA11y.js'
import { roleButtonActivate } from '../utils/roleButtonKey.js' // [maint/d23 FIX-3b a11y sweep] Space joins Enter

const CSS = `
.task-account { background: var(--panel, #fff); border: 1px solid var(--line, #f3f3f3); border-radius: var(--radius-lg, 10px); width: 460px; max-width: 92vw; max-height: 80vh; display: flex; flex-direction: column; box-shadow: 0 12px 32px rgba(0,0,0,.18); overflow: hidden; }
.task-account__head { display: flex; align-items: center; gap: 8px; padding: 14px 16px 10px; border-bottom: 1px solid var(--line, #f3f3f3); }
.task-account__head b { font-size: 14px; color: var(--text-1, #303133); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-account__sum { padding: 10px 16px; font-size: 12px; color: var(--text-2, #606266); background: var(--gray-bg, #f8f8f8); }
.task-account__sum b { color: var(--brand, #0f9d8f); }
.task-account__list { flex: 1; overflow-y: auto; padding: 6px 8px; }
.task-account__empty { padding: 28px 16px; text-align: center; color: var(--text-3, #6d7278); font-size: 12.5px; line-height: 1.8; }
.ta-row { border: 1px solid var(--line, #f3f3f3); border-radius: 8px; margin: 4px 8px; padding: 7px 10px; font-size: 12px; }
.ta-row__main { display: flex; align-items: center; gap: 8px; cursor: pointer; }
.ta-row__date { color: var(--text-4, #c0c4cc); font-variant-numeric: tabular-nums; flex-shrink: 0; }
.ta-row__time { color: var(--text-1, #303133); font-variant-numeric: tabular-nums; flex: 1; }
.ta-row__dur { color: var(--brand, #0f9d8f); font-weight: 600; font-variant-numeric: tabular-nums; }
.ta-badge { font-size: 10px; border-radius: 6px; padding: 1px 6px; }
.ta-badge.manual { color: var(--text-3, #6d7278); background: var(--gray-bg, #f8f8f8); }
.ta-badge.giveup { color: var(--danger-strong, #d9534f); background: var(--danger-soft, #fef0f0); }
.ta-edit { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--line, #f3f3f3); }
.ta-edit-row { display: flex; align-items: center; gap: 8px; }
.ta-edit-row > span { width: 60px; flex-shrink: 0; color: var(--text-2, #606266); font-size: 11px; }
.ta-edit-row .el-time-picker, .ta-edit-row .el-input-number, .ta-edit-row .el-select { flex: 1; min-width: 0; }
.ta-btns { display: flex; gap: 8px; }
.ta-btns button { flex: 1; border: 0; border-radius: 6px; padding: 5px 0; font: inherit; font-size: 12px; cursor: pointer; }
.ta-btn-save { background: var(--brand, #0f9d8f); color: #fff; }
.ta-btn-save:hover { filter: brightness(1.1); }
.ta-btn-del { background: var(--danger-soft, #fef0f0); color: var(--danger-strong, #d9534f); }
.ta-btn-del:hover { background: var(--danger-strong, #d9534f); color: #fff; }
.task-account__foot { padding: 10px 16px 14px; border-top: 1px solid var(--line, #f3f3f3); }
.task-account__add { width: 100%; border: 1.5px dashed var(--brand, #0f9d8f); background: transparent; color: var(--brand, #0f9d8f); border-radius: 8px; padding: 7px 0; font: inherit; font-size: 12px; cursor: pointer; }
.task-account__add:hover { background: var(--brand-light, #e2f4f1); }
.ta-form { display: flex; flex-direction: column; gap: 8px; padding-bottom: 8px; }
.ta-hint { font-size: 10.5px; color: var(--text-4, #c0c4cc); }
.ta-x { flex-shrink: 0; }
`

function injectStyle () {
  if (document.getElementById('task-account-style')) return
  const el = document.createElement('style')
  el.id = 'task-account-style'
  el.textContent = CSS
  document.head.appendChild(el)
}

export default {
  name: 'TaskAccountModal',
  mixins: [dialogA11y],
  data: () => ({ editingId: null, draft: null, focusMax: FOCUS_MAX_MINUTES }), // U-21: single-source cap, no inline 600
  computed: {
    taskId () { return this.$store.state.ui.accountTaskId },
    task () { return this.$store.state.todo.todoList.find(t => t.taskId === this.taskId) || null },
    records () {
      // [W85 F1] rows without a usable endTime are skipped outright (same !endTs caliber as
      // metrics.js/chartModels.js): they used to poison the DESC sort with NaN comparisons and
      // rendered as "Invalid Date" ledger rows.
      return (this.$store.state.tomato.tomatoRecordList || [])
        .filter(r => r && r.focusTaskId === this.taskId && Number(r.endTime))
        .map(r => {
          const dur = Number(r.focusDuration || 0)
          const rest = r.succeed === false ? 0 : Number(r.restDuration || 0)
          // [D15-A3] anchor the minutes-of-day to the record's START day (was the END day:
          // cross-midnight records produced a negative startMin that the picker clamped to 00:00,
          // and a casual open+save silently shifted the record — see utils/recordAnchor.js)
          const s = splitRecordStart(r.endTime, dur)
          return { ...r, day0: s.day0, startMin: s.startMin, dur, rest, abandoned: r.succeed === false }
        })
        .sort((a, b) => b.endTime - a.endTime)
    },
    actualTotal () { return this.records.filter(r => !r.abandoned).length }
  },
  methods: {
    // [w7] Esc/backdrop/X close now guards an unsaved draft: a dirty draft is confirmed before
    // the modal closes instead of being silently dropped.
    // [UX-B 2026-12-04] discard is NOT undoable: the shared confirmDangerous helper parks the
    // default focus on 继续编辑 (cancel), the confirm button names the outcome (放弃修改), and
    // the title names the object (番茄账 · <task>).
    requestClose () {
      if (!this.draftDirty()) { this.close(); return }
      confirmDangerous(this, this.$t('statsE.w7.accountDiscardConfirm'), this.$t('statsK.TomatoAccount.title', { name: this.task ? this.task.taskContent : '' }), {
        type: 'warning',
        confirmButtonText: this.$t('statsJ.Confirm.discardChanges'),
        cancelButtonText: this.$t('statsJ.Confirm.keepEditing')
      })
        .then(() => this.close())
        .catch((e) => {
          // [UX-E 2026-12-04] prefix-only failure toast; the raw error goes to the console.
          if (e !== 'cancel' && e !== 'close') {
            console.error('[task-account] close discard failed:', e)
            this.$message.error(this.$t('statsH.main.actionFailedMsg'))
          }
        })
    },
    // [w7] dirty contract for requestClose: a manual-add draft is always unsaved; an edit draft
    // is compared to its live record with the same rounding the draft was seeded with.
    draftDirty () {
      const d = this.draft
      if (!d) return false
      if (d.create) return true
      const orig = this.records.find(x => x.tomatoId === d.tomatoId)
      // [W48 F1] an edit draft whose record was deleted OUTSIDE the modal (other window / CLI)
      // used to read as clean here — requestClose() then dropped the unsaved edits silently.
      // Missing original = the draft no longer matches anything saveable: treat as dirty so the
      // discard confirmation still guards it.
      if (!orig) return true
      return !(Math.round(orig.startMin) === Math.round(d.startMin) && orig.dur === d.dur && orig.rest === d.rest && orig.abandoned === d.abandoned)
    },
    // [w7] overlap guard shared by the edit confirm and the manual-add path: two records of the
    // same task anchored on the same day may not book the same minutes-of-day interval.
    overlapsExisting (d, day0, selfId) {
      const start = d.startMin
      const end = d.startMin + d.dur
      return this.records.some(r => r.day0 === day0 && r.tomatoId !== selfId &&
        start < r.startMin + r.dur && r.startMin < end)
    },
    close () { this.$store.commit('ui/openTaskAccount', '') },
    fmtRange (r) {
      const hm = ts => dayjs(ts).format('HH:mm')
      const start = hm(Number(r.endTime) - r.dur * 60000)
      // 有休息尾巴才展示区间;两侧同表达式恒真是死分支(2026-09-05 终审 P2 修复)
      return r.rest > 0 ? (start + ' – ' + hm(Number(r.endTime) + r.rest * 60000)) : start
    },
    // FMT.date 为 YYYY-MM-DD 全格式时缩写 MM-DD;原 slice(0,5)==='20' 恒假(2026-09-05 终审 P2 修复)
    // Cross-year records keep the full format: only current-year rows abbreviate to MM-DD —
    // dropping the year from previous years' ledger entries made the history ambiguous (2026-09-27)
    fmtDate (r) {
      const d = dayjs(Number(r.endTime))
      if (FMT.date !== 'YYYY-MM-DD') return d.format(FMT.date)
      // [FMT contract] current-year rows use the locale-aware FMT.cnDate (MMM D in en-US),
      // matching DayDeck/EditPanel fmtMd instead of a hardcoded MM-DD
      return d.year() === dayjs().year() ? d.format(FMT.cnDate) : d.format(FMT.date)
    },
    toggleEdit (r) {
      if (this.editingId === r.tomatoId) { this.editingId = null; this.draft = null; return }
      // W13 (2026-10-26): an open manual-add draft is always unsaved (draftDirty() returns true for
      // d.create), yet commitDraftIfDirty early-returns for it — clicking a ledger row used to
      // silently destroy the add draft. Run the SAME discard-confirm flow requestClose uses
      // (same i18n keys, same cancel-focused helper and 'cancel'/'close' catch); on confirm the
      // row edit proceeds through the normal dirty-commit path, on cancel the create draft stays open.
      if (this.draft && this.draft.create) {
        confirmDangerous(this, this.$t('statsE.w7.accountDiscardConfirm'), this.$t('statsK.TomatoAccount.title', { name: this.task ? this.task.taskContent : '' }), {
          type: 'warning',
          confirmButtonText: this.$t('statsJ.Confirm.discardChanges'),
          cancelButtonText: this.$t('statsJ.Confirm.keepEditing')
        })
          .then(() => this.openRowEdit(r))
          .catch((e) => {
            // [UX-E 2026-12-04] prefix-only failure toast; the raw error goes to the console.
            if (e !== 'cancel' && e !== 'close') {
              console.error('[task-account] row-switch discard failed:', e)
              this.$message.error(this.$t('statsH.main.actionFailedMsg'))
            }
          })
        return
      }
      // [maint/d23 FIX-3b] switching rows must not silently discard the previous row's unsaved
      // draft: if it differs from its record, commit it through the SAME save path as the
      // editor's confirm (saveEdit) before moving on.
      this.commitDraftIfDirty()
      this.openRowEdit(r)
    },
    // W13 (2026-10-26): extracted from toggleEdit — seeds the row-edit draft once the discard
    // path has cleared any conflicting draft.
    openRowEdit (r) {
      this.editingId = r.tomatoId
      this.draft = { tomatoId: r.tomatoId, day0: r.day0, startMin: Math.round(r.startMin), dur: r.dur, rest: r.rest, abandoned: r.abandoned }
    },
    // [maint/d23 FIX-3b a11y sweep] ledger rows are role="button": Space joins Enter
    onRowKey (r, e) {
      roleButtonActivate(() => this.toggleEdit(r)).call(this, e)
    },
    // [maint/d23 FIX-3b] dirty check against the record's live values (same rounding the draft
    // was seeded with); a manual-add draft (create) has no record to compare and is left alone
    commitDraftIfDirty () {
      const d = this.draft
      if (!d || d.create) return
      const orig = this.records.find(x => x.tomatoId === d.tomatoId)
      if (!orig) return
      if (Math.round(orig.startMin) === d.startMin && orig.dur === d.dur && orig.rest === d.rest && orig.abandoned === d.abandoned) return
      this.saveEdit(true)
    },
    // auto=true marks the row-switch auto-commit path (vs. the editor's explicit 保存 button)
    saveEdit (auto) {
      const d = this.draft
      if (!d) return
      // When the persistence step rejects a future-ending interval, keep the editor open
      // (editingId + draft intact) so the user can correct the time — same keep-edit contract
      // as the category rename channels.
      if (!this.commitDraft(d, auto)) return
      this.editingId = null
      this.draft = null
    },
    // [fix 2026-10-09] shared future-booking guard (same doctrine as TomatoFocusRecordModal's
    // save path): today's backfilled record may not end in the future — the whole interval
    // (start + focus) must lie in the past, otherwise the ledger books focus time that has not
    // happened yet. Returns true when the draft is bookable, false after surfacing the error.
    draftEndsInFuture (d) {
      const endTs = d.day0 + d.startMin * 60000 + d.dur * 60000
      return endTs > Date.now()
    },
    // Shared persistence step of the editor confirm (used by saveEdit and the switch auto-commit).
    // Returns false (after an error toast) when the edited interval ends in the future — the
    // caller must NOT clear the editor so the user can correct the time.
    commitDraft (d, auto) {
      if (this.draftEndsInFuture(d)) {
        // Reuse the sibling modal's existing "start time invalid" key: same user-facing fact
        // (a ledger record ending in the future is not a bookable record).
        this.$message.error(this.$t('statsD.TomatoFocusRecord.invalidStartTime'))
        return false
      }
      // [w7] ledger-integrity guard: two records of the same task on the same day may not book
      // the same interval. Keep the editor open so the user can correct the time.
      if (this.overlapsExisting(d, d.day0, d.tomatoId)) {
        this.$message.error(this.$t('statsE.w7.accountTimeOverlap'))
        return false
      }
      const startTs = d.day0 + d.startMin * 60000
      this.$store.commit('tomato/updateRecord', { tomatoId: d.tomatoId, patch: { endTime: startTs + d.dur * 60000, focusDuration: d.dur, restDuration: d.abandoned ? 0 : d.rest, succeed: !d.abandoned } })
      // [fix 2026-10-09] the row-switch auto-commit announces more quietly ("已自动保存") than the
      // explicit save button — a mere row click used to fire the full "记录已更新" toast
      if (auto) this.$message.info(this.$t('statsK.TomatoAccount.autoSaved'))
      else this.$message.success(this.$t('statsK.TomatoAccount.saved'))
      return true
    },
    delRecord (r) {
      // [UX-B 2026-12-04] record delete is irreversible: cancel-focused dialog via the shared
      // helper, confirm button names the outcome (删除记录). Message unified with the sibling
      // modals through the one shared key (statsJ.Confirm.focusRecordDeleteConfirm) — the two
      // former wordings ("此操作不可恢复" / "实际收成会随之减少") said different things about
      // the same destruction.
      confirmDangerous(this, this.$t('statsJ.Confirm.focusRecordDeleteConfirm'), this.$t('statsK.TomatoAccount.delete'), { confirmButtonText: this.$t('statsK.TomatoAccount.delete') })
        .then(() => {
          this.$store.commit('tomato/removeRecord', r.tomatoId)
          this.$message.success(this.$t('statsK.TomatoAccount.deleted'))
        }).catch((e) => {
          // Element confirm 以 'cancel'/'close' 字符串拒绝表示用户取消 —— 仅静默这两种,其余异常要报出来
          if (e !== 'cancel' && e !== 'close') {
            console.error('[task-account] record delete failed:', e)
            this.$message.error(this.$t('statsK.TomatoAccount.deleteFailed'))
          }
        })
    },
    // Manual-add draft anchored at "now": the old Math.max(25, minutes-of-day) floor booked a
    // future interval before 00:25 (at 00:05 the "completed" focus ended 20 minutes ahead).
    // Clamp the duration to the elapsed part of the day instead — early-morning adds get a
    // shorter duration, never a future one.
    manualDraft (hours, minutes) {
      const endMin = hours * 60 + minutes
      const dur = Math.min(25, Math.max(1, endMin))
      return { startMin: Math.max(0, endMin - dur), dur }
    },
    openAdd () {
      const now = new Date()
      const { startMin, dur } = this.manualDraft(now.getHours(), now.getMinutes())
      this.editingId = null
      // [W44-F2] anchor the draft to the day it was OPENED: the save path and the overlap guard
      // below must not re-read dayjs() at save time — a draft opened at 23:45 and saved at 00:05
      // would otherwise land on the next day and be rejected by the future-booking guard.
      // Same anchor-day contract as the edit channel (d21-A4: the DB derives dateKey from
      // endTime; startMin here is minutes-of-day of the draft's anchor day).
      this.draft = { create: true, day0: dayjs().startOf('day').valueOf(), startMin, dur, rest: 5, abandoned: false }
    },
    saveCreate () {
      const d = this.draft
      if (!d || !d.create) return
      const startTs = d.day0 + d.startMin * 60000
      // [d21-A4] dateKey must derive from endTime, not startTs: the DB layer unconditionally
      // re-derives dateKey from endTime (see taskMenu.js's backfill), so a record straddling
      // midnight (endTime past 00:00) landed on the PREVIOUS day here and diverged from the DB.
      const endTime = startTs + d.dur * 60000
      // [fix 2026-10-09] same future-booking guard as the edit channel: a manually added record
      // may not end in the future (was: silently bookable). Keep the form open for correction.
      if (endTime > Date.now()) {
        this.$message.error(this.$t('statsD.TomatoFocusRecord.invalidStartTime'))
        return
      }
      // [w7] same overlap guard as the edit channel: a manual backfill may not stack onto an
      // existing same-day record of this task. Keep the form open for correction.
      // [W44-F2] today0 is the DRAFT's anchor day (fixed at openAdd), not a freshly-read today —
      // a draft opened 23:45 and saved 00:05 must overlap-check against the day it was seeded on.
      const today0 = d.day0
      if (this.overlapsExisting(d, today0, null)) {
        this.$message.error(this.$t('statsE.w7.accountTimeOverlap'))
        return
      }
      this.$store.commit('tomato/addRecord', {
        // Manually added records get a random tail: two backfills with the same minute and duration are no longer silently swallowed by deterministic-id idempotent dedup
        tomatoId: 'tmt_a2_' + startTs + '_' + d.dur + '_' + Math.random().toString(36).slice(2, 7), endTime,
        dateKey: dayjs(endTime).format(FMT.date),
        focus: this.task ? this.task.taskContent : '', focusTaskId: this.taskId,
        focusDuration: d.dur, rest: d.rest, restDuration: d.rest,
        succeed: true, status: 'local', manual: true
      })
      this.$message.success(this.$t('statsK.TomatoAccount.added'))
      this.draft = null
    },
    minToDate (m) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setMinutes(Math.max(0, Math.min(1439, Math.round(m)))); return d },
    dateToMin (d) { if (!(d instanceof Date)) return 0; return d.getHours() * 60 + d.getMinutes() }
  },
  // [W44-F2] this modal is permanently mounted (layout.vue) with a v-if inner root: at mount
  // time $el is a comment node, so the a11y mixin's mounted-time root resolution finds nothing.
  // Each open (taskId becoming truthy) re-resolves the dialog root once the DOM exists —
  // restores the Tab focus trap and initial focus without changing the shared mixin's semantics.
  watch: {
    taskId (v) { if (v) this.$nextTick(() => this.ensureDlgRoot()) }
  },
  mounted () { injectStyle() },

}
</script>
