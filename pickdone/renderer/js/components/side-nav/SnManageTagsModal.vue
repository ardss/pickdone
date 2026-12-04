<template>
  <!-- Extracted verbatim from SideNav.vue (2026-09-12 split, zero behavior change): manage-tags dialog;
       rename/delete = rewriting the #tag across all task content and descriptions in sync.
       Stays mounted with the sidebar so el-dialog keeps its native open/close transition -->
  <el-dialog :title="$t('statsG.SideNav.manageTagTitle')" v-model="visible" width="420px" append-to-body class="cat-mgr-dialog tag-mgr-dialog" @closed="$emit('close')">
    <div class="cat-mgr-tip">{{ $t('statsG.SideNav.tagMgrTip') }}</div>
    <div v-for="t in tags" :key="t.name" class="cat-mgr-row cat-mgr-row--tag">
      <!-- [drag-affordance fix] the grab-handle icon used to advertise a reordering interaction
           this component never implemented (no draggable attribute, no drag handlers, no order
           storage behind todo/tagCounts) — the affordance is gone until real reorder exists -->
      <input v-if="tagMgrEditing===t.name" v-model="tagMgrName" class="sn-cat-edit"
             @keydown.enter.prevent="e => { if (e.isComposing || e.keyCode === 229) return; renameTag(t) }"
             @keydown.esc.prevent="cancelTagEdit(t)" @blur="renameTag(t)"/>
      <span v-else class="cat-mgr-name" role="button" tabindex="0" :title="$t('statsG.SideNav.clickRenameTitle')"
            @click="startTagEdit(t)" @keydown.enter.prevent="startTagEdit(t)">{{t.name}}</span>
      <em class="cat-mgr-count">{{ $t('statsG.SideNav.countItems', { n: t.count }) }}</em>
      <button class="cat-mgr-del" @click="removeTag(t)">{{ $t('statsG.SideNav.deleteBtn') }}</button>
    </div>
    <div v-if="!tags.length" class="cat-mgr-tip" style="padding:12px 2px">{{ $t('statsG.SideNav.noTagsTip') }}</div>
    <template #footer>
      <el-button size="small" type="primary" @click="visible=false">{{ $t('statsG.SideNav.doneBtn') }}</el-button>
    </template>
  </el-dialog>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { extractTags } from '../../utils/search.js'
import { isValidTagName } from '../../../../shared/tag-name.mjs' // F2 fix: rename-target legality, single source with the CLI's lib-tags.cjs
import { showUndoToast } from '../../utils/undoToast.js'
// [W50 F1] shared undo-link contract (confirm.js: "One helper, all call sites")
import { undoLink, confirmDangerous } from '../../utils/confirm.js'

export default defineComponent({

  name: 'SnManageTagsModal',
  props: {
    open: { type: Boolean, default: false }
  },
  emits: ['close'],
  data () {
    return {
      // Mirrors the `open` prop; the el-dialog transition runs against this local flag
      visible: false,
      // Manage tags modal: renaming/deleting a tag = rewriting the #tag in all task content
      tagMgrEditing: null as any,
      tagMgrName: ''
    }
  },
  watch: {
    open (val) { this.visible = val }
  },
  computed: {
    /* Wave-5 dedup: single source is getters['todo/tagCounts'] (was a verbatim copy of
       SideNav/SnTagPanel's). extractTags stays imported for tagTodos' rename/delete counting. */
    tags () { return this.$store.getters['todo/tagCounts'] }
  },
  methods: {
    /* Enter-to-rename used to only flip the editing flag without prefilling tagMgrName, so the
       keyboard path opened an empty editor (and lost the mouse path's select-all). Shared entry
       for both activation paths, mirroring the categories modal's select() behavior. */
    startTagEdit (t) {
      this.tagMgrEditing = t.name
      this.tagMgrName = t.name
      this.$nextTick(() => {
        // append-to-body: the dialog DOM lives under document.body, not this.$el — query at
        // document level (same defensive pattern as SnManageCategoriesModal.startMgrEdit)
        const inp = document.querySelector('.tag-mgr-dialog input.sn-cat-edit') as HTMLInputElement | null
        if (inp) { inp.focus(); inp.select() }
      })
    },

    /* ===== Manage tags: rename/delete = rewrite the #tag across all task content and descriptions in sync ===== */
    /* [D15-B8] the rewrite corpus is the FULL corpus: live todos AND the recycle bin. Filtering
       the live todoList only meant binned tasks kept the old tag text — a rename reported
       success while the bin-held corpus still used the old name, and a restore resurrected the
       stale tag. updateTodoFields routes rows from either list (store keeps them in separate
       arrays), so including recycleList closes the gap at the source. */
    tagTodos (name): any[] {
      const s = this.$store.state.todo
      return [...(s.todoList || []), ...(s.recycleList || [])].filter(t =>
        extractTags(t.taskContent, t.taskDescribe).includes(name))
    },
    /* Round-1 P0 (2026-09-21): the rewrite regex MUST terminate on the SAME character class as
       extractTags' TAG_RE (`[^\s#,，。.!?！？]`). The old whitespace-only lookahead never matched a
       tag followed by punctuation (`#工作,明天`): the confirm dialog counted the todos (counter
       uses extractTags), the rewrite replaced nothing, and a success toast still fired — a silent
       no-op. Must be an arrow fn (binds this from the component methods scope). */
    tagRewriteRe (name: string, opts?: { consume?: boolean }): RegExp {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return new RegExp((opts && opts.consume ? '\\s*' : '') + '#' + esc + '(?=[\\s#,，。.!?！？]|$)', 'g')
    },
    /* Placeholder tags (ui.userTags meta entries with count 0) live in the 'userTags' meta key,
       not in any todo content — rename/delete must update that list too or the placeholder
       silently survives (and a renamed placeholder disappears). Persistence goes through the ui
       store actions (w5 guard: no transport side effects in the side-nav children). */
    /* [bulk-rewrite error guard] each per-todo updateTodoFields can reject (db/IPC failure); the
       old unguarded loop aborted mid-way with rows half-rewritten, no user feedback and (removeTag)
       ui/removeUserTag undispatched — a half-deleted tag. On the first failure the loop stops, the
       failure is toasted, and the tag bookkeeping (ui/renameUserTag|ui/removeUserTag) only runs
       when every rewrite succeeded. */
    async rewriteTagTodos (t, buildPatch, list) {
      // [W50 F1] optional explicit corpus: removeTag passes the SAME post-confirm query result its
      // undo snapshot took, so a task tagged while the confirm dialog was open is rewritten AND
      // recoverable (previously the rewrite re-queried — the new hit was rewritten but absent
      // from the snapshot, unrecoverable; same-shape precedent: FilterView.delFilter).
      const todos = Array.isArray(list) ? list : this.tagTodos(t.name)
      let done = 0
      for (const todo of todos) {
        const patch = buildPatch(todo)
        if (Object.keys(patch).length) {
          try {
            await this.$store.dispatch('todo/updateTodoFields', { taskId: todo.taskId, patch })
            done++
          } catch (e) {
            const failed = todos.length - done
            // [UX-B 2026-12-04] the old "数据保存出现问题，请重试 (2/5)" never said what the
            // numbers meant or that the untouched rows were left intact. New key says both;
            // the raw rejection goes to the console (UX-E: no exception text in toasts).
            console.error('[sn-tags] tag rewrite failed at', todo.taskId, ':', e)
            this.$message.error(this.$t('statsG.SideNav.tagRewritePartial', { done, total: todos.length }))
            return { ok: false, done, failed }
          }
        }
      }
      return { ok: true, done, failed: 0 }
    },
    /* [D13 A13] Esc-cancel channel (HabitView.cancelRename convention): restore the original
       name and clear the editing flag BEFORE the Esc-triggered blur reaches renameTag — blur is
       a commit path here, so without this handler Esc committed the rename instead of canceling. */
    cancelTagEdit (t) {
      this.tagMgrName = t.name
      this.tagMgrEditing = null
    },
    async renameTag (t) {
      if (this.tagMgrEditing !== t.name) return // blur after Enter/Esc: the editor is already closed, nothing to commit
      const next = this.tagMgrName.trim().replace(/^#/, '')
      this.tagMgrEditing = null
      if (!next || next === t.name) return
      // [F2 fix] rename-target legality (same-source guard with the CLI's lib-tags.cjs): a name
      // containing a TAG terminator char (`.`/`，`/`。` …) could never be extracted by TAG_RE
      // again — a ghost tag. Reject with an explicit error BEFORE any corpus rewrite.
      if (!isValidTagName(next)) return this.$message.error(this.$t('statsG.SideNav.tagNameInvalid', { name: next }))
      if (this.tags.some(x => x.name === next)) return this.$message.warning(this.$t('statsG.SideNav.tagExists', { name: next }))
      // [F3 fix] snapshot BEFORE the bulk rewrite (same contract as removeTag's [D15-A8] snapshot):
      // a rename rewrites N task titles/descriptions across live AND recycle rows and was
      // previously unrecoverable — the undo link restores every rewritten field verbatim and
      // renames the userTags bookkeeping back.
      const snapshot = this.tagTodos(t.name).map(todo => ({ taskId: todo.taskId, taskContent: todo.taskContent, taskDescribe: todo.taskDescribe }))
      const re = this.tagRewriteRe(t.name)
      const r = await this.rewriteTagTodos(t, todo => {
        const patch: any = {}
        if (todo.taskContent) {
          // F2 fix: FUNCTIONAL replacement — a string replacement would treat `$&` etc. in the
          // new name as special patterns (renaming to `$&b` mangled every rewritten task).
          const v = todo.taskContent.replace(re, () => '#' + next)
          if (v !== todo.taskContent) patch.taskContent = v
        }
        if (todo.taskDescribe) {
          const v = todo.taskDescribe.replace(re, () => '#' + next)
          if (v !== todo.taskDescribe) patch.taskDescribe = v
        }
        return patch
      })
      if (!r.ok) return
      // [D15-A7] the bookkeeping dispatch can reject (meta put failure — the action reverts its
      // in-memory rename and rethrows); the old unguarded await died as an unhandled rejection
      // with no toast while the content rewrite had already landed.
      try {
        await this.$store.dispatch('ui/renameUserTag', { from: t.name, to: next })
      } catch (e) {
        console.error('[sn-tags] renameUserTag failed:', e)
        this.$message.error(this.$t('statsG.SideNav.syncFailMsg'))
        return
      }
      // [F3 fix] undo toast instead of a bare success (same showUndoToast shape as removeTag):
      // restore the snapshot fields, then rename the meta bookkeeping back to the old name.
      // Cross-device caliber: the undo is a local restore of THIS window's rewrite — a peer that
      // already folded the renamed text keeps it (no sync channel for the undo).
      showUndoToast(this.$message.bind(this), [
        this.$t('statsG.SideNav.tagRenamed', { name: next }) + '　',
        // [W50 F1] shared undoLink contract: the bare styled <a> was keyboard-dead (no
        // role/tabindex/keydown) — same helper as deleteWithUndo / categoryDelete.
        undoLink(window.Vue.h, this.$t('statsA.core.undo'), () => {
          Promise.all(snapshot.map(snap => {
            const patch: any = {}
            if (snap.taskContent != null) patch.taskContent = snap.taskContent
            if (snap.taskDescribe != null) patch.taskDescribe = snap.taskDescribe
            return this.$store.dispatch('todo/updateTodoFields', { taskId: snap.taskId, patch })
          })).then(() => {
            return this.$store.dispatch('ui/renameUserTag', { from: next, to: t.name })
          }).then(() => {
            this.$message.closeAll()
          }).catch(e => {
            console.error('[sn-tags] tag-rename undo failed:', e)
            this.$message.error(this.$t('statsG.SideNav.syncFailMsg'))
          })
        })
      ])
    },
    async removeTag (t) {
      const targets = this.tagTodos(t.name)
      try {
        // [F2 fix] the default "OK" button understated a destructive op that rewrites N task
        // titles/descriptions — name the button after the action (i18n, both locales).
        // [UX-B 2026-12-04] the generic "提示" title became an object-naming one
        // (statsG.SideNav.tagDeleteTitle 删除标签) and the shared helper parks the default
        // focus on 取消 — Enter can no longer launch the bulk rewrite by accident.
        await confirmDangerous(this, this.$t('statsG.SideNav.delTagConfirm', { name: t.name, count: targets.length }), this.$t('statsG.SideNav.tagDeleteTitle'), { type: 'warning', confirmButtonText: this.$t('statsG.SideNav.tagDeleteConfirmBtn') })
      } catch { return }
      // [D15-A8] snapshot before the destructive rewrite so the confirm can be UNDONE via the
      // app-wide undo toast (same contract as habit delete / task completion) — a tag delete
      // rewrites N task titles and was previously unrecoverable.
      // [W50 F1] the snapshot used to come from the PRE-confirm query (`targets`): while the
      // confirm dialog was open, a newly tagged task was rewritten by the loop (which re-queried)
      // but was absent from the snapshot — rewritten and unrecoverable. Re-query AFTER the
      // confirm and let the rewrite consume the SAME list (no third query, no drift window;
      // same-shape precedent: FilterView.delFilter's post-confirm re-query comment).
      const fresh = this.tagTodos(t.name)
      const snapshot = fresh.map(todo => ({ taskId: todo.taskId, taskContent: todo.taskContent, taskDescribe: todo.taskDescribe }))
      const re = this.tagRewriteRe(t.name, { consume: true })
      const r = await this.rewriteTagTodos(t, todo => {
        const patch: any = {}
        if (todo.taskContent) {
          const v = todo.taskContent.replace(re, '').trim()
          if (v !== todo.taskContent) patch.taskContent = v
        }
        if (todo.taskDescribe) {
          const v = todo.taskDescribe.replace(re, '').trim()
          if (v !== todo.taskDescribe) patch.taskDescribe = v
        }
        return patch
      }, fresh)
      if (!r.ok) return // half-deleted: the placeholder tag must survive until every rewrite succeeded
      try {
        await this.$store.dispatch('ui/removeUserTag', t.name)
      } catch (e) {
        console.error('[sn-tags] removeUserTag failed:', e)
        this.$message.error(this.$t('statsG.SideNav.syncFailMsg'))
        return
      }
      // [d21-A9] a placeholder-only tag (zero todo content) restores NOTHING via the content
      // rewrite — remember that fact at delete time so the undo can reinstate the placeholder
      // name via the same ui/commitUserTags single-writer path removeUserTag used.
      const wasPlaceholderOnly = targets.length === 0
      // Undo restores every rewritten content/description verbatim (the tag naturally reappears
      // in the sidebar via the content-derived tagCounts getter); a placeholder-only tag is
      // reinstated in the 'userTags' meta below so it is visible again too.
      showUndoToast(this.$message.bind(this), [
        this.$t('statsG.SideNav.tagDeleted', { name: t.name }) + '　',
        // [W50 F1] shared undoLink contract (keyboard-reachable), same as renameTag above.
        undoLink(window.Vue.h, this.$t('statsA.core.undo'), () => {
            Promise.all(snapshot.map(snap => {
              const patch: any = {}
              if (snap.taskContent != null) patch.taskContent = snap.taskContent
              if (snap.taskDescribe != null) patch.taskDescribe = snap.taskDescribe
              return this.$store.dispatch('todo/updateTodoFields', { taskId: snap.taskId, patch })
            })).then(() => {
              if (wasPlaceholderOnly) {
                const cur = this.$store.state.ui.userTags || []
                if (!cur.includes(t.name)) {
                  return this.$store.dispatch('ui/commitUserTags', [...cur, t.name])
                    .then(() => this.$message.closeAll())
                    .catch(e => {
                      console.error('[sn-tags] tag-delete undo (placeholder reinstate) failed:', e)
                      this.$message.error(this.$t('statsG.SideNav.syncFailMsg'))
                    })
                }
              }
              this.$message.closeAll()
            }).catch(e => {
            console.error('[sn-tags] tag-delete undo failed:', e)
            this.$message.error(this.$t('statsG.SideNav.syncFailMsg'))
          })
        })
      ])
    }
  }
})
</script>

<style>
/* Shared cat-mgr row rules (copy of the block in SnManageCategoriesModal.vue — this dialog can
   mount on its own, and both are v-if components, so each carries the styles it renders) */
.cat-mgr-tip { font-size: var(--fs-sm); color: var(--text-3); padding: 0 2px 10px; }
.cat-mgr-row {
  display: flex; align-items: center; gap: 10px;
  height: 42px; padding: 0 8px; font-size: var(--fs-md); color: var(--text-1);
  border-bottom: 1px solid var(--line); background: var(--panel, #fff); cursor: default;
}
.cat-mgr-row:last-of-type { border-bottom: none; }
.cat-mgr-row:hover { background: var(--gray-bg); }
.cat-mgr-row { transition: background var(--dur-fast), transform var(--dur-fast); }
.cat-mgr-row { position: relative; }
.cat-mgr-name {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; cursor: text;
}
.cat-mgr-name:hover { color: var(--brand); }
.cat-mgr-count { font-style: normal; flex-shrink: 0; font-size: var(--fs-xs); color: var(--text-3); }
.cat-mgr-del {
  flex-shrink: 0; font-size: var(--fs-sm); color: var(--text-3);
  padding: 3px 8px; border-radius: var(--radius-sm); transition: all var(--dur-fast);
}
.cat-mgr-del:hover { color: var(--danger); background: var(--danger-soft); }
html[data-theme="dark"] .cat-mgr-row { background: var(--gray-bg); }
</style>
