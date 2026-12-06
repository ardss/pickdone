/**
 * Workspace store (win-bind feature, renderer side).
 *
 * A task's workspace is the set of windows and pages bound to it (owner decision 2026-12-06:
 * "一个任务可以多窗口，并且需要绑定到具体网页…它的定位其实是一个工作区").
 *
 * State machine:
 *   bindings: { [taskId]: Array<{ id, ref }> }   — hydrated from winBindList at mount, filtered
 *              against the known todo list (orphan bindings of deleted tasks are hidden,
 *              main-process data is never pruned from the renderer). ref.url is filled in by the
 *              main process after the bind, for a browser page; it arrives as a change event.
 *   identifying / activating: taskId|null — in-flight flags for the two async flows
 *   lastFeedback: { taskId, kind, reason? }|null
 *     kind ∈ 'bound'|'bind-failed'|'activated'|'activate-failed'|'unbound'
 *     (cancel paths produce NO feedback — silent, per contract)
 *
 * The single binding entry point is releaseOutside(taskId), dispatched from
 * TodoItem.onDragEnd when the geometry gate says the release happened outside
 * the window — every such release ADDS one entry. Identify is zero-argument (the
 * main process reads the cursor itself); the identify returnee `window` is passed
 * to bind VERBATIM.
 *
 * Feature-detect: while the preload/main side is absent (window.todoAPI without
 * the winBind* keys — e.g. older host during rollout), every action degrades
 * silently: no IPC, no feedback, no throw. A missing capability is not a failed
 * operation. Once present, rejections are NEVER swallowed (F8 doctrine): the
 * bind flow surfaces them as bind-failed feedback + error toast.
 */
import i18n from '../i18n/index.js'

const t = (key, params) => {
  try { return i18n.global.t(key, params) } catch (e) { return key }
}
/** Toast through the mounted root proxy (main.js assigns window.appUI after bootstrap).
 *  Absent host (unit tests, early boot) degrades silently — lastFeedback still records everything. */
function toast (kind, msg) {
  try {
    const m = window.appUI && window.appUI.$message
    if (m && typeof m[kind] === 'function') m[kind](msg)
  } catch (e) { /* stub host */ }
}
function api () {
  try { return (typeof window !== 'undefined' && window.todoAPI) || null } catch (e) { return null }
}
/** Full win-bind surface present? One missing key = feature off (rollout guard). */
function winBindApi () {
  const a = api()
  // [QA r1 #1] the key surface is preload's (src/preload/index.js winBindIdentify + contracts.d.ts);
  // an "UnderCursor"-suffixed name here made winBindApi() permanently null — every UI action silently off.
  return (a && a.winBindIdentify && a.winBindBind && a.winBindActivate && a.winBindUnbind && a.winBindList) ? a : null
}
/** Entries of one task, oldest first; [] for a task without a workspace. */
function entriesOf (state, taskId) {
  return (state && state.bindings && Array.isArray(state.bindings[taskId])) ? state.bindings[taskId] : []
}
/** Short name of an entry for the UI: the page's address for a page entry, the process otherwise. */
export function entryLabel (ref) {
  const r = ref || {}
  return r.url || r.processName || ''
}

/** Session-once hydration guard: every TodoItem row dispatches initFromList on mount; the FIRST
 *  successful pull settles it for the whole renderer session (a failed pull retries on the next
 *  row mount). Module-level (not state) on purpose: the contract state shape is exactly four
 *  fields; a renderer reload (main window rebuild) resets it with the module. */
let hydratedOnce = false

/** [QA r1 #4] Session-once subscription arming: the main process broadcasts 'win-bind-changed'
 *  {reason:'bind'|'update'|'unbind', taskId} to ALL windows on every main-side binding mutation.
 *  initFromList arms the subscription once per renderer session; the callback re-pulls the list
 *  (idempotent full refresh — the originator window's echo just converges to the same truth, no loop). */
let changeSubscribed = false
function armChangeSubscription (a, dispatch) {
  if (changeSubscribed || !a || typeof a.onWinBindChanged !== 'function') return
  try {
    a.onWinBindChanged(() => {
      try { dispatch('refresh') } catch (e) { /* store torn down (window closing) */ }
    })
    changeSubscribed = true
  } catch (e) {
    // subscription itself failed (old preload without the key is filtered by the typeof check;
    // a throw here means a broken bridge — retry on the next row mount)
  }
}

export default {
  namespaced: true,
  state: () => ({
    bindings: {},
    identifying: null,
    activating: null,
    lastFeedback: null
  }),
  getters: {
    /** Entries of a task, oldest first ([] when it has no workspace). */
    of: state => taskId => entriesOf(state, taskId)
  },
  mutations: {
    SET_BINDINGS (s, map) { s.bindings = map || {} },
    ADD_BINDING (s, { taskId, entry }) {
      const list = entriesOf(s, taskId).filter(x => x.id !== entry.id)
      s.bindings = { ...s.bindings, [taskId]: [...list, entry] }
    },
    UPDATE_BINDING (s, { taskId, entry }) {
      const list = entriesOf(s, taskId)
      if (!list.some(x => x.id === entry.id)) { // an entry we have not seen yet (change event raced the bind reply)
        s.bindings = { ...s.bindings, [taskId]: [...list, entry] }
        return
      }
      s.bindings = { ...s.bindings, [taskId]: list.map(x => x.id === entry.id ? entry : x) }
    },
    REMOVE_BINDING (s, { taskId, entryId }) {
      const list = entriesOf(s, taskId)
      if (!list.length) return
      const next = entryId ? list.filter(x => x.id !== entryId) : []
      const map = { ...s.bindings }
      if (next.length) map[taskId] = next
      else delete map[taskId]
      s.bindings = map
    },
    PATCH_STATUS (s, { key, value }) {
      if (key === 'identifying' || key === 'activating') s[key] = value
    },
    SET_FEEDBACK (s, fb) { s.lastFeedback = fb }
  },
  actions: {
    /** Pull every entry and keep only tasks the renderer still knows (orphan filtering — main
     *  never GCs deleted tasks' bindings by contract). Shared by hydration and the
     *  win-bind-changed refresh; resolves true on success. */
    async refresh ({ commit, rootState }) {
      const a = winBindApi()
      if (!a) return false
      try {
        const { bindings } = await a.winBindList()
        const known = new Set(((rootState && rootState.todo && rootState.todo.todoList) || []).map(x => x && x.taskId).filter(Boolean))
        const map = {}
        for (const b of bindings || []) {
          if (b && b.id && b.taskId && known.has(b.taskId) && b.ref) {
            if (!map[b.taskId]) map[b.taskId] = []
            map[b.taskId].push({ id: b.id, ref: b.ref })
          }
        }
        commit('SET_BINDINGS', map)
        return true
      } catch (e) {
        console.error('[winbind] list failed:', e)
        return false
      }
    },
    /** Mount-time hydration: first successful pull settles the session (failed pulls retry on
     *  the next row mount). Also the single arming point of the win-bind-changed subscription
     *  (armed regardless of hydration outcome — changeSubscribed is its own session-once guard). */
    async initFromList ({ dispatch }) {
      const a = winBindApi()
      if (!a) return
      armChangeSubscription(a, dispatch)
      if (hydratedOnce) return
      if (await dispatch('refresh')) hydratedOnce = true
    },
    /** The ONLY binding entry: called from TodoItem.onDragEnd when the release was
     *  outside the window. Payload { taskId, wasCancelled?, cancelRecheckDelayMs? } (object
     *  shape: Vuex dispatch drops third args, so the probe rides inside the payload).
     *  window==null (BUTTON_DOWN/NO_WINDOW/DESKTOP/OWN_WINDOW/ADAPTER_ERROR/TIMEOUT —
     *  Esc-outside, desktop, taskbar drops) is a silent cancel.
     *
     *  [QA r1-P1] wasCancelled (optional, fn -> boolean|Promise<boolean>): for a
     *  dropEffect==='none' outside release the drag may STILL be a completed one — the OLE
     *  target under the cursor simply refused text/move (mspaint & friends), which is
     *  indistinguishable from an Esc cancel inside the dragend event itself. TodoItem passes
     *  an Escape-key probe here; we hold the identify snapshot (taken immediately, cursor
     *  still at the release point) for a short re-check window before binding. Live probe
     *  2026-10-29: Esc-cancel delivers Escape keydown to the drag-source DOM ~12ms AFTER
     *  dragend; the identify roundtrip alone is 50-100ms, so the default 200ms re-check
     *  (cancelRecheckDelayMs, injectable for tests) covers it with >5x margin. A cancel
     *  verdict is a SILENT drop of the snapshot — same contract as a null-window reason. */
    async releaseOutside ({ state, commit }, payload) {
      const a = winBindApi()
      const taskId = payload && payload.taskId
      if (!a || !taskId) return
      commit('PATCH_STATUS', { key: 'identifying', value: taskId })
      try {
        const r = await a.winBindIdentify()
        if (!r || !r.window) return // silent cancel — every null-window reason is user-intent or nothing-to-bind
        if (typeof payload.wasCancelled === 'function') {
          await new Promise(resolve => setTimeout(resolve, Number.isFinite(payload.cancelRecheckDelayMs) ? payload.cancelRecheckDelayMs : 200))
          if (await payload.wasCancelled()) return // Esc-cancelled after all — drop the snapshot, stay silent
        }
        const b = await a.winBindBind(taskId, r.window)
        if (b && b.ok && b.binding) {
          const entry = { id: b.binding.id, ref: b.binding.ref }
          commit('ADD_BINDING', { taskId, entry })
          commit('SET_FEEDBACK', { taskId, kind: 'bound' })
          toast('success', t('statsJ.winbind.bound', { name: r.window.processName || '', n: entriesOf(state, taskId).length }))
        } else {
          const reason = (b && b.reason) || 'BAD_ARGS'
          commit('SET_FEEDBACK', { taskId, kind: 'bind-failed', reason })
          toast('error', t(reason === 'STORE_ERROR' ? 'statsJ.winbind.taskFull' : 'statsJ.winbind.boundFailed'))
        }
      } catch (e) {
        // rejected identify/bind promise: never swallow silently (F8 doctrine)
        console.error('[winbind] releaseOutside failed:', e)
        commit('SET_FEEDBACK', { taskId, kind: 'bind-failed', reason: 'ADAPTER_ERROR' })
        toast('error', t('statsJ.winbind.identifyFailed'))
      } finally {
        if (state.identifying === taskId) commit('PATCH_STATUS', { key: 'identifying', value: null })
      }
    },
    /** Open one entry (entryId) or the whole workspace (no entryId). Every failure reason has
     *  user-facing copy — none silent. */
    async activate ({ commit, state }, payload) {
      const a = winBindApi()
      const taskId = payload && typeof payload === 'object' ? payload.taskId : payload
      const entryId = payload && typeof payload === 'object' ? payload.entryId : undefined
      if (!a || !taskId) return
      commit('PATCH_STATUS', { key: 'activating', value: taskId })
      try {
        const r = await a.winBindActivate(taskId, entryId)
        if (r && r.ok && Array.isArray(r.results)) {
          const reopened = r.results.filter(x => x.via === 'URL_OPENED').length
          commit('SET_FEEDBACK', { taskId, kind: 'activated' })
          toast('success', t('statsJ.winbind.workspaceOpened', { n: r.entries, opened: reopened }))
          return
        }
        if (r && r.ok) {
          commit('SET_FEEDBACK', { taskId, kind: 'activated' })
          toast('success', t(r.via === 'URL_OPENED' ? 'statsJ.winbind.pageReopened' : 'statsJ.winbind.activated'))
          return
        }
        const reason = (r && r.reason) || 'ACTIVATE_FAILED'
        commit('SET_FEEDBACK', { taskId, kind: 'activate-failed', reason })
        if (reason === 'NOT_FOUND' || reason === 'NO_BINDING') {
          toast('error', t('statsJ.winbind.notFound'))
        } else if (reason === 'AMBIGUOUS') {
          const n = (r.candidates && r.candidates.length) || 0
          toast('error', t('statsJ.winbind.ambiguous', { n }))
        } else if (reason === 'SOME_FAILED') {
          toast('warning', t('statsJ.winbind.someFailed', { failed: r.failed, n: r.entries }))
        } else if (reason === 'ADAPTER_ERROR') {
          toast('error', t('statsJ.winbind.adapterUnavailable'))
        } else if (r.flashed) {
          // SetForegroundWindow failed but the main process degraded to FlashWindow — honest copy
          toast('warning', t('statsJ.winbind.flashed'))
        } else {
          toast('error', t('statsJ.winbind.activateFailed'))
        }
      } catch (e) {
        console.error('[winbind] activate failed:', e)
        commit('SET_FEEDBACK', { taskId, kind: 'activate-failed', reason: 'ADAPTER_ERROR' })
        toast('error', t('statsJ.winbind.adapterUnavailable'))
      } finally {
        // W48 F1 owner-checked clear (same guard as releaseOutside's `identifying` finally):
        // with two concurrent activates, the first to settle must not wipe the second's
        // in-flight `activating` flag (button guard lost → double-click re-entry).
        if (state.activating === taskId) commit('PATCH_STATUS', { key: 'activating', value: null })
      }
    },
    /** Idempotent unbind of one entry (entryId) or the whole workspace: main returns
     *  {ok:true,removed:false} for unknown ids — never an error. */
    async unbind ({ commit }, payload) {
      const a = winBindApi()
      const taskId = payload && typeof payload === 'object' ? payload.taskId : payload
      const entryId = payload && typeof payload === 'object' ? payload.entryId : undefined
      if (!a || !taskId) return
      // [W51-F1] F8 contract ("rejections are NEVER swallowed"): a failed IPC unbind must not
      // LOOK successful — the entry stays, with an error toast.
      try {
        await a.winBindUnbind(taskId, entryId)
      } catch (e) {
        console.error('[winbind] unbind failed:', e)
        commit('SET_FEEDBACK', { taskId, kind: 'bind-failed', reason: 'UNBIND_FAILED' })
        toast('error', t('statsJ.winbind.boundFailed'))
        return
      }
      commit('REMOVE_BINDING', { taskId, entryId })
      commit('SET_FEEDBACK', { taskId, kind: 'unbound' })
      toast('success', t('statsJ.winbind.unbound'))
    }
  }
}
