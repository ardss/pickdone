<template>

  <!-- [2026-12-05] one identical bar on every route: the slim variant and the inline height/flex
       style are gone — the 72px geometry now lives only in the .tomato-bar.tomato-timer CSS rule -->
  <div class="tomato-bar tomato-timer"
       :class="{'tomato-timer--work': isWork, 'tomato-timer--rest': isRest}">
    <div class="tomato-timer__status" aria-live="polite">
      <!-- [maint-0924 A9] status region is a live region: phase flips (focus->rest->idle) change the
           text below and get read out; the store side also announces explicit phase sentences -->
      <div class="tb-row">
        <template v-if="attachName">
          <app-icon name="link" :size="14" :style="{color: isRest ? 'var(--tt-rest-accent)' : isWork ? 'var(--danger-strong)' : 'var(--tt-work-accent)'}"/>
          <!-- State-aware: paused / rest / focus / idle + attached. Wrapped in a span so the
               existing `.tomato-timer__status > div > span` ellipsis rule can truncate it when
               the centred clock slides over this row on narrow windows. -->
          <span>{{ isRest ? $t('statsE.TomatoBar.restAttach', { name: attachName }) : (isPaused ? ($t('statsE.TomatoBar.pausedStatus') + ' · ' + attachName) : (isWork ? $t('statsE.TomatoBar.workAttach', { name: attachName }) : $t('statsE.TomatoBar.readyPrefix') + attachName)) }}</span>
          <button type="button" class="tb-unlink"
                  :title="$t('statsE.TomatoBar.unlinkBtn')" :aria-label="$t('statsE.TomatoBar.unlinkPrefix') + attachName" @click="cancelAttach">
            <app-icon name="x" :size="11"/>
          </button>
        </template>
        <template v-else>
          <app-icon name="timer" :size="14" :style="{color: isRest ? 'var(--tt-rest-accent)' : isWork ? 'var(--danger-strong)' : 'var(--tt-work-accent)'}"/>
          <!-- J1 (2026-10-22 journey audit): the no-attach branch hardcoded readyStatus, so a FREE
               focus/rest showed the READY label for its whole run while panel/float/taskbar showed
               the phase copy (focusing/resting). statusText (the existing computed) carries the
               phase-aware copy for all three states. -->
          <span>{{ statusText }}</span>
        </template>
      </div>
      <!-- Only the inner span is clickable; no row-level cursor (a cursor here advertised a dead click area).
           The old inline display/align/gap style moved into the .tb-row--harvest rule (the 1040px
           compaction may then lower the gap without an !important). -->
      <div class="tb-row tb-row--harvest">
        <span role="button" tabindex="0" style="cursor:pointer;display:inline-flex;align-items:center;gap:6px"
              :title="$t('statsE.TomatoBar.viewRecordsBtn')" :aria-label="$t('statsE.TomatoBar.viewRecordsBtn')" aria-haspopup="dialog"
              @click="showRecordList" @keydown="onRecordsKey">
          <app-icon name="list" :size="12" style="opacity:.6"/>
          <span>{{ $t('statsE.TomatoBar.todayHarvestPrefix') }}<b :style="{color: targetReached ? 'var(--tt-reached)' : 'var(--tt-open)'}" :title="$t('statsH.TomatoBar.harvestTip', { d: todayDone, n: todayTarget })">{{todayDone}}/{{todayTarget}}</b></span>
        </span>
        <button type="button" class="tb-float-toggle" :class="{on: floatOn}" @click="toggleFloat"
                :aria-label="floatOn ? $t('statsH.TomatoBar.floatAriaOn') : $t('statsH.TomatoBar.floatAriaOff')"
                :title="floatOn ? $t('statsH.TomatoBar.floatAriaOn') : $t('statsH.TomatoBar.floatAriaOff')">
          <app-icon name="matrix" :size="12"/>
          <span>{{ floatOn ? $t('statsH.TomatoBar.floatBtnOn') : $t('statsH.TomatoBar.floatBtnOff') }}</span>
        </button>
        <!-- W23：主界面白噪音入口（此前唯一入口在浮窗）——完整形态 today 视图 ♪ 按钮 + 上弹 chips；
             清单复用 utils/mediaRegistry.js NOISES，选中写 settings.whiteNoiseAudio（播放由 main.js
             的全局 dispatcher 按专注状态自动 start/stop，与浮窗/设置页同一状态天然同步）。
             [2026-12-05] the bar is identical on every route now, so this entry is no longer
             today-only (the old slim variant omitted it). -->
        <div class="tb-noise" ref="noiseWrap">
          <button ref="noiseBtn" type="button" class="tb-noise-toggle" :class="{on: noiseOpen}"
                  :title="$t('statsB.TomatoFloatPage.noiseSection')" :aria-label="$t('statsB.TomatoFloatPage.noiseSection')"
                  :aria-expanded="noiseOpen ? 'true' : 'false'" aria-haspopup="menu"
                  @click="toggleNoise">
            <span class="tb-noise-note" aria-hidden="true">♪</span>
            <span class="tb-noise-cur">{{ noiseCurrentLabel }}</span>
          </button>
          <div v-if="noiseOpen" class="tb-noise-pop" role="menu" :aria-label="$t('statsB.TomatoFloatPage.noiseSection')">
            <button v-for="c in noiseChips" :key="c.id || 'none'" type="button" role="menuitem"
                    class="tb-noise__item" :class="{on: noiseCurrent === c.id}"
                    :title="c.label" @click="pickNoise(c.id)">
              <span class="tb-noise__name">{{ c.label }}</span>
              <i v-if="noiseCurrent === c.id" class="tb-noise__tick" aria-hidden="true">✓</i>
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="tomato-timer__center">
      <div class="tomato-timer__time" :class="{'tomato-timer__time--rest': isRest}">{{clock}}</div>
    </div>

    <div class="tomato-timer__actions">
      <!-- Owner decision 2026-12-05: a pomodoro is not paused from the bar. The button only
           appears when a session is already paused (float window / shortcut) so it can resume. -->
      <button v-if="isWork && isPaused" type="button" class="tomato-timer__pause"
              :aria-pressed="isPaused ? 'true' : 'false'"
              @click="togglePause">
        {{ isPaused ? $t('statsE.TomatoBar.resumeFocusBtn') : $t('statsE.TomatoBar.pauseFocusBtn') }}
      </button>
      <button type="button" class="tomato-timer__play"
              :class="{'tomato-timer__play--work': isWork, 'tomato-timer__play--rest': isRest}"
              @click="onPlayClick">
        {{playText}}
      </button>
    </div>

  </div>
</template>

<script lang="ts">
/**
 * Bottom pomodoro focus bar -- bottom pomodoro focus bar
 * Structure: __status (left 40% z1) | __right (absolute full-width column = timer + noise centered) | __play (right 25px 138x48)
 * Three states: default -> start focus (brand green) | startTomatoTime -> abandon focus (red, user feedback 2026-11-18) | startRestTime -> abandon break (orange)
 */
import {dayjs, FMT } from '../utils/core.js'
import { formatMMSS } from '../utils/tomatoShared.js'
import { NOISES } from '../utils/mediaRegistry.js'
import { remainingSecOfState } from '../store/tomato.js'
import store from '../store/index.js'
import { roleButtonActivate } from '../utils/roleButtonKey.js' // [D18-DOM3] Space+Enter button activation
import { observeDispatch } from '../utils/dispatchObserved.js' // [maint/d23 FIX-3b] dispatches must be observed, not fire-and-forget

// The noise list/files/prefix have been consolidated into utils/mediaRegistry.js (single source of truth); only the "labelKey tail segment" is adapted here

export default {
  name: 'TomatoBar',
  data () { return { ts: 0, floatOn: false, noiseOpen: false } },
  computed: {
    s () { return this.$store.state.tomato },
    status () { return this.s.status || 'default' },
    isWork () { return this.status === 'startTomatoTime' },
    isRest () { return this.status === 'startRestTime' },
    isPaused () { return !!(this.s && this.s.paused && this.isRunning) },
    isRunning () { return this.status !== 'default' },
    // [2026-12-05] the route-dependent `slim` computed is gone: layout.vue mounts this bar on
    // every route and the bar always renders the full 72px form (owner decision, uniform bar).
    clock () {
      // maint/d11-r4: single-source remaining seconds (store/tomato remainingSecOfState) — the
      // old inline copy drifted-able against the float window and panel
      return this.fmt(remainingSecOfState(this.s, this.ts || Date.now()))
    },
    attachName () { return this.s.attachTodo ? this.s.attachTodo.taskContent : '' },
    statusText () {
      if (this.isPaused) return this.$t('statsE.TomatoBar.pausedStatus')
      if (this.isRest) return this.$t('statsE.TomatoBar.restingStatus')
      if (this.isWork) return this.$t('statsE.TomatoBar.focusingStatus')
      return this.attachName ? this.$t('statsE.TomatoBar.readyPrefix') + this.attachName : this.$t('statsH.TomatoBar.notStarted')
    },
    todayDone () {
      // [maint/d23 FIX-3b] the day key must derive from a REACTIVE timestamp (the 1s tick data
      // field `ts`), not a bare dayjs() call with zero reactive dependencies — after midnight the
      // harvest kept yesterday's bucket until an unrelated store mutation re-rendered.
      const key = dayjs(this.ts || Date.now()).format(FMT.date)
      return (this.s.tomatoRecordList || []).filter(r => r.succeed !== false && r.dateKey === key).length
    },
    /* The ledger-dot spotlight triggers only at the instant the first pomodoro lands (0→1 jump);
       it must never trigger off "today already has completions" — otherwise every refresh would force a screen overlay once (incident reported by user testing) */
    todayTarget () { return Number(this.$store.state.settings.dailyTomatoTarget) || 8 },
    targetReached () { return this.todayDone >= this.todayTarget },
    // A13 (2026-10-02): the old focusedMinText computed here was dead code (nothing in this
    // component's template consumed it) and duplicated the measured-duration formula — that now
    // lives once in utils/tomatoShared.js focusedMinutesText, consumed by the two live sites
    // (TomatoAbandonModal.focusedMin / TomatoFloatPage.focusedMinText).
    attachCandidates () {
      // No cap: the list is already in memory and truncating silently made tasks beyond the limit unattachable
      return [...this.$store.getters['todo/views'].todayTodoList].filter(t => !t.complete)
    },
    playText () {
      if (this.isWork) return this.$t('statsE.TomatoBar.giveUpFocusBtn')
      if (this.isRest) return this.$t('statsE.TomatoBar.giveUpBreakBtn')
      return this.$t('statsE.TomatoBar.pomodoroTitle')
    },
    /* W23：白噪音 chips（首项 = 不播放 ''），清单/文案键同 TomatoFloatPage（mediaRegistry 单一来源） */
    noiseChips () {
      return [{ id: '', label: this.$t('statsB.TomatoFloatPage.noiseNone') }]
        .concat(NOISES.map(n => ({ id: n.id, label: this.$t(n.labelKey) })))
    },
    /* 当前选中音 = settings.whiteNoiseAudio（与浮窗/设置页同一状态） */
    noiseCurrent () { return this.$store.state.settings.whiteNoiseAudio || '' },
    noiseCurrentLabel () {
      const c = this.noiseChips.find(x => x.id === this.noiseCurrent)
      return c ? c.label : ''
    }
  },

  mounted () {
    // [w16 P2 fix] Seed the pips-tour baseline with the CURRENT count: _prevTodayDone had no
    // initialization, so a genuine 0→1 jump saw prev===undefined (blocked by `prev !== 0`) and
    // every later completion was blocked by `todayDone < 1` — only undo-then-redo ever taught.
    this._prevTodayDone = this.todayDone
    this._iv = setInterval(() => {
      const st = this.$store.state.tomato
      const isRunning = !!st.status && st.status !== 'default'
      // When the window is hidden to tray and idle, skip reactive DOM mutations and redundant IPC
      // so Chromium can idle its GPU compositor instead of pumping frames while hidden.
      if (typeof document !== 'undefined' && document.hidden && !isRunning) return
      this.ts = Date.now() // completion check / bookkeeping live in store/tomato's shared tick (dispatched per window by main.js); this only refreshes the display
      const sig = (st.status || '') + ':' + (isRunning ? this.remainSecNow() : '')
      if (sig !== this._lastTbSig) { this._lastTbSig = sig; this.pushTaskbar() }
      // Re-align the float window's real visibility every 15s (tray/shortcut closing the float bypasses this component, so the local toggle state drifts)
      this._floatSyncN = (this._floatSyncN || 0) + 1
      if (this._floatSyncN >= 15 && window.todoAPI && window.todoAPI.tomatoFloatShown) {
        this._floatSyncN = 0
        window.todoAPI.tomatoFloatShown().then(v => { this.floatOn = !!v }).catch(() => {})
      }
    }, 1000)
    // Taskbar thumbnail toolbar button callback (abandon; the pomodoro has no pause semantics)
    if (window.todoAPI && window.todoAPI.onTomatoTaskbarCmd) {
      this._offTaskbar = window.todoAPI.onTomatoTaskbarCmd(({ action }) => {
        if (action === 'giveup') {
          // Same confirm dialog as the in-app abandon entries (was a silent record:true give-up here; consolidated 2026-09-01)
          store.commit('ui/openTomatoAbandon')
        }
      })
    }
    // The float button's "on" state follows the main process float window's actual visibility (the float window can be closed from the tray or itself; tracking it inside the component would drift)
    if (window.todoAPI && window.todoAPI.tomatoFloatShown) {
      window.todoAPI.tomatoFloatShown().then(v => { this.floatOn = !!v }).catch(() => {})
    }
    // J2 (2026-10-22 journey audit): the float's OWN close (✕ / minimize on TomatoFloatPage) left
    // this toggle stale for up to 15s and INVERTED the next click (hide on an already-hidden float
    // = swallowed first reopen click; live-verified). The float page writes a localStorage ping
    // after its own hides; the storage event fires here cross-window and we re-query the REAL
    // visibility. The ping is a signal token only — its value is never read, so a stale ping
    // surviving a reboot can never mislead: mount-time sync below stays the authoritative IPC
    // query, and this handler always re-queries too.
    this._onFloatVisPing = e => {
      if (!e || e.key !== 'tomatoFloatVisPing' || e.newValue == null) return
      if (window.todoAPI && window.todoAPI.tomatoFloatShown) {
        window.todoAPI.tomatoFloatShown().then(v => { this.floatOn = !!v }).catch(() => {})
      }
    }
    window.addEventListener('storage', this._onFloatVisPing)
    // W23：噪音 popover 的点外关闭 / Esc 关闭
    document.addEventListener('click', this._onNoiseDocClick)
    document.addEventListener('keydown', this._onNoiseKey)
  },
  beforeUnmount () {
    this._unmounted = true // pending pips-tour setTimeout callbacks use this to skip popping
    clearInterval(this._iv)
    if (this._onFloatVisPing) window.removeEventListener('storage', this._onFloatVisPing)
    document.removeEventListener('click', this._onNoiseDocClick)
    document.removeEventListener('keydown', this._onNoiseKey)
    if (typeof this._offTaskbar === 'function') this._offTaskbar() // the browser shim once downgraded it to a Promise (non-function); a bare truthiness check would crash
    // Clear taskbar traces on unmount, preventing leftover progress bar/countdown title from the previous session
    // Not cleared while focus is running (avoids the countdown flashing blank for a beat on future remounts/refactors)
    if (!this.isRunning && window.todoAPI && window.todoAPI.pushTomatoTaskbar) window.todoAPI.pushTomatoTaskbar({ status: 'default' })
  },
  watch: {
    todayDone () { this.maybePipsTour() }
  },
  methods: {
    /* 0→1 跳变引导触发器:有副作用+异步动作,必须以 method 形式存在(computed 语义不成立) */
    maybePipsTour () {
      const prev = this._prevTodayDone
      this._prevTodayDone = this.todayDone
      if (this.todayDone < 1 || this._pipsTourDone) return
      if (prev !== 0) return // only a real 0→1 jump within this session teaches; users starting with existing completions get no popup
      // A ledger REPLACE (recordsReplace: boot hydration or a broadcast reload re-reading seeded
      // rows) landing moments ago is bulk fill, not this session's first completion — local
      // bookings go through their own mutations and never refresh the stamp. Re-baseline (prev
      // above already carries the new count) instead of force-firing the tour (2026-10-28 pool:
      // seeded rows made the tour pop under every later target, inert on the whole shell).
      if (Date.now() - ((this.s && this.s.lastLedgerReplaceAt) || 0) < 2500) return
      import('../utils/onboardingTours.js').then(mod => {
        if (mod.tourSeenState().pips) { this._pipsTourDone = true; return }
        this._pipsTourDone = true
        if (!this._unmounted && typeof mod.maybeRunTour === 'function') mod.maybeRunTour('pips', 800)
      }).catch(() => {})
    },
    togglePause () {
      if (!this.isRunning) return
      store.dispatch(this.isPaused ? 'tomato/resumeFocus' : 'tomato/pauseFocus')
    },
    fmt (n) { return formatMMSS(n) },
    /* [maint/d23 FIX-3b] shared failure toast for observed tomato dispatches (same shape as
       TomatoFloatPage.confirmAbandon / pickNoise: existing actionFailedMsg key).
       [UX-audit row 11] the raw exception detail no longer reaches the toast — console only. */
    reportDispatchFail (e) {
      console.error('[TomatoBar] tomato dispatch failed:', e)
      if (this.$message) this.$message.error(this.$t('statsH.main.actionFailedMsg'))
    },
    /** Remaining seconds (same source as clock: derived from startedAt while running, full amount when idle); shared by the taskbar signature and push */
    remainSecNow () {
      return remainingSecOfState(this.s, this.ts || Date.now())
    },
    /** Taskbar trio status push (progress bar / title countdown / thumbnail toolbar; todoAPI only exists on desktop) */
    pushTaskbar () {
      if (!window.todoAPI || !window.todoAPI.pushTomatoTaskbar) return
      const s = this.s
      const total = ((s.status === 'startRestTime' ? s.restTime : s.tomatoTime) || 25) * 60
      const remainSec = this.remainSecNow()
      window.todoAPI.pushTomatoTaskbar({
        status: s.status || 'default',
        totalSec: total,
        remainSec,
        todayDone: this.todayDone,
        overlayDesc: this.$t('statsE.TomatoBar.todayHarvestPrefix'),
        phaseText: this.isRest ? this.$t('statsE.TomatoBar.restingStatus') : (this.isPaused ? this.$t('statsE.TomatoBar.pausedStatus') : this.$t('statsE.TomatoBar.focusingStatus')),
        btnStopText: this.isRest ? this.$t('statsE.TomatoBar.giveUpBreakBtn') : this.$t('statsE.TomatoBar.giveUpFocusBtn')
      })
    },
    async onPlayClick () {
      if (this.status === 'default') {
        // [maint/d23 FIX-3b] observed: a failed startFocus surfaces a toast instead of idling silently
        observeDispatch(store, 'tomato/startFocus').catch(this.reportDispatchFail) // white noise is played automatically by the global dispatcher per focus state
        return
      }
      // Abandoning (focus or break) needs a second confirmation to prevent accidental clicks; when abandoning focus a reason may optionally be filled in (for retrospective; may be left empty)
      if (this.isRest) {
        try { await this.$confirm(this.$t('statsE.TomatoBar.giveUpBreakConfirm'), this.$t('statsH.TomatoBar.tip'), { type: 'warning', confirmButtonText: this.$t('statsH.TomatoBar.giveUp'), cancelButtonText: this.$t('statsH.TomatoBar.continueText') }) } catch (e) { return }
        // [maint/d23 FIX-3b] the dispatch is awaited (same fix as D22's float confirmAbandon): a
        // failed rest-abandon used to leave the countdown silently running with no feedback
        try {
          await observeDispatch(store, 'tomato/giveUp', { record: false }) // noise stop is handled by the global dispatcher
        } catch (e) { this.reportDispatchFail(e) }
        return
      }
      // The modal is rendered independently at the layout level (nested inside the tomato bar it gets squeezed into a tiny box by the small container; verified by the user)
      this.$store.commit('ui/openTomatoAbandon')
    },
    // Unified single entry via the attach action: a direct commit patch bypasses lookup/validation semantics (same class of incident as _dragPlan)
    cancelAttach () { store.dispatch('tomato/attach', null) },
    openPanel () { store.commit('ui/toggleTomatoPanel', true) },
    // Following the common showTomatoRecordList pattern: open the modal then fetch data; with no records, show a message instead of the modal
    /* [D18-DOM3] records button: Space joins Enter (ARIA button pattern) */
    onRecordsKey: roleButtonActivate(function () { this.showRecordList() }),
    showRecordList () {
      // [fix 2026-10-09] always open the records modal: the tfr-empty state (with its manual-add
      // entry) is the teaching surface — an info toast dead-ended the ledger button on first use
      store.commit('ui/toggleTomatoFocusRecord', true)
    },
    onAttachChange (id) {
      // The id is resolved inside the action; when the local todoList lags behind the broadcast and find misses, it no longer silently nulls attachTodo
      store.dispatch('tomato/attach', id || null)
    },

    /* W23：噪音 popover 交互——click 开合、点外关闭、Esc 关闭（对齐 tb-float-toggle 的轻交互） */
    toggleNoise () { this.noiseOpen = !this.noiseOpen },
    closeNoise () { this.noiseOpen = false },
    _onNoiseDocClick (e) {
      if (!this.noiseOpen) return
      const wrap = this.$refs.noiseWrap
      if (wrap && !wrap.contains(e.target)) this.closeNoise()
    },
    _onNoiseKey (e) {
      // [W72-F1] stopPropagation removed: on a document-level listener it cannot stop OTHER listeners
      // on the same node (that needs stopImmediatePropagation) and there is no same-node Escape
      // conflict to suppress — the open-gate alone is the correct close path.
      if (e.key === 'Escape' && this.noiseOpen) this.closeNoise()
    },

    /* 白噪音选中：只写 settings.whiteNoiseAudio（持久化在 action 内），播放由 main.js 的
       全局 dispatcher 按专注状态自动 start/stop——与浮窗 pickNoise 同一写法 */
    async pickNoise (id) {
      try {
        const r = await this.$store.dispatch('settings/update', { whiteNoiseAudio: id })
        if (r && r.ok === false) throw (r.error || new Error('updateSettings failed'))
        this.closeNoise()
      } catch (e) { this.reportDispatchFail(e) }
    },


    async toggleFloat () {
      if (!window.todoAPI || this._floatToggling) return // busy guard: rapid clicks must not fire multiple IPC toggles
      this._floatToggling = true
      try {
        // F12 (2026-09-24, round 2): the 'user closed' marker is owned by main-process tomato-float.js
        // (hide() sets it, show()/undock() clear it — persisted in the todo DB meta table). The
        // renderer writes nothing here; the earlier localStorage writes are gone (they missed the
        // SettingsModal/TomatoPanel/tray bypass paths and the contextBridge wrapper approach threw).
        if (this.floatOn) { window.todoAPI.hideTomatoFloat() } else { window.todoAPI.showTomatoFloat() }
        // Give the main process a beat to apply the change, then write back from its real visibility
        await new Promise(r => setTimeout(r, 300))
        this.floatOn = !!(await window.todoAPI.tomatoFloatShown())
      } catch (e) { this.reportDispatchFail(e) /* [w7] a failed float toggle is surfaced, not swallowed */ } finally { this._floatToggling = false }
    },

  },

}
</script>
<style>
/* =====================================================================
   原 style-4.css（已退役 2026-09）—— 番茄专注条 / 设置中心 / 重复任务弹窗 / 小组件窗口 / 番茄浮窗
   本文件样式（沿用既有类名体系）：
   - 构建产物 A   : .tomato-timer* / .fix1 / .icon-link / .cancel-attach-todo
                            base-modal（.modal-container/.modal-tablecloth/.modal*）
                            设置中心（.setting_tabs/.tab-panel/.form-item*）
                            widget 日历下拉菜单
   - 构建产物 B : 浮窗（.floating/.tomato* 等浮窗体系类）
   ===================================================================== */
/* ===== 自 base.css 迁入（番茄记录 tfr-，内容逐字未改；置于头部以保持原级联顺序 base < 本文件）===== */

/* ==================== 番茄专注记录全屏弹窗（对齐.todo-fc 旧版 .tomato-record[scoped-hash]） ==================== */
.tomato-record { padding: 10px 16px; border-bottom: 1px solid var(--line, #f3f3f3); }

/* ==================== 1. 底部番茄专注条（tomato-timer） ==================== */
/*  */
.tomato-timer {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 100%;
  padding: 0 25px;
  background-color: var(--tomato-bg);
  transition: all var(--dur-fast, .2s);
}
.tomato-timer--work { background-color: var(--danger-soft); }
.tomato-timer--work .tomato-timer__status { color: var(--danger-strong); }
.tomato-timer--rest { background-color: #f6e8d1; }
.tomato-timer__status {
  position: relative;
  z-index: 1;
  max-width: 40%;
  color: var(--brand-dark);
  font-weight: 400;
  font-size: var(--fs-sm);
  line-height: 18px;
  transition: all var(--dur-fast, .2s);
}
.tomato-timer__status > div { display: flex; align-items: center; }
.tomato-timer__status > div:first-of-type { margin-bottom: var(--space-1); }
.tomato-timer__status > div > span { min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tomato-timer__status > div > div:last-of-type { flex-shrink: 0; }
.tomato-timer__actions {
  position: absolute;
  top: 0;
  bottom: 0;
  right: 25px;
  z-index: 3; /* above the centred clock (z2): buttons stay readable even if the clock strip reaches them */
  display: flex;
  align-items: center;
  gap: 8px;
  margin: auto;
}
.tomato-timer__pause {
  height: var(--ctl-h-lg);
  padding: 0 16px;
  border-radius: var(--radius-ctl);
  border: 1px solid var(--line-strong, var(--line));
  background: var(--panel);
  color: var(--text-1);
  font-size: var(--fs-base);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color var(--dur-fast, .15s), color var(--dur-fast, .15s), background-color var(--dur-fast, .15s);
}
.tomato-timer__pause:hover { border-color: var(--brand); color: var(--brand); }
/* ===== Play-button phase colours (owner decision 2026-12-05) =====
   Every fill is pinned at ≥0,2,0 specificity through the `.tomato-bar` ancestor so no other
   single-class rule — ui-system.css's own `.tomato-timer__play { background-color: var(--brand) }`
   being the live example — can out-rank a phase modifier via cascade order again.
   Idle = brand teal (--brand-dark) | focusing = --danger-strong | resting = --tt-rest-accent.
   The :focus/:focus-visible rules intentionally carry NO background-color so a focused button
   keeps its phase fill. */
.tomato-bar .tomato-timer__play { background-color: var(--brand-dark); }
.tomato-bar .tomato-timer__play:hover { background-color: var(--brand-dark); }
.tomato-bar .tomato-timer__play:active { background-color: var(--brand-dark); }
.tomato-bar .tomato-timer__play:focus { outline: 0; box-shadow: 0 0 0 3px var(--brand-focus-ring); }
.tomato-timer__play:before {
  display: block;
  width: 16px;
  height: 16px;
  margin-right: 10px;
  content: "";
  background: currentColor;
  -webkit-mask: url('app://app/assets/img/icon-tomato-timer2.svg') center / contain no-repeat;
  mask: url('app://app/assets/img/icon-tomato-timer2.svg') center / contain no-repeat;
}
/* —— 解绑按钮：11px 图标原本 padding:0，有效命中区不足 12px。
      padding 撑出 ≥24px 命中区（透明背景不改变外观），常态轻微淡化、hover 提升代替常驻 .5 透明。
      (置于 .tomato-timer__time 注释之前：结构守卫测试禁止该注释之后出现 cursor:pointer) —— */
.tb-unlink {
  flex-shrink: 0;
  padding: 7px; /* 7*2 + 11px icon = 25px square hit target */
  cursor: pointer;
  background: none;
  border: none;
  border-radius: var(--radius-sm, 6px);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: .6;
  color: inherit;
  transition: opacity var(--dur-fast, .15s);
}
.tb-unlink:hover { opacity: 1; }
.tb-unlink:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--brand-focus-ring); }
/* Focus active: red state, using the existing semantic danger palette (2026-11-18). */
.tomato-bar .tomato-timer__play--work { background-color: var(--danger-strong); }
.tomato-bar .tomato-timer__play--work:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--danger); }
.tomato-bar .tomato-timer__play--work:hover { background-color: var(--danger); }
.tomato-bar .tomato-timer__play--work:active { background-color: var(--danger-strong); }
/* Rest phase: orange button, accent tier from --tt-rest-accent */
.tomato-bar .tomato-timer__play--rest { background-color: var(--tt-rest-accent); }
.tomato-bar .tomato-timer__play--rest:focus { outline: 0; box-shadow: 0 0 0 3px rgba(254,153,51,.25); }
.tomato-bar .tomato-timer__play--rest:hover { background-color: #f49033; }
.tomato-bar .tomato-timer__play--rest:active { background-color: #ea8633; }
/* ===== W23：主界面白噪音入口（完整形态 only；chips 上弹，形态对齐浮窗 tf-noise） ===== */
.tb-noise { position: relative; display: inline-flex; }
.tb-noise-toggle {
  display: inline-flex; align-items: center; gap: 5px;
  height: 24px; padding: 3px 8px; cursor: pointer;
  background: none; border: 1px solid transparent; border-radius: var(--radius-ctl);
  color: inherit; font-size: var(--fs-sm, 12px); line-height: 1.4;
  opacity: .75; transition: opacity var(--dur-fast, .15s), background var(--dur-fast, .15s);
}
.tb-noise-toggle:hover, .tb-noise-toggle.on { opacity: 1; background: var(--hover-bg, rgba(0,0,0,.05)); }
.tb-noise-toggle:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--brand-focus-ring); }
.tb-noise-note { font-style: normal; }
.tb-noise-cur { max-width: 72px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.tb-noise-pop {
  position: absolute; right: 0; bottom: calc(100% + 8px); z-index: 30;
  min-width: 132px; padding: 6px;
  background: var(--panel, #fff); border: 1px solid var(--line, #e4e7ed); border-radius: var(--radius-md, 8px);
  box-shadow: var(--shadow-pop);
}
.tb-noise__item {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  width: 100%; padding: 6px 10px; cursor: pointer; text-align: left;
  background: none; border: 0; border-radius: var(--radius-sm, 6px);
  color: var(--text-1, #333); font-size: var(--fs-sm, 12px); line-height: 1.4;
}
.tb-noise__item:hover { background: var(--hover-bg, rgba(0,0,0,.05)); }
.tb-noise__item.on { color: var(--brand); font-weight: 500; }
.tb-noise__tick { font-style: normal; }
html[data-theme="dark"] .tb-noise-pop { background: var(--panel); border-color: var(--line); }

/* 大号青色计时数字：纯展示（番茄无暂停语义，129 行注释），不响应指针 */
/* The opaque bar-coloured backing (light: --tomato-bg / dark: --panel, matching the live bar
   fill in every theme) + side padding let the clock slide over the truncated status text at
   920–1040px without any glyph mixing. */
.tomato-timer__time {
  color: var(--brand-dark);
  font-weight: 600;
  font-size: 26px;
  line-height: 42px;
  padding: 0 16px;
  background-color: var(--tomato-bg);
  transition: all var(--dur-fast, .2s);
  font-variant-numeric: tabular-nums;
  letter-spacing: 1px;
  pointer-events: none;
}
.tomato-timer__time--rest { color: #f93; }
/* ====== 设计稿精确布局 ====== */
/* The bar's full 72px geometry lives HERE only since 2026-12-05 (the old inline height/flex
   style on the root and the 40px slim variant are gone — one identical bar on every route). */
.tomato-bar.tomato-timer {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 72px;
  flex: 0 0 72px;
  min-height: 0;
  padding: 0 25px;
  background-color: var(--tomato-bg);
  transition: all var(--dur-fast, .2s);
  overflow: visible;
}
.tomato-timer--rest { background-color: #f6e8d1; }
.tomato-timer__status {
  position: relative; z-index: 1; max-width: 42%; min-width: 0;
  color: var(--brand-text); font-weight: 400; font-size: var(--fs-sm); line-height: 18px;
}
.tomato-timer__status .tb-row {
  display: flex; align-items: center; gap: var(--space-1); min-width: 0;
}
.tomato-timer__status .tb-row span:first-child {
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.tomato-timer__status .tb-row + .tb-row { margin-top: 5px; }
/* moved verbatim from the old inline style on the harvest row, so the 1040px compaction can
   lower the gap without an !important (display/align still come from the .tb-row base rule) */
.tomato-timer__status .tb-row--harvest { gap: 8px; }
/* Centred clock sits ABOVE the status text (z1) but BELOW the action buttons (z3): when the
   window is 920–1040px wide with the edit panel open, the clock can reach the truncated status
   tail — its opaque bar-coloured background (see .tomato-timer__time) covers the tail cleanly
   instead of mixing glyphs, and the buttons always stay readable/clickable. */
.tomato-timer__center {
  position: absolute; top: 0; bottom: 0; right: 0; left: 0;
  z-index: 2;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  pointer-events: none;
}
.tomato-timer__center > * { pointer-events: auto; }
.tomato-timer__time {
  color: var(--brand-dark); font-weight: 600; font-size: 26px; line-height: 42px;
  font-variant-numeric: tabular-nums;
}
.tomato-timer__time--rest { color: var(--tt-rest-accent); }
.tomato-timer__play {
  min-width: 138px; height: var(--ctl-h-lg); padding: 0 16px;
  color: #fff; font-weight: 400; font-size: var(--fs-lg); line-height: 21px;
  white-space: nowrap;
  border: none; border-radius: var(--radius-ctl); transition: all var(--dur-fast, .2s);
  display: flex; align-items: center; justify-content: center; gap: 8px;
}
/* [2026-12-05] the .tomato-bar--slim variant rules are gone with the slim mode itself; the
   dead html[data-theme=dark] .tomato-bar.running rule (no .running class was ever on the
   root) is gone too. */
html[data-theme="dark"] .tomato-bar { background: var(--panel); }
/* 番茄计时数字:--brand-dark 暗底对比不足 */
html[data-theme="dark"] .tomato-timer__time { color: var(--brand-bright, #35c2ae); }
/* dark bar fill is --panel (html[data-theme=dark] .tomato-bar above) — the clock backing follows it */
html[data-theme="dark"] .tomato-timer__time { background-color: var(--panel); }
/* 休息态暗色:米黄底/橙字在暗底刺眼,沿用 --work 暗色思路 -- 暖色低透明底 + 提亮暖橙文字 */
html[data-theme="dark"] .tomato-timer--rest { background-color: rgba(254, 153, 51, .12); }
html[data-theme="dark"] .tomato-timer__time--rest { color: #ffb066; }
@media (max-width: 1040px) {
  .tomato-bar.tomato-timer { padding: 0 12px; }
  .tomato-timer__status { max-width: 35%; font-size: 12px; }
  /* same specificity as the base .tb-row--harvest rule, declared later — no !important needed */
  .tomato-timer__status .tb-row--harvest { gap: 4px; }
  .tb-noise-cur { display: none; }
  .tb-float-toggle span { display: none; }
  .tomato-timer__actions { right: 12px; gap: 6px; }
  .tomato-timer__play { min-width: 102px; height: var(--ctl-h-lg); padding: 0 12px; font-size: 14px; }
  .tomato-timer__pause { height: var(--ctl-h-lg); padding: 0 10px; font-size: 13px; }
}
@media print {
  .tomato-timer { display: none; }
}
</style>
