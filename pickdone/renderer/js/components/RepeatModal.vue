<template>

  <div class="modal-container" @click.self="close">
    <!-- --body centered in the full viewport: the default tablecloth insets (left:235px/bottom:110px) exist to make room for the sidebar/tomato bar for the settings half-screen dialog; the repeat dialog landing on them would skew over the edit bar (user-reported occlusion + skew) -->
    <div class="modal-tablecloth modal-tablecloth--body" @click.self="close">
      <div class="modal repeat-rule-modal" role="dialog" aria-modal="true" :aria-label="$t('statsD.RepeatModal.aria')" style="width:520px;max-height:100%" @keydown.esc="close">
        <div class="modal__header"><span>{{ $t('statsD.RepeatModal.title') }}</span><button type="button" class="modal__close close-x" :aria-label="$t('statsD.RepeatModal.close')" :disabled="generating" @click="close"></button></div>
        <div class="modal__body">
          <template v-if="templateTodo">
          <div class="rm-base">{{ $t('statsD.RepeatModal.baseEvent') }}{{baseLabel}} · {{templateTodo.taskContent}}</div>

          <div class="rm-row">
            <span class="rl">{{ $t('statsD.RepeatModal.type') }}</span>
            <!-- radio value = stable key (day/week/month/year); label = i18n text. Values used to be translated strings, which mismatched persisted rules under non-Chinese UI -->
            <el-radio-group size="small" :model-value="form.repeatType" @change="v=>patch({repeatType:v})">
              <el-radio-button value="day">{{ $t('statsD.RepeatModal.byDay') }}</el-radio-button>
              <el-radio-button value="week">{{ $t('statsD.RepeatModal.byWeek') }}</el-radio-button>
              <el-radio-button value="month">{{ $t('statsD.RepeatModal.byMonth') }}</el-radio-button>
              <el-radio-button value="year">{{ $t('statsD.RepeatModal.byYear') }}</el-radio-button>
            </el-radio-group>
          </div>

          <div class="rm-row" v-if="form.repeatType!=='year'">
            <span class="rl">{{ $t('statsD.RepeatModal.interval') }}</span>
            <span class="rm-ctl">{{ $t('statsD.RepeatModal.every') }} <el-input-number size="small" :controls="false" v-model="form.repeatInterval" :min="1" :max="60"/><span class="hint-q" role="img" :title="$t('statsD.RepeatModal.intervalHint')" :aria-label="$t('statsD.RepeatModal.intervalHint')">?</span> {{ form.repeatType==='day' ? $t('statsD.RepeatModal.unitDay') : form.repeatType==='week' ? $t('statsD.RepeatModal.unitWeek') : $t('statsD.RepeatModal.unitMonth') }}</span>
          </div>

          <div class="rm-row">
            <span class="rl">{{ $t('statsD.RepeatModal.count') }}</span>
            <span class="rm-ctl">
              <template v-if="form.repeatType==='day'"><el-input-number size="small" :controls="false" v-model="form.repeatDayCount" :min="1" :max="365"/> {{ $t('statsD.RepeatModal.inDays') }}</template>
              <template v-if="form.repeatType==='week'"><el-input-number size="small" :controls="false" v-model="form.repeatWeekCount" :min="1" :max="104"/> {{ $t('statsD.RepeatModal.inWeeks') }}</template>
              <template v-if="form.repeatType==='month'"><el-input-number size="small" :controls="false" v-model="form.repeatMonthCount" :min="1" :max="120"/> {{ $t('statsD.RepeatModal.inMonths') }}</template>
              <template v-if="form.repeatType==='year'"><el-input-number size="small" :controls="false" v-model="form.repeatYearCount" :min="1" :max="10"/> {{ $t('statsD.RepeatModal.inYears') }}</template>
              <span class="hint-q" role="img" :title="$t('statsD.RepeatModal.countHint')" :aria-label="$t('statsD.RepeatModal.countHint')">?</span>
            </span>
          </div>

          <div class="rm-row" v-if="form.repeatType==='week'">
            <span class="rl">{{ $t('statsD.RepeatModal.weekly') }}</span>
            <el-checkbox-group size="small" :model-value="form.repeatWeekDays" @update:model-value="v=>patch({repeatWeekDays:v})">
              <el-checkbox-button v-for="w in weekdays" :key="w.v" :label="w.v">{{ $t('statsD.RepeatModal.' + w.l) }}</el-checkbox-button>
            </el-checkbox-group>
          </div>

          <div class="rm-row" v-if="form.repeatType==='month'">
            <span class="rl">{{ $t('statsD.RepeatModal.monthly') }}</span>
            <el-select multiple collapse-tags size="small" style="width:280px" :placeholder="$t('statsD.RepeatModal.selectDates')"
                       :model-value="form.repeatMonthDays" @change="v=>patch({repeatMonthDays:v})">
              <el-option v-for="d in monthDaysOptions" :key="d" :label="$t('statsD.RepeatModal.dayN', { d })" :model-value="d"/>
            </el-select>
          </div>

          <div class="rm-row" v-if="form.repeatType==='year'">
            <span class="rl">{{ $t('statsD.RepeatModal.yearly') }}</span>
            <el-radio-group size="small" :model-value="form.repeatYearType" @change="v=>patch({repeatYearType:v})">
              <el-radio-button value="gregorian">{{ $t('statsD.RepeatModal.gregorian') }}</el-radio-button>
              <el-radio-button value="lunar">{{ $t('statsD.RepeatModal.lunar') }}</el-radio-button>
            </el-radio-group>
          </div>

          <div class="rm-row" v-if="form.repeatType==='year' && form.repeatYearType!=='lunar'">
            <span class="rl">{{ $t('statsD.RepeatModal.yearly') }}</span>
            <el-date-picker size="small" type="date" :placeholder="$t('statsD.RepeatModal.pickFixedDate')" value-format="x" :clearable="false"
                            :model-value="yearAnchorTs"
                            @update:model-value="ts=>{const d=new Date(ts);patch({repeatYearMonth:d.getMonth()+1,repeatYearMonthDay:d.getDate()})}"/>
          </div>

          <div class="rm-row" v-if="form.repeatType==='year' && form.repeatYearType==='lunar'">
            <span class="rl">{{ $t('statsD.RepeatModal.yearly') }}</span>
            <el-select size="small" style="width:140px" :model-value="form.repeatYearMonth"
                       @change="v=>patch({repeatYearMonth:v})">
              <el-option v-for="m in 12" :key="m" :label="$t('statsD.RepeatModal.lunarMonthN', { m })" :value="m"/>
            </el-select>
            <el-select size="small" style="width:120px" :model-value="form.repeatYearMonthDay"
                       @change="v=>patch({repeatYearMonthDay:v})">
              <el-option v-for="d in 30" :key="d" :label="$t('statsD.RepeatModal.lunarDayN', { d })" :value="d"/>
            </el-select>
            <span class="hint-q" role="img" :title="$t('statsD.RepeatModal.lunarSkipHint')" :aria-label="$t('statsD.RepeatModal.lunarSkipHint')">?</span>
          </div>

          <div class="rm-skip">
            <label><el-switch :model-value="form.skipStatutoryHolidays" @change="v=>patch({skipStatutoryHolidays:v})" :disabled="form.statutoryWorkdays"/></label> {{ $t('statsD.RepeatModal.skipHolidays') }} &nbsp;&nbsp;
            <label><el-switch :model-value="form.skipWeekends" @change="v=>patch({skipWeekends:v})" :disabled="form.statutoryWorkdays"/></label> {{ $t('statsD.RepeatModal.skipWeekends') }} &nbsp;&nbsp;
            <label><el-switch :model-value="form.statutoryWorkdays" @change="v=>patch({statutoryWorkdays:v})"/></label> {{ $t('statsD.RepeatModal.workdaysOnly') }}<span class="hint-q" role="img" :title="$t('statsD.RepeatModal.workdayHint')" :aria-label="$t('statsD.RepeatModal.workdayHint')">?</span>
          </div>

          <div class="rm-preview">{{ $t('statsD.RepeatModal.previewPrefix') }}<b>{{previewCount}}</b></div>
          </template>
          <div v-else class="rm-base">{{ $t('statsD.RepeatModal.noBase') }}</div>
        </div>
        <div class="modal__footer">
          <!-- [D15-A6] an undated base event keeps 生成 dead with no explanation — surface the same
               reason generate() would reject with, BEFORE the click (the old hint only fired on click) -->
          <span v-if="!templateTodo || !templateTodo.todoTime" class="rm-base-warn">{{ $t('statsD.RepeatModal.noBaseDate') }}</span>
          <!-- [fix 2026-10-09] a rule that expands to zero instances (all weekdays unchecked / no monthly dates) keeps Generate dead with an inline reason, instead of toasting 已生成 0 个 and overwriting the saved defaults -->
          <span v-else-if="effectiveDates.length === 0" class="rm-base-warn">{{ $t('statsD.RepeatModal.noDates') }}</span>
          <el-button size="small" :disabled="generating" @click="close">{{ $t('statsD.RepeatModal.cancel') }}</el-button>
          <el-button size="small" type="primary" :loading="generating" :disabled="!templateTodo || !templateTodo.todoTime || previewCount === 0" @click="generate">{{ generating && genCancelled ? $t('statsD.RepeatModal.cancelling') : $t('statsD.RepeatModal.generate') }}</el-button>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/** Recurring task settings modal -- generates a batch of pre-expanded groups (rule fields aligned with repeatSettingsV2) */
import { expandRepeatDates } from '../utils/repeat.js'
import {dayjs, FMT } from '../utils/core.js'
import { dayStart, dayShift } from '../utils/todayBounds.js'
import dialogA11y from '../utils/dialogA11y.js'
import { commit as commitCommand } from "../utils/commandBus.js"

// l is the i18n key tail segment (statsD.RepeatModal.wd*), resolved with $t at render time
const WEEKDAYS = [{ v: 1, l: 'wd1' }, { v: 2, l: 'wd2' }, { v: 3, l: 'wd3' }, { v: 4, l: 'wd4' }, { v: 5, l: 'wd5' }, { v: 6, l: 'wd6' }, { v: 7, l: 'wd7' }]

export default {
  name: 'RepeatModal',
  mixins: [dialogA11y],
  data () {
    return {
      form: null as any,
      weekdays: WEEKDAYS,
      monthDaysOptions: Array.from({ length: 31 }, (_, i) => i + 1),
      generating: false,
      /* [A8 fix] set by close()/overlay/Esc while a generation is in flight; the addTodo loop
         checks it between instances so closing mid-run no longer leaves a background series */
      genCancelled: false,
      /* [P2 2026-10-15] true when the form was hydrated from an EXISTING series' persisted rule
         (hydrateSeries). Editing a series must not write that series' rule back into the global
         default repeat settings — see generate(). */
      editingSeries: false
    }
  },
  computed: {
    templateTodo () {
      const id = this.$store.state.ui.showRepeatModalFor
      return this.$store.state.todo.todoList.find(t => t.taskId === id) || null
    },
    /* Preview and generation share the same expanded sequence: the first day is excluded (the template task already has one that day; including the first day would create a same-day duplicate) */
    effectiveDates () {
      const tpl = this.templateTodo
      if (!tpl || !tpl.todoTime) return []
      const base0 = +new Date(tpl.todoTime).setHours(0, 0, 0, 0)
      return expandRepeatDates(tpl.todoTime, this.form, this.$store.state.todo.holidayList)
        .filter(d => +new Date(d).setHours(0, 0, 0, 0) !== base0)
    },
    previewCount () {
      // [A3 fix] a date-less template generates 0 instances — the preview must not promise N (the old
      // daily branch returned repeatDayCount as if instances would be created)
      if (!this.templateTodo || !this.templateTodo.todoTime) return '-'
      return Math.min(this.effectiveDates.length, this.maxRepeat)
    },
    maxRepeat () { return parseInt(this.$store.state.settings.maxRepeat) || 2 },
    /* [A7 fix] Yearly-rule picker anchor: only month/day are stored, so the year is display-only —
       but a hardcoded 2026 goes stale from 2027, and a Feb-29 rule clamps to Mar 1 in a non-leap
       anchor year. Anchor on the base task's year (falls back to the current year) and clamp the
       day back into the anchor month so the picker always shows the stored month. */
    yearAnchorTs () {
      const f = this.form || { repeatYearMonth: 1, repeatYearMonthDay: 1 }
      const y = (this.templateTodo && this.templateTodo.todoTime)
        ? dayjs(this.templateTodo.todoTime).year()
        : dayjs().year()
      const m = f.repeatYearMonth || 1
      const daysInMonth = dayjs(new Date(y, m, 0)).date()
      return new Date(y, m - 1, Math.min(f.repeatYearMonthDay || 1, daysInMonth)).getTime()
    },
    baseLabel () {
      return this.templateTodo && this.templateTodo.todoTime
        ? dayjs(this.templateTodo.todoTime).format(FMT.cnFull)
        : this.$t('statsD.RepeatModal.noDate')
    }
  },
  created () {
    this.form = JSON.parse(JSON.stringify(this.$store.state.repeatSettings))
    // [A1 fix] editing a task that already belongs to a series: seed the form from the series'
    // PERSISTED rule (meta `repeatRule:<repeatId>`), not the global default — the old path showed
    // the default values, and confirm minted a NEW repeatId, silently forking the series.
    this.hydrateSeries()
  },
  methods: {
    async hydrateSeries () {
      const tpl = this.templateTodo
      if (!tpl || !tpl.repeatId) return
      try {
        const raw = await window.todoAPI.dbCall('getMeta', 'repeatRule:' + tpl.repeatId)
        const rule = typeof raw === 'string' ? JSON.parse(raw) : (raw || null)
        if (rule && typeof rule === 'object' && this.form) {
          Object.assign(this.form, rule)
          // [P2 2026-10-15] mark the edit-existing-series path: generate() must then keep its hands
          // off the global default repeat settings (the form now holds the SERIES' rule, merged
          // over the defaults — persisting it would clobber the user's saved defaults)
          this.editingSeries = true
        }
      } catch { /* unreadable rule: keep the default-seeded form */ }
    },
    // W74-F1: entering the 'year' branch force-resets repeatInterval to 1. The interval row is
    // hidden for yearly rules (template v-if), but the repeat engine still multiplies it
    // (repeat-core ~y + yi*interval), so a stale interval left over from a previous day/week/month
    // selection silently turned a yearly rule into every-N-years. The row stays hidden — yearly
    // rules are single-year-step by UI contract; the reset just keeps the stored value honest.
    patch (p) {
      if (p && p.repeatType === 'year') this.form.repeatInterval = 1
      Object.assign(this.form, p)
    },
    async generate () {
      if (!this.templateTodo) return
      // [A3 fix] a task with no date can never anchor a series: the old path persisted the rule,
      // generated 0 instances and reported SUCCESS. Block before any persistence (the default-rule
      // save below must not overwrite the user's saved repeatSettings for a doomed generation).
      if (!this.templateTodo.todoTime) {
        this.$message.warning(this.$t('statsD.RepeatModal.noBaseDate'))
        return
      }
      // [fix 2026-10-09] zero-instance rules (no weekdays / no monthly dates) must not persist the
      // rule and toast "generated 0" — block before any persistence (defence in depth vs. the
      // disabled Generate button)
      if (this.effectiveDates.length === 0) return
      this.generating = true
      this.genCancelled = false
      let dates = [] // hoisted: the catch below reports against it even when the try body throws early
      try {
        const tpl = this.templateTodo
        // [P2 2026-10-15] Persist the current rule as the global default ONLY when creating a
        // brand-new series. On the edit-existing-series path (hydrateSeries seeded this form from
        // the series' persisted rule, merged over the defaults) writing this.form back would
        // overwrite the user's saved default repeat settings with one series' specifics.
        if (!this.editingSeries) {
          this.$store.commit('repeatSettings/updateSettings', JSON.parse(JSON.stringify(this.form)))
        }
        if (tpl.todoTime) dates = this.effectiveDates
        // Respect the "max recurring task group count" setting
        let truncated = false
        if (dates.length > this.maxRepeat) { dates = dates.slice(0, this.maxRepeat); truncated = true }
        // [A1 fix] REUSE the template task's existing repeatId when it has one (editing an existing
        // series keeps one series); mint a fresh id only for a brand-new rule.
        const repeatId = tpl.repeatId || `repeat_${tpl.userId}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
        // The rule is persisted with the group: when the last item in the group completes, toggleComplete can use it to auto-renew
        const ruleJson = JSON.stringify(this.form)
        // [uiux-2026-10-01 J3 P2] The template task IS the series' first instance (effectiveDates
        // explicitly excludes its own day), so it must carry the group's repeatId — otherwise the
        // edit panel's repeat row on the very task the rule was created from still reads
        // "设置重复" with no 规则/删除 entry point, and toggleComplete's auto-renew never fires
        // for the anchor day.
        // [W52 F1] the anchor pre-write is NOT instance generation: a throw here used to fall
        // into the outer catch, which reported a FABRICATED instance count ("0 made / N all
        // failed") although zero instances were attempted. Guard it locally: report the pre-
        // write failure honestly and stop before the loop.
        try {
          await this.$store.dispatch('todo/updateTodoFields', { taskId: tpl.taskId, patch: { repeatId } })
        } catch (e) {
          console.error('[repeat] anchor pre-write failed:', e)
          this.$store.commit('ui/askRepeatEdit', null)
          try { this.$message.error(this.$t('statsD.RepeatModal.ruleSaveFailed') + this.$t('statsH.main.actionFailedMsg')) } catch (err) { /* toast is best-effort */ }
          return // finally resets generating
        }
        // Authority = meta (same source as CLI; the 5175 shim implements meta too); the historical LS fallback was removed (2026-09-03 redundancy cleanup)
        // D6-F7: a failed rule save no longer fires its own toast mid-flow — it is folded into the
        // single summary toast below (with the renewal-disabled consequence spelled out)
        let ruleSaveFailed = false
        await commitCommand("meta", "put", ['repeatRule:' + repeatId, ruleJson]).catch(e => {
          console.error('[repeat] rule save failed:', e)
          ruleSaveFailed = true
        })
        // D6-F7: one instance failing used to escape as an unhandled rejection — the modal stuck
        // open with a partial series and no report. Failures are now counted per date; the modal
        // always closes and one summary toast reports made/total (+ truncated / rule-save state).
        let made = 0
        let failed = 0
        for (let i = 0; i < dates.length; i++) {
          // [A8 fix] cancel/close during generation stops the remaining instances
          if (this.genCancelled) break
          const d = dates[i]
          let remind = 0
          if (tpl.reminderTime > 0) {
            const t = dayjs(tpl.reminderTime)
            remind = d.hour(t.hour()).minute(t.minute()).second(0).valueOf()
          }
          // W74-F1 (mirror of shared/repeat-core.mjs renewalCarryFields D20-DOMB3 / P2 2026-10-15):
          // deadlineTs and reminderExtra are ABSOLUTE timestamps anchored to the instance's day.
          // The old verbatim carry left every generated instance born overdue (deadline stuck on
          // the template's day) with past-dated extras forcing scheduler needsCatchUp full
          // reloads. Re-anchor each by the pure day diff between the generated day and the
          // template day — the same dayDiff semantics renewalCarryFields applies on renewal.
          // [W86 F1] the carry steps by CALENDAR days (dayShift, the sanctioned sibling-day
          // primitive), not by raw ms day-diff: across a DST transition two local midnights are
          // 23h/25h apart, so the ms delta drifted every carried deadline/extra ±1h off the
          // instance's day. dayjs's day-unit diff is calendar-based; dayShift preserves the
          // carried wall-clock time on the new day.
          const carryDayDiff = Math.round((dayStart(+d) - dayStart(tpl.todoTime)) / 86400000)
          const carryDeadlineTs = (tpl.deadlineTs > 0) ? dayShift(tpl.deadlineTs, carryDayDiff) : 0
          const carryExtra = (Array.isArray(tpl.reminderExtra) ? tpl.reminderExtra : [])
            .filter(v => Number.isFinite(v) && v > 0)
            .map(v => dayShift(v, carryDayDiff))
          try {
            await this.$store.dispatch('todo/addTodo', {
              categoryId: tpl.categoryId,
              todoContent: tpl.taskContent,
              todoDescription: tpl.taskDescribe || '',
              todoDate: d.valueOf(),
              todoReminderTime: remind,
              todoReminderOffsets: Array.isArray(tpl.reminderOffsets) ? tpl.reminderOffsets : [],
              todoDifficultyLevel: tpl.difficulty || 0,
              // D18-DOM2 (B6 convergence via shared/repeat-core.mjs renewalCarryFields — see its doc):
              // quadrant/extra attrs now carry into generated instances (attachments already did)
              priority: tpl.priority || 0,
              deadlineTs: carryDeadlineTs,
              important: tpl.important || 0,
              urgent: tpl.urgent || 0,
              todoReminderExtra: carryExtra,
              repeatId,
              // Generated instances always start unchecked, matching the store's ensureNextRepeatInstance semantics
              todoSublist: (function(){ try { const list = JSON.parse(tpl.subtasks || 'null'); return Array.isArray(list) ? list.map(x => ({ ...x, checked: false })) : list } catch (e) { return null } })(),
              todoImage: tpl.image,
              fileList: tpl.files,
              addToTop: false
            })
            made++
          } catch (e) {
            failed++
            console.error('[repeat] addTodo failed for date', dates[i] && dates[i].valueOf(), e)
          }
        }
        this.$store.commit('ui/askRepeatEdit', null)
        // D6-F7/F9-merge: ONE summary toast — generated count + truncation + failures + rule-save
        // failure with its renewal-disabled consequence, instead of contradictory success+warning pops
        let msg = this.$t('statsD.RepeatModal.generated', { n: made })
        if (truncated) msg += this.$t('statsD.RepeatModal.truncated', { n: this.maxRepeat })
        if (failed) msg += this.$t('statsD.RepeatModal.partialFail', { made, failed, total: dates.length })
        if (ruleSaveFailed) msg += this.$t('statsD.RepeatModal.ruleSaveFailed') + this.$t('statsD.RepeatModal.renewalDisabledWarn')
        if (failed || ruleSaveFailed) this.$message.warning(msg)
        else this.$message.success(msg)
      } catch (e) {
        // Catastrophic failure (rule persistence / unexpected throw): never leave the modal stuck open
        console.error('[repeat] generate failed:', e)
        this.$store.commit('ui/askRepeatEdit', null)
        try { this.$message.error(this.$t('statsD.RepeatModal.partialFail', { made: 0, failed: dates.length, total: dates.length })) } catch (err) { /* toast is best-effort */ }
      } finally { this.generating = false }
    },
    /* [A8 fix] closing while generating cancels the remaining instances; the modal stays until the
       in-flight addTodo settles (buttons are disabled, so this path is Esc/overlay-initiated) */
    close () {
      if (this.generating) { this.genCancelled = true; return }
      this.$store.commit('ui/askRepeatEdit', null)
    }
  },

}
</script>
<style>.form { max-width: 100%; }
/* The shared .rm-row uses min-content, which collapses CJK labels to one glyph.
   Limit the correction to this dialog so other modals retain their layout. */
.repeat-rule-modal .rm-row { grid-template-columns: max-content minmax(0, 1fr); }
.repeat-rule-modal .rm-row > .rl { white-space: nowrap; }
/* 帮助提示「?」(hint-q):F-D4 降级为 role=img + aria-label(去假按钮语义),聚焦可见(与 EditPanel 同规则;renderer 无 base.css,各自持一份) */
.hint-q { cursor: help; }
.hint-q:focus-visible { outline: 2px solid var(--brand); outline-offset: 1px; border-radius: var(--radius-sm); }
/* [D15-A6] undated-base explanation beside the disabled 生成 button */
.rm-base-warn { flex: 1; min-width: 0; font-size: var(--fs-xs, 12px); color: var(--warn, #e6a33c); text-align: left; overflow: hidden; text-overflow: ellipsis; }
</style>
