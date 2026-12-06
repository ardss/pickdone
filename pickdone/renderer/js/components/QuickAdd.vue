<template>

  <div class="qa-bar">
      <div class="qa-inputwrap" :class="{ 'qa-failed': failed }">
      <!-- [F7 P3] maxlength clamps at the shared DB title ceiling: overflow pastes truncate up front -->
      <input ref="inp" v-model="text" class="qa-input" :placeholder="$t('statsD.QuickAdd.placeholder')"
             :aria-label="$t('statsD.QuickAdd.ariaLabel')"
             :maxlength="TITLE_MAX"
             @input="failed = false"
             @paste="onPaste"
             @keydown.enter="e => { if (e.isComposing || e.keyCode === 229) return; onEnter() }"
             @keydown.esc="onCancel"/>
      <transition name="fade">
        <!-- Inline failure feedback for the 64px standalone quick-add window: a $message toast is
             clipped there (overflow:hidden), so quiet mode surfaces the error inside the card -->
        <div v-if="failed" class="qa-error" role="alert">{{ $t('statsD.QuickAdd.createFailed') }}</div>
      </transition>
      <transition name="fade">
        <span v-if="nlHasLabel()" class="qa-date-chip" role="button" tabindex="0"
              :aria-label="$t('statsD.QuickAdd.clearDateAria', { d: nlLabel() })" @click="clearDate"
              @keydown="onClearDateKey">
          <i class="ico" style="--ico:url('app://app/assets/img/calendar_month_black_24dp.svg');width:16px;height:16px"></i>{{nlLabel()}}<i class="close-x close-x--sm" style="margin-left:2px"></i>
        </span>
      </transition>
      <!-- [A5 fix] the picker overlay is mouse-only (its input is tabindex=-1): the visible shell
           is now a button-like control whose Enter/Space synthesize the hidden input click
           (RecycleBinView rc-pick-btn precedent) -->
      <span class="qa-cal" role="button" tabindex="0" :title="$t('statsD.QuickAdd.selectDate')"
            :aria-label="$t('statsD.QuickAdd.selectDate')"
            @keydown.enter.prevent="openCal" @click.stop="openCal">
        <span class="todo-input-add__calender"></span>
        <el-date-picker ref="calPick" class="qa-cal-picker" size="small" value-format="x" type="date"
                        :aria-label="$t('statsD.QuickAdd.selectDate')"
                        :clearable="true" :model-value="effDate && effDate !== 0 ? effDate : null"
                        @update:model-value="onCalPick"/>
      </span>
    </div>
  </div>
</template>

<script lang="ts">
/**
 * Quick-add bar -- alignment reference:
 * Input box + a todo-options date option row expanded on focus (today/tomorrow/pick a date ▾/no date -> todo box) + NL date parsing
 * A calendar button always resides at the input's right edge (todo-input-add__calender, #0c8172)
 */
import { parseNaturalDate } from '../utils/nlDate.js'
import {dayjs, FMT } from '../utils/core.js'
import { resolveQuickAddDate, reminderTsFromParse } from '../utils/quickAddDate.js'
import { splitPasteLines, ensureTagSuffix } from '../utils/quickAddPaste.js'
import { $elOf } from '../utils/el.js'
import { roleButtonActivate } from '../utils/roleButtonKey.js' // [A9/A16] Space+Enter button activation
import { TEXT_MAX_LEN as TITLE_MAX } from '../../../shared/sanitize-text.mjs' // [F7 P3] same-source clamp as the DB title column

export default {
  name: 'QuickAdd',
  // quiet: suppress the success $message — used by the standalone quick-add window
  // (QuickAddPage), where the toast would be destroyed 250ms later with the window;
  // the window hiding itself is the success acknowledgement there
  props: { quiet: { type: Boolean, default: false } },
  data () {
    return {
      text: '',
      TITLE_MAX, // [F7 P3] template access to the shared title clamp
      // Set by a failed submit in quiet mode (standalone window) — the toast path is unavailable
      // there; cleared by the next input so the field stays retryable
      failed: false,
      // Single source of truth for the date: null = not manually set (falls back to NL parsing / default today), number = manually set, 0 = explicitly "no date"
      // ✕ clear sets it to 0; the manual value takes precedence over the parsed one, no need for mutual-exclusion patches like suppressParsed
      pickedDate: null as any
    }
  },
  // pickedDate is NOT reset by ordinary text edits: the chip stays until the user explicitly
  // clears it via the chip ✕ (pickedDate = 0) or submits (onEnter resets both). Esc (onCancel)
  // is a full cancel: it resets the chip too, so the next quick-add cannot silently inherit a
  // stale date the user believed they cancelled.
  computed: {
    parsed () {
      const r = parseNaturalDate(this.text)
      return r && r.date ? r : null
    },
    // Decision semantics live in utils/quickAddDate.js (pure function, unit-testable); null = unspecified (the caller decides the default target)
    effDate () {
      if (this.pickedDate === 0) return 0
      return this.pickedDate || (this.parsed ? this.parsed.date.valueOf() : null)
    },
    // When creating on the todo box page, default to "no date" (goes to the todo box) -- the todo box is the home of undated tasks; defaulting to today would be counterintuitive; other pages keep the default of today
    inTodoBox () {
      return this.$route && this.$route.name === 'todo-list-todo-box'
    },
    // Category/project page context: created tasks should belong to the current list (categoryId or projectV2)
    routeCategoryId () {
      const name = this.$route && this.$route.name
      if (name === 'todo-list-category' || name === 'todo-list-project') {
        const id = Number(this.$route.params.id)
        return Number.isFinite(id) && id > 0 ? id : null
      }
      return null
    },
    routeProjectV2Id () {
      const name = this.$route && this.$route.name
      if (name !== 'todo-list-project') return null
      const raw = String((this.$route.params && this.$route.params.id) || '')
      return raw.startsWith('prj_') ? raw : null
    },
    // Tag page context: tags are embedded in the content (#tag); the tag text must be appended at creation for the task to appear on that tag page
    routeTag () {
      return this.$route && this.$route.name === 'todo-list-tag' ? String(this.$route.params.id || '') : ''
    },
    // [J1 journey-audit 2026-10-22] Selected day on the today page (date strip): when a NON-today
    // day is selected, quick-add defaults to THAT day — the day view's empty state invites adding
    // a task for the day on screen, and the old today-default made the new row invisible there.
    // Meaningful only on the today route (daySelectedTs persists across route changes); 0 = today.
    viewDayTs () {
      if (!this.$route || this.$route.name !== 'todo-list-today') return 0
      const st = this.$store && this.$store.state
      const sel = st && st.ui ? st.ui.daySelectedTs : 0
      return (typeof sel === 'number' && Number.isFinite(sel)) ? sel : 0
    },
    // [P2 config-surface 2026-10-22] A time-bearing NL parse ("明天下午3点 …", "后天 09:30 …") shows
    // the time in the chip — the created task must carry it as reminderTime. 0 for date-only
    // parses and when a manual date chip overrides the parsed date (decision in quickAddDate.js).
    // [W76 F3] manual date chip + time-bearing NL input: the time words were stripped from the
    // title but represented nowhere — the old pickedDate != null → 0 suppressed the reminder
    // because quickAddDate's "not a different day" contract forbids applying the parsed date
    // (a different day) under a manual chip. Folding only the parsed CLOCK time onto the picked
    // day IS the same day the user picked, so the contract holds and the promise the chip made
    // is kept. The pure util (quickAddDate.reminderTsFromParse) keeps its existing contract.
    parsedReminderTs () {
      const p = this.parsed
      if (this.pickedDate && p && p.date && /(\d{2}:\d{2})$/.test(String(p.label || '').trim())) {
        const t = new Date(p.date.valueOf())
        if (!isNaN(t.getTime())) {
          const day = new Date(this.pickedDate)
          if (!isNaN(day.getTime())) {
            day.setHours(t.getHours(), t.getMinutes(), 0, 0)
            return day.getTime()
          }
        }
      }
      return reminderTsFromParse({ pickedDate: this.pickedDate, parsed: p })
    }
  },
  mounted () {
    window.addEventListener('todo:focus-quickadd', this.focusInput)
    this.$nextTick(() => {
      const pickEl = $elOf(this.$refs.calPick)
      const inp = pickEl && pickEl.querySelector('input')
      if (inp) inp.setAttribute('tabindex', '-1')
    })
  },
  beforeUnmount () {
    window.removeEventListener('todo:focus-quickadd', this.focusInput)
  },
  methods: {
    /* [F7 P3] replay the failure feedback: toggling failed true→false→true (across a tick)
       restarts the qa-failed-shake CSS animation on a back-to-back failed submit — a plain
       `failed = true` on an already-failed field never re-triggers it */
    markFailed () {
      if (!this.quiet) return
      this.failed = false
      this.$nextTick(() => { this.failed = true })
    },
    /* [A9/A16] date-chip clear button: Space joins Enter as activation keys (same .prevent, no .stop, as before) */
    onClearDateKey: roleButtonActivate(function () { this.clearDate() }),
    /* [uiux-2026-10-01 J1 P3] Esc is the universal cancel key: clear the draft (and the failure
       mark); a non-empty draft is also left so the field blurs — an empty draft only blurs. */
    onCancel (e) {
      // d23 IME guard (same as Enter)
      if (e && (e.isComposing || e.keyCode === 229)) return
      this.failed = false
      if (this.text) this.text = ''
      // [d-wave 2026-10-14] Esc is a full cancel: drop the pending multi-line retry queue too
      this._pendingLines = null
      this._pendingSeeded = null
      // [D22 P3] Esc also clears the date chip (stale-date carry-over)
      this.pickedDate = null
      const inp = this.$refs.inp
      if (inp && inp.blur) inp.blur()
    },
    focusInput () { this.$refs.inp.focus() },
    // D4-paste fix: a multi-line paste into this single-line <input> used to fold the lines
    // into one space-joined task with no hint. When the clipboard text carries multiple
    // lines, intercept it and create one task per line (the current date selection and the
    // tag/category route context apply to every line); a single-line paste keeps native behavior.
    async onPaste (e) {
      const lines = splitPasteLines(e.clipboardData && e.clipboardData.getData('text'))
      if (lines.length <= 1) return
      if (this._submitting) {
        // [d-wave 2026-10-14] busy: the old early-return WITHOUT preventDefault let the
        // native paste fold the multi-line text into the single-line draft. Prevent it and
        // queue the lines instead — they are submitted by the next onEnter via createLines.
        e.preventDefault()
        this._pendingLines = (this._pendingLines || []).concat(lines)
        return
      }
      e.preventDefault()
      await this.createLines(lines)
    },
    // [A5 fix] keyboard surrogate for the hidden picker input: focus + click it (same synthesis RecycleBinView uses)
    openCal () {
      const pickEl = $elOf(this.$refs.calPick)
      const inp = pickEl && pickEl.querySelector('input')
      if (inp) { inp.focus(); inp.click() }
    },
    // Shared bulk-create path for the multi-line paste: same payload rules as onEnter
    // (date chip selection wins over defaults, tag page context appends the tag, category/
    // project page context sets categoryId), minus NL date parsing (that only applies to the
    // whole single-line draft, not to each pasted line).
    async createLines (lines) {
      if (this._submitting) return
      this._submitting = true
      const tag = this.routeTag
      const catId = this.routeCategoryId
      // [F4] snapshot the effective date BEFORE the loop (same pattern as the tag/catId
      // snapshots above): re-reading the live computed per line meant a mid-loop change (or
      // the cleared chip below) could land later lines on a different day than the toast claims.
      // [w21] snapshot the MANUAL chip only, not effDate: effDate folds in the draft's NL-parsed
      // date (parsed.date), and the contract above says NL parsing applies to the whole draft,
      // never to pasted lines — leaking it here stamped every pasted line with the draft's
      // parsed date. pickedDate covers all three states the paste path needs (null = default,
      // 0 = explicitly undated, ts = chip day).
      const effDate = this.pickedDate
      let done = 0 // lines already dispatched successfully (read by the catch below)
      try {
        for (const raw of lines) {
          const content = ensureTagSuffix(raw, tag)
          const payload: any = {
            todoContent: content,
            todoDescription: '',
            todoDate: resolveQuickAddDate({ pickedDate: effDate, parsedTs: null, inTodoBox: this.inTodoBox, todayTs: dayjs().startOf('day').valueOf(), viewDayTs: this.viewDayTs }),
            // multi-line paste lines skip NL parsing (createLines contract) → no reminder handoff here
            todoReminderTime: 0,
            todoDifficultyLevel: 0
          }
          if (catId != null) payload.categoryId = catId
          const created = await this.$store.dispatch('todo/addTodo', payload)
          if (this.routeProjectV2Id && created && created.taskId) {
            try { await this.$store.dispatch('projectV2/assign', { taskId: created.taskId, projectId: this.routeProjectV2Id }) } catch { /* best-effort projectV2 bind */ }
          }
          done++
        }
        const n = lines.length
        // [P2 fix] the bulk toast omitted WHERE the lines landed — with a date chip active every
        // created task went to that day, and the toast said only "Added N tasks". Same date
        // suffix idiom as onEnter's single-line toast (reuses scheduledAt/today/movedToInbox).
        // Report the SAME pre-loop snapshot the lines were created with (the computed goes
        // stale once reset).
        let d = effDate
        this.text = ''
        this.pickedDate = null
        // Mirror onEnter's default-date semantics: other pages default to today, the todo box stays undated,
        // and a non-today selected day on the today page is the target ([J1]) — must match the
        // resolveQuickAddDate call above or the toast names the wrong day.
        if (d == null && !this.inTodoBox) d = this.viewDayTs || dayjs().startOf('day').valueOf()
        const when = d && d !== 0 ? this.$t('statsD.QuickAdd.scheduledAt') + (dayjs(d).isSame(dayjs(), 'day') ? this.$t('statsD.QuickAdd.today') : dayjs(d).format(FMT.cnDate)) : this.$t('statsD.QuickAdd.movedToInbox')
        const msg = this.$t('statsD.QuickAdd.created', { c: lines[0] }) + ' …'
        const bulkMsg = (this.$t('statsD.QuickAdd.createdBulk', { n }) || (msg + ` (${n})`)) + when
        if (!this.quiet) this.$message.success(bulkMsg)
        if (this.$announce) this.$announce(bulkMsg)
        this.$emit('created', { content: lines.join('\n'), date: d })
      } catch (err) {
        console.error('[quick-add] multi-line paste failed:', err)
        // [D22 P2] partial-failure retry contract: lines already created must NOT be re-created
        // on the user's retry (they duplicated). [d-wave 2026-10-14] the remainder now lives in
        // the _pendingLines queue with its per-line shape: the old `lines.slice(done).join('\n')`
        // landed in the single-line input where the next Enter folded the \n-joined text into
        // one space-concatenated junk task. The queue is drained by onEnter (bulk path); the
        // input shows the first pending line as the visible draft.
        const rest = lines.slice(done)
        if (rest.length) {
          // [w19 retry-order fix] FIFO append (the old prepend put a LATER failed batch
          // ahead of lines already queued); and never clobber a draft the user typed during the
          // await window — only seed the input when it is empty.
          this._pendingLines = (this._pendingLines || []).concat(rest)
          if (!this.text.trim()) this.text = rest[0] // w19: draft seed gated on an empty input
          // [W32] when the seed just fired, remember the visible text mirrors the queue head
          // (not a user draft) so the drain path never "restores" it after the mirrored line
          // is created
          if (this.text === rest[0]) this._pendingSeeded = rest[0]
        }
        if (this.quiet) this.markFailed()
        else this.$message.error(this.$t('statsD.QuickAdd.createFailed'))
      } finally { this._submitting = false }
    },
    clearDate () {
      this.pickedDate = 0 // explicitly "no date" (goes to the todo box); NL parsing no longer applies
    },
    // Right-edge calendar button: pops up the standard Element Plus calendar to pick a date; clearing = no date
    onCalPick (ts) {
      // Picker clear (null) must mean the same as the chip ✕: pickedDate = 0 = explicitly "no date".
      // Mapping it to null would drop the manual override and silently re-schedule via NL parsing/today.
      this.pickedDate = ts || 0
    },
    nlHasLabel () {
      if (this.pickedDate === 0) return true
      if (this.pickedDate) return true
      return !!this.parsed
    },
    nlLabel () {
      if (this.pickedDate === 0) return this.$t('statsD.QuickAdd.noDate')
      if (this.pickedDate) return dayjs(this.pickedDate).format(FMT.cnDate)
      if (this.parsed) return this.parsed.label
      return ''
    },
    async onEnter () {
      if (this._submitting) return // pressing Enter repeatedly within the await window would create duplicate tasks
      // [d-wave 2026-10-14] pending retry queue (partial multi-line failure / busy paste):
      // drain it through the bulk createLines path BEFORE touching the single-line draft —
      // submitting the folded draft instead would create one space-joined junk task.
      if (this._pendingLines && this._pendingLines.length) {
        const pending = this._pendingLines
        this._pendingLines = null
        // [W32 P2] snapshot the busy-window draft: createLines() clears text/pickedDate
        // unconditionally on success, which used to silently drop a draft the user typed
        // (and a chip they picked) while the queue was waiting for this Enter — that draft
        // was never created, so clearing it lost real input.
        const draft = this.text
        const draftPicked = this.pickedDate
        // a partial-failure catch seeds the input with rest[0] as a MIRROR of the queue head —
        // that is not a user draft and must be dropped once the line it mirrors is created
        const seededMirror = this._pendingSeeded
        this._pendingSeeded = null
        await this.createLines(pending)
        if (draft && draft.trim() && this.text === '' && draft !== seededMirror) {
          this.text = draft
          this.pickedDate = draftPicked
        }
        return
      }
      const raw = this.text.trim()
      if (!raw) return
      this._submitting = true
      // Input that parses to PURE date words ("明天", "10月1日"…) has an empty restText: the old
      // `restText || raw` fallback re-created the date string itself as a junk task titled "明天".
      // A date-only input schedules nothing to do — refuse creation and say so with a dedicated
      // message (F3 2026-10-18: was the generic "project name cannot be empty" key, misleading).
      if (this.parsed && this.parsed.restText === '') {
        this._submitting = false
        // [d-wave 2026-10-14] quiet mode used to return with ZERO feedback: no toast, no
        // qa-error — the standalone-window user thought the shortcut was broken. Quiet mode
        // surfaces failures inline (failed + qa-error), same as the dispatch-failure paths.
        if (this.quiet) this.markFailed()
        else this.$message.warning(this.$t('statsD.QuickAdd.dateOnlyRefused'))
        return
      }
      // [W88 F4] title handoff mirrors quickAddDate.submitRestText (the pure, unit-tested
      // contract): under the explicit "no date" chip (pickedDate === 0) a consumed NL time
      // ("明天3pm 买牛奶" → parser strips the phrase into the chip label) used to vanish —
      // the no-date chip suppresses the parsed date AND the reminder, so the title is the only
      // honest surface. Re-inject the consumed time as its HH:mm form ("买牛奶 15:00"); the
      // reminder stays 0 (a no-date task has no day to anchor it to). Every other pickedDate
      // state keeps the plain restText || raw contract. Inlined on purpose: the SFC test
      // harnesses strip imports, so a new bare identifier would break every injection bag.
      let content = raw
      if (this.parsed) {
        content = String(this.parsed.restText != null ? this.parsed.restText : '').trim()
        if (this.pickedDate === 0) {
          const timeTok = String(this.parsed.label || '').trim().match(/(\d{2}:\d{2})$/)
          if (timeTok) content = content ? content + ' ' + timeTok[1] : timeTok[1]
        }
        content = content || raw
      }
      // Tag page context: tags are embedded in the content (#tag); appending it is required to land under the current tag.
      // [maint-0925 A11] the includes() check is a substring match: '#java' suppressed '#java' AND
      // '#javascript'. Word-boundary regex so only the exact tag token counts as present.
      const tag = this.routeTag
      content = ensureTagSuffix(content, tag)
      try {
      const payload: any = {
        todoContent: content,
        todoDescription: '',
        // When no date is specified: the todo box page defaults to "no date" (into the todo box), other pages default to today (project baseline semantics);
        // a non-today selected day on the today page is the target ([J1 journey-audit])
        todoDate: resolveQuickAddDate({ pickedDate: this.effDate, parsedTs: null, inTodoBox: this.inTodoBox, todayTs: dayjs().startOf('day').valueOf(), viewDayTs: this.viewDayTs }),
        // [P2 config-surface 2026-10-22] the chip's time is a promise: a time-bearing NL parse wires
        // the reminder; date-only parses and manual-chip overrides stay 0 (quickAddDate.reminderTsFromParse)
        todoReminderTime: this.parsedReminderTs,
        todoDifficultyLevel: 0,
        }
      // Category/project page context: belong to the current list, not the global default category (otherwise the current page cannot see the created task)
      if (this.routeCategoryId != null) payload.categoryId = this.routeCategoryId
      // [W32 P3] snapshot the toast date BEFORE the dispatch (createLines' pre-loop parity):
      // effDate is a live computed — reading it after the await raced user edits / the clear
      // below and could toast a different day than the task actually went to.
      let d = this.effDate
      const created = await this.$store.dispatch('todo/addTodo', payload)
      if (this.routeProjectV2Id && created && created.taskId) {
        try { await this.$store.dispatch('projectV2/assign', { taskId: created.taskId, projectId: this.routeProjectV2Id }) } catch { /* best-effort projectV2 bind */ }
      }
      this.text = ''
      this.pickedDate = null
      // When created with a date, toast which day it landed on; when unspecified: the todo box page stays undated (toast says it went to the todo box), others default to today (consistent with addTodo semantics);
      // [J1] the default mirrors resolveQuickAddDate above — a selected non-today day on the today
      // page is the target, so the toast names the day the row actually went to
      if (d == null && !this.inTodoBox) d = this.viewDayTs || dayjs().startOf('day').valueOf()
      const when = d && d !== 0 ? this.$t('statsD.QuickAdd.scheduledAt') + (dayjs(d).isSame(dayjs(), 'day') ? this.$t('statsD.QuickAdd.today') : dayjs(d).format(FMT.cnDate)) : this.$t('statsD.QuickAdd.movedToInbox')
      const msg = this.$t('statsD.QuickAdd.created', { c: content }) + when
      // quiet mode (standalone quick-add window): skip the toast — the window hides 250ms later
      // and would destroy the toast mid-flight; the window hiding itself is the acknowledgement
      if (!this.quiet) this.$message.success(msg)
      if (this.$announce) this.$announce(msg)
      this.$emit('created', { content, date: d })
      } catch (err) {
        // Failure must be visible and retryable: toast + keep the input so the user can resubmit.
        // Quiet mode (standalone 480x64 window) mirrors the success path's quiet contract: the
        // toast is clipped by the tiny viewport (overflow:hidden), so surface the failure inline
        // on the card instead — the input is kept and the window stays open for the retry.
        console.error('[quick-add] addTodo failed:', err)
        if (this.quiet) this.markFailed()
        else this.$message.error(this.$t('statsD.QuickAdd.createFailed'))
      } finally { this._submitting = false }
    }
  },

}
</script>
<style>
.qa-inputwrap {
  position: relative; flex: 1; display: flex; align-items: center;
  background: var(--gray-bg); border: 1px solid var(--line); border-radius: var(--radius-sm);
  overflow: hidden;
  transition: border-color var(--dur-mid) cubic-bezier(.645,.045,.355,1);
}
.qa-inputwrap:focus-within { border-color: var(--brand); box-shadow: none; background: var(--panel, #fff); }
html[data-theme="dark"] .qa-inputwrap:focus-within { background: var(--active-bg); }

.qa-cal .todo-input-add__calender { position: static; width: 100%; height: 100%; }
/* ==================== 2. QuickAdd 日历按钮与日期 chip ==================== */
/* 输入框右侧常驻日历按钮：
   .todo-input-add__calender{
     position:absolute;top:0;right:0;bottom:0;display:flex;align-items:center;
     justify-content:center;padding:10px 12px;color:var(--brand-dark);...}
*/
.todo-input-add__calender {
  position: absolute; top: 0; right: 0; bottom: 0; z-index: 2;
  display: flex; align-items: center; justify-content: center;
  width: 40px; padding: 0; color: var(--brand-dark); font-weight: 500; font-size: var(--fs-sm);
  background: none; border: none; cursor: pointer;
  border-top-right-radius: 5px; border-bottom-right-radius: 5px;
}
/* 图标用本项目 assets 的 calendar_month_black_24dp，遮罩着色为 var(--brand-dark) */
.todo-input-add__calender::before {
  display: block; width: 16px; height: 16px; content: "";
  background-color: currentColor;
  -webkit-mask: url("app://app/assets/img/calendar_month_black_24dp.svg") no-repeat 50% / 16px 16px;
  mask: url("app://app/assets/img/calendar_month_black_24dp.svg") no-repeat 50% / 16px 16px;
}
.todo-input-add__calender:hover,
.todo-input-add__calender:active { background-color: var(--hover-bg); }
/* Keyboard focus ring for the calendar trigger (was outline: none, which made focus invisible) */
.todo-input-add__calender:focus-visible { outline: 2px solid var(--brand); outline-offset: -2px; }
.todo-input-add__calender img { width: 15px; height: 15px; }

/* 日期选择浮层覆盖在日历按钮上（透明触发层）——
   设计稿做法: .todo-options__item--datetime .mx-datepicker{
     position:absolute;top:0;right:0;bottom:0;left:0;width:100%;opacity:0} */
.qa-cal-picker {
  position: absolute !important; top: 0; right: 0; z-index: var(--z-row);
  width: 40px !important; max-width: 40px; height: 100%;
  opacity: 0; overflow: hidden;
}
/* ==================== 5. EditPanel 右侧编辑栏 ==================== */
/* 分类/日期 chip：设计稿 .todo-options__item[scoped]{padding:4px 12px;color:#595959;
   font-size: var(--fs-sm);line-height:17px;background:#f5f4f5;border-radius:12.5px}
   --active{color:#fff;background:var(--brand)}

/* 分组页头部「全部展开/折叠」文字按钮（最近待办等分组视图共用） */
.grp-toggle-btn {
  display: inline-flex; align-items: center; gap: var(--space-1);
  font-size: var(--fs-md); color: var(--text-3); cursor: pointer;
  transition: color var(--dur-fast);
}
/* ============ 侧边栏滚动条对齐设计稿 simplebar（6px 圆角细条） ============ */

/* ============ 快捷添加 todo-options 日期选项行（设计稿同类名） ============ */
.todo-options { display: flex; gap: var(--space-2); align-items: center; margin-top: 10px; flex-wrap: wrap; }
.qa-bar { position: relative; display: flex; align-items: flex-start; gap: 8px; }
/* 日历按钮壳：透明 el-date-picker 铺满按钮，点击即弹标准日历面板 */
.qa-cal { position: absolute; top: 0; right: 0; bottom: 0; width: 40px; z-index: 2; cursor: pointer; }
.qa-cal .qa-cal-picker.el-date-editor { position: absolute; top: 0; left: 0; width: 100%; height: 100%; opacity: 0; }
.qa-cal .qa-cal-picker .el-input__inner { width: 100%; height: 100%; cursor: pointer; }
.qa-input { flex: 1; height: 46px; border: 0; background: none; padding: 0 16px; font-size: var(--fs-md); color: var(--text-1); border-radius: var(--radius-lg); }
.qa-input::placeholder { color: var(--text-4); }
.qa-date-chip {
  display: inline-flex; align-items: center; gap: var(--space-1); margin-right: 12px;
  color: var(--brand); font-size: var(--fs-sm); cursor: pointer; white-space: nowrap;
}
.qa-date-chip img { width: 13px; height: 13px; }
/* 6. 快捷添加的日期 chip pop 出场（原为生硬 fade） */
.qa-date-chip { animation: qa-chip-pop .15s cubic-bezier(.2, .8, .2, 1); }
/* 「选择日期」按钮内嵌透明 el-date-picker（同 .qa-cal 手法），铺满按钮点击即弹 */
.todo-list .rc-pick{position:absolute;top:0;left:0;width:100%;height:100%;opacity:0;border:0;padding:0;background:none;cursor:pointer}
.qa-cal-picker .el-input__inner { height: 46px; line-height: 46px; cursor: default; }
/* chip 给右侧按钮留位；✕ 清除 */
.qa-date-chip { margin-right: 46px; }
.qa-input {
  height: auto; min-height: 37px;
  padding: 10px 17px;
  font-weight: 400; font-size: var(--fs-sm); line-height: 17px; color: var(--text-1);
  border-radius: var(--radius-sm);
}
.page__header{position:relative;z-index:2;display:flex;flex-direction:column;gap:18px;padding:18px;box-shadow:0 2px 4px hsla(0,0%,91.4%,.5)}
/* [W69-F1] dark theme: the raw near-white shadow glows on the dark surface — use a dark film instead */
html[data-theme="dark"] .page__header{box-shadow:0 2px 4px rgba(0,0,0,.4)}
.page__header--no-shadow{box-shadow:none}
.page__header--has-title-bar{padding-top:30px}
.page__main{flex:1;height:100%;overflow:auto}
.page__main--has-padding{padding:0 25px 25px}
.page__todo-list-multi-select{position:absolute;right:10px;bottom:10px;left:10px;z-index:1}
.page__todo-list-multi-select-placeholder{height:66px}
/* 视图根为 .page 时占满滚动区高度（避免 .main-scroll 无高度参照） */
.main-scroll>.page{min-height:100%}
/* ========================= 数据复盘（StatisticsView）========================= */
/* 结构（2026-08-29 对齐全应用）：.page__header(.title 页头) + .stat-subpage 阅读列。
   历史：本段原为构建产物逆向的 navbar/m-select 体系，页头统一重构时删除。 */
.stat-page .content{flex:1;overflow:auto;background:var(--bg)}
@keyframes qa-chip-pop { from { opacity: 0; transform: scale(.85); } }
/* —— Inline failure feedback (standalone quick-add window: in quiet mode the $message toast is clipped by the 64px viewport) —— */
.qa-inputwrap.qa-failed { border-color: var(--danger-strong, #d9534f); animation: qa-failed-shake .3s ease; }
.qa-error {
  position: absolute; left: 17px; right: 46px; bottom: 2px; z-index: 3;
  color: var(--danger-strong, #d9534f); font-size: var(--fs-2xs); line-height: 1.2;
  pointer-events: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
@keyframes qa-failed-shake { 25% { transform: translateX(-3px); } 75% { transform: translateX(3px); } }
</style>
