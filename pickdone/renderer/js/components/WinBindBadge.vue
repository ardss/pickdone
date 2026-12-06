<template>
  <!-- Workspace chip (win-bind): shown when the task has at least one bound window or page.
       Main part = open the whole workspace (every entry, one after another); the caret opens
       the list of entries (open one, remove one). Chip language follows td-proj/td-tag in the
       meta strip; the ✕ rides the unified .close-x system (base.css) — no hand-made glyph. -->
  <span v-if="entries.length" class="td-winbind" :class="{ 'is-busy': activating }">
    <button type="button" class="td-winbind__main"
            :title="tip" :aria-label="tip"
            @click.stop="activate()">
      <app-icon name="float" :size="12"></app-icon><span class="td-winbind__name">{{ chipLabel }}</span>
    </button>
    <el-popover placement="bottom-start" :width="300" trigger="click"
                popper-class="td-winbind__pop" :show-after="0">
      <template #reference>
        <button type="button" class="td-winbind__caret"
                :title="$t('statsJ.winbind.listTip')" :aria-label="$t('statsJ.winbind.listTip')"
                @click.stop>▾</button>
      </template>
      <!-- Hover preview: a fixed-height slot above the rows, so rows never shift while the
           pointer travels the list. The picture is the whole window as it is right now. -->
      <div class="td-winbind__peek" aria-hidden="true">
        <img v-if="peek && peek.image" :src="peek.image" alt="">
        <span v-else>{{ peekText }}</span>
      </div>
      <div class="td-winbind__list" role="list" @mouseleave="clearPeek()">
        <div v-for="en in entries" :key="en.id" class="td-winbind__row" role="listitem" @mouseenter="peekAt(en)">
          <app-icon :name="en.ref.url ? 'globe' : 'float'" :size="13" class="td-winbind__row-ico"></app-icon>
          <button type="button" class="td-winbind__row-main" :title="rowTip(en)" @click.stop="activate(en.id)">
            <span class="td-winbind__row-name">{{ rowName(en) }}</span>
            <span class="td-winbind__row-sub">{{ rowSub(en) }}</span>
          </button>
          <button type="button" class="close-x close-x--sm td-winbind__row-x"
                  :title="$t('statsJ.winbind.unbindOneTip')" :aria-label="$t('statsJ.winbind.unbindOneTip')"
                  @click.stop="unbind(en.id)"></button>
        </div>
        <div class="td-winbind__hint">{{ $t('statsJ.winbind.addHint') }}</div>
      </div>
    </el-popover>
  </span>
</template>

<script lang="ts">
/**
 * WinBindBadge — per-row workspace chip (win-bind renderer side).
 * Visible ⟺ the task has at least one bound entry in the winbind store. Main part click =
 * open the whole workspace; caret = the entry list (open one / remove one). All failure
 * copy/toasts are owned by the store actions — the chip stays presentational.
 */

/** A page entry reads as what the user typed to get there: no scheme, no trailing slash. */
function pageLabel (url) {
  return String(url || '').replace(/^https?:\/\//i, '').replace(/\/$/, '')
}

export default {
  name: 'WinBindBadge',
  props: {
    taskId: { type: String, required: true }
  },
  data () {
    return { peek: null as null | { id: string, image: string, state: 'loading' | 'none' } }
  },
  computed: {
    peekText (): string {
      if (!this.peek) return this.$t('statsJ.winbind.peekHint')
      return this.$t(this.peek.state === 'loading' ? 'statsJ.winbind.peekLoading' : 'statsJ.winbind.peekNone')
    },
    // Defensive read: older stub stores in unit tests may lack the winbind module
    entries (): Array<any> {
      const wb = this.$store.state.winbind
      const own = wb && wb.bindings && wb.bindings[this.taskId]
      return Array.isArray(own) ? own : []
    },
    activating (): boolean {
      const wb = this.$store.state.winbind
      return !!(wb && wb.activating === this.taskId)
    },
    chipLabel (): string {
      if (this.entries.length === 1) {
        const ref = this.entries[0].ref || {}
        return ref.url ? pageLabel(ref.url) : (ref.processName || '')
      }
      return this.entries.length ? this.$t('statsJ.winbind.chipMany', { n: this.entries.length }) : ''
    },
    tip (): string {
      return this.$t('statsJ.winbind.badgeTip', { n: this.entries.length })
    }
  },
  methods: {
    /** List row: a page reads as its address without the scheme, an app window as its title. */
    rowName (en) {
      const ref = en.ref || {}
      return ref.url ? pageLabel(ref.url) : (ref.title || ref.processName || '')
    },
    /** Second line: what holds it — the browser / the app. */
    rowSub (en) {
      const ref = en.ref || {}
      return ref.url ? (ref.tabTitle ? ref.tabTitle + ' · ' + ref.processName : ref.processName) : ref.processName
    },
    rowTip (en) {
      const ref = en.ref || {}
      return this.$t('statsJ.winbind.openOneTip', { name: ref.url || ref.title || ref.processName || '' })
    },
    /** Ask main for a picture of the row's window. A reply that arrives after the pointer
     *  moved to another row (or left the list) is dropped. Absent bridge key = no preview. */
    async peekAt (en: any) {
      const api = (window as any).todoAPI
      const id = en && en.id
      if (!api || typeof api.winBindPreview !== 'function' || !id) return
      if (this.peek && this.peek.id === id && this.peek.image) return
      this.peek = { id, image: '', state: 'loading' }
      let r: any = null
      try { r = await api.winBindPreview(this.taskId, id) } catch (e) { r = null }
      if (!this.peek || this.peek.id !== id) return
      this.peek = { id, image: (r && r.ok && r.image) || '', state: r && r.ok ? 'loading' : 'none' }
    },
    clearPeek () { this.peek = null },
    activate (entryId?: string) { this.$store.dispatch('winbind/activate', { taskId: this.taskId, entryId }) },
    unbind (entryId: string) { this.$store.dispatch('winbind/unbind', { taskId: this.taskId, entryId }) }
  }
}
</script>
<style>
/* workspace chip: follows the td-proj chip language (gray pill, brand hover) */
.td-winbind { display: inline-flex; align-items: center; gap: 1px; vertical-align: middle; }
.td-winbind__main, .td-winbind__caret {
  display: inline-flex; align-items: center; border: 0; border-radius: var(--radius-sm);
  font-size: var(--fs-xs); color: var(--text-2); background: var(--gray-bg); cursor: pointer;
  transition: background-color var(--dur-fast), color var(--dur-fast);
}
.td-winbind__main { gap: 4px; max-width: 180px; padding: 1px 6px; }
.td-winbind__caret { padding: 1px 5px 1px 3px; font-size: 10px; line-height: 1; }
.td-winbind__main:hover, .td-winbind__caret:hover { color: var(--text-1); background: var(--brand-light); }
.td-winbind__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.td-winbind.is-busy .td-winbind__main { opacity: .6; cursor: progress; }
/* hover preview slot */
.td-winbind__peek { height: 162px; margin-bottom: 8px; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--gray-bg); overflow: hidden; display: grid; place-items: center; color: var(--text-3); font-size: var(--fs-xs); }
.td-winbind__peek img { display: block; width: 100%; height: 100%; object-fit: contain; object-position: top center; }
/* entry list */
.td-winbind__list { display: flex; flex-direction: column; gap: 2px; }
.td-winbind__row { display: flex; align-items: center; gap: 8px; padding: 4px 6px; border-radius: var(--radius-sm); }
.td-winbind__row:hover { background: var(--gray-bg); }
.td-winbind__row-ico { flex-shrink: 0; color: var(--text-3); }
.td-winbind__row-main { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 1px; border: 0; background: none; padding: 0; text-align: left; cursor: pointer; color: var(--text-1); }
.td-winbind__row-name { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-sm, 13px); }
.td-winbind__row-sub { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-xs); color: var(--text-3); }
.td-winbind__row-x { opacity: 0; transition: opacity var(--dur-fast); flex-shrink: 0; }
.td-winbind__row:hover .td-winbind__row-x, .td-winbind__row-x:focus-visible { opacity: 1; }
.td-winbind__hint { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--line); font-size: var(--fs-xs); color: var(--text-3); }
</style>
