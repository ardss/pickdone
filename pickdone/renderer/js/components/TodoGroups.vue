<template>

  <div class="td-groups">
    <div v-if="!hasAny" class="empty-state">
      <img src="app://app/assets/img/todo-list-empty.svg" alt="" draggable="false">
      <p>{{emptyText || $t('statsH.TodoGroups.empty')}}</p>
      <button type="button" class="mini primary empty-cta-btn" @click="focusQuickAdd">{{ $t('statsC.TodoBox.emptyCreate') }}</button>
    </div>
    <section v-for="g in groups.filter(x=>x.todos.length||!x.hideEmpty)" :key="g.key" class="tg-group">
      <header class="tg-head" role="button" tabindex="0"
              :aria-expanded="isOpen(g.key, g) ? 'true' : 'false'" :aria-label="$t('statsH.TodoGroups.toggleGroup', { label: g.label })"
              @click="toggle(g.key, g)" @keydown="onHeadKey(g, $event)">
        <i class="arrow" :class="{open:isOpen(g.key, g)}" aria-hidden="true"><svg viewBox="0 0 256 512"><path fill="currentColor" d="M143 352.3L7 216.3c-9.4-9.4-9.4-24.6 0-33.9l22.6-22.6c9.4-9.4 24.6-9.4 34 0l96.4 96.4 96.4-96.4c9.4-9.4 24.6-9.4 34 0l22.6 22.6c9.4 9.4 9.4 24.6 0 33.9l-136 136c-9.2 9.4-24.4 9.4-33.8 0z"/></svg></i>
        <h3 :class="{brand:g.brand}">{{g.label}}</h3>
        <span v-if="weekLabel(g)" class="tg-week">{{weekLabel(g)}}</span>
        <em v-if="g.count!=null">{{g.count}}</em>
      </header>
      <transition name="collapse"
                  @before-enter="colBeforeEnter" @enter="colEnter" @after-enter="colAfterEnter"
                  @before-leave="colBeforeLeave" @leave="colLeave" @after-leave="colAfterLeave">
        <div v-show="isOpen(g.key, g)" class="tg-body">
          <transition-group name="listfade" tag="div">
            <todo-item v-for="t in g.todos" :key="t.taskId" :todo="t" :group-key="g.key"
                       :show-date-badge="showDateBadge" :query="query" :project-badge="projectBadge"/>
          </transition-group>
        </div>
      </transition>
    </section>
  </div>
</template>

<script lang="ts">
/** Grouped list -- group header style aligned with the project baseline (▾ Today Thu 13) */
import TodoItem from './TodoItem.vue'
import { dayjs, rangeDays } from '../utils/core.js'
import { dayShift } from '../utils/todayBounds.js'
import { roleButtonActivate } from '../utils/roleButtonKey.js' // [A9] Space+Enter button activation

// [component-fixes] pure-start (extracted verbatim by tests/component-fixes-renderer.test.mjs)
/** Drop stale persisted fold keys: an `expired-<dayStartTs>` key whose timestamp is before today's
 *  start can never match a group again (the timestamp drifts daily) and would accumulate forever
 *  in settings.foldedTodoList. Non-expired keys pass through untouched. */
function pruneExpiredFoldKeys (list, cutoff) {
  // 2026-09-12 fix: the original version pruned ALL expired-* keys before today, which made it
  // impossible to collapse recent expired groups (toggle added the key → prune immediately
  // removed it → group stayed expanded forever).
  // [D17-DOM4] fix: the grace is NOT a fixed 7 days — the cutoff is derived from the SAME
  // window the today view renders (settings.expiredUncompletedTodoRange, default 30d). A
  // fixed 7-day grace killed the collapse toggles of 8-30-day-old groups (key pruned while
  // the view still rendered the group → toggle flipped visually then re-expanded). Keys older
  // than the active window can never be re-minted by the view and are stale enough to drop.
  // The cutoff is computed by the caller via dayShift (calendar-day primitive) so this
  // pure block stays dependency-free for the verbatim test extraction.
  return (list || []).filter(k => {
    const s = String(k)
    return !(s.startsWith('expired-') && Number(s.slice('expired-'.length)) < cutoff)
  })
}
// [component-fixes] pure-end

export default {
  name: 'TodoGroups',
  components: { TodoItem },
  props: {
    groups: { type: Array as any, required: true },
    showDateBadge: { type: Boolean, default: true },
    query: { type: String, default: '' },
    emptyText: { type: String, default: '' },
    // Opt-in project badge on rows (today view only; other TodoGroups consumers keep the default off)
    projectBadge: { type: Boolean, default: false }
  },
  data () {
    return {
      // [UX 2026-10-21] session-local toggles for default-collapsed groups (today page overdue
      // days): they start FOLDED each session - overdue stays visible at a glance via the
      // collapsed header count but no longer sinks today tasks below screenfuls of past days.
      // Deliberate expands are not persisted: an overdue day is ephemeral, and the persisted
      // foldedTodoList machinery (prune cutoffs, other views) stays untouched.
      sessionFold: {}
    }
  },
  computed: {
    folded () { return this.$store.state.settings.foldedTodoList },
    hasAny () { return this.groups.some(g => g.todos.length) }
  },
  methods: {
    focusQuickAdd () {
      window.dispatchEvent(new CustomEvent('todo:focus-quickadd'))
    },
    isOpen (key, g) {
      if (g && g.defaultFold) return this.sessionFold[key] === true
      return !this.folded.includes(key)
    },
    toggle (key, g) {
      if (g && g.defaultFold) { this.sessionFold[key] = !this.sessionFold[key]; return }
      const next = this.folded.includes(key) ? this.folded.filter(k => k !== key) : [...this.folded, key]
      // Persist only still-matchable keys: the prune cutoff follows the active expired window
      // (expiredUncompletedTodoRange), so a key stays alive exactly as long as the today view
      // can still render its group (was a fixed 7-day grace — broke 8-30d collapse toggles)
      const range = rangeDays(this.$store.state.settings.expiredUncompletedTodoRange, 30)
      const list = pruneExpiredFoldKeys(next, dayShift(+dayjs().startOf('day'), -range))
      this.$store.commit('settings/updateSettings', { foldedTodoList: list })
    },
    /* [D17-DOM4] ARIA button pattern on the group header: Space joins Enter as activation keys */
    onHeadKey (g, e) { roleButtonActivate(() => { this.toggle(g.key, g) }).call(this, e) },
    weekLabel (g) {
      // "Today Thu"-style sub-label (reuses DayDateStrip's weekday keys)
      if (!g.weekOf) return ''
      return this.$t('statsD.DayDateStrip.wd' + dayjs(g.weekOf).day())
    },
    /** Group collapse/expand: JS hooks write explicit heights so the CSS height transition actually fires
     *  (the old name="collapse" only has Vue2 class hooks; under Vue3 no attribute changes at all, leaving just idle delay).
     *  The target height must be written inside rAF: writing it in the same frame as the start state skips style calculation and the animation jumps */
    colBeforeEnter (el) { el.style.height = '0'; el.style.opacity = '0' },
    colEnter (el) {
      requestAnimationFrame(() => { el.style.height = el.scrollHeight + 'px'; el.style.opacity = '1' })
    },
    colAfterEnter (el) { el.style.height = ''; el.style.opacity = '' },
    colBeforeLeave (el) { el.style.height = el.scrollHeight + 'px' },
    colLeave (el) {
      requestAnimationFrame(() => { el.style.height = '0'; el.style.opacity = '0' })
    },
    colAfterLeave (el) { el.style.height = ''; el.style.opacity = '' }
  },

}
</script>
<style>.tg-week { color: var(--text-2, #5f6368); font-size: var(--fs-base); }
</style>
