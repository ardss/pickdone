<template>

  <div class="tomato-panel">
    <header>
      <b><i class="ico" style="--ico:url('app://app/assets/img/icon-tomato-timer2.svg');width:16px;height:16px"></i> {{ $t('statsD.TomatoPanel.title') }}</b>
      <span class="tp-count">{{ $t('statsD.TomatoPanel.today', { n: s.todayTomatoCount||0 }) }}</span>
      <span class="ml-auto"></span>
      <button class="mini" @click="openFloatWindow" :title="$t('statsD.TomatoPanel.floatTitle')">{{ $t('statsD.TomatoPanel.float') }}</button>
      <button class="mini close-x" :aria-label="$t('statsE.SettingsModal.closeBtn')" @click="closePanel"></button>
    </header>
    <!-- Remote running focus (LAN sync announce, display-only): click opens the linked todo.
         [UX-audit] a missing deviceName used to leak the raw deviceId into the chip; a neutral
         label key renders instead (statsD.TomatoPanel.unknownDevice — pending locale entry). -->
    <div v-if="remoteRun" class="tp-remote" role="button" tabindex="0"
         :title="$t('statsD.TomatoPanel.remoteRunningTip')"
         @click="openRemoteTodo" @keydown="onRemoteKey">
      <i class="ico" style="--ico:url('app://app/assets/img/icon-tomato-timer2.svg');width:12px;height:12px"></i>
      {{ $t('statsD.TomatoPanel.remoteRunning', { name: remoteRun.deviceName || $t('statsD.TomatoPanel.unknownDevice'), time: remoteClock }) }}
    </div>
    <div class="ring-wrap">
      <svg viewBox="0 0 120 120" class="ring">
        <circle cx="60" cy="60" r="52" class="ring-bg"/>
        <circle cx="60" cy="60" r="52" class="ring-fg" :class="{rest:isRest}"
                stroke-dasharray="326.7" :stroke-dashoffset="326.7*(1-percent/100)" stroke-linecap="round"/>
      </svg>
      <div class="ring-center">
        <div class="phase">{{isRest?$t('statsD.TomatoPanel.phaseRest'):(isWork?$t('statsD.TomatoPanel.phaseWork'):$t('statsD.TomatoPanel.phaseIdle'))}}</div>
        <div class="clock">{{clock}}</div>
      </div>
    </div>
    <div class="cfg-row"><span>{{ $t('statsD.TomatoPanel.focusMinutes') }}</span><el-input-number size="small" :model-value="s.tomatoTime||25" :min="5" :max="180" @change="v=>commitPatch({tomatoTime:v})"/></div>
    <div class="cfg-row"><span>{{ $t('statsD.TomatoPanel.restMinutes') }}</span><el-input-number size="small" :model-value="s.restTime||5" :min="1" :max="60" @change="v=>commitPatch({restTime:v})"/></div>
    <!-- [Removed enableCompleteAudio dropdown]: no playback logic ever reads the tomato store key it wrote (the actual completion sound uses
         settings.completeSound), making it dead UI duplicating the Settings page; the effective completion sound is changed under Settings -> Pomodoro -->
    <section class="tp-records">
      <!-- [A15 fix] the header count is the TRUE total again (the A14 interim fix had pinned it to
           the 6-row window: 9 records read as 6 in the header); overflow beyond the 6 shown rows gets an
           explicit "+N more" row (same pattern as TodoItem's tag chips) so nothing is silently capped -->
      <header>{{ $t('statsD.TomatoPanel.todayRecords') }} <em>{{ $t('statsD.TomatoPanel.countN', { n: todayRecords.length }) }}</em></header>
      <div v-for="r in shownRecords" :key="r.tomatoId" class="rec-row">
        <app-icon :name="r.succeed ? 'check' : 'x'" :size="12" :style="{ color: r.succeed ? 'var(--brand)' : 'var(--danger)' }"/>
        <span class="rf">{{r.focus||$t('statsD.TomatoPanel.freeFocus')}}</span>
        <span class="rd">{{ $t('statsD.TomatoPanel.minutesN', { n: r.focusDuration }) }}</span>
        <time>{{dfmt(r.endTime)}}</time>
      </div>
      <div v-if="hiddenRecords" class="rec-row rec-row--more">{{ $t('statsD.TomatoPanel.moreRecords', { n: hiddenRecords }) }}</div>
      <div v-if="!todayRecords.length" class="empty-tip">{{ $t('statsD.TomatoPanel.emptyTip') }}</div>
    </section>
  </div>
</template>

<script lang="ts">
/** Full pomodoro settings panel (opened via shortcut / the ⚙ on the bottom bar): ring timer / duration config / today's records / float window */
import {dayjs, FMT } from '../utils/core.js'
import { hiddenCount } from '../utils/limits.js' // [A15] "+N more" overflow count
import { formatMMSS } from '../utils/tomatoShared.js'
import { remainSecOfAnnounce } from '../store/helpers/tomatoAnnounceShared.js'
import { remainingSecOfState } from '../store/tomato.js'
import { pruneRemoteAnnounces } from '../store/tomatoAnnounce.js'
import store from '../store/index.js'
import { roleButtonActivate } from '../utils/roleButtonKey.js' // [maint/d23 FIX-3b a11y sweep] Space joins Enter

export default {
  name: 'TomatoPanel',
  data () { return { remaining: 1500, nowTs: Date.now() } },
  computed: {
    s () { return this.$store.state.tomato },
    /** Remote running focus (live cross-device announce) — display-only chip source. */
    remoteRun () { return this.$store.getters['tomatoAnnounce/primaryRunning'] },
    remoteClock () { return formatMMSS(remainSecOfAnnounce(this.remoteRun, this.nowTs)) },
    isWork () { return this.s.status === 'startTomatoTime' },
    isRest () { return this.s.status === 'startRestTime' },
    percent () {
      const total = (this.isRest ? this.s.restTime : this.s.tomatoTime) * 60 || 1
      return Math.min(100, Math.round((1 - this.remaining / total) * 100))
    },
    clock () {
      // floor semantics consistent across the whole chain: remainSecOf/TomatoBar/float window (the old ceil was off by 1 second: bar showed 24:59 while the panel showed 25:00)
      const n = Math.max(0, Math.floor(this.remaining))
      return formatMMSS(n)
    },
    todayRecords () {
      // [maint/d23 FIX-3b] the day key must derive from a REACTIVE timestamp (the 500ms tick data
      // field `nowTs`), not a bare dayjs() call with zero reactive dependencies — after midnight
      // the panel kept listing yesterday's records until an unrelated re-render.
      const key = dayjs(this.nowTs || Date.now()).format(FMT.date)
      return this.$store.getters['tomato/recordsByDate'].get(key) || []
    },
    /* [A14 fix → A15] the rendered window stays capped at 6 rows, but the header count now uses
       the TRUE total and the overflow gets an explicit "+N more" row */
    shownRecords () {
      return this.todayRecords.slice(0, 6)
    },
    hiddenRecords () { return hiddenCount(this.todayRecords.length, 6) }
  },
  mounted () {
    this.recalc()
    this._iv = setInterval(() => this.recalc(), 500)
  },
  beforeUnmount () { clearInterval(this._iv) },
  methods: {
    dfmt (ts) { return dayjs(ts).format(FMT.time) },
    /* [maint/d23 FIX-3b a11y sweep] remote chip is role="button": Space joins Enter */
    onRemoteKey: roleButtonActivate(function () { this.openRemoteTodo() }),
    /* J4 (2026-10-22 journey audit): the steppers used to raw-commit tomato/patch, updating ONLY
       the transient tomato runtime blob. The settings ledger (SettingsModal display, the synced
       settings blob, the db mirror and config.json) stayed stale — the panelSyncHint tip promises
       与番茄面板实时同步, and the panel's value was silently reverted by the settings ledger's
       restore mirror on the next boot (live-verified). Route through the canonical settings/update
       writer: it mirrors the duration keys back down into tomato/patch, so the running countdown
       still updates AND every ledger agrees. */
    commitPatch (p) { store.dispatch('settings/update', p) },
    /** Open the remote focus's linked todo (display-only: never starts/stops anything).
     *  P2 (2026-09-19 UX review): an absent/deleted (tombstoned) todo must not click-fail
     *  silently — toast "task not on this device" instead of a silent no-op. */
    openRemoteTodo () {
      const id = this.remoteRun && this.remoteRun.attachTodoId
      const row = id ? (this.$store.state.todo.todoList || []).find(t => t && t.taskId === id && !t.delete) : null
      if (row) store.commit('ui/openEdit', row)
      else if (this.$message) this.$message.warning(this.$t('statsD.TomatoPanel.remoteTodoMissing'))
    },
    openFloatWindow () {
      // Use the main process frameless float window (same channel as the Settings page toggle) instead of a plain window.open popup
      if (window.todoAPI && window.todoAPI.showTomatoFloat) window.todoAPI.showTomatoFloat()
      store.commit('ui/toggleTomatoPanel', false)
    },
    recalc () {
      this.nowTs = Date.now() // remote chip countdown re-derives from the wall clock
      // P1-6 (2026-09-19 UX review): the store getter caches on state, and Date.now() inside it is
      // not reactive — a peer that crashed mid-focus left a ghost chip. This 500ms tick dispatches
      // the store's prune so expired announces drop from the chip without a fresh sync event.
      // maint/d11-r4: shared helper (was a character-twin of TomatoFloatPage's inline copy).
      pruneRemoteAnnounces(store)
      this.remaining = remainingSecOfState(this.s, this.nowTs)
    },
    closePanel () { store.commit('ui/toggleTomatoPanel', false) }
  },

}
</script>
<style>
/* Remote running focus chip (LAN sync announce, display-only) */
.tp-remote { display: flex; align-items: center; gap: 5px; font-size: var(--fs-xs); color: var(--brand); background: var(--brand-light); border-radius: var(--radius-sm); padding: 3px 8px; margin-bottom: 6px; cursor: pointer; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tp-remote:hover { filter: brightness(0.97); }
.tp-remote:focus-visible { outline: 2px solid var(--brand); outline-offset: -1px; }
/* [A15] the "+N more" overflow row (dimmed, non-interactive info row under the 6 shown records) */
.rec-row--more { color: var(--text-dim); font-size: var(--fs-xs); }
</style>
