<template>

  <aside class="day-rail" :class="{ collapsed: railCollapsed, armed: dragOverHour >= 0, bare: railBare }" :style="{ width: railCollapsed ? '48px' : (railBare ? '124px' : '236px'), padding: railCollapsed ? '26px 4px 10px' : '14px 12px 16px' }" :aria-label="$t('statsG.DayRail.label')" :title="railCollapsed ? $t('statsG.DayRail.label') : ''"
         v-bind="railCollapsed ? { role: 'button', tabindex: 0, 'aria-label': $t('statsG.DayRail.foldAria') } : {}"
         @click="onRailClick" @keydown="onRailKey">
    <!-- Collapsed = whole rail is the expand button. Expanded = clicking blank areas (padding/slot gaps/hour labels) also collapses, so the gesture is symmetric; clicks on interactive content (fact segments, plan chips, entry card, the fact axis itself, controls) pass through untouched. While a pomodoro is running the rail never collapses on blank clicks (user-finalized 2026-09-06: the running block must stay visible). -->
    <!-- Collapse action = the whole header block is clickable + hover highlight (aligned with the sidebar brand-row approach, user-finalized); « is only a visual indicator -->
    <div class="dr-head" role="button" tabindex="0" :aria-expanded="!railCollapsed"
         :aria-label="$t('statsG.DayRail.foldAria')" @click.stop="toggleRail" @keydown.enter.prevent="toggleRail">
      <div class="dr-head__text">
        <b>{{ headLabel }}</b>
        <span>{{ dropPreview ? $t('statsG.DayRail.dropHint', { t: dropPreview.time }) : $t('statsG.DayRail.hint') }}</span>
        <!-- Schedule-load warning (v0.2): same task selection the capacity band documents (today's + overdue incomplete), so the warning and the band can never disagree. Threshold 0 = 'off' -> no warning UI. -->
        <span v-if="loadWarn.active" class="dr-load-warn" :title="loadWarn.tip" :aria-label="loadWarn.tip">{{ loadWarn.badge }}</span>
      </div>
      <i class="dr-fold-ico" aria-hidden="true"><app-icon name="chevron-left" :size="14"/></i>
    </div>
    <!-- Collapsed state = full-day miniature bar: same railSegs data, read-only display (click the whole bar to expand; pointer-events already disabled) -->
    <div v-if="railCollapsed" class="dr-mini" aria-hidden="true">
      <div class="dr-mini-rail">
        <i v-for="(s, si) in railSegs" :key="'m'+si" class="dr-seg" :style="s.style" :title="s.tip"></i>
      </div>
      <i v-for="t in miniTicks" :key="'t'+t.h" class="dr-mini-t" :style="{ top: t.top }">{{ t.h < 10 ? '0' + t.h : t.h }}</i>
      <i v-if="isViewingToday" class="dr-mini-now" :style="{ top: nowTopPct }"></i>
    </div>
    <div class="dr-track">
      <!-- Continuous fact axis: a single rail spans 0-24h, focus blocks are positioned by their real proportion of the day's minutes (user-finalized: replaces the per-slot broken bars) -->
      <div class="dr-rail" role="region" :aria-label="$t('statsG.DayRail.focus')" :title="$t('statsG.DayRail.createHint')"
           @click="openCreateAt($event)" @contextmenu.prevent="openCreateAt($event)">
        <i v-for="(s, si) in railSegs" :key="s.tomatoId || si" class="dr-seg" role="button" tabindex="0"
           :style="s.style" :title="s.tip" :aria-label="s.tip"
           @click.stop="openEntry(s)" @keydown.enter.prevent="openEntry(s)"
           @contextmenu.prevent.stop="openEntry(s)"
           @mouseenter="hoverTask(s.taskId)" @mouseleave="unhoverTask"
           @dragover.prevent.stop="onSegDragOver(s, $event)" @dragleave.stop="onSegDragLeave(s)"
           @drop.stop="onSegDrop(s, $event)" @dblclick.stop
           :class="{ 'pd-is-over': dragOverSeg === s.tomatoId, 'pd-is-dim': hoverTaskId && s.taskId !== hoverTaskId }"></i>
      </div>
      <!-- Entry card: unified correction panel for fact entries (start-end/duration/status/attachment/delete); Esc closes without saving (focus card on open so a single Esc works from anywhere in the panel) -->
      <div v-if="entryDraft" class="dr-card" :style="{ top: cardTop }" tabindex="-1" ref="drCard"
           @dblclick.stop @contextmenu.prevent.stop @keydown.esc.stop.prevent="entryDraft = null">
        <!-- [D19] the close X advertised itself as "Focus record" (the card title key); use a close label -->
        <button class="close-x close-x--sm dr-card-x" :aria-label="$t('statsG.DayRail.cardClose')" @click="entryDraft = null"></button>
        <b>{{ entryDraft.create ? $t('statsG.DayRail.cardCreate') : $t('statsG.DayRail.cardEdit') }}</b>
        <div class="dr-card-row"><span>{{ $t('statsG.DayRail.cardStart') }}</span>
          <el-time-picker size="small" format="HH:mm" :model-value="minToDate(entryDraft.startMin)"
                          :clearable="false" @update:model-value="v => { entryDraft.startMin = dateToMin(v) }"/></div>
        <div class="dr-card-row"><span>{{ $t('statsG.DayRail.cardFocusMin') }}</span>
          <el-input-number size="small" :model-value="entryDraft.dur" :min="1" :max="focusInputMax" :step="5" controls-position="right"
                           @update:model-value="v => { entryDraft.dur = v }"/></div>
        <div v-if="entryDraft.succeed" class="dr-card-row"><span>{{ $t('statsG.DayRail.cardRestMin') }}</span>
          <el-input-number size="small" :model-value="entryDraft.rest" :min="0" :max="120" :step="5" controls-position="right"
                           @update:model-value="v => { entryDraft.rest = v }"/></div>
        <div class="dr-card-row"><span>{{ $t('statsG.DayRail.cardStatus') }}</span>
          <el-switch size="small" :model-value="entryDraft.succeed" @change="v => { entryDraft.succeed = v }"/>
          <em>{{ entryDraft.succeed ? $t('statsG.DayRail.cardSucceed') : $t('statsG.DayRail.cardGiveUp') }}</em></div>
        <div class="dr-card-row"><span>{{ $t('statsG.DayRail.cardTask') }}</span>
          <el-select size="small" :model-value="entryDraft.taskId || ''" clearable :placeholder="$t('statsG.DayRail.freeFocus')" @change="v => { entryDraft.taskId = v || '' }">
            <el-option v-for="t in taskOptions" :key="t.taskId" :label="t.taskContent" :value="t.taskId"/>
          </el-select></div>
        <div v-if="entryDraft.create" class="dr-card-hint">{{ $t('statsG.DayRail.cardPurpose') }}</div>
        <div class="dr-card-btns">
          <button class="dr-card-save" @click="saveEntry">{{ $t('statsG.DayRail.cardSave') }}</button>
          <button v-if="!entryDraft.create" class="dr-card-del" @click="deleteEntry">{{ $t('statsG.DayRail.cardDelete') }}</button>
        </div>
      </div>
      <div v-for="h in hours" :key="h" class="dr-slot" :data-vrange="h * 60 + ':60'"
           :class="{now:isNow(h), over:dragOverHour===h, plan:planHours.has(h)}"
           @dragover.prevent="onDragOver(h,$event)" @dragleave="onDragLeave(h)" @drop="onDrop(h,$event)">
        <i class="dr-h" :class="{ 'dr-h--now': isNow(h) }">{{ hourLabel(h) }}</i>
        <div class="dr-cells">
          <span v-if="dragOverHour===h && dropPreview" class="dr-drop-ghost" aria-hidden="true">{{ dropPreview.name || $t('statsG.DayRail.dropHere') }}</span>
          <div v-for="p in (plansByHour[h]||[])" :key="'p-'+p.planId" class="dr-plan" draggable="true"
               :class="{'pd-is-active': isActivePlan(p), 'pd-is-dim': hoverTaskId && p.taskId !== hoverTaskId, 'pd-is-done': p.done }"
               :title="$t('statsG.DayRail.planTip')"
               @dragstart="onChipDragStart($event,p)" @dragend="onChipDragEnd" @dragover.prevent.stop="onDragOver(h,$event)"
               @drop.stop="onChipDrop(h,$event)"
               @contextmenu="taskContextMenu(p, $event)"
               @mouseenter="hoverTask(p.taskId)" @mouseleave="unhoverTask">
            <span class="dr-plan-chk" role="checkbox" :aria-checked="p.done ? 'true' : 'false'" :aria-label="$t('statsE.TodoItem.markComplete')"
                  tabindex="0" :class="{ done: p.done }" @click.stop="planDone(p)" @keydown.enter.prevent.stop="planDone(p)"></span>
            <!-- Exact minutes are already expressed by the hour slot's ticks; no repeated time inside the block (redundant info, user-finalized); with multiple instances per task the badge = the Nth estimated pomodoro -->
            <span class="dr-plan-name" role="button" tabindex="0"
                  :aria-label="$t('statsE.TodoItem.openEditor')" @click.stop="openTask(p)" @keydown.enter.prevent.stop="openTask(p)">{{ p.name }}<i v-if="p.count > 1" class="dr-plan-seq">{{ $t('statsG.DayRail.planSeq', { n: p.idx + 1 }) }}</i></span>
            <button class="dr-plan-tom" :class="{'pd-is-active': isActivePlan(p)}"
                    :title="$t('statsE.TodoItem.togglePomodoroFocus')" :aria-label="$t('statsE.TodoItem.togglePomodoroFocus')" @click.stop="planTomato(p)">
              <i class="ico" style="--ico:url('app://app/assets/img/icon-tomato-timer2.svg');width:12px;height:12px"></i>
            </button>
            <button class="dr-plan-x close-x close-x--sm" :aria-label="$t('statsG.DayRail.remove')" @click.stop="removePlan(p)"></button>
          </div>
        </div>
      </div>
      <!-- 24:00 closing tick: only display, to make the day visually complete; 24:00 already belongs to the next day, no drag/drop accepted -->
      <div class="dr-slot dr-slot--end" aria-hidden="true" data-vrange="1440:1">
        <i class="dr-h">24:00</i>
        <div class="dr-cells"></div>
      </div>
    </div>
  </aside>
</template>
<script lang="ts">
/** Today time rail (V2 timeline-style today page) -- left column vertical hour track:
 *  (1) Completed pomodoros/breaks land on the rail at their real times (data = tomato store records)
 *  (2) Pre-planning: dragging a todo onto the rail = "planned for around this time"; temporary, draggable to adjust, deletable. Plan data lives in SQLite plan_chips rows (2026-09-03 root fix), all writes via utils/dayPlans.js atomic ops; bucketed by date, pruned outside [-7d,+366d] */
import { FMT, dayjs } from '../utils/core.js'
import { FOCUS_INPUT_MAX_MINUTES } from '../../../shared/limits.mjs'
import { localDayKey } from '../../../shared/date-key.mjs'
import { toggleCompleteWithUndo } from '../utils/completeAction.js'
import { removeWithUndo, confirmDangerous } from '../utils/confirm.js'
import { taskContextMenu, overlapsTaskDayRecord } from '../utils/taskMenu.js'
import { dayStart } from '../utils/todayBounds.js'
import * as dayPlans from '../utils/dayPlans.js'
import { dayPlannedLoad, loadLevel } from '../utils/loadWarn.js'
import { getEstimate } from '../utils/tomatoEstimate.js'
import { mmToHHmm } from '../utils/tomatoShared.js'
import { today0, dayShift } from '../utils/todayBounds.js'
import { crossDayMovePatch } from '../utils/crossDayMove.js'
import { roleButtonActivate } from '../utils/roleButtonKey.js' // [D18-DOM3] Space+Enter button activation
import { getDraggingTask } from '../utils/dragTask.js'
import { broadcastHoverTask } from '../utils/hoverLink.js' // [W62 F1] drive TodoItem row highlights as local state (no store-wide re-render)
import { migratePlansShape, collectUsedPlanIds, bucketPlansByHour, applyDropToPlans, collectPruneKeepKeys, prunePlansInPlace } from './day-rail/plans.js' // structure-size ratchet: pure chip helpers
import { V1_CSS } from './day-rail/v1Css.js' // structure-size ratchet: injected V1 styles
import { minToDate, dateToMin, hhmmToMin, railMinuteFromRect, entryCardTimestamps, buildEditDraft, buildCreateDraft, buildCreatedRecord, entryCandidates } from './day-rail/entryCard.js' // structure-size ratchet: pure entry-card time math
import { buildRailSegs } from './day-rail/segs.js' // structure-size ratchet: pure fact-lane geometry
import { watchRailWidth } from './day-rail/railFold.js' // structure-size ratchet: progressive fold
const DAY_START_H = 0
const DAY_END_H = 23
function injectV1Style () {
  if (document.getElementById('today-v1-style')) return
  const el = document.createElement('style')
  el.id = 'today-v1-style'
  el.textContent = V1_CSS
  document.head.appendChild(el)
}

export default {
  name: 'DayRail',
  // [F4] LS read is try-wrapped (repo convention: stub hosts / blocked storage fall back to the default false instead of throwing inside data())
  data () {
    let rc = false; try { rc = localStorage.getItem('dayRailCollapsed') === '1' } catch (e) { /* storage-disabled host: default false, no data() throw */ }
    return { plans: {}, dragOverHour: -1, dragTaskId: '', dragOverSeg: null, axisPx: null, entryDraft: null, activePlanId: null, nowH: new Date().getHours(), nowTs: Date.now(), railCollapsed: rc, focusInputMax: FOCUS_INPUT_MAX_MINUTES }
  },
  async mounted () {
    injectV1Style()
    // Storage-layer root fix (2026-09-03): chips = SQLite plan_chips rows, reads = planAll atomic read, writes = atomic ops (see dayPlans.js). Mounted load with backoff retry (the bridge/library may not be ready at startup); the LS snapshot is a one-time fallback import only and never participates afterward.
    for (let i = 0; i < 6; i++) {
      if (this.$.isUnmounted) return // 卸载守卫:Vue3 普通卸载不清空 $el,$el===null 恒不触发;$.isUnmounted 在 unmount 时同步置真(复核 P1)
      try {
        await dayPlans.importLegacyOnce()
        this.plans = migratePlansShape(await dayPlans.allPlans())
        break
      } catch (e) {
        await new Promise(r => setTimeout(r, 400 * (i + 1)))
      }
    }
    // Crossing midnight: the tick refreshes both the hour highlight and the "today" key -- today is a plain non-reactive function, without going through the tick the whole rail would freeze on the previous day's bucket after midnight
    this._tick = setInterval(() => {
      this.nowH = new Date().getHours()
      this.nowTs = Date.now()
    }, 60000)
    // Measure the rail height: CSS constants (100vh-N) cannot cover the real height taken by the app shell + page header, any hardcoded constant overflows on one side; use the scroll container's clientHeight; sticky top stays 0 so the pinned position equals the flow position (a nonzero threshold made the rail jump on view switches)
    this.fitRail()
    // round3-ux-perf-4: coalesce resize work to one animation frame — uncoalesced, each resize event read offsetTop/offsetHeight right after fitRail's style.height write (layout thrash during window drag). Final layout is identical: fitRail/measureAxis re-read the live DOM at execution time.
    window.addEventListener('resize', this._onResize = () => {
      if (this._resizeRaf) return
      this._resizeRaf = requestAnimationFrame(() => { this._resizeRaf = 0; this.fitRail(); this.measureAxis() })
    })
    this.$nextTick(() => this.measureAxis())
    // Cross-component linkage: store (schedule/calendar/edit panel) reschedules/removes/deletes a task → dayPlans.js broadcast → timeline reloads in real time
    window.addEventListener('day-plans-changed', this._onPlansChanged = async () => {
      try { this.plans = migratePlansShape(await dayPlans.allPlans()) } catch { /* Keep current state */ }
    })
    // Cross-window: chips written by other windows/CLI come via the main process todos-changed broadcast
    if (window.todoAPI.onTodosChanged) {
      this._offTodosChanged = window.todoAPI.onTodosChanged(() => { try { this._onPlansChanged() } catch {} })
    }
    // Expired day-bucket cleanup (db atomic op, idempotent): [-7d,+366d] window; planning the future is a finalized feature, so only expired buckets are pruned, never future ones (future bound covers the reachable planning horizon — see prune)
    // [d21-A15] handle stored so beforeUnmount can clear it (an unmount <5s after mount used to fire prune into a dead component)
    this._pruneTimer = setTimeout(() => { try { this.prune() } catch {} }, 5000)
    // 渐进折叠(2026-09-03 用户定稿): window <1140 auto-collapses the drawer, widening restores
    // the pre-fold preference (manual collapse never auto-reopens) — day-rail/railFold.js
    this._disposeRailFold = watchRailWidth(this, v => this.setRailCollapsed(v))
    // [F3-UX] Esc during a drag cancels the drop: the drop-target highlight (dragOverHour) used to survive until another dragover because only the success path (onDrop) cleared it
    window.addEventListener('keydown', this._onDragEsc = e => {
      if (e.key === 'Escape') { this.dragOverHour = -1; this._dragPlan = null; this.dragTaskId = '' }
    })
  },
  beforeUnmount () {
    clearInterval(this._tick)
    if (this._pruneTimer) { clearTimeout(this._pruneTimer); this._pruneTimer = null } // [d21-A15]
    window.removeEventListener('resize', this._onResize)
    // round3-ux-perf-4: drop a pending coalesced resize frame
    if (this._resizeRaf) cancelAnimationFrame(this._resizeRaf)
    window.removeEventListener('day-plans-changed', this._onPlansChanged)
    window.removeEventListener('keydown', this._onDragEsc) // [F3-UX]
    if (this._offTodosChanged) this._offTodosChanged()
    if (this._disposeRailFold) this._disposeRailFold()
    // On unmount the pointer will never produce another mouseleave:hover highlight write to the global store; without clearing it would pollute unrelated task rows in the next view
    // [W62 F1] same clear, routed through unhoverTask so the row-side local flags flip too
    this.unhoverTask()
  },
  computed: {
    /* Type-level bridge for the dr-rail :style binding; wraps the same value the template previously passed */
    hours () {
      const list = []
      for (let h = DAY_START_H; h <= DAY_END_H; h++) list.push(h)
      return list
    },
    /* Follow the right column's date strip (user-finalized): the time rail shows the selected day, not just today — can review history / plan the future */
    selTs () { void this.nowTs; return this.$store.state.ui.daySelectedTs || today0() }, // [w17] nowTs dependency: with daySelectedTs === 0 (main path) the fallback today0() froze at yesterday across midnight
    isViewingToday () { return this.selTs === today0() },
    headLabel () {
      if (this.isViewingToday) return this.$t('statsA.core.today')
      const d = dayjs(this.selTs)
      if (this.selTs === +dayjs().subtract(1, 'day').startOf('day')) return this.$t('statsA.core.yesterday')
      if (this.selTs === +dayjs().add(1, 'day').startOf('day')) return this.$t('statsA.core.tomorrow')
      return this.$t('statsA.core.calMd', { m: d.month() + 1, d: d.date(), w: this.$t('statsA.core.weekOf', { w: this.$t('statsA.core.wd' + d.day()) }) })
    },
    today () { void this.nowTs; void this.selTs; return dayjs(this.selTs).format(FMT.date) },
    /* Selected day as a day-start ts — the project-wide bucketing caliber (dayStart/todoTime are day-anchored ms timestamps); the `today` string computed stays for the date-keyed plans map */
    selDayStart () { void this.nowTs; return +dayjs(this.selTs).startOf('day') },
    hoverTaskId () { return this.$store.state.ui.hoverTaskId },
    /* Drop preview (owner report 2026-12-05: the old feedback was a 1.5px dashed outline on a 20px
       hour row). While a task is dragged over an hour, that row shows the task name in a ghost
       chip and the rail header says what a release will do. */
    dropPreview () {
      if (this.dragOverHour < 0) return null
      const t = this.taskById.get(this.dragTaskId)
      const name = t && (t.taskContent || '').trim()
      return { time: this.hourLabel(this.dragOverHour), name: name || '' }
    },
    /* Entry card's owning-task candidates: today's (including due-today) incomplete first */
    cardTop () {
      if (!this.entryDraft) return '0%'
      return (Math.max(2, Math.min(68, this.entryDraft.startMin / 1440 * 100))) + '%'
    },
    /* Entry-card candidates (entryCard.entryCandidates, structure-size ratchet): ms-caliber day match, incomplete first */
    taskOptions () { return entryCandidates(this.$store.state.todo.todoList, this.selDayStart) },
    /* Fact layer (energy bar): today's focus records -> sliced by hour, positioned precisely to the minute with percentages within a segment.
       Separated from the plan layer on the right: records are read-only (hover for details / click to jump to the task), plans are draggable and deletable */
    /* Fact layer (energy bar): today's focus records -> sliced by hour, positioned precisely to
       the minute with percentages within a segment. Records are read-only (hover for details /
       click to jump to the task), plans are draggable and deletable. Geometry loop:
       day-rail/segs.js (structure-size ratchet); colors/tips stay here ($t / store lookups). */
    railSegs () {
      return buildRailSegs({
        records: this.$store.state.tomato.tomatoRecordList,
        base: this.selTs,
        axisPx: this.axisPx,
        railCollapsed: this.railCollapsed,
        segY: m => this.segY(m),
        // Semantic colors: give-up = danger color; category color takes priority, brand teal when uncategorized (sense of harvest); gray is reserved for free focus unlinked from tasks
        colorOf: (r, abandoned) => {
          const task = r.focusTaskId && this.taskById.get(r.focusTaskId)
          return abandoned
            ? 'var(--danger-strong, #d9534f)'
            : (task ? ((task.categoryId && this.catColorById.get(task.categoryId)) || 'var(--brand, #0f9d8f)') : 'var(--text-4, #c0c4cc)')
        },
        // Unattached focuses are also facts and must go on the rail (user feedback: chain visibility); tips show the free-focus placeholder
        tipOf: (r, startTs, blockEndTs, abandoned) => {
          const task = r.focusTaskId && this.taskById.get(r.focusTaskId)
          return this.$t('statsG.DayRail.focus') + ' ' + dayjs(startTs).format('HH:mm') + ' – ' + dayjs(blockEndTs).format('HH:mm') + (task ? ' · ' + task.taskContent : ' · ' + this.$t('statsG.DayRail.freeFocus')) + (abandoned ? ' · ' + this.$t('statsG.DayRail.giveUpTag') : '') + (r.manual ? ' · ' + this.$t('statsG.DayRail.manualTag') : '')
        }
      })
    },
    /* Today's plans -> bucketed by hour [{taskId, mm, planId, idx, count, name, done}]; multiple instances per task = multiple estimated pomodoros */
    /* Today's plans -> bucketed by hour (day-rail/plans.js bucketPlansByHour, structure-size ratchet); multiple instances per task = multiple estimated pomodoros */
    plansByHour () { return bucketPlansByHour(this.plans[this.today], this.$store.state.todo.todoList, k => this.$t(k)) },
    planHours () {
      const set = new Set()
      for (const h of Object.keys(this.plansByHour)) set.add(Number(h))
      return set
    },
    /* Bare (owner report 2026-12-06, "很多白边"): the column is 236px wide for the plan chips,
       so on a day without a single chip it was a blank white stripe between the sidebar and the
       task list. With nothing to show it shrinks to the hour ticks; it widens again the moment a
       chip exists, a task is dragged over it, or the entry card is open. */
    railBare () { return !this.railCollapsed && this.planHours.size === 0 && this.dragOverHour < 0 && !this.entryDraft },
    /* Category color quick lookup: used to color record segments by their task's category */
    catColorById () {
      const cats = this.$store.state.category.list || []
      return new Map(cats.map(c => [c.categoryId, c.categoryColor]))
    },
    /* Reference ticks (00/06/12/18/24) of the collapsed mini rail + current-time position percentage */
    miniTicks () { return [0, 6, 12, 18, 24].map(h => ({ h, top: h / 24 * 100 + '%' })) },
    nowTopPct () { void this.nowTs; return this.nowMinutes() / 1440 * 100 + '%' },
    taskById () {
      const m = new Map()
      for (const t of this.$store.state.todo.todoList) m.set(t.taskId, t)
      return m
    },
    /* Schedule-load warning (v0.2 loadWarn util): planned = estimated tomatoes of TODAY's scheduled tasks only (views.todayTodoList). 2026-10-26 root fix (user-reported): the old input also concat'd views.recent.expiredUncompleted, so up-to-30d of overdue backlog made the badge scream 过载 132/10 forever even on a lightly-planned day — alert fatigue, and it disagreed with ProjectOverviewView's load badge which already counts today-only (t.dayStart === today0). Overdue backlog stays visible as the Today page's expired groups; it just no longer counts as today's plan. Level 'warn' only when planned is strictly above the threshold; threshold 0 ('off') or browsing another day renders no warning UI at all. */
    loadWarn () {
      if (!this.isViewingToday) return { active: false, badge: '', tip: '' }
      const v = this.$store.getters['todo/views'] || {}
      const planned = dayPlannedLoad(v.todayTodoList || [], t => getEstimate(t.taskId))
      const th = Math.round(Number(this.$store.state.settings.dailyLoadWarnThreshold) || 0)
      if (loadLevel(planned, th) !== 'warn') return { active: false, badge: '', tip: '' }
      return {
        active: true,
        badge: this.$t('loadR.warnBadge', { x: planned, y: th }),
        tip: this.$t('loadR.warnTooltip', { x: planned, y: th })
      }
    }
  },
  watch: {
    /* Row height changes as plans are added/removed: re-measure once the DOM settles */
    plansByHour: { handler () { this.$nextTick(() => this.measureAxis()) }, deep: true }
  },
  methods: {
    taskContextMenu (t, e) { taskContextMenu(this, t, e, { move: false, tomato: false }) },
    /* Cross-highlight: hovering a fact block or a plan chip highlights everything of that task.
       [W62 F1] ui.setHoverTask stays for THIS component's dim classes; the TodoItem rows no
       longer read the shared store field (every mounted row re-rendered per hover step) — they
       get a targeted local-state flip via broadcastHoverTask instead. Same visible behavior. */
    hoverTask (id) { this.$store.commit('ui/setHoverTask', id); broadcastHoverTask(id) },
    unhoverTask () { this.$store.commit('ui/setHoverTask', ''); broadcastHoverTask('') },
    /* Measured axis: row heights are uneven due to plan content/min-height; segment pixels interpolate from the actually rendered rows (data-vrange = the row's virtual minute range); resize listener + plansByHour watcher keep it fresh */
    measureAxis () {
      if (!this.$el) return
      // Collapsed state: don't measure and clear stale values: the mini rail (dr-mini) is a whole-day proportional container; reusing expanded-state pixel positioning would misalign and never self-correct while collapsed
      if (this.railCollapsed) { this.axisPx = null; return }
      const map = []
      this.$el.querySelectorAll('[data-vrange]').forEach(el => {
        const parts = el.dataset.vrange.split(':')
        const v0 = Number(parts[0]); const vLen = Number(parts[1])
        map.push({ v0, v1: v0 + vLen, y0: el.offsetTop, y1: el.offsetTop + el.offsetHeight })
      })
      if (map.length) this.axisPx = map
    },
    segY (min) {
      const v = Math.max(0, Math.min(1440, min))
      for (const m of (this.axisPx || [])) {
        if (v >= m.v0 && v <= m.v1) return m.y0 + (m.v1 > m.v0 ? (v - m.v0) / (m.v1 - m.v0) : 0) * (m.y1 - m.y0)
      }
      return 0
    },
    hourLabel (h) { return String(h).padStart(2, '0') + ':00' },
    /* [D18-DOM3] collapsed rail = whole-bar expand button: Space joins Enter (only when collapsed, matching the old guard) */
    onRailKey (e) {
      if (!this.railCollapsed) return
      roleButtonActivate(function () { this.toggleRail() }).call(this, e)
    },
    toggleRail () {
      this.setRailCollapsed(!this.railCollapsed)
    },
    /** 展开态点空白处收起:命中任何交互内容(事实段/计划芯片/编辑卡/事实轴/控件/头部)都不算空白 */
    onRailClick (e) {
      if (this.railCollapsed) { this.toggleRail(); return }
      if (e.target.closest('.dr-seg, .dr-card, .dr-plan, .dr-plan-chk, .dr-plan-name, .dr-plan-tom, .dr-rail, .dr-head, button, input, select, textarea, a, [role="button"]')) return
      if (this.$store.state.tomato.status === 'startTomatoTime') return // 番茄运行中不收起(保持当前专注块可见)
      this.setRailCollapsed(true)
    },
    setRailCollapsed (v) {
      this.railCollapsed = v
      try { localStorage.setItem('dayRailCollapsed', v ? '1' : '0') } catch (e) { /* ignore on quota exceeded */ }
      // The inline height takes precedence over the CSS collapsed height:auto, so it must be re-measured on toggle (both directions)
      // measureAxis runs in the same pass: at the instant of expanding, axisPx still holds the pre-collapse old value (or null); without re-measuring, fact segments misalign / flash empty for up to 2 seconds
      this.$nextTick(() => { this.fitRail(); this.measureAxis() })
    },
    /* Measure the rail height: CSS constants (100vh-N) cannot cover the real height taken by the app shell + page header; use the scroll container's actual height (collapsed state included: the mini rail stretches with flex) */
    fitRail () {
      const rail = this.$el
      if (!rail) return
      const sc = rail.closest('.main-scroll') || rail.parentElement
      const h = sc.clientHeight - 8
      if (h > 200) rail.style.height = h + 'px'
    },
    isNow (h) { return this.isViewingToday && h === this.nowH },
    onDragOver (h, e) {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      this.dragOverHour = h
      // list row dragged in: the id is published by TodoItem on dragstart (unreadable from dataTransfer here)
      const id = getDraggingTask()
      if (id) this.dragTaskId = id
    },
    onDragLeave (h) { if (this.dragOverHour === h) this.dragOverHour = -1 },
    /* List row dragged in -> lands on the hour of the drop point; dragging the same task in again = append one more estimated pomodoro instance (one task can have multiple chips) */
    onDrop (h, e) {
      e.preventDefault()
      this.dragOverHour = -1
      this.dragTaskId = ''
      const taskId = e.dataTransfer.getData('text/plain')
      if (!taskId) return
      const t = this.taskById.get(taskId)
      if (!t) return
      // [W73 F1] "completed tasks are immovable" (W54 F1 / W53 F1 contract, same guard shape as
      // DayDeck.onDrop): a done row must not be accepted into the plan rail — the row can flip
      // complete mid-drag, and a completed plan chip is a receipt, not a schedulable target.
      if (t.complete) return
      const mm = this.hourLabel(h).slice(0, 2) + ':00'
      const move = this._dragPlan
      this._dragPlan = null
      // On write failure (lock screen/library busy), read back with the library as source of truth, eliminating drift between optimistic UI and the library (async errors can't be caught by sync try/catch)
      const resync = () => { this.reportPlanFail(); this._onPlansChanged() }
      // [F7 P3] a fresh chip must not reuse a loaded chip id (the upsert would rewrite it);
      // [W54 F1] in-rail drag resolves the slot by planId — mutation core in day-rail/plans.js
      const ops = applyDropToPlans(this.plans, this.today, taskId, mm, move, collectUsedPlanIds(this.plans))
      for (const o of ops) {
        if (o.op === 'updateChip') dayPlans.updateChip(o.planId, o.day, o.mm).catch(resync)
        else dayPlans.addChips(o.chips).catch(resync)
      }
      // Keep Calendar Timeblock grid in sync with Today 24h rail drops
      const parts = String(this.today || '').split('-').map(Number)
      if (parts.length === 3 && parts.every(Number.isFinite)) {
        const dayTs = new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0).getTime()
        const slotTs = new Date(parts[0], parts[1] - 1, parts[2], h, 0, 0, 0).getTime()
        if (t.todoTime !== slotTs || t.dayStart !== dayTs) {
          const patch = crossDayMovePatch(t, dayTs, dayStart)
          patch.todoTime = slotTs
          patch.status = 'update'
          this.$store.dispatch('todo/updateTodoFields', {
            taskId,
            patch
          }).catch(() => { /* best-effort calendar timeblock sync */ })
        }
      }
    },
    /* Drag within the rail to reschedule (instance-level: carries idx so drop moves instead of appending) */
    onChipDragStart (e, p) {
      this._dragPlan = p
      this.dragTaskId = p.taskId
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', p.taskId)
    },
    onChipDrop (h, e) {
      e.stopPropagation()
      /* The dragged item's identity is whatever _dragPlan recorded at drag start (chips record it; list rows dragged in are null = create new);
         dropping onto an existing chip only determines the time — never mistake the dropped-on chip for the dragged item (otherwise same-task in-place replacement = looks like nothing was added) */
      this.onDrop(h, e)
    },
    // [F3-UX] dragend fires on cancel/drop-outside too: clear the highlight there, not just the plan
    onChipDragEnd () { this._dragPlan = null; this.dragOverHour = -1; this.dragTaskId = '' },
    removePlan (p) {
      // [W51-F1] Capture the day ONCE at entry: `this.today` is a computed over ui.daySelectedTs, and
      // the undo closures below fire up to 5s later — a day switch inside the undo window used to make
      // both closures re-read the NEW day, writing the chip (local + SQLite) into the wrong date while
      // the original day's chip was lost forever. Both closures use the captured dayKey.
      const dayKey = this.today
      const day = this.plans[dayKey]
      if (!day || !Array.isArray(day[p.taskId])) return
      const i = day[p.taskId].findIndex(e => e.id === p.planId) // Delete by planId (idx may have drifted due to async reloads)
      if (i < 0) return
      const entry = day[p.taskId][i]
      // Global contract "delete = 5s undo toast" (same as utils/confirm.js): the chip removal gets an undo window
      removeWithUndo(this,
        () => {
          const d = this.plans[dayKey]
          if (!d || !Array.isArray(d[p.taskId])) return
          const j = d[p.taskId].findIndex(e => e.id === p.planId)
          if (j >= 0) d[p.taskId].splice(j, 1)
          if (!d[p.taskId].length) delete d[p.taskId]
          dayPlans.removeChips([p.planId]).catch(e => { this.reportPlanFail(e); this._onPlansChanged() })
        },
        () => {
          const d = this.plans[dayKey] || (this.plans[dayKey] = {})
          if (!Array.isArray(d[p.taskId])) d[p.taskId] = []
          d[p.taskId].push(entry)
          dayPlans.addChips([{ taskId: p.taskId, day: dayKey, mm: entry.mm, id: entry.id }]).catch(e => { this.reportPlanFail(e); this._onPlansChanged() })
        })
    },
    /* Consistent plan-chip interactions: check to complete (reusing the undo chain) / select to start (tomato attach) / click the name to open the edit panel */
    planDone (p) {
      const t = this.taskById.get(p.taskId)
      if (!t) { this.removePlan(p); return }
      // After completion the plan stays on the rail (completed style, still draggable) — it's the receipt that "a user-planned task was completed"; it shouldn't vanish (user-finalized)
      toggleCompleteWithUndo({ store: this.$store, message: this.$message, todo: t, announce: this.$announce })
    },
    /* [maint/d26] Plan-chip write failures must be visible (D22/D23 "failure must be visible"
       contract, same shape as TomatoBar.reportDispatchFail): every .catch rolls the optimistic
       state back via _onPlansChanged, but silent rollback read as "the chip never existed" */
    reportPlanFail (e) {
      // [UX-E 2026-12-04] raw exception text no longer reaches the toast; original error stays here
      console.error('[dayrail] plan chip write failed:', e)
      if (this.$message) this.$message.error(this.$t('statsH.main.actionFailedMsg'))
    },
    /* Selection anchored to a specific instance: focus started from this chip lights up this one; when attach came from elsewhere (e.g. a list row), fall back to lighting the first one */
    isActivePlan (p) {
      const at = this.$store.state.tomato.attachTodo
      if (!at || at.taskId !== p.taskId) return false
      const ids = (this.plans[this.today][p.taskId] || []).map(x => x.id)
      if (this.activePlanId && ids.includes(this.activePlanId)) return p.planId === this.activePlanId
      return p.idx === 0
    },
    planTomato (p) {
      const st = this.$store.state.tomato
      const detaching = st.attachTodo && st.attachTodo.taskId === p.taskId && this.isActivePlan(p)
      this.activePlanId = detaching ? null : p.planId
      this.$store.dispatch('tomato/attach', detaching ? null : p.taskId)
    },
    openTask (p) {
      const t = this.taskById.get(p.taskId)
      if (t) this.$store.commit('ui/openEdit', t)
    },
    /* Record segment click/right-click = openEntry (unified correction panel); the old changeLinkedTask
       right-click menu was removed (zero callers repo-wide after the seg-drop linkage fix) */
    /* Entry card unified entry: single-click block = edit; double-click/right-click empty rail = backfill at this moment; start/end precise to the minute, no more snapping to whole hours */
    // thin delegate — single source in utils/tomatoShared.js (clamping semantics preserved there)
    minToHHmm (m) { return mmToHHmm(m) },
    minToDate,
    dateToMin,
    hhmmToMin,
    railMinuteFromEvent (e) {
      const rail = this.$el.querySelector('.dr-rail')
      return railMinuteFromRect(e.clientY, rail.getBoundingClientRect())
    },
    openEntry (s) {
      const rec = (this.$store.state.tomato.tomatoRecordList || []).find(r => r && r.tomatoId === s.tomatoId)
      if (!rec) return
      // [W76 F1] cross-midnight records keep the TRUE anchor ts (draft builder in
      // day-rail/entryCard.js) — the clamped startMin is display-only
      this.entryDraft = buildEditDraft(rec, this.selTs)
      this.focusCard()
    },
    openCreateAt (e) {
      if (e && e.stopPropagation) e.stopPropagation()
      // [W76 F7] future days: saveEntry forbids ANY endTime in the future, so a create card opened
      // on a future day (picked from the date strip / deep link) always failed at save — after
      // silently relocating the clicked minute to nowMinutes()-30. Refuse the gesture up front
      // with a message; no card. Today (and past days) keep the clamp: a click beyond the current
      // wall-clock minute is pulled back to (now - 30min) so the backfill books into the past.
      if (this.selTs > today0()) return this.$message.warning(this.$t('statsD.TomatoFocusRecord.invalidStartTime'))
      // Start = click position (minute-level); [W58 F1] the "can't backfill into the future" clamp
      // applies only on TODAY: a past day's 22:00 is already history (its clock ran out long ago),
      // so clamping it against the CURRENT wall clock relocated the clicked minute to ~now-30min —
      // [W87 F1] gate the clamp on isViewingToday (future days were already refused above)
      let startMin = this.railMinuteFromEvent(e)
      if (this.isViewingToday && startMin > this.nowMinutes() - 1) startMin = Math.max(0, this.nowMinutes() - 30)
      this.entryDraft = buildCreateDraft(this.selTs, startMin)
      this.focusCard()
    },
    /** 补录卡打开即聚焦自身(不抢内部控件焦点,tabindex=-1),让 Esc 关闭无需先点一下卡片 */
    focusCard () { this.$nextTick(() => { const el = this.$refs.drCard; if (el && el.focus) el.focus({ preventScroll: true }) }) },
    nowMinutes () { const n = new Date(); return n.getHours() * 60 + n.getMinutes() },
    saveEntry () {
      const d = this.entryDraft
      if (!d) return
      // [W54 F1] the card is anchored to the day it was opened on (dayTs): switching the rail's
      // selected day while the card is open used to write the record into the NEW day (W51-F1
      // removePlan family fix, applied to the create/edit save path here too)
      const base = d.dayTs || this.selTs
      // [W76 F1] edit path: apply the user's start delta to the TRUE anchor ts captured at
      // openEntry — timestamp math extracted to day-rail/entryCard.js (structure-size ratchet)
      const { startTs, endTs } = entryCardTimestamps(d, base)
      // [w31 P2][W58 F1] 任何一天都不得记入未来(原 isViewingToday 前提使未来日/深链入口漏网:
      // 未来 endTime 专注记录直接落账虚增统计,即 W56 TomatoFocusRecordModal 无条件守卫的兄弟入口);
      // 时间选择器可把 startMin 拨到 23:59/加大时长,endTs 落未来=记下未发生的专注;置于分支前故编辑路径同样覆盖
      if (endTs > Date.now()) return this.$message.error(this.$t('statsD.TomatoFocusRecord.invalidStartTime'))
      // [W58 F1] 同任务同日重叠守卫(w36 F1 的第四入口补漏:create/edit 两分支原先都不查,
      // 其余三入口已由 w36 F1 覆盖);编辑路径经 selfId 排除自身记录
      const dayKey = dayjs(endTs).format(FMT.date)
      if (overlapsTaskDayRecord(this.$store.state.tomato.tomatoRecordList, {
        dayKey, taskId: d.taskId || null, startTs, endTs, selfId: d.create ? null : d.tomatoId
      })) return this.$message.error(this.$t('statsE.w7.accountTimeOverlap'))
      if (d.create) {
        this.$store.commit('tomato/addRecord', buildCreatedRecord(d, startTs, endTs, dayKey))
        this.$message.success(this.$t('statsG.DayRail.cardCreated'))
      } else {
        this.$store.commit('tomato/updateRecord', { tomatoId: d.tomatoId, patch: { endTime: endTs, focusDuration: d.dur, restDuration: d.succeed ? d.rest : 0, succeed: d.succeed } })
        this.$store.commit('tomato/updateRecordTask', { tomatoId: d.tomatoId, focusTaskId: d.taskId || null })
        this.$message.success(this.$t('statsG.DayRail.cardSaved'))
      }
      this.entryDraft = null
    },
    deleteEntry () {
      const d = this.entryDraft
      if (!d || d.create) return
      // [UX-B 2026-12-04] irreversible record delete: cancel-focused dialog (Enter can never
      // confirm it), title/button name the outcome (删除记录). Message unified with the other
      // record-delete dialogs through the shared key statsJ.Confirm.focusRecordDeleteConfirm
      // (the old wording "此操作不可恢复" disagreed with the ledger's "实际收成会随之减少").
      confirmDangerous(this, this.$t('statsJ.Confirm.focusRecordDeleteConfirm'), this.$t('statsG.DayRail.cardDelete'), { confirmButtonText: this.$t('statsG.DayRail.cardDelete') })
        .then(() => {
          if (this.$.isUnmounted) return // View switched and unmounted while the dialog was pending: after confirm, no longer delete the record in a context we've left
          this.$store.commit('tomato/removeRecord', d.tomatoId)
          this.$message.success(this.$t('statsG.DayRail.cardDeleted'))
          this.entryDraft = null
        }).catch(() => {})
    },
    /* Dropping a task onto a record segment = correct that focus record's linked task (time/duration untouched) */
    onSegDragOver (s, e) {
      e.dataTransfer.dropEffect = 'move'
      this.dragOverSeg = s.tomatoId
    },
    onSegDragLeave (s) { if (this.dragOverSeg === s.tomatoId) this.dragOverSeg = null },
    onSegDrop (s, e) {
      this.dragOverSeg = null
      const taskId = e.dataTransfer.getData('text/plain')
      const t = taskId && this.taskById.get(taskId)
      if (!t) return
      // [W73 F1] "completed tasks are immovable" (same W54 F1 / W53 F1 contract as onDrop above):
      // a focus record must not be relinked to a DONE row — the record would document time spent
      // on a task that was already finished before this drop.
      if (t.complete) return
      this.$store.commit('tomato/updateRecordTask', { tomatoId: s.tomatoId, focusTaskId: taskId })
      this.$message.success(this.$t('statsG.DayRail.relinked', { n: t.taskContent || this.$t('statsE.TodayView.untitled') }))
    },
    prune () {
      // Keep plan buckets in the window [today-7d, today+366d]: prune EVERYTHING outside the window —
      // buckets past +366d ARE deleted (a ~1-year pragmatic cap; the UI cannot reach beyond it)
      // [maint/d26] future bound widened 31d -> 366d: the old +31d bound PHYSICALLY DELETED buckets
      // the contract above promised to keep (pruneDays DELETEs everything outside the window). The UI
      // only ever creates chips for today, but cross-window/CLI writes can date buckets arbitrarily
      // far out, so the keep-window must cover the reachable horizon; ~1 year is the pragmatic cap
      // (near-term GC still runs, yet no user-reachable future plan gets silently destroyed).
      // 2026-10-03: keep-window keys via the shared localDayKey with calendar day stepping —
      // was an un-routed window.dayjs() now-read (day-caliber domain: one day-key definition).
      // Day stepping routes through the single sanctioned primitive dayShift (todayBounds) —
      // NOT a second Date#setDate stepper and NOT n*86400000 ms arithmetic.
      // Keep-window keys + in-place bucket drop: day-rail/plans.js (structure-size ratchet)
      const keep = collectPruneKeepKeys(Date.now(), localDayKey, dayShift)
      if (prunePlansInPlace(this.plans, keep)) { try { dayPlans.pruneDays([...keep]) } catch {} }
    }
  }
}
</script>
<style>
/* ============ 今日待办日期速选条（设计稿 todo-date-selector） ============ */
/* 方案A(用户定稿):日期条通栏,右端挂视图切换(pd-view-seg 走 #append 插槽) */
.today-v1 .day-strip { width: 100%; }
/* (the right-hand tools are pushed right by the strip's own ::after spacer) */
/* 窄窗(<920)下日期条内容超出行宽,允许换行让视图切换器落到第二行,否则第三个切换钮被主列右缘裁掉一半,真实点击落不进去(隔离冒烟实例 820px 宽实测) */
.today-v1 .day-strip { flex-wrap: wrap; row-gap: 6px; }
/* ===== 今日页空态居中:无安排的选中日,插画+文案在工具栏下的空牌区域垂直居中(用户定稿) ===== */
/* min-height 链(非 height)保证长列表滚动行为不变;flex 链只在 :has(.empty-state) 时才产生居中效果 */
.pd-view-page.today-v1 { min-height: 100%; display: flex; flex-direction: column; }
.today-v1 .today-body { flex: 1; display: flex; align-items: stretch; }
.today-v1 .today-main { flex: 1; min-width: 0; display: flex; flex-direction: column; container-type: inline-size; }
.today-v1 .today-list { flex: 1; display: flex; flex-direction: column; }
.today-v1 .today-list .td-groups:has(.empty-state) { flex: 1; display: flex; flex-direction: column; justify-content: center; }
.today-v1 .today-list .empty-state { padding: 0; }
/* 2026-12-04 UI system pass: the date strip is a toolbar row, not a card — no box, no fill */
.day-strip {
  position: relative; /* 日历弹窗 .ds-cal-pop 的定位锚点 */
  display: flex; align-items: center; gap: var(--space-1);
  padding: 2px 0; margin-bottom: var(--space-3); width: fit-content;
}
.td-tom-pips { display: inline-flex; align-items: center; gap: 2px; }
.td-tom-pips i { width: 4px; height: 4px; border-radius: 50%; background: var(--line); }
.td-tom-pips i.done { background: var(--brand); }
.pd-view-seg { display: inline-flex; border: 1px solid var(--line-strong, #e4e7ed); border-radius: var(--radius-ctl, 6px); overflow: hidden; background: var(--panel, #fff); }
.pd-view-seg > button { height: 26px; border: 0; background: transparent; padding: 0 10px; cursor: pointer; color: var(--text-2); font-size: var(--fs-sm, 12px); display: inline-flex; align-items: center; }
.pd-view-seg > button.on { background: var(--brand-light); color: var(--brand-text); }
</style>
