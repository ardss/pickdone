<template>
  <div class="pjdocs">
    <div class="pjdocs__side">
      <button class="pjdocs__new" @click="newDoc"><app-icon name="plus" :size="11"/> {{ $t('statsB.ProjectDocs.new') }}</button>
      <div v-if="!docs.length" class="pjdocs__empty">{{ $t('statsB.ProjectDocs.empty') }}</div>
      <button v-for="d in sortedDocs" :key="d.id" class="pjdocs__item" :class="{on: d.id === activeId}"
              @click="openDoc(d)">
        <span class="pjdocs__item-title">{{ d.title || $t('statsB.ProjectDocs.untitled') }}</span>
        <span class="pjdocs__item-date">{{ fmtDate(d.updatedAt) }}</span>
      </button>
    </div>
    <div v-if="active" class="pjdocs__editor">
      <input class="pjdocs__title" v-model="active.title" :placeholder="$t('statsB.ProjectDocs.titlePh')"
             :aria-label="$t('statsB.ProjectDocs.titleAria')" @input="queueSave"/>
      <textarea class="pjdocs__body" v-model="active.body" :placeholder="$t('statsB.ProjectDocs.bodyPh')"
                :aria-label="$t('statsB.ProjectDocs.bodyAria')" @input="queueSave"></textarea>
      <div class="pjdocs__foot">
        <span class="pjdocs__status">{{ statusText }}</span>
        <button class="pjdocs__del" @click="delDoc">{{ $t('statsB.ProjectDocs.del') }}</button>
      </div>
    </div>
    <div v-else class="pjdocs__editor pjdocs__editor--empty">{{ $t('statsB.ProjectDocs.editorEmpty') }}</div>
  </div>
</template>

<script lang="ts">
/** 项目文档(实验性,project/:id 页"文档"页签)
 *  每个项目一组轻量文档(PRD/会议纪要/标准化流程记录),存 meta `projectDocs:<categoryId>`,
 *  结构 [{id,title,body,createdAt,updatedAt}];与里程碑同套路:meta 持久化,零 schema 变更,CLI 可读写同一 key。
 *  编辑自动保存(600ms 防抖);切换页签/项目或卸载前先把挂起的防抖保存立即落盘,不丢最后 600ms 输入。
 *  删除走全局撤销契约:5s undo toast(utils/confirm.js 的 removeWithUndo),不再用两段红字确认。 */
import { dayjs, FMT } from '../utils/core.js'
import { removeWithUndo } from '../utils/confirm.js'
import { commit } from '../utils/commandBus.js'

const keyOf = (catId: string | number) => 'projectDocs:' + catId
const genId = () => 'doc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

export default {
  name: 'ProjectDocs',
  props: { catId: { type: [Number, String], required: true } },
  data () {
    return { docs: [] as any, activeId: '' as any, savedAt: 0, saveFailed: false, saveTimer: 0 as any, loadToken: 0 }
  },
  created () { this._docsCatId = this.catId },
  computed: {
    sortedDocs () {
      return this.docs.slice().sort((a, b) => b.updatedAt - a.updatedAt)
    },
    active () {
      return this.docs.find(d => d.id === this.activeId) || null
    },
    statusText () {
      // Honest failure state: a failed setMeta shows a save-failed notice instead of a false
      // "Saved HH:mm" stamp; the next queueSave/persist retries.
      if (this.saveFailed) return this.$t('statsH.main.actionFailedMsg')
      if (!this.savedAt) return ''
      return this.$t('statsB.ProjectDocs.saved', { t: dayjs(this.savedAt).format(FMT.time) })
    }
  },
  watch: {
    catId () { this.flushPending(); this.load() }
  },
  mounted () { this.load() },
  beforeUnmount () { this.flushPending() },
  methods: {
    /** 切页签/切项目/卸载前把挂起的 600ms 防抖保存立即落盘,否则最后一次编辑会丢。
     *  catId watcher 触发时 prop 已是新项目,必须用 queueSave 时抓的 key,避免把旧项目文档写进新项目。 */
    flushPending () {
      if (!this.saveTimer) return
      clearTimeout(this.saveTimer)
      this.saveTimer = 0
      this.persist(this._pendingKey || keyOf(this.catId))
    },
    fmtDate (ts) { return ts ? dayjs(ts).format(FMT.cnDate) : '' },
    async load () {
      // 竞态守卫:快速切项目时旧请求可能后到,序号不匹配即丢弃,避免旧项目 docs 覆盖新项目
      const token = ++this.loadToken
      const catId = this.catId
      this.docs = []
      this.activeId = ''
      try {
        const raw = await window.todoAPI.dbCall('getMeta', keyOf(catId))
        if (token !== this.loadToken) return // 响应已过期:更新的项目切换接管了显示
        const arr = JSON.parse(raw || '[]')
        if (Array.isArray(arr)) this.docs = arr
        this._docsCatId = catId // docs 归属与当前 catId 绑定,persist 据此再校验
      } catch (e) { if (token === this.loadToken) this.docs = [] }
    },
    persist (keyOverride) {
      // W55-F1: a timer-driven persist left saveTimer set, so a later flushPending (project
      // switch / unmount) saw a "pending" save that no longer existed and re-persisted the
      // stale _pendingKey — the ownership guard rejected the write and flipped a spurious
      // saveFailed ("action failed" footer on a fully saved document). Clearing the timer at
      // persist entry makes the pending state truthful for both entry paths (timer/flush).
      clearTimeout(this.saveTimer)
      this.saveTimer = 0
      const key = keyOverride || keyOf(this.catId)
      // 归属再校验:key 指向的项目与当前 docs 的归属项目不一致(防抖跨越了项目切换)时放弃本次写,防止 A 项目文档写进 B 项目 meta
      // D14-C4: the abandonment is no longer SILENT — the dropped write flips the honest
      // save-failed state (visible in the footer; the next queueSave retries), so a user who
      // typed during a project-switch load window at least sees that the edit did not land.
      const keyProject = String(key).slice('projectDocs:'.length)
      if (this._docsCatId != null && keyProject !== String(this._docsCatId)) { this.saveFailed = true; return }
      try {
        // [projectdocs-false-saved-stamp fix] the old .catch(() => {}) swallowed write failures and
        // then stamped savedAt unconditionally — the UI showed "Saved HH:mm" while the docs never
        // landed. savedAt is stamped only in .then; a rejection flips to an honest failed state
        // (inline notice; the next queueSave retries, mirroring the await-before-toast doctrine).
        // Live autosave rides the same command-bus door as the categoryProjectMeta.js family
        // (backup/clear/restore all commit('meta','put',...)), so bus stamping and the mirror
        // pipeline see live edits too — the raw dbCall('setMeta') site bypassed them. The
        // commit facade falls back to legacyDbCall internally, so the bridge-less degraded-host
        // behavior is preserved; `|| Promise.resolve()` keeps the null-bridge tolerance.
        this._saving = (commit('meta', 'put', [key, JSON.stringify(this.docs)]) || Promise.resolve())
          .then(() => { this.saveFailed = false; this.savedAt = Date.now() })
          .catch(() => { this.saveFailed = true })
      } catch (e) { this.saveFailed = true /* 无桥环境仅内存 */ }
    },
    queueSave () {
      if (this.active) this.active.updatedAt = Date.now()
      this._pendingKey = keyOf(this.catId)
      clearTimeout(this.saveTimer)
      this.saveTimer = setTimeout(this.persist, 600)
    },
    newDoc () {
      const d = { id: genId(), title: '', body: '', createdAt: Date.now(), updatedAt: Date.now() }
      this.docs.push(d)
      this.activeId = d.id
      this.persist()
    },
    openDoc (d) { this.activeId = d.id },
    /** 删除走全局撤销契约:立即删 + 5s undo toast(removeWithUndo),撤销时按原位置还原并落盘 */
    delDoc () {
      const doc = this.active
      if (!doc) return
      const idx = this.docs.indexOf(doc)
      const catId = this.catId
      removeWithUndo(this, () => {
        this.docs = this.docs.filter(d => d.id !== doc.id)
        if (this.activeId === doc.id) this.activeId = ''
        this.persist()
      }, async () => {
        // [D19] The undo used to silently early-return once the user had switched to another
        // project — while the toast still promised "undo". The payload is doc-scoped, so restore
        // into the ORIGINAL project's meta list regardless of what the view currently shows:
        // re-read that project's docs array, splice the doc back at its old position, write it
        // back directly (NOT via persist(), which is bound to the now-current project).
        // [W79-F5] the project itself can be DELETED inside the same 5s window: re-check the
        // category still exists in the category store before any put, otherwise the undo would
        // resurrect a doc under the deleted project's orphaned meta key. Gone = skip with the
        // same best-effort silence as a failed restore (the doc stays deleted).
        const catExists = () => {
          if (typeof catId === 'string' && catId.startsWith('prj_')) {
            const byId = this.$store && this.$store.getters && this.$store.getters['projectV2/byId']
            return typeof byId === 'function' ? !!byId(catId) : false
          }
          return !!(((this.$store && this.$store.state.category && this.$store.state.category.list) || []))
            .some(c => c && String(c.categoryId) === String(catId) && !c.delete)
        }
        if (this.catId !== catId || this._docsCatId !== catId) {
          if (!catExists()) return
          try {
            const raw = await window.todoAPI.dbCall('getMeta', keyOf(catId))
            const arr = JSON.parse(raw || '[]')
            if (Array.isArray(arr) && !arr.some(d => d.id === doc.id)) {
              arr.splice(Math.min(idx, arr.length), 0, doc)
              await commit('meta', 'put', [keyOf(catId), JSON.stringify(arr)])
            }
          } catch (e) { /* best-effort restore; the doc stays deleted as before */ }
          return
        }
        if (!catExists()) return
        this.docs.splice(Math.min(idx, this.docs.length), 0, doc)
        this.activeId = doc.id
        this.persist()
      })
    }
  }
}
</script>

<style>
/* 项目文档:左列表右编辑器;全部走 token,深浅色自动适配 */
.pjdocs { display: flex; gap: 12px; height: 100%; min-height: 0; }
.pjdocs__side { width: 240px; flex-shrink: 0; display: flex; flex-direction: column; gap: 6px;
  overflow-y: auto; min-height: 0; }
.pjdocs__new { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px;
  border: 1px dashed var(--line-2, #d5d9de); border-radius: var(--radius-md, 10px); background: transparent;
  color: var(--text-2); cursor: pointer; font-size: var(--fs-sm, 13px); transition: all var(--t-fast); }
.pjdocs__new:hover { border-color: var(--brand); color: var(--brand); }
.pjdocs__empty { padding: 14px 10px; text-align: center; font-size: var(--fs-xs, 12px); color: var(--text-3); }
.pjdocs__item { display: flex; flex-direction: column; gap: 2px; text-align: left; padding: 8px 10px;
  border: 1px solid var(--line, #e6e8eb); border-radius: var(--radius-md, 10px); background: var(--panel);
  cursor: pointer; transition: border-color var(--t-fast); }
.pjdocs__item:hover { border-color: var(--brand); }
.pjdocs__item.on { border-color: var(--brand); background: var(--brand-light, rgba(15, 157, 143, .07)); }
.pjdocs__item-title { font-size: var(--fs-sm, 13px); color: var(--text-1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pjdocs__item-date { font-size: var(--fs-2xs, 11px); color: var(--text-3); }
.pjdocs__editor { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px;
  border: 1px solid var(--line, #e6e8eb); border-radius: var(--radius-md, 10px); background: var(--panel);
  padding: 12px 14px; }
.pjdocs__editor--empty { align-items: center; justify-content: center; color: var(--text-3); font-size: var(--fs-sm, 13px); }
.pjdocs__title { border: none; outline: none; background: transparent; color: var(--text-1);
  font-size: 16px; font-weight: 600; padding: 2px 0; border-bottom: 1px solid var(--line, #e6e8eb); }
.pjdocs__body { flex: 1; min-height: 0; resize: none; border: none; outline: none; background: transparent;
  color: var(--text-1); font-size: var(--fs-sm, 13px); line-height: 1.7; font-family: inherit; }
.pjdocs__foot { display: flex; align-items: center; gap: 10px; border-top: 1px solid var(--line, #e6e8eb); padding-top: 8px; }
.pjdocs__status { flex: 1; font-size: var(--fs-2xs, 11px); color: var(--text-3); }
.pjdocs__del { padding: 3px 10px; border-radius: 999px; border: 1px solid var(--line, #e6e8eb);
  background: transparent; color: var(--text-3); cursor: pointer; font-size: var(--fs-xs, 12px); transition: all var(--t-fast); }
.pjdocs__del:hover { border-color: var(--danger, #c25649); color: var(--danger, #c25649); }
</style>
