<template>

  <main style="display:contents">
    <h1 class="sr-only">{{ $t('app.name') }}</h1>
  <div class="app-shell" :class="{'app-shell--tomato': tomatoVisible}">
    <div class="sr-only" aria-live="polite" role="status">{{ announce }}</div>
    <win-controls/>
    <side-nav/>
    <section class="main-col">
      <!-- Owner report 2026-12-05: on the Today page the time rail runs the full height of the
           column, so quick add belongs to the list column next to it (rendered by TodayView). The
           shell row stays there only for the collapsed-edit-panel expand button. -->
      <div class="view-head" v-if="showQuickAdd && (!isToday || (editVisible && editCollapsed))">
        <quick-add v-if="!isToday" class="qa-wrap"/>
        <!-- Right-panel expand button (the old collapsed thin strip ep-rail moved here; Notion/Linear-style top-right panel toggle) -->
        <button v-if="editVisible && editCollapsed" class="view-more-btn ep-expand" :title="$t('statsH.layout.expandEditPanel')" :aria-label="$t('statsH.layout.expandEditPanel')" @click="$store.commit('ui/expandEdit')">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M10 3.5 L5 8 L10 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <!-- The Today page's ⋮ sits at the right end of the view-switch row (TodayView); other routes keep it at the header's right edge -->
        <view-more-menu v-if="!isToday"/>
      </div>
      <div class="main-scroll">
        <router-view/>
      </div>
      <tomato-bar v-if="tomatoVisible"/>
      <tomato-panel v-if="$store.state.ui.tomatoPanelVisible"/>
      <tomato-abandon-modal v-if="$store.state.ui.tomatoAbandonVisible"/>
        <task-account-modal/>
      <tomato-focus-record v-if="$store.state.ui.tomatoFocusRecordVisible"/>
    </section>
    <edit-panel v-if="editVisible && !editCollapsed"/>
    <context-menu-host/>
    <repeat-modal v-if="$store.state.ui.showRepeatModalFor"/>
    <repeat-delete-modal v-if="$store.state.ui.showRepeatDeleteConfirm"/>
    <settings-modal v-if="$store.state.ui.showSettingsModal"/>
    <feedback-modal v-if="$store.state.ui.showFeedbackModal"/>
    <onboarding/>
  </div>
  </main>
</template>

<script lang="ts">
/** Three-column main layout: sidebar | main content area (quick add + views + tomato focus bar) | right edit panel (when selected) */
import SideNav from './components/SideNav.vue'
import { navKeyOfRoute } from './views/registry.js'
import EditPanel from './components/EditPanel.vue'
import TomatoAbandonModal from './components/TomatoAbandonModal.vue'
import TomatoBar from './components/TomatoBar.vue'
import QuickAdd from './components/QuickAdd.vue'
import TomatoPanel from './components/TomatoPanel.vue'
import TomatoFocusRecord from './components/TomatoFocusRecordModal.vue'
import TaskAccountModal from './components/TaskAccountModal.vue'
import WinControls from './components/WinControls.vue'
import { installCaptureDrop } from './utils/captureDrop.js'
import ViewMoreMenu from './components/ViewMoreMenu.vue'
import ContextMenuHost from './components/ContextMenuHost.vue'
import RepeatModal from './components/RepeatModal.vue'
import RepeatDeleteModal from './components/RepeatDeleteModal.vue'
import SettingsModal from './components/SettingsModal.vue'
import FeedbackModal from './components/FeedbackModal.vue'
import Onboarding from './components/Onboarding.vue'

export default {
  name: 'AppLayout',
  components: { SideNav, EditPanel, TomatoBar, TaskAccountModal, TomatoAbandonModal, QuickAdd, TomatoPanel, TomatoFocusRecord, WinControls, ViewMoreMenu, ContextMenuHost, RepeatModal, RepeatDeleteModal, SettingsModal, FeedbackModal, Onboarding },
  data () { return { announce: '' } },
  methods: {
    announceMsg (m) {
      this.announce = ''
      this.$nextTick(() => { this.announce = m })
    },
    // [w7] resize tracking while the panel is visible — _preEditWidth follows the LATEST
    // pre-open width so closing the panel never undoes a manual resize made while it was open.
    // [W41-F1] skip tracking while inside the auto-widen settle window (_isSelfWidenWindow):
    // ensureWindowWidth's own resize events used to overwrite _preEditWidth with the WIDENED
    // width, so the close-restore hit the main process as a no-op (window stayed widened).
    _attachPreWidthResize () {
      if (!this._onPreWidthResize) {
        this._onPreWidthResize = () => {
          clearTimeout(this._preWidthTimer)
          this._preWidthTimer = setTimeout(() => {
            if (this._preEditWidth == null) return
            if (this._isSelfWidenWindow()) return
            this._preEditWidth = window.innerWidth
          }, 150)
        }
      }
      window.addEventListener('resize', this._onPreWidthResize)
    },
    // [W41-F1] the auto-widen settle window (armed by the visible watcher around ensureWindowWidth):
    // a resize landing inside it is the app's own widening, not the user's.
    _isSelfWidenWindow () {
      return Date.now() < (this._widenGuardUntil || 0)
    },
    _detachPreWidthResize () {
      clearTimeout(this._preWidthTimer)
      if (this._onPreWidthResize) window.removeEventListener('resize', this._onPreWidthResize)
    }
  },
  computed: {
    /** Navigation key for the current route (activeNav can be stale on direct URL entry/refresh; visibility is always decided by the route) */
    routeNav () {
      const name = this.$route && this.$route.name
      if (name === 'todo-list-category' || name === 'todo-list-tag') return 'category'
      if (name === 'todo-list-filter') return 'filter' // The filter page doesn't show the quick-add bar (creation results can't be guaranteed to match the conditions)
      return navKeyOfRoute(name) || ''
    },
    showQuickAdd () {
      // Reference: list views have a quick-add bar on top; stats/search/calendar pages don't. The filter page also hides it: creation results can't be guaranteed to match the filter conditions — a context-free entry.
      // [UX-audit row 1] completed / recycle-bin / habit hide it too: a quick-added task lands on
      // "today + uncategorized" (utils/quickAddDate.js), which none of those pages display — the
      // bar there read as a broken no-op ("created nothing"). Project pages keep it (the entry is
      // assigned to the open project), category/tag/todo-box keep it (the task is visible there).
      return !['statistics', 'calendar', 'search', 'filter', 'completed', 'recycleBin', 'habit'].includes(this.routeNav)
    },
    editVisible () { return this.$store.state.ui.rightSidebarTodoEdit.visible },
    editCollapsed () { return this.$store.state.ui.rightSidebarTodoEdit.collapsed },
    isToday () { return this.$route.name === 'todo-list-today' },
    /** The bottom focus bar is a permanent shell element (owner decision 2026-12-05): it renders
     *  on every route in the same full 72px form — no per-route/slim variants any more. Kept as a
     *  computed so the template bindings (.app-shell--tomato / v-if) stay valid. */
    tomatoVisible () { return true }
  },

  watch: {
    // [F4] .main-scroll is a persistent container shared by all routes — without a reset, a
    // view left scrolled carries its scroll position into the next view. Zero it on every
    // navigation (the paper-plane animation only READS .main-scroll at play time, so the
    // read path is untouched).
    $route () {
      const sc = this.$el && this.$el.querySelector ? this.$el.querySelector('.main-scroll') : null
      if (sc) sc.scrollTop = 0
    },
    // When the edit panel opens, ensure the window is wide enough for sidebar 250 + edit 335 + content 640 (auto-widen)
    '$store.state.ui.rightSidebarTodoEdit.visible' (v) {
      if (!window.todoAPI) return
      // D6-F9: the auto-widen to 1225 used to be one-way — remember the pre-open width and
      // restore it when the panel closes (restore handler shrinks only if the window grew)
      if (v) {
        if (this._preEditWidth == null) this._preEditWidth = window.innerWidth
        this._attachPreWidthResize()
        window.todoAPI.ensureWindowWidth(1225)
        // [W41-F1] arm the auto-widen settle window: the resize events the ensure call fires are
        // the app's own widening — the tracker must not adopt the widened width as _preEditWidth
        this._widenGuardUntil = Date.now() + 1500
      } else {
        this._widenGuardUntil = 0
        this._detachPreWidthResize()
        if (this._preEditWidth != null) {
          const w = this._preEditWidth
          this._preEditWidth = null
          if (window.todoAPI.restoreWindowWidth) window.todoAPI.restoreWindowWidth(w)
        }
      }
    }
  },
  mounted () {
    // S6 ecosystem interop: drop a browser URL on the window -> inbox task + SourceRef
    // (same bus rows as the capture door). The uninstaller keeps the app-shell hot path clean.
    try { this._pdDropUninstall = installCaptureDrop(window) } catch { /* drop interop is best-effort */ }
    // [w7] While the panel is open the user may manually resize the window; a snapshot taken at
    // open time would restore a stale width on close. _attachPreWidthResize (methods) hooks a
    // debounced resize listener so _preEditWidth tracks the LATEST pre-open width.
    // Click anywhere outside the panel auto-collapses the expanded edit panel.
    // The listener is attached only while the panel is visible (attached on the next tick, to avoid counting "the click that opened the panel" as an outside click)
    this._onDocClick = (e) => {
      const st = this.$store.state.ui.rightSidebarTodoEdit
      if (!st.visible || st.collapsed) return
      if (e.target.closest && e.target.closest('.edit-panel')) return
      // Clicks inside dialogs (repeat rules/settings/tomato records etc.) don't count as "outside the panel" — canceling/generating after setting a repeat shouldn't also collapse the edit panel
      if (e.target.closest && e.target.closest('.modal-container')) return
      // [W38-F1] Element Plus teleports its popper layers (date/time picker panels, select/time
      // dropdowns, tooltips) to document.body, so they are NOT inside .edit-panel in the DOM —
      // a mousedown on one of them collapsed the panel mid-pick. Same selector set the Esc
      // channel already exempts (EditPanel.vue: .el-picker-panel, .ds-cal-pop) plus the generic
      // .el-popper form and the custom .ctx-menu.
      const POPPER_EXEMPT = '.el-picker-panel, .ds-cal-pop, .el-popper, .ctx-menu'
      if (e.target.closest && e.target.closest(POPPER_EXEMPT)) return
      // D6-F1: cleanup-aware collapse — an unnamed inline-created (calendar) task is removed instead
      this.$store.dispatch('ui/collapseEditCleanup')
    }
    this.$watch('editVisible', (v) => {
      if (v) {
        this._attachTimer = setTimeout(() => {
          this._attachTimer = null
          // [W26] closed within the 0ms window: the close branch already cleared this timer,
          // but if it somehow fired anyway, do not mount the orphan outside-click listener
          if (!this.editVisible) return
          document.addEventListener('mousedown', this._onDocClick)
        }, 0)
      } else {
        // [W26] close during the 0ms open-timer window: clear the timer, or it fires AFTER this
        // branch's removeEventListener (a no-op at that point) and the listener leaks forever
        if (this._attachTimer) { clearTimeout(this._attachTimer); this._attachTimer = null }
        document.removeEventListener('mousedown', this._onDocClick)
      }
    }, { immediate: true })
  },
  beforeUnmount () {
    if (this._attachTimer) clearTimeout(this._attachTimer)
    document.removeEventListener('mousedown', this._onDocClick)
    this._detachPreWidthResize()
    if (this._pdDropUninstall) { try { this._pdDropUninstall() } catch {} this._pdDropUninstall = null }
  }
}
</script>
<style>
/* ============ 三栏骨架 ============ */
/* [W69-F1] moved here verbatim from DayDeck.vue's unscoped <style> block: layout owns the
   .app-shell markup, so its skeleton rule belongs in layout's own stylesheet — it previously
   only worked because DayDeck happened to be loaded in the same cascade.
   position:relative：窄窗下绝对定位的 .edit-panel / .ep-rail 以此锚定（位于标题栏之下）。
   The shell hangs below the custom title bar via --titlebar-h (defined by the title-bar owner;
   32px fallback keeps the geometry sane if the variable is not defined yet). */
.app-shell { position: relative; display: flex; height: calc(100vh - var(--titlebar-h, 32px)); margin-top: var(--titlebar-h, 32px); background: var(--bg, #fff); overflow-x: auto; overflow-y: hidden; }
</style>
