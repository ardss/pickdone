<template>
  <div class="depv-wrap" ref="wrap">
    <div class="depv-topbar">
      <div v-if="fixedProjectId == null" class="depv-filter" role="group" :aria-label="$t('statsA.DepView.filterLabel')">
        <button class="depv-chip" :class="{on: projectId === null}" :aria-pressed="projectId === null" @click="projectId = null">{{ $t('statsA.DepView.allProjects') }}</button>
        <button v-for="p in projects" :key="p.categoryId" class="depv-chip" :class="{on: projectId === p.categoryId}"
                :aria-pressed="projectId === p.categoryId"
                @click="projectId = p.categoryId">
          <span class="depv-chip-dot" :style="{background: p.categoryColor}"></span>{{ p.categoryName }}
        </button>
      </div>
      <button class="depv-chip" @click="tidyUp" :title="$t('statsA.DepView.tidyHint')">
        <app-icon name="locate" :size="12"/>{{ $t('statsA.DepView.tidy') }}
      </button>
      <div class="depv-help-wrap" v-click-outside="() => helpOpen = false" @keydown.esc="helpOpen = false">
        <button type="button" class="depv-chip depv-help-btn"
                :aria-expanded="helpOpen ? 'true' : 'false'"
                :aria-label="$t('statsA.DepView.helpLabel')"
                :title="$t('statsA.DepView.helpLabel')"
                @click="helpOpen = !helpOpen">?</button>
        <div v-if="helpOpen" class="depv-help-pop" role="tooltip">
          {{ $t('statsA.DepView.dragHint') }}
        </div>
      </div>
    </div>
    <!-- Connect mode status line: keyboard-only dependency wiring (2026-09-12).
         Always keyed to the mode so screen readers announce it via role="status"; hidden entirely
         (v-if) in normal mode so the default rendering is unchanged. -->
    <div v-if="connectSrc" class="depv-connect" role="status" aria-live="polite">
      {{ $t('statsA.DepView.connectHint', { a: connectSrcName }) }}
    </div>
    <!-- 项目头:里程碑/截止/进度(里程碑与截止来自 projectMeta,进度从任务算) -->
    <div v-if="projectId != null && projectInfo" class="depv-proj">
      <span class="depv-chip-dot" :style="{background: projectInfo.color}"></span>
      <span class="depv-proj__name">{{ projectInfo.name }}</span>
      <span class="depv-proj__ms" :class="'depv-proj__ms--' + projectInfo.msState" v-if="projectInfo.msTitle">
        {{ projectInfo.msTitle }} · {{ projectInfo.msDateLabel }}
      </span>
      <span class="depv-proj__noms" v-else-if="msError">{{ $t('statsB.DepView.msError') }}
        <a role="button" tabindex="0" @click="loadMs" @keydown.enter.prevent="loadMs">{{ $t('statsB.DepView.msRetry') }}</a></span>
      <span class="depv-proj__noms" v-else>{{ msLoaded ? $t('statsA.DepView.noMilestone') : $t('statsA.DepView.msLoading') }}</span>
      <span class="depv-proj__dl" :class="{'depv-proj__dl--over': projectInfo.dlOver}" v-if="projectInfo.deadline">
        {{ $t('statsA.DepView.deadline') }} {{ projectInfo.dlLabel }}
      </span>
      <span class="depv-proj__bar" role="img" :aria-label="projectInfo.progressLabel">
        <i :style="{width: projectInfo.pct + '%'}"></i>
      </span>
      <span class="depv-proj__pct">{{ projectInfo.progressLabel }}</span>
    </div>
    <!-- Free-form canvas (user-finalized 2026-09-06: hard "stage N" columns were too rigid).
         Cards are absolutely positioned; x/y persist per project in meta (depView.pos.v1) and the
         topological layering survives only as the auto-layout used for new/orphan cards and the
         "tidy up" action. Drag the grip dot to move a card; drag the card itself onto another to
         link a dependency; wires follow card rects. The wire layer must live inside the scroll
         content (track): mounted outside, scrolling would offset wires from their cards. -->
    <div class="depv-cols" ref="viewport" @keydown.esc="cancelConnect">
     <div class="depv-track" ref="track" :style="{ width: trackW + 'px', height: trackH + 'px' }">
      <!-- Empty scope: guide users to pull tasks in (dead .depv-empty CSS finally wired to a real state) -->
      <div v-if="!inScope.length" class="depv-empty">{{ $t('statsA.DepView.emptyHint') }}</div>
      <div v-for="t in inScope" :key="t.taskId" class="depv-task" tabindex="0" role="button"
           :data-tid="t.taskId" draggable="true"
           :style="{ left: (posMap[t.taskId] || { x: 0, y: 0 }).x + 'px', top: (posMap[t.taskId] || { x: 0, y: 0 }).y + 'px' }"
           :class="{
             'depv-task--blocked': !t.complete && missingOf(t).length,
             'depv-task--ready': !t.complete && !missingOf(t).length,
             'depv-task--done': t.complete,
             'depv-task--drop-left': dropTid === t.taskId && dropSide === 'left',
             'depv-task--drop-right': dropTid === t.taskId && dropSide === 'right',
             'depv-task--dragging': dragTid === t.taskId,
             'depv-task--moving': movingTid === t.taskId,
             'depv-task--connect-src': connectSrc === t.taskId,
             'depv-task--connect-target': !!connectSrc && connectSrc !== t.taskId && connectTargetId === t.taskId
           }"
           @click="onCardClick(t)" @keydown="onCardKeydown(t, $event)"
           @contextmenu="taskContextMenu(t, $event)"
           @dragstart="onDragStart(t, $event)" @dragend="onDragEnd"
           @dragover.prevent="onDragOver(t, $event)" @dragleave="onDragLeave(t)" @drop.prevent="onDrop(t, $event)">
        <!-- [D18-DOM3] The grip stays pointer-only (tabindex=-1, no button role): moving a card is a
             drag gesture with no keyboard equivalent. Keyboard users still get the per-card menu via
             Shift+F10 on the focused card (remove-prerequisite entries) and Ctrl+Enter connect mode,
             so nothing is silently unreachable — do NOT fake role="button" on a non-activatable grip. -->
        <button class="depv-task__grip" draggable="false" tabindex="-1"
                :title="$t('statsA.DepView.moveHint')" :aria-label="$t('statsA.DepView.moveHint')"
                @pointerdown.prevent.stop="onGripDown(t, $event)">
          <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
            <circle cx="2.5" cy="2.5" r="1.2" fill="currentColor"/><circle cx="7.5" cy="2.5" r="1.2" fill="currentColor"/>
            <circle cx="2.5" cy="7.5" r="1.2" fill="currentColor"/><circle cx="7.5" cy="7.5" r="1.2" fill="currentColor"/>
          </svg>
        </button>
        <div class="depv-task__main">
              <span class="td-check" :class="{on: !!t.complete}" role="checkbox" :aria-checked="t.complete ? 'true' : 'false'"
                    :aria-label="$t('statsJ.TodoItem.markDone')" tabindex="0"
                    @click.stop="completeTask(t)" @keydown="onCompleteKey(t, $event)">
                <svg v-if="t.complete" class="td-check-svg" viewBox="0 0 12 12" aria-hidden="true">
                  <polyline points="2,6.2 5,9 10,3" fill="none" stroke="#fff" stroke-width="1.8"
                            stroke-linecap="round" stroke-linejoin="round" pathLength="1"/>
                </svg>
              </span>
              <span class="depv-task__text" :class="{'depv-task__text--done': t.complete}">{{ t.taskContent || $t('statsA.DepView.noTitle') }}</span>
              <span v-if="t.dayStart" class="depv-task__due">{{ dueLabel(t) }}</span>
              <button class="mt-act mt-act--del"
                      :title="$t('statsE.TodoItem.moveToRecycleBin')" :aria-label="$t('statsE.TodoItem.moveToRecycleBin')"
                      @mousedown.stop @click.stop="quickDelete(t)">
                <app-icon name="trash" :size="13"/>
              </button>
        </div>
        <!-- blocked card second row: who it waits for, one chip per missing predecessor, click jumps to it -->
        <div v-if="!t.complete && missingOf(t).length" class="depv-task__wait">
          <span class="depv-task__wait-label">{{ $t('statsA.DepView.waiting') }}</span>
          <span v-for="m in missingOf(t)" :key="m.id" class="depv-miss" :title="m.name"
                role="button" tabindex="0"
                @click.stop="jumpTo(m.id)" @keydown.stop="onMissKey(m, $event)">{{ m.name }}</span>
          <!-- D14-A5: the list is capped at 3 chips — make the truncation explicit (EpDependencies pattern) -->
          <span v-if="missingTotalOf(t) > missingOf(t).length" class="depv-miss depv-miss--more"
                :title="$t('statsA.DepView.waitMore', { n: missingTotalOf(t) })">+{{ missingTotalOf(t) - 3 }}</span>
        </div>
      </div>
      <!-- Dependency wires: predecessor right edge -> dependent left edge; visual only, never blocks clicks -->
      <svg class="depv-wires" :width="trackW" :height="trackH" aria-hidden="true">
        <defs>
          <marker id="depv-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" :fill="wireColor"/>
          </marker>
        </defs>
        <path v-for="(w, i) in wires" :key="i" :d="w.d" fill="none" :stroke="wireColor" stroke-width="1.6"
              stroke-dasharray="5 4" marker-end="url(#depv-arrow)" opacity="0.85"/>
      </svg>
      </div>
    </div>
  </div>
</template>
<script lang="ts">
/** Dependency hierarchy view (fourth today view; rides the showDepsModule switch alone since the pd20 promotion — no developerMode requirement).
 *  列 = 依赖深度(拓扑分层):第 1 列无前置,第 n 列依赖前面某列;前置永远在左,连线恒向右。
 *  卡片状态:完成=划线置灰 / 可立即做=绿左缘 / 被阻塞=琥珀左缘+"等谁"chips。
 *  交互:单击开编辑、右键任务菜单、勾选完成(解锁联动)、拖 A 到 B 上 = A 成为 B 的前置(成环拒绝)。
 *  项目头:里程碑(M 序号/标题/日期)+ 截止 + 进度,数据来自 category store projectMeta 与 utils/milestones。
 *  FS 语义与 store/todo.js 的 isTaskReady 同源;parsePredecessors 单源在 utils/core.js。 */
import { dayjs, FMT, parsePredecessors } from '../utils/core.js'
import { toggleTomatoAttach } from '../utils/taskRow.js'
import { setDraggingTask } from '../utils/dragTask.js'
import { toggleCompleteWithUndo } from '../utils/completeAction.js'
import { deleteWithUndo, moveWithUndo, isRepeatTask } from '../utils/confirm.js'
import { taskContextMenu } from '../utils/taskMenu.js'
import { loadMilestones } from '../utils/milestones.js'
import { commit as commitCommand } from "../utils/commandBus.js"
import { roleButtonActivate, roleCheckboxActivate } from '../utils/roleButtonKey.js' // [D18-DOM3] Space+Enter activation
import { buildDepthBuckets, barycenterOrder, placeLanes, buildWirePaths } from './dep-view/layout.js'
import { missingDeps, missingCount, createsCycle, projectHeaderInfo } from './dep-view/deps.js' // structure-size ratchet: pure dependency-edge helpers // structure-size ratchet: pure layout core

export default {
  name: 'DepView',
  props: {
    /** Fixed project when embedded inside ProjectView (hides project switcher chips). */
    fixedProjectId: { type: [Number, String], default: null },
    /** Active project filter forwarded from TodayView (null = show all tasks). */
    projectFilter: { type: [Number, String], default: null }
  },
  data () {
    return { projectId: this.fixedProjectId != null ? this.fixedProjectId : (this.projectFilter != null ? this.projectFilter : null), helpOpen: false, wires: [], trackW: 0, trackH: 0, dragTid: '', dropTid: '', msList: [], msLoaded: true,
      posMap: {}, movingTid: '', dropSide: '', msError: false,
      connectSrc: '', connectTargetIdx: 0 }
  },
  computed: {
    projects () { return this.$store.getters['projectV2/all'].map(p => ({ categoryId: p.projectId, categoryName: p.name, categoryColor: p.color || 'var(--brand)' })) },
    wireColor () {
      // W66 F2: getComputedStyle is a one-shot DOM read with no reactivity — a theme switch left
      // the wires/marker on the previous brand color. Touch the reactive colorMode setting so the
      // computed re-evaluates on theme change; the CSS-variable read stays as the value source
      // (it resolves --brand for whichever theme is applied at evaluation time).
      void (this.$store && this.$store.state.settings && this.$store.state.settings.colorMode)
      const s = getComputedStyle(document.documentElement).getPropertyValue('--brand')
      return (s || '#0f9d8f').trim() || '#0f9d8f'
    },
    inScope () {
      const list = this.$store.getters['todo/activeList']
      if (this.projectId == null) return list
      if (typeof this.projectId === 'string' && this.projectId.startsWith('prj_')) {
        const links = this.$store.state.projectV2.taskProjects
        return list.filter(t => links[t.taskId] === this.projectId)
      }
      return list.filter(t => t.categoryId === this.projectId)
    },
    /** Topological depth determines automatic card layout. Bucketing core: dep-view/layout.js */
    depthSeq () {
      const list = this.inScope
      const byId = {}
      for (let i = 0; i < list.length; i++) byId[list[i].taskId] = list[i]
      const buckets = buildDepthBuckets(list, t => parsePredecessors(t.predecessors).filter(pid => byId[pid]))
      const rank = (t) => (t.complete ? 2 : (this.missingOf(t).length ? 1 : 0))
      return buckets.map(b => b.sort((a, c) =>
        rank(a) - rank(c) || (a.dayStart || 0) - (c.dayStart || 0) || (a.createTime || 0) - (c.createTime || 0)))
    },
    /** 项目头聚合:里程碑/截止/进度一次算好给模板(shaping in dep-view/deps.js, structure-size ratchet) */
    projectInfo () {
      if (this.projectId == null) return null
      const byId = this.$store && this.$store.getters && this.$store.getters['projectV2/byId']
      const v2 = typeof byId === 'function' ? byId(this.projectId) : null
      const legacyId = v2 && v2.legacyCategoryId != null ? v2.legacyCategoryId : this.projectId
      const legacyMeta = (this.$store.getters['category/projectMeta'] || {})[legacyId] || {}
      const meta = (v2 && v2.deadline) ? { ...legacyMeta, deadline: v2.deadline } : legacyMeta
      return projectHeaderInfo({
        cat: this.projects.find(p => p.categoryId === this.projectId),
        meta,
        list: this.inScope,
        msList: this.msList,
        // [w27] reactive (store todayTimestamp, 60s flip) — a bare dayjs() had no dep and froze overdue/today past midnight
        today0: this.$store.state.todo.todayTimestamp || +dayjs().startOf('day'),
        t: (k, p) => this.$t(k, p)
      })
    },
    /** Connect mode: candidate target cards (every in-scope card except the source) */
    connectTargets () {
      if (!this.connectSrc) return []
      return this.inScope.filter(t => t.taskId !== this.connectSrc)
    },
    /** Currently highlighted target card id (wraps around; '' when not in connect mode) */
    connectTargetId () {
      // W66 F2: connectTargets is a computed property, not a method — calling it as a function
      // threw TypeError the moment connect mode started (connectTargetId sits in the template's
      // class binding, so entering connect mode crashed the render).
      const tg = this.connectTargets
      if (!tg.length) return ''
      const i = ((this.connectTargetIdx % tg.length) + tg.length) % tg.length
      return tg[i].taskId
    },
    connectSrcName () {
      const s = this.inScope.find(x => x.taskId === this.connectSrc)
      return (s && (s.taskContent || s.taskId)) || ''
    }
  },
  watch: {
    projectFilter (v) {
      if (this.fixedProjectId != null) return
      const next = v || null
      if (next !== this.projectId) this.projectId = next
    },
    projectId () {
      // Cancel active wiring when the project scope changes.
      this.cancelConnect()
      this.loadMs()
      this.loadPos()
      this.$nextTick(this.drawWires)
    },
    inScope: {
      deep: false,
      handler () { this.$nextTick(() => { this.ensurePositions(); this.drawWires() }); if (this.connectSrc && !this.inScope.some(x => x.taskId === this.connectSrc)) this.cancelConnect() }
    }
  },
    mounted () {
      // Respect passed project filter or default to All (null) — never hijack to projects[0].
      this.loadMs()
      this.loadPos()
      this.$nextTick(this.drawWires)
      // round3-ux-perf-5: rAF-gate the resize redraw (same pattern as onGripMove) — drawWires
      // reads getBoundingClientRect per card and rebuilds every wire path, which ran per resize
      // tick during a window drag. Final wires unchanged: the last frame draws with final geometry.
      window.addEventListener('resize', this.onResizeWires)
      // Y7 (sync-coverage-2): milestones in the header strip were loaded once at mount — an inbound
      // sync round (or CLI milestone write) never refreshed an open DepView. Re-read on
      // todos-changed broadcasts, throttled (loadMs itself guards stale project switches).
      if (window.todoAPI && window.todoAPI.onTodosChanged) {
        this._offTodosChanged = window.todoAPI.onTodosChanged(() => {
          const now = Date.now()
          if (this._msRefreshAt && now - this._msRefreshAt < 2000) return
          this._msRefreshAt = now
          try { this.loadMs(); this.$store.dispatch('category/loadProjectMeta') } catch (e) { /* keep current state */ }
        })
      }
    },
    beforeUnmount () {
      window.removeEventListener('resize', this.onResizeWires)
      if (this._rzRaf) cancelAnimationFrame(this._rzRaf)
      if (this._offTodosChanged) { try { this._offTodosChanged() } catch (e) { /* already off */ } }
      window.removeEventListener('pointermove', this.onGripMove)
      window.removeEventListener('pointerup', this.onGripUp)
      this.flushPos()
    },
  methods: {
    /** 右键菜单 = 共享任务菜单 + 每条前置一个"移除前置"入口(带 5s 撤销),删除依赖不再只能靠拖拽逆向操作 */
    taskContextMenu (t, e) {
      const extra = []
      const preds = parsePredecessors(t.predecessors)
      const all = this.allLiveById()
      for (let i = 0; i < preds.length; i++) {
        const pid = preds[i]
        const p = all[pid]
        const name = (p && p.taskContent) || pid
        extra.push({
          icon: 'x',
          danger: true,
          label: this.$t('statsA.DepView.removeDep', { a: name }),
          fn: () => this.removeDependency(t, pid, name)
        })
      }
      taskContextMenu(this, t, e, null, extra)
    },
    /** target.predecessors -= prereqId(带 5s 撤销 toast,与 addDependency 同一撤销出口) */
    removeDependency (target, prereqId, name) {
      const cur = parsePredecessors(target.predecessors)
      if (cur.indexOf(prereqId) < 0) return
      const prevDeps = cur.slice()
      moveWithUndo(this, {
        label: this.$t('statsA.DepView.depRemoved', { a: name || prereqId, b: target.taskContent || '' }),
        apply: () => { this.$store.dispatch('todo/updateTodoFields', { taskId: target.taskId, patch: { predecessors: cur.filter(x => x !== prereqId), status: 'update' } }) },
        revert: () => {
          this.$store.dispatch('todo/updateTodoFields', { taskId: target.taskId, patch: { predecessors: prevDeps, status: 'update' } })
          this.$nextTick(this.drawWires)
        }
      })
      this.$nextTick(this.drawWires)
    },
    // —— 画布布局:位置持久化 + 自动整理(自由画布是定稿形态,分层只是布局算法) ——
    posKey () { return 'depView.pos.v1:' + (this.projectId == null ? 'all' : String(this.projectId)) },
    /** [D15-A16] layout loss is INVISIBLE today: a corrupt posMap resets to {} and a failed
     *  persistence put is swallowed — the user only finds out their saved layout is gone when it
     *  is gone. Both failures now surface, warn-ONCE per session (savePos debounces at 400ms; a
     *  persistent failure would otherwise toast-storm on every drag). */
    warnOncePosFailure (key, detail) {
      if (this['_posWarn_' + key]) return
      this['_posWarn_' + key] = true
      try { this.$message.warning(this.$t('statsA.DepView.' + (key === 'load' ? 'posLoadFailed' : 'posSaveFailed'), { msg: String(detail || '').slice(0, 120) })) } catch { /* toast is best-effort */ }
    },
    loadPos () {
      this.posMap = {}
      // [W57 F1] no-bridge guard (same `window.todoAPI &&` convention as the component's other
      // IO): a bridgeless host used to TypeError here on mounted. Without a bridge the posMap
      // just stays empty (flushPos already carries the legacyDbCall fallback for saves).
      if (!window.todoAPI || !window.todoAPI.dbCall) return
      // Sequence token: on rapid project switches, a stale response must not overwrite the newer posMap
      const seq = this._posSeq = (this._posSeq || 0) + 1
      window.todoAPI.dbCall('getMeta', this.posKey()).then(raw => {
        if (seq !== this._posSeq) return
        try { this.posMap = JSON.parse(raw) || {} } catch (e) { this.posMap = {}; this.warnOncePosFailure('load', e && e.message) }
        this.ensurePositions()
        this.$nextTick(this.drawWires)
      }).catch(e => { if (seq === this._posSeq) { this.warnOncePosFailure('load', e && e.message); this.ensurePositions() } })
    },
    savePosTimer: null,
    savePos () {
      clearTimeout(this.savePosTimer)
      this.savePosTimer = setTimeout(() => this.flushPos(), 400)
    },
    flushPos () {
      clearTimeout(this.savePosTimer)
      commitCommand("meta", "put", [this.posKey(), JSON.stringify(this.posMap)])
        .catch(e => { console.error('[depview] posMap persist failed:', e); this.warnOncePosFailure('save', e && e.message) })
    },
    /** Auto-layout: barycenter ordering + lane placement core in dep-view/layout.js; this method
     *  only wires component state (depthSeq/inScope/parsePredecessors) and DOM-measured heights. */
    computeAutoLayout () {
      const lanes = this.depthSeq
      const byLane = {}
      lanes.forEach((lane, li) => lane.forEach(t => { byLane[t.taskId] = li }))
      const order0 = lanes.map(lane => lane.map(t => t.taskId))
      const predsOf = {}
      const list = this.inScope
      for (let i = 0; i < list.length; i++) predsOf[list[i].taskId] = parsePredecessors(list[i].predecessors).filter(id => byLane[id] != null)
      const order = barycenterOrder(order0, predsOf)
      // 实测卡高(拿不到就回退 84)
      const heights = {}
      const cards = this.$refs.track ? this.$refs.track.querySelectorAll('.depv-task') : []
      for (let c = 0; c < cards.length; c++) heights[cards[c].getAttribute('data-tid')] = cards[c].getBoundingClientRect().height
      return placeLanes(order, heights)
    },
    ensurePositions () {
      const layout = this.computeAutoLayout()
      // 死键清理:posMap 只保留当前 scope 内还存在的任务,否则删除/移走的卡片位置永远留在 meta 里
      const live = {}
      const list = this.inScope
      for (let n = 0; n < list.length; n++) live[list[n].taskId] = true
      let changed = false
      for (const dead in this.posMap) {
        if (!live[dead]) { delete this.posMap[dead]; changed = true }
      }
      for (const id in layout) {
        if (!this.posMap[id]) { this.posMap[id] = layout[id]; changed = true }
      }
      if (changed) this.savePos()
    },
    tidyUp () {
      this.posMap = this.computeAutoLayout()
      this.savePos()
      this.$nextTick(this.drawWires)
    },
    /** Grip-drag moves the card (pointer capture); linking stays on the native HTML5 drag of the
     *  card body, so the two gestures never compete. preventDefault on pointerdown suppresses the
     *  native drag from the handle. */
    onGripDown (t, e) {
      let p = this.posMap[t.taskId]
      if (!p) { p = { x: 0, y: 0 }; this.posMap[t.taskId] = p }
      const track = this.$refs.track
      const tr = track ? track.getBoundingClientRect() : { left: 0, top: 0 }
      this._mv = { tid: t.taskId, ox: e.clientX - tr.left - p.x, oy: e.clientY - tr.top - p.y, tr }
      this.movingTid = t.taskId
      window.addEventListener('pointermove', this.onGripMove)
      window.addEventListener('pointerup', this.onGripUp)
    },
    onGripMove (e) {
      const mv = this._mv
      if (!mv) return
      const p = this.posMap[mv.tid]
      if (!p) return
      p.x = Math.max(0, Math.round(e.clientX - mv.tr.left - mv.ox))
      p.y = Math.max(0, Math.round(e.clientY - mv.tr.top - mv.oy))
      if (!this._mvRaf) this._mvRaf = requestAnimationFrame(() => { this._mvRaf = 0; this.drawWires() })
    },
    // round3-ux-perf-5: coalesced resize redraw — one drawWires per frame at final geometry
    onResizeWires () {
      if (this._rzRaf) return
      this._rzRaf = requestAnimationFrame(() => { this._rzRaf = 0; this.drawWires() })
    },
    onGripUp () {
      if (!this._mv) return
      this._mv = null
      this.movingTid = ''
      window.removeEventListener('pointermove', this.onGripMove)
      window.removeEventListener('pointerup', this.onGripUp)
      this.savePos()
      this.drawWires()
    },
    rawOf (t) { return this.$store.state.todo.todoList.find(function (x) { return x.taskId === t.taskId }) || t },
    openEdit (t) { this.$store.commit('ui/openEdit', this.rawOf(t)) },
    onCardClick (t) { if (this.connectSrc) { this.cancelConnect(); return } this.openEdit(t) },
    // —— Connect mode: keyboard-only dependency wiring (2026-09-12).
    // Focused card + `c` (or Ctrl/Cmd+Enter) = enter connect mode with the card as SOURCE;
    // Tab / arrows move a visual target highlight (component state, focus never leaves the
    // source card); Enter confirms; Esc always cancels. Confirmation reuses addDependency,
    // the exact same write path (incl. cycle rejection) as the mouse drag-drop onDrop. ——
    startConnect (t) {
      this.connectSrc = t.taskId
      this.connectTargetIdx = 0
    },
    cancelConnect () {
      this.connectSrc = ''
      this.connectTargetIdx = 0
    },
    moveConnectTarget (delta) {
      const n = this.connectTargets.length // W66 F2: computed, not a method (see connectTargetId)
      if (!n) return
      this.connectTargetIdx = ((this.connectTargetIdx + delta) % n + n) % n
    },
    confirmConnect () {
      const id = this.connectTargetId
      const src = this.inScope.find(x => x.taskId === this.connectSrc)
      const tg = id && this.inScope.find(x => x.taskId === id)
      this.cancelConnect()
      if (!src || !tg) return
      // Same semantics as dropping onto the target's LEFT half: source becomes the target's prerequisite
      this.addDependency(tg, src.taskId, src, tg)
    },
    onCardKeydown (t, e) {
      if (this.connectSrc) {
        const k = e.key
        if (k === 'Escape') { e.preventDefault(); this.cancelConnect(); return }
        if (k === 'Tab') { e.preventDefault(); this.moveConnectTarget(e.shiftKey ? -1 : 1); return }
        if (k === 'ArrowRight' || k === 'ArrowDown') { e.preventDefault(); this.moveConnectTarget(1); return }
        if (k === 'ArrowLeft' || k === 'ArrowUp') { e.preventDefault(); this.moveConnectTarget(-1); return }
        if (k === 'Enter') { e.preventDefault(); this.confirmConnect(); return }
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        if (e.ctrlKey || e.metaKey) this.startConnect(t)
        else this.openEdit(t)
        return
      }
      if ((e.key === 'c' || e.key === 'C') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        this.startConnect(t)
        return
      }
      // Keyboard context menu (Shift+F10 also fires native contextmenu in Chromium; explicit
      // handling keeps the "remove prerequisite" entries reachable even where it doesn't)
      if (e.key === 'F10' && e.shiftKey) {
        e.preventDefault()
        this.taskContextMenu(t, e)
      }
    },
    jumpTo (id) {
      const p = this.$store.state.todo.todoList.find(function (x) { return x.taskId === id })
      if (p) this.$store.commit('ui/openEdit', p)
    },
    loadMs () {
      const seq = this._msSeq = (this._msSeq || 0) + 1
      this.msList = []
      this.msError = false
      // 加载中与空态区分:避免异步里程碑未返回时闪"未设里程碑"假态
      this.msLoaded = this.projectId == null
      if (this.projectId == null) return
      const reqProjectId = this.projectId
      const byId = this.$store && this.$store.getters && this.$store.getters['projectV2/byId']
      const metaProject = typeof byId === 'function' ? byId(reqProjectId) : null
      const pid = (metaProject && metaProject.legacyCategoryId) || reqProjectId
      loadMilestones(pid).then(ms => {
        if (seq === this._msSeq && this.projectId === reqProjectId) { this.msList = ms || []; this.msLoaded = true }
      }).catch(() => {
        if (seq === this._msSeq && this.projectId === reqProjectId) { this.msLoaded = true; this.msError = true }
      })
    },
    /** 阻塞/ready 判定的任务表:必须用全量未删任务(含 scope 外/跨项目前置),
     *  否则前置在别的项目时 byId 查不到,依赖卡会被误判为 ready */
    allLiveById () {
      const byId = {}
      const list = this.$store.getters['todo/activeList']
      for (let i = 0; i < list.length; i++) byId[list[i].taskId] = list[i]
      return byId
    },
    missingOf (t) { return missingDeps(t, this.allLiveById()) }, // dep-view/deps.js (structure-size ratchet)
    missingTotalOf (t) { return missingCount(t, this.allLiveById()) },
    /* [D18-DOM3] ARIA checkbox pattern: Space joins Enter on the complete toggle (stopped so the
       card's own activation doesn't double-fire) */
    onCompleteKey (t, e) {
      roleCheckboxActivate(function () { this.completeTask(t) }).call(this, e)
    },
    /* [D18-DOM3] Predecessor chips are buttons now (was click-only): Space/Enter jump to the
       prerequisite, stopped so the card's edit activation doesn't double-fire */
    onMissKey (m, e) {
      roleButtonActivate(function () { this.jumpTo(m.id) }, { stop: true }).call(this, e)
    },
    completeTask (t) {
      toggleCompleteWithUndo({
        store: this.$store, message: this.$message, todo: this.rawOf(t),
        announce: function (m) { if (this.$announce) this.$announce(m) }.bind(this)
      })
    },
    // repeatId deletes: route through the globally-mounted RepeatDeleteModal (TodoItem scope contract)
    quickDelete (t) {
      const todo = this.rawOf(t)
      // W83-F1: legacy 'null' sentinel is not a repeat — plain tasks go to plain delete
      if (isRepeatTask(todo)) { this.$store.commit('ui/askRepeatDelete', todo.taskId); return }
      deleteWithUndo(this, this.$store, todo)
    },
    toggleTomato (t) { toggleTomatoAttach(this.$store, t) },
    dueLabel (t) { return t.dayStart ? dayjs(t.dayStart).format(FMT.cnDate) : '' },
    // —— 拖拽建依赖:落到目标卡左半 = 拖的卡成为前置(指向右);落到右半 = 目标卡成为拖卡的前置。
    // 左/右缘分别高亮,方向一目了然(用户定稿 2026-09-06:整卡高亮分不清谁依赖谁) ——
    sideOf (t, e) {
      const rect = e.currentTarget ? e.currentTarget.getBoundingClientRect() : { left: 0, width: 0 }
      return (e.clientX - rect.left) < rect.width / 2 ? 'left' : 'right'
    },
    onDragStart (t, e) {
      this.dragTid = t.taskId
      try { e.dataTransfer.setData('text/plain', t.taskId) } catch (err) { /* IE 形态忽略 */ }
      e.dataTransfer.effectAllowed = 'link'
      setDraggingTask(t.taskId) // lets drop targets preview the drop (time rail), same as TodoItem
    },
    onDragEnd () { this.dragTid = ''; this.dropTid = ''; this.dropSide = ''; setDraggingTask('') },
    onDragOver (t, e) {
      if (!this.dragTid || this.dragTid === t.taskId) return
      this.dropTid = t.taskId
      this.dropSide = this.sideOf(t, e)
    },
    onDragLeave (t) { if (this.dropTid === t.taskId) { this.dropTid = ''; this.dropSide = '' } },
    onDrop (t, e) {
      const srcId = this.dragTid
      const side = this.dropSide || this.sideOf(t, e)
      this.dropTid = ''
      this.dropSide = ''
      this.dragTid = ''
      if (!srcId || srcId === t.taskId) return
      // left: 拖的卡成为目标的前置(A 指向 B);right: 目标卡成为拖卡的前置(B 指向 A)
      // D15: resolve the dragged card ONCE and hand the OBJECT to addDependency on both branches —
      // the right branch used to pass the raw id string as dependentTask, so the undo toast lost
      // the dragged task's name (a string has no .taskContent).
      const srcTask = this.inScope.find(x => x.taskId === srcId)
      if (side === 'right') this.addDependency(srcTask, t.taskId, t, srcTask)
      else this.addDependency(t, srcId, srcTask, t)
    },
    /** target.prerequisites += prereqId(成环拒绝 + 撤销出口);srcNames 仅用于 toast 文案 */
    addDependency (target, prereqId, prereqTask, dependentTask) {
      if (!target || !prereqTask) return
      const cur = parsePredecessors(target.predecessors)
      if (cur.indexOf(prereqId) >= 0) return
      // 成环检测:prereq 的前置链里若已(直接或间接)依赖 target,再加边就闭环(全量表遍历,dep-view/deps.js)
      if (createsCycle(target, prereqId, this.allLiveById())) {
        this.$message.error(this.$t('statsA.DepView.cycleErr', { b: target.taskContent || '' }))
        return
      }
      const prevDeps = cur.slice()
      moveWithUndo(this, {
        label: this.$t('statsA.DepView.depAdded', { a: prereqTask.taskContent || '', b: dependentTask.taskContent || '' }),
        apply: () => { this.$store.dispatch('todo/updateTodoFields', { taskId: target.taskId, patch: { predecessors: cur.concat(prereqId), status: 'update' } }) },
        revert: () => {
          this.$store.dispatch('todo/updateTodoFields', { taskId: target.taskId, patch: { predecessors: prevDeps, status: 'update' } })
          this.$nextTick(this.drawWires)
        }
      })
      this.$nextTick(this.drawWires)
    },
    /** 依赖连线:前置卡右缘 → 依赖卡左缘(画布上随卡片实时位置走) */
    drawWires () {
      const track = this.$refs.track
      if (!track) return
      const wrect = track.getBoundingClientRect()
      // 画布尺寸 = 卡片位置包围盒 ∪ 视口,绝对定位下 scrollWidth 不再反映内容,必须自算
      let maxX = wrect.width, maxY = wrect.height
      // 包围盒只统计现存卡片的位置(posMap 里的死键不应把画布越撑越大)
      const cards0 = track.querySelectorAll('.depv-task')
      const liveIds = {}
      for (let b0 = 0; b0 < cards0.length; b0++) liveIds[cards0[b0].getAttribute('data-tid')] = true
      for (const b in this.posMap) {
        if (!liveIds[b]) continue
        const pb = this.posMap[b]
        maxX = Math.max(maxX, pb.x + 300)
        maxY = Math.max(maxY, pb.y + 160)
      }
      this.trackW = Math.round(maxX)
      this.trackH = Math.round(maxY)
      // Path geometry: dep-view/layout.js buildWirePaths (structure-size ratchet)
      const cards = track.querySelectorAll('.depv-task')
      const pos = {}
      for (let i = 0; i < cards.length; i++) {
        const r = cards[i].getBoundingClientRect()
        pos[cards[i].getAttribute('data-tid')] = r
      }
      this.wires = buildWirePaths(pos, wrect, this.inScope, parsePredecessors)
    }
  }
}
</script>

<style>
/* Global (unscoped) styles extracted verbatim to dep-view/depView.css (structure-size ratchet) */
@import "./dep-view/depView.css";
</style>
