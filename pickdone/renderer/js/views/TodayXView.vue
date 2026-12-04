<template>

  <div class="today-x">
    <div class="page__header tx-pagehead">
      <div class="title">
        <div class="title__prepend"><div class="title__text">{{ $t('statsH.layout.navTodayX') }}</div></div>
      </div>
    </div>
    <div class="tx-flow">
      <div class="tx-toolbar">
        <day-date-strip/>
        <!-- [unify-2026-12-05] standard .mini button grammar (was bespoke tx-* styling) -->
        <button class="mini tx-drawer-btn" :class="{on:drawerOpen}" @click="toggleDrawer">{{ drawerOpen ? $t('statsE.TodayX.drawerClose') : $t('statsE.TodayX.drawerOpen') }}</button>
      </div>

      <div class="tx-sec"><span>{{ $t('statsE.TodayX.now') }}</span><span class="tx-clock">{{ tick > -1 ? dayjs().format('HH:mm:ss') : '' }}</span></div>
      <div class="tx-now" v-if="nowTask">
        <div class="tx-now__main">
          <div class="tx-now__tag">{{ resting ? $t('statsE.TodayX.restingTag') : running ? $t('statsE.TodayX.focusingTag', { n: nowRound }) : $t('statsE.TodayX.selectedTag') }}</div>
          <div class="tx-now__title">{{ nowTask.taskContent }}</div>
          <div class="tx-now__meta">
            <span>{{ $t('statsE.TodayX.estN', { n: estimateOf(nowTask.taskId) }) }}</span>
            <span>{{ $t('statsE.TodayX.doneN', { n: tomatoActualOf(nowTask.taskId) }) }}</span>
          </div>
        </div>
        <div class="tx-now__side">
          <template v-if="running">
            <div class="tx-now__timer">{{ timerLabel }}</div>
            <button class="tx-giveup" @click="askGiveUp">{{ $t('statsE.TodayX.giveUp') }}</button>
          </template>
          <!-- [rest-phase fix] during a rest phase the old v-else showed the idle 25:00 preview plus a
               Start button that is a silent no-op (tomato.js startFocus guards status!=='default').
               The rest countdown (remainingSecOfState already serves rest) is shown instead; no Start. -->
          <template v-else-if="resting">
            <div class="tx-now__timer">{{ timerLabel }}</div>
            <div class="tx-rest-note">{{ $t('statsE.TodayX.restingHint') }}</div>
          </template>
          <template v-else>
            <div class="tx-now__timer tx-now__timer--idle">{{ idleTimerLabel }}</div>
            <!-- [unify-2026-12-05] standard .primary.mini button grammar (was bespoke tx-* styling) -->
            <button class="primary mini tx-startbtn" @click="startSelected">{{ $t('statsE.TodayX.startBtn') }}</button>
          </template>
        </div>
      </div>
      <div class="tx-now tx-now--idle" v-else>
        <div class="tx-now__main">
          <div class="tx-now__tag">{{ $t('statsE.TodayX.idleTag') }}</div>
          <div class="tx-now__idle">{{ $t('statsE.TodayX.idleHint') }}</div>
        </div>
      </div>

      <div class="tx-sec"><span>{{ $t('statsE.TodayX.settled') }}</span><span class="tx-cnt">{{ settledTotal }}</span></div>
      <div class="tx-settled" v-if="settled.length">
        <div v-for="r in settled" :key="r.key" class="tx-settled__row">
          <span class="tx-settled__time">{{ r.time }}</span>
          <i class="tx-settled__dot"></i>
          <span>{{ $t('statsE.TodayX.focusMin', { n: r.dur }) }} · {{ r.title }}</span>
        </div>
      </div>
      <div class="tx-chips" v-if="doneChips.length">
        <span class="tx-chip" v-for="(c,i) in doneChips" :key="i"><app-icon name="check" :size="11"/>{{ c }}</span>
        <!-- [A11] +N overflow chip for completions beyond the first 5 (title lists the hidden ones) -->
        <span v-if="doneHidden" class="tx-chip" :title="doneOverflowTitles">+{{ doneHidden }}</span>
      </div>

      <div class="tx-sec"><span>{{ $t('statsE.TodayX.next') }}</span><span class="tx-cnt">{{ groups.reduce((n,g)=>n+g.todos.length,0) }}</span></div>
      <todo-groups :groups="groups"/>
    </div>

    <div class="tx-drawer" :class="{open:drawerOpen}">
      <div class="tx-drawer__head">{{ $t('statsE.TodayX.drawerTitle') }}</div>
      <day-rail/>
    </div>
  </div>
</template>

<script lang="ts">
import { FMT, dayjs } from '../utils/core.js'
import { getEstimate } from '../utils/tomatoEstimate.js'
import { formatMMSS } from '../utils/tomatoShared.js'
import { hiddenCount } from '../utils/limits.js' // [A11] "+N" chip overflow count
import { remainingSecOfState } from '../store/tomato.js'
import { observeDispatch } from '../utils/dispatchObserved.js' // [maint/d26] startFocus must be observed, not fire-and-forget
import DayDateStrip from '../components/DayDateStrip.vue'
import DayRail from '../components/DayRail.vue'
import TodoGroups from '../components/TodoGroups.vue'

const nowHm = ts => dayjs(ts).format('HH:mm')

export default {
  name: 'TodayXView',
  components: { DayDateStrip, DayRail, TodoGroups },
  data () {
    return { drawerOpen: false, tick: 0, tickTimer: null }
  },
  computed: {
    v () { return this.$store.getters['todo/views'] },
    tomato () { return this.$store.state.tomato },
    today0 () { return this.$store.state.todo.todayTimestamp },
    /* ---- Now ---- */
    focusing () { return this.tomato.status === 'startTomatoTime' },
    nowTask () { return this.tomato.attachTodo },
    running () { return this.focusing && !!this.tomato.startedAt },
    /* maint/d11-r5: was the 6th hand-written countdown copy (and wrong in rest phase — the
     * `status !== 'startTomatoTime'` branch returned the FOCUS length during rest). Now delegates
     * to remainingSecOfState, the single source shared with TomatoBar/TomatoPanel/TomatoFloatPage:
     * rest countdown shows restTime, idle fallback matches the store defaults (25/5). */
    remainSec () {
      void this.tick
      return remainingSecOfState(this.tomato, Date.now())
    },
    timerLabel () { return formatMMSS(Math.max(0, this.remainSec)) },
    /* [rest-phase fix] the store sets status='startRestTime' for the automatic break after a
     * completed focus; during it the Now card must show the running rest, not the idle preview */
    resting () { return this.tomato.status === 'startRestTime' && !!this.tomato.startedAt },
    /* Idle state previews the configured focus length instead of a hardcoded 25:00 (aligned with TomatoBar) */
    idleTimerLabel () { return formatMMSS((this.tomato.tomatoTime || 25) * 60) },
    nowRound () { return this.tomatoActualOf(this.nowTask && this.nowTask.taskId) + 1 },
    /* ---- Settled ---- */
    /* D14-A6: full list first — the badge must show the TRUE count (the visible list is capped
       below; the badge used to read the sliced array and showed "6" for 11 sessions) */
    settledTotal () {
      // Wall-clock reactivity: the "today" cut is `dayjs()`-based with no reactive dependency, so
      // across midnight the computed kept serving yesterday's frozen slice until some unrelated
      // store change re-evaluated it (same wall-clock family as remainSec's `void this.tick`).
      void this.tick
      let n = 0
      for (const r of (this.tomato.tomatoRecordList || [])) {
        if (r.succeed === false || !r.endTime) continue
        if (dayjs(Number(r.endTime)).format(FMT.date) !== dayjs().format(FMT.date)) continue
        n++
      }
      return n
    },
    settled () {
      // Same tick dependency as settledTotal: the view is long-lived and must re-cut the ledger
      // at midnight without waiting for an unrelated store mutation.
      void this.tick
      const out = []
      for (const r of (this.tomato.tomatoRecordList || [])) {
        if (r.succeed === false || !r.endTime) continue
        if (dayjs(Number(r.endTime)).format(FMT.date) !== dayjs().format(FMT.date)) continue
        const t = r.focusTaskId && this.$store.state.todo.todoList.find(x => x.taskId === r.focusTaskId)
        out.push({
          key: r.tomatoId, time: nowHm(Number(r.endTime)),
          title: t ? t.taskContent : (r.focus || this.$t('statsE.TodayX.freeFocus')),
          dur: r.focusDuration || 0
        })
      }
      return out.sort((a, b) => b.time.localeCompare(a.time)).slice(0, 6)
    },
    // [A11] the first 5 completions surface as chips; the rest surface as a single "+N" chip
    // (same overflow pattern as TodoItem's tag chips) instead of being silently capped.
    doneChips () { return (this.v.todayDoneList || []).slice(0, 5).map(t => t.taskContent) },
    doneHidden () { return hiddenCount((this.v.todayDoneList || []).length, 5) },
    doneOverflowTitles () { return (this.v.todayDoneList || []).slice(5).map(t => t.taskContent).join(', ') },
    /* ---- Next (today + overdue uncompleted) ---- */
    /* Grouping is delegated to the generic TodoGroups component: drag sort / click-row edit / hover delete / check / pomodoro select, all interactions retained */
    groups () {
      /* Round-3 perf: groups come from the store's precomputed views (computeViews) instead of
         re-filtering + re-sorting the whole todoList here on every reactive change. Same data,
         same order (the store uses this view's exact comparator); the x-next group is uncapped
         today+overdue — recent.expiredUncompleted could NOT be reused (expUncompletedDays cap). */
      const g = []
      const undone = this.v.todayXNext || []
      g.push({ key: 'x-next', label: this.$t('statsE.TodayX.next'), todos: undone, count: undone.length })
      const done = this.v.todayDoneList || []
      if (done.length) g.push({ key: 'x-done', label: this.$t('statsE.TodayX.doneGroup'), todos: done, count: done.length })
      const open = this.v.todayXOpen || []
      g.push({ key: 'x-open', label: this.$t('statsE.TodayX.unscheduled'), todos: open, count: open.length })
      return g
    }
  },
  mounted () {
    this.tickTimer = setInterval(() => { this.tick++ }, 1000)
  },
  beforeUnmount () { clearInterval(this.tickTimer) },
  methods: {
    /* Pomodoro ledger: pomodoros already invested in a task (attributed by record, abandoned ones excluded) — O(1) store lookup, do not re-filter the whole list */
    tomatoActualOf (id) {
      if (!id) return 0
      return this.$store.getters['tomato/actualCountByTask'].get(id) || 0
    },
    estimateOf (id) { return getEstimate(id) },

    detach () { this.$store.dispatch('tomato/attach', null) },
    /* Give up focus = first pop the global abandon confirm (reason can be filled in, same flow as the tomato bar/float window); previously this was wrongly wired to detach (only detaches, doesn't abandon, no confirm) */
    askGiveUp () { this.$store.commit('ui/openTomatoAbandon') },
    /* Start selected pomodoro (same semantics as the in-row tomato button in lists: click again to cancel); selecting lights up the "Now" highlight */
    /* [maint/d26] observed dispatch (same fix as TomatoBar.onPlayClick): a failed startFocus
       surfaces a toast instead of idling silently */
    startSelected () {
      observeDispatch(this.$store, 'tomato/startFocus').catch(e => {
        // [UX-audit row 11] raw exception text no longer reaches the toast; it goes to the console
        console.error('[TodayXView] tomato/startFocus failed:', e)
        if (this.$message) this.$message.error(this.$t('statsH.main.actionFailedMsg'))
      })
    },
    toggleDrawer () { this.drawerOpen = !this.drawerOpen }
  },

}
</script>
<!-- [unify-2026-12-05] the X_CSS string that used to be injected into <head> at runtime
     (injectXStyle / #today-x-style) now lives in this normal (non-scoped) style block —
     same rules, so the system layer (ui-system.css) can cascade over it. The two bespoke
     button rules (.tx-drawer-btn box metrics + brand colors, .tx-startbtn entirely) were
     folded into the standard .mini / .primary.mini grammar; only layout bits and the
     drawer-open state remain here. -->
<style>
.today-x{display:flex;flex-wrap:wrap;gap:0 16px;align-items:flex-start;padding:0 4px 20px}
.tx-pagehead{flex:0 0 100%;margin:0 -4px 12px}
.tx-flow{flex:1;min-width:0}
.tx-toolbar{display:flex;align-items:center;gap:10px;margin-bottom:10px}
.tx-toolbar .day-strip{flex:1;margin-bottom:0}
.tx-drawer-btn{white-space:nowrap;flex-shrink:0}
.tx-drawer-btn.on{background:var(--brand-light);color:var(--brand-text);border-color:var(--brand)}
.tx-sec{display:flex;justify-content:space-between;align-items:center;margin:16px 2px 8px;font-size:12px;font-weight:600;color:var(--text-2)}
.tx-cnt{background:var(--gray-bg);border-radius:999px;padding:1px 8px;font-size:11px;font-weight:500;color:var(--text-2)}
.tx-clock{font-variant-numeric:tabular-nums}
.tx-now{background:linear-gradient(135deg,var(--brand),var(--brand-dark));border-radius:var(--radius-lg,10px);padding:18px 20px;color:#fff;display:flex;gap:24px;align-items:center;box-shadow:none}
.tx-now--idle{background:var(--panel);border:1px dashed var(--line);box-shadow:none;color:var(--text-3)}
.tx-now__main{flex:1;min-width:0}
.tx-now__tag{font-size:12px;opacity:.9}
.tx-now__title{font-size:19px;font-weight:700;margin-top:6px}
.tx-now__meta{display:flex;gap:14px;margin-top:8px;font-size:12px;opacity:.92}
.tx-now__side{text-align:center;flex-shrink:0}
.tx-now__timer{font-size:40px;font-weight:700;font-variant-numeric:tabular-nums}
/* Focus in progress: the primary action here is "give up", so it must read explicitly red —
   it used to be 18% black over the green gradient card (looked dark-green; user feedback U03:
   "the button stays green after starting"). Hover sinks one shade deeper for click feedback. */
.tx-giveup{margin-top:10px;background:var(--danger-strong, #d9534f);color:#fff;border:0;border-radius:var(--radius-ctl,6px);height:28px;padding:0 18px;font-size:12px;cursor:pointer}
.tx-giveup:hover{background:var(--danger, #e9484d)}
.tx-now__idle{font-size:13px;margin-top:6px}
.tx-settled{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius-lg,10px);padding:10px 14px}
.tx-settled__row{display:flex;align-items:center;gap:9px;font-size:12px;color:var(--text-2);padding:3px 0}
.tx-settled__time{color:var(--text-4);font-variant-numeric:tabular-nums;flex-shrink:0}
.tx-settled__dot{width:5px;height:5px;border-radius:50%;background:var(--brand);flex-shrink:0}
.tx-chips{display:flex;gap:8px;flex-wrap:wrap}
.tx-chip{background:var(--panel);border:1px solid var(--line);border-radius:999px;padding:3px 10px;font-size:12px;color:var(--text-3)}
.tx-tasks{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:4px 0}
.tx-now__timer--idle{opacity:.5}
.tx-rest-note{margin-top:10px;font-size:12px;opacity:.9}
.tx-empty{padding:8px 2px;font-size:12px;color:var(--text-4)}
/* Collapsed drawer keeps its inner content out of the Tab chain: visibility:hidden (delayed so the width transition finishes before it clips) */
.tx-drawer{width:0;overflow:hidden;visibility:hidden;transition:width .3s cubic-bezier(.2,.8,.2,1),visibility 0s .3s;flex-shrink:0}
.tx-drawer.open{width:340px;visibility:visible;transition:width .3s cubic-bezier(.2,.8,.2,1),visibility 0s 0s}
.tx-drawer__head{font-size:12px;color:var(--text-3);padding:2px 0 8px}
.today-x .day-rail{position:static;height:auto;display:flex}
</style>
