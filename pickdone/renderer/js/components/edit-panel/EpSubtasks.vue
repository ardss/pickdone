<template>
  <div class="ep-subs" ref="subList">
    <!-- Stable per-row key (`_key` minted by the parent on hydrate/add): the index key desynced
         rows after Sortable moved DOM nodes / concurrent removals -->
    <div v-for="s in subs" :key="s._key" class="ep-sub">
      <span class="ep-sub-check" :class="{on:s.checked}" role="checkbox" :aria-checked="s.checked ? 'true' : 'false'"
            tabindex="0" @click.stop="toggleSub(s)" @keydown="onCheckKey(s, $event)">{{ s.checked ? '✓' : '' }}</span>
      <span v-if="renameKey !== s._key" class="ep-sub-text" :class="{strike:s.checked}" role="button" tabindex="0"
            :aria-label="s.text" :title="$t('statsJ.EditPanel.dblclickRenameTip')"
            @click="onTextClick(s)" @dblclick="startRename(s)"
            @keydown="onTextKey(s, $event)">{{s.text}}</span>
      <!-- [R2] Inline rename: double-click (or Enter/Space on the focused text) opens the editor; Enter/blur
           commits via the 'rename' emit, Esc cancels. commitRename is re-entrant-safe (blur after the
           Enter commit is a no-op because renameKey was already reset). -->
      <input v-else v-model="renameText" class="ep-sub-rename-input" :aria-label="$t('statsJ.EditPanel.addSubtask')"
             @keydown.enter.prevent.stop="onRenameEnter(s, $event)" @keydown.esc.prevent.stop="cancelRename" @blur="commitRename(s)"/>
      <b class="ep-sub-x close-x close-x--sm" role="button" tabindex="0" :aria-label="$t('statsJ.EditPanel.deleteSubtask')"
         @click.stop="delSub(s)" @keydown="onDelKey(s, $event)"></b>
      <b class="ep-sub-drag">≡</b>
      <span class="ep-sub-move">
        <i role="button" tabindex="0" :aria-label="$t('statsJ.EditPanel.moveSubtaskUp')" @click.stop="moveSub(s,-1)" @keydown="onMoveKey(s, -1, $event)">↑</i><i role="button" tabindex="0" :aria-label="$t('statsJ.EditPanel.moveSubtaskDown')" @click.stop="moveSub(s,1)" @keydown="onMoveKey(s, 1, $event)">↓</i>
      </span>
    </div>
    <div class="ep-row ep-addsub">
      <app-icon name="list" :size="16" class="ep-ico"/>
      <input v-model="newSub" :placeholder="$t('statsJ.EditPanel.addSubtaskAria')+subDoneText" :aria-label="$t('statsJ.EditPanel.addSubtask')" @keydown.enter="onSubEnter" class="ep-addsub-input"/>
    </div>
  </div>
</template>

<script lang="ts">
/**
 * EditPanel subtasks block (S4 split 2026-09-12): list view + add input + keyboard
 * move fallback. Drag sorting (Sortable) stays in EditPanel.vue because its onEnd
 * feeds the parent's save pipeline; this component only emits granular change
 * events (add/toggle/remove/move) and the parent owns subList + the save pipeline.
 */
import { roleButtonActivate, roleCheckboxActivate } from '../../utils/roleButtonKey.js' // [A8/A9] Space+Enter activation
export default {
  name: 'EpSubtasks',
  props: {
    /** Live subtask array owned by EditPanel (save-pipeline state), rendered read-only here. */
    subs: { type: Array as any, default: () => [] }
  },
  emits: ['add', 'toggle', 'remove', 'move', 'rename'],
  data () {
    return {
      newSub: '',
      // [R2] inline rename state: `_key` of the row being renamed (-1 = none) + the edit buffer.
      // [W26] rename/delete/move identify rows by the stable `_key` (minted by EditPanel on
      // hydrate/add), never by a captured index — the index goes stale while the rename editor
      // is open if an earlier row is deleted / drag-moved (Sortable onEnd splice) or the list
      // is re-hydrated (LAN echo rebuild), and the text would land on the WRONG row.
      renameKey: -1,
      renameText: ''
    }
  },
  computed: {
    subDoneText () {
      const d = this.subs.filter(s => s.checked).length
      return this.subs.length ? `(${d}/${this.subs.length})` : ''
    }
  },
  unmounted () {
    // [w56 F1] a pending deferred click must not fire a toggle after the panel unmounted
    if (this._textClickTimer) { clearTimeout(this._textClickTimer); this._textClickTimer = null }
  },
  methods: {
    /* [D17-DOM4] ARIA checkbox pattern on the subtask check: Space joins Enter (was Enter-only) */
    onCheckKey (s, e) {
      roleCheckboxActivate(() => { this.toggleSub(s) }).call(this, e)
    },
    /* [D17-DOM4] ARIA button pattern on the row text: Enter/Space opens the inline rename (was Enter-only) */
    onTextKey (s, e) {
      roleButtonActivate(() => { this.startRename(s) }, { stop: true }).call(this, e)
    },
    /* [D17-DOM4] ARIA button pattern on the subtask delete: Enter/Space (was Enter-only) */
    onDelKey (s, e) {
      roleButtonActivate(() => { this.delSub(s) }, { stop: true }).call(this, e)
    },
    /* [D17-DOM4] ARIA button pattern on the up/down move fallbacks: Enter/Space (was Enter-only) */
    onMoveKey (s, dir, e) {
      roleButtonActivate(() => { this.moveSub(s, dir) }, { stop: true }).call(this, e)
    },
    // IME guard: keyup.enter can't see the 229 composition flag, so listen on keydown and
    // skip the Enter that commits an IME composition
    onSubEnter (e) {
      if (e.isComposing || e.keyCode === 229) return
      this.addSub()
    },
    // IME guard for the inline rename editor: the Enter that ends a pinyin composition arrives as
    // keydown (isComposing / keyCode 229) and must not commit the half-converted pinyin —
    // same rule as onSubEnter above (fix for the D4-ime finding: commitRename had no guard)
    onRenameEnter (s, e) {
      if (e.isComposing || e.keyCode === 229) return
      this.commitRename(s)
    },
    addSub () {
      const text = this.newSub.trim()
      if (!text) return
      this.$emit('add', text)
      this.newSub = ''
    },
    toggleSub (s) { this.$emit('toggle', s) },
    // [w56 F1] click-vs-dblclick separation: a double-click to rename used to fire TWO clicks
    // first — two toggle cascades (parent-complete flash + toast stacking) before the editor
    // opened, and the pending click handlers kept referencing the row object that hydrate would
    // re-cast (rename landed on a dead object and was silently dropped). The single click is
    // deferred ~250ms; a dblclick arriving inside the window cancels it, so exactly one of
    // {toggle, rename} runs per gesture.
    onTextClick (s) {
      if (this._textClickTimer) clearTimeout(this._textClickTimer)
      this._textClickTimer = setTimeout(() => {
        this._textClickTimer = null
        this.toggleSub(s)
      }, 250)
    },
    // [W26] remove/move/rename carry the row object; the parent resolves it by its stable `_key`
    // at event time (a captured index desyncs after a drag splice / re-hydrate mid-edit).
    delSub (s) { this.$emit('remove', s) },
    moveSub (s, dir) { this.$emit('move', s, dir) },
    // [R2] inline rename: open the editor, commit via 'rename' (parent owns subList + save pipeline), cancel on Esc
    startRename (s) {
      if (this._textClickTimer) { clearTimeout(this._textClickTimer); this._textClickTimer = null } // [w56 F1] dblclick suppresses the pending single-click toggle
      if (!s || s._key == null) return
      this.renameKey = s._key
      this.renameText = s.text
      this.$nextTick(() => {
        const el = this.$el && this.$el.querySelector('.ep-sub-rename-input')
        if (el) el.focus()
      })
    },
    commitRename (s) {
      // blur fires after an Enter commit removed the editor — re-entrancy guard (key comparison:
      // the editor is only "this row's" while its `_key` matches)
      if (!s || this.renameKey !== s._key) return
      const text = (this.renameText || '').trim()
      this.renameKey = -1
      this.renameText = ''
      if (!text || !s || text === s.text) return
      this.$emit('rename', s, text)
    },
    cancelRename () {
      this.renameKey = -1
      this.renameText = ''
    }
  }
}
</script>

<style>
/* EditPanel subtasks block styles (S4 split: moved verbatim from EditPanel.vue; global, ep- prefixed) */
.ep-sub { display: flex; align-items: center; gap: var(--space-2); padding: 6px 2px; font-size: var(--fs-md); color: var(--text-2); }
.ep-sub-text { flex: 1; min-width: 0; word-break: break-all; cursor: pointer; }
.ep-sub-x { color: var(--text-3); font-weight: 400; cursor: pointer; }
.ep-sub-x:hover { color: var(--danger); }
.ep-sub-drag { color: var(--text-3); font-weight: 400; cursor: grab; }
/* Up/Down keyboard fallback buttons: opacity (not display:none) keeps them in the Tab chain —
   visible on row hover AND whenever focus is anywhere inside the subtask row */
.ep-sub-move { opacity: 0; pointer-events: none; transition: opacity var(--dur-mid); }
.ep-sub:hover .ep-sub-move, .ep-sub:focus-within .ep-sub-move { opacity: 1; pointer-events: auto; }
.ep-sub-move i { font-style: normal; color: var(--text-3); cursor: pointer; margin-left: 3px; font-size: var(--fs-xs); }
.ep-addsub-input { flex: 1; border: 0; background: none; font-size: var(--fs-md); color: var(--text-1); }
.ep-addsub-input::placeholder { color: var(--text-4); }
/* [R2] inline rename editor: same metrics as the row text so the swap is visually seamless */
.ep-sub-rename-input { flex: 1; min-width: 0; border: 0; border-bottom: 1px solid var(--brand); background: none; font-size: var(--fs-md); color: var(--text-1); padding: 0 2px; }
/* 子任务 ✕ 与 ≡ hover 该行才显示
   （设计稿 .todo-sublist-editor__delete(青灰叉)/__move(bars,#9b9b9b)）
   键盘路径：焦点在行内(重命名输入框)时也必须可见 — 同 .ep-sub-move 的 :focus-within 先例，
   否则 Tab 进入行的键盘用户看不到删除键 */
.ep-sub-x, .ep-sub-drag { opacity: 0; transition: opacity var(--dur-mid); }
.ep-sub:hover .ep-sub-x, .ep-sub:hover .ep-sub-drag,
.ep-sub:focus-within .ep-sub-x, .ep-sub:focus-within .ep-sub-drag { opacity: 1; }
/* Old indigo literal replaced by the neutral muted token (same value ui-system.css uses) */
.ep-sub-x { color: var(--text-3); }
.ep-sub-x:hover { color: var(--danger); }
.ep-sub-drag { color: var(--text-3); cursor: grab; }
</style>
