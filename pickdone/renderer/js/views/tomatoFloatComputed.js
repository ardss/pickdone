/** Extracted computed map for TomatoFloatPage (structure-size ratchet): pure derivations
 *  over the component instance (this.st / this.remaining / this.now / this.abandoning).
 *  Spread into the component's computed via ...tomatoFloatComputed. Behavior-identical. */
import { formatMMSS, focusedElapsedSec, focusedMinutesText } from '../utils/tomatoShared.js'
import { NOISES } from '../utils/mediaRegistry.js'
import { remainSecOfAnnounce } from '../store/helpers/tomatoAnnounceShared.js'

export const tomatoFloatComputed = {
    working () { return !!(this.st && this.st.status === 'startTomatoTime') },
    resting () { return !!(this.st && this.st.status === 'startRestTime') },
    /** Remote running focus (live announce) — touches this.st so the 1s refresh re-derives it. */
    remoteRun () { void this.st; return this.$store.getters['tomatoAnnounce/primaryRunning'] },
    remoteClock () { void this.st; return formatMMSS(remainSecOfAnnounce(this.$store.getters['tomatoAnnounce/primaryRunning'])) },
    clock () {
      if (this.remaining == null) return '--:--'
      return formatMMSS(this.remaining)
    },
    /* J3 (2026-10-22 journey audit): the old ❚❚ glyph promised a pause that does not exist
       (pomodoro has no pause — user-finalized); the running knob's real action is the give-up
       confirm, so it wears a stop glyph. ▶ stays the idle "start" affordance. */
    knobIcon () { return (this.working || this.resting) ? '■' : '▶' },
    // A13: formula single-sourced in utils/tomatoShared.js focusedMinutesText
    focusedMinText () {
      const s = this.st
      if (!this.working || !s || !s.startedAt) return '0'
      return focusedMinutesText(s.startedAt)
    },
    /* During abandon confirm the big digits switch to a forward-counting "focused for" —
       the user's decision quantity shown as live data instead of static small text */
    displayClock () {
      if (this.abandoning && this.working && this.st && this.st.startedAt) {
        return formatMMSS(focusedElapsedSec(this.st.startedAt, this.now))
      }
      return this.clock
    },
    phaseText () {
      if (this.abandoning && this.working) return this.$t('statsB.TomatoFloatPage.focusMinShort', { n: this.focusedMinText })
      if (this.working) return this.$t('statsP.TomatoFloatPage.phaseFocus')
      if (this.resting) return this.$t('statsP.TomatoFloatPage.phaseRest')
      return this.$t('statsP.TomatoFloatPage.phaseReady')
    },
    /* Ring arc remaining ratio 0-100 (ready = full ring); pathLength=100 draws directly by percentage */
    ringPct () {
      const s = this.st || {}; if (this.remaining == null) return 100 // [w19] same first-frame null guard as clock() — a starting pomodoro used to flash an empty 0% ring
      if (this.working) {
        const total = (s.tomatoTime || 25) * 60
        return Math.max(0, Math.min(100, this.remaining / total * 100))
      }
      if (this.resting) {
        const total = (s.restTime || 5) * 60
        return Math.max(0, Math.min(100, this.remaining / total * 100))
      }
      return 100
    },
    /* Idle (ready) state: the ✕ corner button closes the floater — nothing to reset at a full ring */
    isIdle () { return !!(this.st && this.st.status === 'default') },
    /* Ready = menu footer is "start now"; running = footer is "clear attachment" */
    canPickTask () { return this.isIdle },
    /* Today's pomodoro beads: done = completed today, total = daily target (capped 8–12 to prevent overflow) */
    beadsDone () { return Math.min(this.st ? (this.st.todayTomatoCount || 0) : 0, this.beadsTotal) },
    beadsTotal () {
      const target = (this.$store.state.settings && this.$store.state.settings.dailyTomatoTarget) || 8
      return Math.min(Math.max(Number(target) || 8, 1), 12)
    },
    /* [W72-F1] beads stay capped at 12 (layout), but the overflow must stay visible: a target > 12
       with done >= 12 rendered a full row = "goal reached" while TomatoBar's counter is uncapped.
       Numeric, glyph-free format so no i18n key is needed. */
    beadsOverflow () {
      const raw = this.st ? (this.st.todayTomatoCount || 0) : 0
      const target = (this.$store.state.settings && this.$store.state.settings.dailyTomatoTarget) || 8
      return (Number(target) > this.beadsTotal && raw >= this.beadsTotal) ? `${this.beadsTotal}+` : ''
    },
    attachName () { return (this.st && this.st.attachTodo) ? this.st.attachTodo.taskContent : '' },
    /* White noise sound list: first item = no playback (''), shared with the main window's settings.whiteNoiseAudio */
    noiseChips () {
      return [{ id: '', label: this.$t('statsB.TomatoFloatPage.noiseNone') }]
        .concat(NOISES.map(n => ({ id: n.id, label: this.$t(n.labelKey) })))
    },
    noiseCurrent () { return (this.$store.state.settings.whiteNoiseAudio || '') },
    /* Today's todo candidates (same pool as TomatoBar.attachCandidates). D14-A7: shared builder so
    the slice cap and the truncation notice read the same pool. W9 (2026-10-26): the pool is a computed Array — tasks/tasksTruncated below read it as a property; a method-style call crashed the ⋮ task menu render with "not a function". */
    taskPool () {
      const root = this.$store.state.todo || {}
      let list = (root.views && root.views.todayTodoList) || []
      if (!list.length) {
      // F4: compare against t.dayStart (store/todo.js caliber); the old 8-digit `YYYYMMDD` never equaled it.
      // W90 F1: read the store's reactive todayTimestamp (maintained + dirt-checked by store/todo.js) with the wall-clock fallback — a non-reactive dayjs() call stayed on yesterday after midnight.
        const today = root.todayTimestamp || (window.dayjs ? +window.dayjs().startOf('day') : 0)
        list = (root.todoList || []).filter(t => t && !t.delete && t.dayStart === today)
      }
      return list.filter(t => t && !t.complete)
    },
    tasks () {
      return this.taskPool.slice(0, 30)
    },
    /* D14-A7: was the pool bigger than the 30-item render cap? Drives the truncation notice. W9: property access, same mis-invocation trap as tasks() above */
    tasksTruncated () {
      return this.taskPool.length > 30
    }
}
