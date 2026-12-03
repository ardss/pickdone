<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { PdActionButton, PdEmptyState, PdTaskCard, PdProjectCard, PdWorkEpisodeCard } from '../../shared/ui/index.js'
import {
  createPomodoroState,
  startFocus,
  pauseTimer,
  resumeTimer,
  abandonTimer,
  tickTimer,
  formatClock,
  computeWorkloadSummary,
  DEFAULT_DAILY_CAPACITY
} from '../../shared/cross-platform/pomodoro-engine.mjs'
import zhCN from './i18n/zh-CN.js'
import enUS from './i18n/en-US.js'

const LOCALES = { 'zh-CN': zhCN, 'en-US': enUS }
function initialLocale() {
  const saved = localStorage.getItem('pickdone-web-locale')
  if (saved === 'zh-CN' || saved === 'en-US') return saved
  return typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '') ? 'zh-CN' : 'en-US'
}
const locale = ref(initialLocale())
const t = reactive({ ...LOCALES[locale.value] })
function toggleLocale() {
  locale.value = locale.value === 'zh-CN' ? 'en-US' : 'zh-CN'
  Object.assign(t, LOCALES[locale.value])
  localStorage.setItem('pickdone-web-locale', locale.value)
  document.documentElement.lang = locale.value
}
document.documentElement.lang = locale.value
import {
  readAll,
  putRow,
  markDeleted,
  replaceAll,
  backupData,
  todayKey,
  dateInput,
  dayKey,
  newTask,
  newProject,
  newEpisode,
  episodeView,
  readOutbox,
  saveOutbox,
  clearOutbox,
  writeLocal,
  readProjectsV2,
  saveProjectsV2
} from './storage.js'
import { createDurableSyncClient, normalizeEndpoint, parsePairingInput, describeSyncError } from './sync/bridge-client.js'
import { mergePull, planPush, summarizePushResults, resolveConflictPlan, ENTITY_TO_STORE } from './sync/sync-engine.js'
import { enqueueMutation, outboxSummary } from './sync/outbox.js'
import { parseHash, hashFor } from './router.js'

// ---- Hash routing: tabs and #/task/:id deep links share desktop/Android task ids ----
const tab = ref(parseHash(location.hash).name === 'task' ? 'today' : parseHash(location.hash).name)
const deepLinkedTask = ref(parseHash(location.hash).name === 'task' ? parseHash(location.hash).id : null)
function applyHash() {
  const route = parseHash(location.hash)
  if (route.name === 'task') {
    tab.value = 'today'
    deepLinkedTask.value = route.id
    if (ready.value) {
      const task = rows.value.tasks.find(row => row.id === route.id)
      if (task && !task.deleted) startTask(task)
      else error.value = t.taskNotFound + ' ' + route.id
    }
  } else {
    tab.value = route.name
    deepLinkedTask.value = null
  }
}
function goTab(name) {
  tab.value = name
  deepLinkedTask.value = null
  history.replaceState(null, '', hashFor({ name }))
}

// ---- Theme persistence (aligned with shared/design-tokens.css [data-theme]) ----
function initialTheme() {
  const saved = localStorage.getItem('pickdone-web-theme')
  if (saved === 'dark' || saved === 'light') return saved
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark'
  return 'light'
}
function applyTheme(next) {
  document.documentElement.dataset.theme = next
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', next === 'dark' ? '#12151a' : '#f6f8fa')
}
const theme = ref(initialTheme())
applyTheme(theme.value)
function toggleTheme() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark'
  applyTheme(theme.value)
  localStorage.setItem('pickdone-web-theme', theme.value)
}

// ---- Core local-first state ----
const rows = ref({ tasks: [], projects: [], episodes: [] })
const projectsV2 = ref(readProjectsV2())
const ready = ref(false)
const error = ref('')
const notice = ref('')
const taskDraft = ref('')
const taskProject = ref(0)
const projectDraft = ref('')
const selectedProject = ref(0)
const selectedProjectV2 = ref('')
const editingTask = ref(null)
const editingProject = ref(null)
const editingEpisode = ref(null)
const episodeTask = ref('')
const episodeNote = ref('')
const episodeStart = ref(localDateTime(Date.now() - 30 * 60000))
const episodeEnd = ref(localDateTime(Date.now()))
const fileInput = ref(null)
const today = ref(todayKey())
function refreshTodayIfRolledOver() {
  const next = todayKey()
  if (next !== today.value) today.value = next
}

const activeTasks = computed(() => rows.value.tasks.filter(row => !row.deleted))
const activeProjects = computed(() => rows.value.projects.filter(row => !row.deleted && !row.isFolder))
const activeEpisodes = computed(() => rows.value.episodes.filter(row => !row.deleted && activeTasks.value.some(task => task.id === row.taskId)).sort((a, b) => b.startedAt - a.startedAt))
const todayTasks = computed(() => activeTasks.value.filter(row => Number(row.scheduledDay) === today.value).sort((a, b) => Number(a.complete) - Number(b.complete) || Number(a.sort) - Number(b.sort)))
const doneCount = computed(() => todayTasks.value.filter(row => row.complete).length)
const progress = computed(() => todayTasks.value.length ? Math.round(doneCount.value / todayTasks.value.length * 100) : 0)

function tasksForProjectV2(project) {
  if (!project) return []
  return activeTasks.value
    .filter(task => task.projectId === project.id || (project.legacyCategoryId != null && Number(task.categoryId) === project.legacyCategoryId))
    .sort((a, b) => Number(a.complete) - Number(b.complete) || Number(a.sort) - Number(b.sort))
}

const currentProjectV2 = computed(() => projectsV2.value.find(p => p.id === selectedProjectV2.value) || null)
const currentLegacyProject = computed(() => activeProjects.value.find(p => p.id === selectedProject.value) || null)
const projectTasks = computed(() => {
  if (currentProjectV2.value) return tasksForProjectV2(currentProjectV2.value)
  return activeTasks.value
    .filter(row => Number(row.categoryId) === Number(selectedProject.value))
    .sort((a, b) => Number(a.complete) - Number(b.complete) || Number(a.sort) - Number(b.sort))
})

function selectLegacyProject(id) {
  selectedProjectV2.value = ''
  selectedProject.value = id
}
function selectV2Project(id) {
  selectedProject.value = 0
  selectedProjectV2.value = id
}
function projectV2StatusLabel(status) {
  if (status === 'paused') return t.projectV2StatusPaused
  if (status === 'done') return t.projectV2StatusDone
  if (status === 'cancelled') return t.projectV2StatusCancelled
  return t.projectV2StatusActive
}

const dayLabel = computed(() => {
  void today.value
  return new Intl.DateTimeFormat(locale.value, { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date())
})
function localDateTime(ms) {
  const date = new Date(ms - new Date(ms).getTimezoneOffset() * 60000)
  return date.toISOString().slice(0, 16)
}
function taskProjectName(task) {
  if (task.projectId) {
    const v2 = projectsV2.value.find(p => p.id === task.projectId)
    if (v2) return v2.name
  }
  return activeProjects.value.find(project => project.id === Number(task.categoryId))?.name || t.noProject
}
function taskName(id) { return activeTasks.value.find(task => task.id === id)?.content || id }
function formatTime(ms) { return new Intl.DateTimeFormat(locale.value, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(ms) }
function minutes(row) { return Math.max(0, Math.round((row.endedAt - row.startedAt) / 60000)) }
async function refresh() { rows.value = await readAll() }

// ---- Pomodoro focus timer & Today workload capacity (shared/cross-platform/pomodoro-engine.mjs) ----
const dailyCapacity = ref(Number(localStorage.getItem('pickdone-web-daily-capacity')) || DEFAULT_DAILY_CAPACITY)
const workload = computed(() => computeWorkloadSummary(todayTasks.value, dailyCapacity.value))
const pomodoro = ref(createPomodoroState())
let pomoInterval = null

const defaultFocusTask = computed(() => todayTasks.value.find(task => !task.complete) || activeTasks.value.find(task => !task.complete) || null)
const pomoPhaseLabel = computed(() => {
  if (pomodoro.value.phase === 'focus') return t.pomoFocus
  if (pomodoro.value.phase === 'paused') return t.pomoPaused
  if (pomodoro.value.phase === 'break') return t.pomoBreak
  return t.pomoIdle
})
const pomoPhasePillClass = computed(() => {
  if (pomodoro.value.phase === 'focus') return 'pd-pill--brand'
  if (pomodoro.value.phase === 'paused') return 'pd-pill--warn'
  if (pomodoro.value.phase === 'break') return 'pd-pill--ok'
  return ''
})

function ensurePomoTicker() {
  if (pomoInterval) return
  pomoInterval = setInterval(async () => {
    if (pomodoro.value.phase !== 'focus' && pomodoro.value.phase !== 'break') return
    const { state, completedEpisode } = tickTimer(pomodoro.value, 1, Date.now())
    pomodoro.value = state
    if (completedEpisode) {
      if (completedEpisode.taskId) {
        try {
          const note = `Pomodoro focus (${completedEpisode.focusMinutes}m)`
          await localWrite('episodes', newEpisode(completedEpisode.taskId, note, completedEpisode.startedAt, completedEpisode.endedAt))
          await refresh()
          scheduleFlush()
        } catch { /* best-effort episode log */ }
      }
      notice.value = t.pomoCompletedNotice
    }
  }, 1000)
}

function startTaskFocus(task) {
  const target = task || defaultFocusTask.value
  pomodoro.value = startFocus(pomodoro.value, {
    taskId: target ? target.id : null,
    taskTitle: target ? target.content : t.pomoDefaultTask
  })
  ensurePomoTicker()
}
function handlePomoPause() {
  pomodoro.value = pauseTimer(pomodoro.value)
}
function handlePomoResume() {
  pomodoro.value = resumeTimer(pomodoro.value)
  ensurePomoTicker()
}
function handlePomoAbandon() {
  pomodoro.value = abandonTimer(pomodoro.value)
}

// ---- Offline continuity: durable outbox + reconnect replay (mission S5/J5) ----
const online = ref(typeof navigator !== 'undefined' ? navigator.onLine : true)
const pending = ref(0)
const flushing = ref(false)
let flushTimer = null
let flushInterval = null
let dayRolloverTimer = null
let pendingFlushAgain = false

async function recountPending() { pending.value = outboxSummary(await readOutbox()).total }
async function enqueueOp(store, rowId, kind) {
  const queue = enqueueMutation(await readOutbox(), { store, rowId, kind })
  await saveOutbox(queue)
  pending.value = outboxSummary(queue).total
}
async function localWrite(store, row) {
  await writeLocal(store, row)
  pending.value = outboxSummary(await readOutbox()).total
}
async function localDelete(store, id) {
  const changed = await markDeleted(store, id)
  if (changed) await enqueueOp(store, id, 'delete')
}
function scheduleFlush(delay = 800) {
  clearTimeout(flushTimer)
  flushTimer = setTimeout(() => { flushOutbox() }, delay)
}

// ---- Durable desktop sync (persisted in localStorage + silent /crossplatform/refresh) ----
const ENDPOINT_KEY = 'pickdone-sync-endpoint'
const LAST_PULL_KEY = 'pickdone-sync-lastpull'

const syncUrl = ref(localStorage.getItem(ENDPOINT_KEY) || sessionStorage.getItem(ENDPOINT_KEY) || '')
const syncPairPayload = ref('')
const syncCreds = ref(null)
const syncConflicts = ref([])
const syncBusy = ref(false)
const lastPullAt = ref(Number(localStorage.getItem(LAST_PULL_KEY) || sessionStorage.getItem(LAST_PULL_KEY) || 0))

const durableSync = createDurableSyncClient({
  storage: localStorage,
  onSessionChange(session) {
    syncCreds.value = session
    if (session?.endpoint) {
      syncUrl.value = session.endpoint
      localStorage.setItem(ENDPOINT_KEY, session.endpoint)
    }
  }
})

function rememberEndpoint() {
  const clean = normalizeEndpoint(syncUrl.value)
  if (clean) localStorage.setItem(ENDPOINT_KEY, clean)
  else localStorage.removeItem(ENDPOINT_KEY)
}

function recordLastPull(ts) {
  lastPullAt.value = ts
  localStorage.setItem(LAST_PULL_KEY, String(ts))
}

function applyPulledProjectsV2(result) {
  if (Array.isArray(result?.projectsV2)) {
    projectsV2.value = saveProjectsV2(result.projectsV2)
  }
}

function formatPullConflicts(conflicts) {
  return (conflicts || []).map(c => ({
    store: c.store,
    id: c.id,
    verdict: c.verdict,
    title: c.incoming?.content || c.local?.content || c.incoming?.name || c.local?.name || c.incoming?.note || c.local?.note || c.id,
    local: c.local,
    remote: c.incoming
  }))
}

function formatPushConflicts(conflicts, local) {
  return (conflicts || []).map(c => {
    const store = ENTITY_TO_STORE[c.entity] || 'tasks'
    const localRow = (local[store] || []).find(r => String(r.id) === String(c.id)) || null
    return {
      store,
      id: c.id,
      verdict: c.winner ? `conflict_${c.winner}` : 'conflict',
      title: localRow?.content || localRow?.name || localRow?.note || c.id,
      local: localRow,
      remote: null
    }
  })
}

async function flushOutbox({ forcePull = false } = {}) {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return
  if (!syncCreds.value) return
  if (flushing.value) {
    pendingFlushAgain = true
    return
  }
  const snapshotQueue = await readOutbox()
  if (!snapshotQueue.length && !forcePull) return
  flushing.value = true
  try {
    const local = await readAll()
    const { ops } = planPush(local)
    let pushed = false
    let pushConflicts = []
    let downgradedToRead = false
    if (snapshotQueue.length && ops.length) {
      if (syncCreds.value.scope === 'WRITE') {
        try {
          const pushRes = await durableSync.push(ops)
          pushed = true
          pushConflicts = formatPushConflicts(summarizePushResults(pushRes.results).conflicts, local)
        } catch (pushErr) {
          if (pushErr && pushErr.code === 'token_bad_scope') {
            // Desktop downgraded to READ: preserve outbox and continue pulling desktop updates
            downgradedToRead = true
          } else {
            throw pushErr
          }
        }
      } else {
        downgradedToRead = true
      }
    }
    const result = await durableSync.pull()
    applyPulledProjectsV2(result)
    const freshLocal = await readAll()
    const { changes, conflicts: pullConflicts } = mergePull(freshLocal, result.entities)
    for (const change of changes) await putRow(change.store, change.row)
    recordLastPull(Date.now())
    if (pushed) {
      // Only remove entries present in snapshotQueue; preserve any edits created mid-flight!
      const currentQueue = await readOutbox()
      const entryKey = item => item.id || `${item.store}:${item.rowId}:${item.ts || ''}`
      const flushedIds = new Set(snapshotQueue.map(entryKey))
      const remaining = currentQueue.filter(item => !flushedIds.has(entryKey(item)))
      if (remaining.length) await saveOutbox(remaining)
      else await clearOutbox()
      pending.value = outboxSummary(remaining).total
    }
    const allConflicts = [...pushConflicts, ...formatPullConflicts(pullConflicts)]
    if (allConflicts.length) syncConflicts.value = allConflicts
    await refresh()
    if (pushed) {
      notice.value = allConflicts.length ? (allConflicts.length + ' ' + t.syncConflicts) : t.syncConverged
    } else if (downgradedToRead && snapshotQueue.length) {
      notice.value = t.syncReadOnlyNotice
    }
  } catch (cause) {
    // Offline again, bridge unreachable, or session revoked: keep durable outbox intact for retry.
    const code = cause && (cause.code || cause.message)
    if (code === 'token_revoked' || code === 'app_locked' || code === 'origin_rejected' || code === 'token_bad_scope') {
      error.value = describeSyncError(code, locale.value)
    }
  } finally {
    flushing.value = false
    if (pendingFlushAgain) {
      pendingFlushAgain = false
      scheduleFlush(400)
    }
  }
}

function handleOnline() { online.value = true; refreshTodayIfRolledOver(); flushOutbox({ forcePull: true }) }
function handleOffline() { online.value = false }
function handleVisibilityChange() {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    refreshTodayIfRolledOver()
    if (syncCreds.value && online.value) flushOutbox({ forcePull: true })
  }
}

async function run(action) {
  error.value = ''
  notice.value = ''
  try {
    await action()
    await refresh()
    notice.value = t.saved
    scheduleFlush()
  } catch (cause) {
    error.value = t.error + cause.message
  }
}

onMounted(async () => {
  window.addEventListener('hashchange', applyHash)
  try {
    // Load durable pairing session (and migrate any legacy sessionStorage creds once).
    const existing = await durableSync.loadSession()
    if (!existing) {
      const legacyRaw = sessionStorage.getItem('pickdone-sync-creds')
      const legacyEndpoint = sessionStorage.getItem(ENDPOINT_KEY) || syncUrl.value
      if (legacyRaw && legacyEndpoint) {
        try {
          const parsed = JSON.parse(legacyRaw)
          if (parsed && parsed.token && (parsed.csrfHeader || parsed.csrf)) {
            await durableSync.saveSession({ ...parsed, endpoint: legacyEndpoint })
            sessionStorage.removeItem('pickdone-sync-creds')
          }
        } catch { /* ignore malformed legacy creds */ }
      }
    }
    await refresh()
    ready.value = true
    await recountPending()
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    flushInterval = setInterval(() => { flushOutbox() }, 10000)
    dayRolloverTimer = setInterval(refreshTodayIfRolledOver, 60_000)
    if (syncCreds.value && online.value) {
      flushOutbox({ forcePull: true })
    }
    if (deepLinkedTask.value) {
      const task = rows.value.tasks.find(row => row.id === deepLinkedTask.value)
      if (task && !task.deleted) startTask(task)
      else error.value = t.taskNotFound + ' ' + deepLinkedTask.value
    }
  } catch (cause) {
    error.value = t.storageError + ' ' + cause.message
  }
})

onUnmounted(() => {
  clearTimeout(flushTimer)
  clearInterval(flushInterval)
  clearInterval(dayRolloverTimer)
  clearInterval(pomoInterval)
  window.removeEventListener('hashchange', applyHash)
  window.removeEventListener('online', handleOnline)
  window.removeEventListener('offline', handleOffline)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
})

// ---- Task, Project & Episode mutations ----
async function addTask() {
  if (!taskDraft.value.trim()) { error.value = t.taskRequired; return }
  await run(async () => {
    await localWrite('tasks', newTask(taskDraft.value, taskProject.value))
    taskDraft.value = ''
  })
}
function startTask(task) {
  editingTask.value = {
    ...task,
    estimate: Number(task.estimate || 0),
    projectId: task.projectId || '',
    scheduledDayInput: dateInput(task.scheduledDay)
  }
}
async function saveTask() {
  const draft = editingTask.value
  if (!draft?.content.trim()) { error.value = t.taskRequired; return }
  await run(async () => {
    const nextRow = {
      ...draft,
      content: draft.content.trim(),
      categoryId: Number(draft.categoryId),
      estimate: Math.max(0, Math.min(20, Number(draft.estimate) || 0)),
      scheduledDay: dayKey(draft.scheduledDayInput),
      updatedAt: Date.now(),
      version: Number(draft.version || 0) + 1
    }
    if (draft.projectId) nextRow.projectId = String(draft.projectId)
    else delete nextRow.projectId
    delete nextRow.scheduledDayInput
    await localWrite('tasks', nextRow)
    editingTask.value = null
  })
}
async function toggleTask(task) {
  await run(() => localWrite('tasks', {
    ...task,
    complete: task.complete ? 0 : 1,
    completedAt: task.complete ? 0 : Date.now(),
    updatedAt: Date.now(),
    version: Number(task.version || 0) + 1
  }))
}
async function deleteTask(task) {
  if (confirm(t.deleteTask)) await run(() => localDelete('tasks', task.id))
}
async function addProject() {
  if (!projectDraft.value.trim()) { error.value = t.projectRequired; return }
  await run(async () => {
    await localWrite('projects', newProject(projectDraft.value, rows.value.projects))
    projectDraft.value = ''
  })
}
async function saveProject() {
  if (!editingProject.value?.name.trim()) { error.value = t.projectRequired; return }
  await run(async () => {
    await localWrite('projects', { ...editingProject.value, name: editingProject.value.name.trim(), updatedAt: Date.now() })
    editingProject.value = null
  })
}
async function deleteProject(project) {
  if (!confirm(t.deleteProject)) return
  await run(async () => {
    await localDelete('projects', project.id)
    if (selectedProject.value === project.id) selectedProject.value = 0
  })
}
function resetEpisode() {
  editingEpisode.value = null
  episodeTask.value = ''
  episodeNote.value = ''
  episodeStart.value = localDateTime(Date.now() - 30 * 60000)
  episodeEnd.value = localDateTime(Date.now())
}
function startEpisode(row) {
  editingEpisode.value = episodeView(row)
  episodeTask.value = row.taskId
  episodeNote.value = row.note || ''
  episodeStart.value = localDateTime(row.startedAt)
  episodeEnd.value = localDateTime(row.endedAt)
  tab.value = 'history'
}
async function saveEpisode() {
  if (!episodeTask.value || !episodeNote.value.trim()) { error.value = t.episodeRequired; return }
  const start = new Date(episodeStart.value).getTime()
  const end = new Date(episodeEnd.value).getTime()
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) { error.value = t.invalidTime; return }
  await run(async () => {
    const row = editingEpisode.value
      ? { ...editingEpisode.value, taskId: episodeTask.value, note: episodeNote.value.trim(), startedAt: start, endedAt: end, updatedAt: Date.now() }
      : newEpisode(episodeTask.value, episodeNote.value, start, end)
    delete row.episodeId
    delete row.summary
    await localWrite('episodes', row)
    resetEpisode()
  })
}
async function deleteEpisode(row) {
  if (confirm(t.deleteEpisode)) await run(() => localDelete('episodes', row.id))
}

// ---- Backup export / import ----
async function exportBackup() {
  try {
    const data = backupData(await readAll())
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'pickdone-web-backup-' + new Date().toISOString().slice(0, 10) + '.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (cause) { error.value = t.error + cause.message }
}
async function importBackup(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file || !confirm(t.restoreWarning)) return
  try {
    await replaceAll(JSON.parse(await file.text()))
    await refresh()
    notice.value = t.restoreSuccess
  } catch (cause) { error.value = t.invalidFile + cause.message }
}

// ---- Sync actions & 3-way conflict resolution ----
async function withSync(action, failLabel, okNotice) {
  error.value = ''
  notice.value = ''
  syncConflicts.value = []
  syncBusy.value = true
  try {
    const conflicts = await action()
    await refresh()
    syncConflicts.value = conflicts || []
    notice.value = conflicts?.length ? (conflicts.length + ' ' + t.syncConflicts) : okNotice
  } catch (cause) {
    const code = cause && (cause.code || cause.message)
    error.value = describeSyncError(code, locale.value) || (failLabel + cause.message)
  } finally {
    syncBusy.value = false
  }
}

async function doSyncPair() {
  const parsed = parsePairingInput(syncPairPayload.value)
  if (!parsed.ok) { error.value = describeSyncError('invalid_payload', locale.value); return }
  const targetEndpoint = parsed.endpoint || normalizeEndpoint(syncUrl.value)
  if (!targetEndpoint) { error.value = describeSyncError('endpoint_required', locale.value); return }
  error.value = ''
  notice.value = ''
  syncBusy.value = true
  try {
    const session = await durableSync.pair({
      baseUrl: targetEndpoint,
      challengeId: parsed.challengeId,
      code: parsed.code,
      deviceId: parsed.deviceId
    })
    syncUrl.value = session.endpoint || targetEndpoint
    rememberEndpoint()
    syncPairPayload.value = ''
    // Immediately pull desktop data after pairing so the user sees their tasks right away
    try {
      const result = await durableSync.pull()
      applyPulledProjectsV2(result)
      const local = await readAll()
      const { changes } = mergePull(local, result.entities)
      for (const change of changes) await putRow(change.store, change.row)
      recordLastPull(Date.now())
      await refresh()
    } catch { /* initial pull best-effort; user is still paired */ }
    notice.value = t.syncPaired + ' (' + (session.scope === 'WRITE' ? t.syncScopeWrite : t.syncScopeRead) + ')'
  } catch (cause) {
    const code = cause && (cause.code || cause.message)
    error.value = describeSyncError(code, locale.value) || (t.syncPairFailed + cause.message)
  } finally {
    syncBusy.value = false
  }
}

async function doSyncUnpair() {
  error.value = ''
  notice.value = ''
  await durableSync.clearSession()
  syncConflicts.value = []
  notice.value = t.syncUnpaired
}

function conflictRowLabel(row) {
  if (!row) return '—'
  const text = row.content || row.name || row.note || row.id
  return row.deleted ? `${text} (${t.conflictDeleted})` : text
}

async function doSyncNow() {
  await withSync(async () => {
    const snapshotQueue = await readOutbox()
    const local = await readAll()
    const { ops } = planPush(local)
    let pushConflicts = []
    let readOnlySkipped = false
    let pushed = false
    if (ops.length && syncCreds.value && (snapshotQueue.length > 0 || syncCreds.value.scope === 'WRITE')) {
      if (syncCreds.value.scope === 'WRITE') {
        try {
          const pushRes = await durableSync.push(ops)
          pushed = true
          pushConflicts = formatPushConflicts(summarizePushResults(pushRes.results).conflicts, local)
        } catch (err) {
          if (err && err.code === 'token_bad_scope') {
            readOnlySkipped = snapshotQueue.length > 0
          } else {
            throw err
          }
        }
      } else if (snapshotQueue.length > 0) {
        readOnlySkipped = true
      }
    }
    const result = await durableSync.pull()
    applyPulledProjectsV2(result)
    const freshLocal = await readAll()
    const { changes, conflicts } = mergePull(freshLocal, result.entities)
    for (const change of changes) await putRow(change.store, change.row)
    recordLastPull(Date.now())
    if (pushed) {
      // Preserve any edits added while doSyncNow() was in flight!
      const currentQueue = await readOutbox()
      const entryKey = item => item.id || `${item.store}:${item.rowId}:${item.ts || ''}`
      const flushedIds = new Set(snapshotQueue.map(entryKey))
      const remaining = currentQueue.filter(item => !flushedIds.has(entryKey(item)))
      if (remaining.length) await saveOutbox(remaining)
      else await clearOutbox()
      pending.value = outboxSummary(remaining).total
    }
    if (readOnlySkipped) {
      error.value = describeSyncError('token_bad_scope', locale.value)
    }
    return [...pushConflicts, ...formatPullConflicts(conflicts)]
  }, t.syncPullFailed, t.syncDone)
}

async function doSyncPull() {
  await withSync(async () => {
    const result = await durableSync.pull()
    applyPulledProjectsV2(result)
    const local = await readAll()
    const { changes, conflicts } = mergePull(local, result.entities)
    for (const change of changes) await putRow(change.store, change.row)
    recordLastPull(Date.now())
    return formatPullConflicts(conflicts)
  }, t.syncPullFailed, t.syncPullDone)
}

async function doSyncPush() {
  await withSync(async () => {
    const local = await readAll()
    const { ops } = planPush(local)
    if (!ops.length) return []
    const result = await durableSync.push(ops)
    const { conflicts } = summarizePushResults(result.results)
    return formatPushConflicts(conflicts, local)
  }, t.syncPushFailed, t.syncPushDone)
}

async function resolveConflict(conflict, choice) {
  error.value = ''
  notice.value = ''
  syncBusy.value = true
  try {
    if (choice === 'take-remote' && !conflict.remote && syncCreds.value) {
      // Push conflict without cached remote row: pull remote snapshot to adopt desktop state.
      const pulled = await durableSync.pull()
      applyPulledProjectsV2(pulled)
      const local = await readAll()
      const { changes } = mergePull(local, pulled.entities)
      for (const change of changes) await putRow(change.store, change.row)
      recordLastPull(Date.now())
    } else {
      const plan = resolveConflictPlan(conflict, choice, { existingProjects: rows.value.projects })
      const pushIdSet = new Set(plan.pushRows.map(r => String(r.id)))
      for (const row of plan.saveLocal) {
        if (pushIdSet.has(String(row.id))) await localWrite(plan.store, row)
        else await putRow(plan.store, row)
      }
      if (plan.ops.length && syncCreds.value?.scope === 'WRITE' && online.value) {
        try {
          await durableSync.push(plan.ops)
        } catch {
          // Outbox already holds the mutation and will replay on next flush.
        }
      }
    }
    syncConflicts.value = syncConflicts.value.filter(item => !(item.store === conflict.store && String(item.id) === String(conflict.id)))
    await refresh()
    notice.value = t.conflictResolved
  } catch (cause) {
    error.value = t.error + cause.message
  } finally {
    syncBusy.value = false
  }
}
</script>

<template>
  <div class="shell">
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark">✓</div>
        <div><strong>{{ t.brand }}</strong><small>{{ t.webEdition }}</small></div>
      </div>
      <p class="side-caption">{{ t.workspaceLabel }}</p>
      <nav aria-label="Primary Navigation">
        <button :class="{ selected: tab === 'today' }" @click="goTab('today')"><span class="nav-icon">◫</span>{{ t.today }}<span class="nav-count">{{ todayTasks.length }}</span></button>
        <button :class="{ selected: tab === 'projects' }" @click="goTab('projects')"><span class="nav-icon">▦</span>{{ t.projects }}<span class="nav-count">{{ activeProjects.length + projectsV2.length }}</span></button>
        <button :class="{ selected: tab === 'history' }" @click="goTab('history')"><span class="nav-icon">◷</span>{{ t.history }}</button>
        <button :class="{ selected: tab === 'sync' }" @click="goTab('sync')"><span class="nav-icon">⇄</span>{{ t.sync }}</button>
      </nav>
      <div class="side-bottom">
        <button :class="{ selected: tab === 'backup' }" @click="goTab('backup')"><span class="nav-icon">⇩</span>{{ t.backup }}</button>
        <p>{{ t.syncNote }}</p>
      </div>
    </aside>

    <div class="main-wrap">
      <header class="topbar">
        <div class="topbar-breadcrumb">PICKDONE <span>/</span> {{ tab === 'today' ? t.today : tab === 'projects' ? t.projects : tab === 'history' ? t.history : tab === 'sync' ? t.sync : t.backup }}</div>
        <div class="topbar-actions">
          <button class="theme-toggle lang-toggle" type="button" @click="toggleLocale">{{ t.langSwitchLabel }}</button>
          <button class="theme-toggle" type="button" @click="toggleTheme">{{ theme === 'dark' ? t.switchToLight : t.switchToDark }}</button>
          <div class="storage-pill" :class="{ offline: !online }">
            <span class="status-dot"></span>{{ online ? t.local : t.offlineState }}
            <span v-if="pending" class="pending-badge">{{ pending }}</span>
          </div>
        </div>
      </header>

      <div v-if="!online" class="offline-banner" role="status">{{ t.offlineBanner }}</div>

      <main>
        <div v-if="error" class="message error" role="alert">{{ error }}</div>
        <div v-if="notice" class="message success" role="status">{{ notice }}</div>
        <div v-if="!ready" class="loading">{{ t.loadingText }}</div>

        <template v-else-if="tab === 'today'">
          <section class="hero">
            <div>
              <span class="eyebrow">{{ dayLabel }}</span>
              <h1>{{ t.todayOverview }}</h1>
              <p>{{ t.subtitle }}</p>
              <div class="hero-badges">
                <span
                  class="pd-pill workload-pill"
                  :class="workload.overloaded ? 'pd-pill--danger' : workload.plannedUnits > 0 ? 'pd-pill--ok' : 'pd-pill--brand'"
                >
                  {{ t.workloadLabel }} {{ workload.plannedUnits }} / {{ workload.capacity }}
                  <template v-if="workload.overloaded"> · {{ t.workloadOverload }} +{{ workload.overloadBy }}</template>
                </span>
                <span v-if="pomodoro.completedToday" class="pd-pill pd-pill--ok">{{ t.pomoTodayCount }} {{ pomodoro.completedToday }}</span>
              </div>
            </div>
            <div class="hero-orbit">
              <span>{{ progress }}<small>%</small></span>
              <div>{{ t.progress }}</div>
            </div>
          </section>

          <section class="pd-card pomo-bar" aria-label="Pomodoro Focus Timer">
            <div class="pomo-info">
              <span class="pd-pill" :class="pomoPhasePillClass">{{ pomoPhaseLabel }}</span>
              <span class="pomo-clock">{{ formatClock(pomodoro.remainingSeconds) }}</span>
              <span class="pomo-task">{{ pomodoro.taskTitle || defaultFocusTask?.content || t.pomoDefaultTask }}</span>
            </div>
            <div class="pomo-actions">
              <button v-if="pomodoro.phase === 'idle'" type="button" class="pd-btn pd-btn--primary" @click="startTaskFocus(null)">{{ t.pomoStart }}</button>
              <button v-if="pomodoro.phase === 'focus' || pomodoro.phase === 'break'" type="button" class="pd-btn" @click="handlePomoPause">{{ t.pomoPause }}</button>
              <button v-if="pomodoro.phase === 'paused'" type="button" class="pd-btn pd-btn--primary" @click="handlePomoResume">{{ t.pomoResume }}</button>
              <button v-if="pomodoro.phase !== 'idle'" type="button" class="pd-btn pd-btn--danger" @click="handlePomoAbandon">{{ t.pomoAbandon }}</button>
            </div>
          </section>

          <div class="section-head">
            <div>
              <span class="eyebrow">{{ t.todaysFocusLabel }}</span>
              <h2>{{ t.today }} <span class="muted-count">{{ todayTasks.length }}</span></h2>
            </div>
            <span class="section-meta">{{ doneCount }} / {{ todayTasks.length }} {{ t.done }}</span>
          </div>

          <form class="quick-add" @submit.prevent="addTask">
            <span class="plus">＋</span>
            <input v-model="taskDraft" :placeholder="t.taskPlaceholder" :aria-label="t.taskPlaceholder" required>
            <select v-model.number="taskProject" :aria-label="t.selectProject">
              <option :value="0">{{ t.noProject }}</option>
              <option v-for="project in activeProjects" :key="project.id" :value="project.id">{{ project.name }}</option>
            </select>
            <PdActionButton tone="primary" type="submit">{{ t.addTask }}</PdActionButton>
          </form>

          <PdEmptyState v-if="!todayTasks.length" class="empty" :title="t.noTasks" :description="t.noTasksDetail">
            <template #icon>&#10022;</template>
          </PdEmptyState>
          <div v-else class="task-list">
            <PdTaskCard v-for="task in todayTasks" :key="task.id" class="task-row" :class="{ completed: task.complete }" :done="Boolean(task.complete)">
              <button class="check" :aria-label="task.complete ? t.active : t.done" @click="toggleTask(task)">{{ task.complete ? '✓' : '' }}</button>
              <div class="task-main">
                <strong>{{ task.content }}</strong>
                <div class="task-meta">
                  <span>{{ taskProjectName(task) }}</span>
                  <span v-if="Number(task.estimate) > 0" class="pd-pill task-estimate">{{ task.estimate }} {{ t.estimateUnit }}</span>
                  <span v-if="task.description">· {{ task.description }}</span>
                </div>
              </div>
              <button v-if="!task.complete" class="text-button" type="button" @click="startTaskFocus(task)">{{ t.pomoFocusTask }}</button>
              <button class="text-button" type="button" @click="startTask(task)">{{ t.edit }}</button>
              <button class="icon-button" type="button" :aria-label="t.remove" @click="deleteTask(task)">×</button>
            </PdTaskCard>
          </div>
        </template>

        <template v-else-if="tab === 'projects'">
          <div class="page-heading">
            <span class="eyebrow">ORGANIZE YOUR WORK</span>
            <h1>{{ t.projects }}</h1>
            <p>{{ t.projectEmptyDetail }}</p>
          </div>
          <div class="project-layout">
            <div class="project-column">
              <form class="quick-add project-add" @submit.prevent="addProject">
                <input v-model="projectDraft" :placeholder="t.projectName" :aria-label="t.projectName" required>
                <PdActionButton tone="primary" type="submit">{{ t.addProject }}</PdActionButton>
              </form>

              <template v-if="projectsV2.length">
                <p class="project-section-label">{{ t.projectsV2Title }}</p>
                <PdProjectCard
                  v-for="project in projectsV2"
                  :key="project.id"
                  class="project-card"
                  :class="{ current: selectedProjectV2 === project.id }"
                  role="button"
                  tabindex="0"
                  @click="selectV2Project(project.id)"
                  @keydown.enter="selectV2Project(project.id)"
                >
                  <span class="project-color" :style="project.color ? { background: project.color, borderColor: project.color } : undefined"></span>
                  <span class="project-card-name">
                    <span class="project-card-head">
                      <span>{{ project.name }}</span>
                      <span class="pd-pill pd-pill--brand">{{ t.projectV2Badge }}</span>
                      <span class="pd-pill">{{ projectV2StatusLabel(project.status) }}</span>
                    </span>
                    <small>{{ tasksForProjectV2(project).length }} {{ t.tasks }}</small>
                  </span>
                  <span class="project-arrow">→</span>
                </PdProjectCard>
              </template>

              <p v-if="projectsV2.length" class="project-section-label">{{ t.projectsLegacyTitle }}</p>
              <PdEmptyState v-if="!activeProjects.length && !projectsV2.length" class="empty compact" :title="t.projectEmpty">
                <template #icon>&#9638;</template>
              </PdEmptyState>
              <PdProjectCard
                v-for="project in activeProjects"
                :key="project.id"
                class="project-card"
                :class="{ current: selectedProject === project.id && !selectedProjectV2 }"
                role="button"
                tabindex="0"
                @click="selectLegacyProject(project.id)"
                @keydown.enter="selectLegacyProject(project.id)"
              >
                <span class="project-color"></span>
                <span class="project-card-name">{{ project.name }}<small>{{ activeTasks.filter(task => Number(task.categoryId) === project.id).length }} {{ t.tasks }}</small></span>
                <span class="project-arrow">→</span>
              </PdProjectCard>
            </div>

            <div class="project-detail">
              <template v-if="currentProjectV2">
                <div class="detail-head">
                  <div>
                    <span class="eyebrow">PROJECT V2</span>
                    <h2>{{ currentProjectV2.name }}</h2>
                  </div>
                  <span class="pd-pill pd-pill--brand">{{ projectV2StatusLabel(currentProjectV2.status) }}</span>
                </div>
                <p class="section-meta">{{ projectTasks.length }} {{ t.tasks }}</p>
                <PdEmptyState v-if="!projectTasks.length" class="empty compact" :title="t.noTasks" />
                <PdTaskCard v-for="task in projectTasks" :key="task.id" class="task-row" :class="{ completed: task.complete }" :done="Boolean(task.complete)">
                  <button class="check" :aria-label="task.complete ? t.active : t.done" @click="toggleTask(task)">{{ task.complete ? '✓' : '' }}</button>
                  <div class="task-main">
                    <strong>{{ task.content }}</strong>
                    <div class="task-meta">
                      <span>{{ dateInput(task.scheduledDay) }}</span>
                      <span v-if="Number(task.estimate) > 0" class="pd-pill task-estimate">{{ task.estimate }} {{ t.estimateUnit }}</span>
                    </div>
                  </div>
                  <button class="text-button" type="button" @click="startTask(task)">{{ t.edit }}</button>
                  <button class="icon-button" type="button" :aria-label="t.remove" @click="deleteTask(task)">×</button>
                </PdTaskCard>
              </template>
              <template v-else-if="currentLegacyProject">
                <div class="detail-head">
                  <div>
                    <span class="eyebrow">PROJECT SPACE</span>
                    <h2>{{ currentLegacyProject.name }}</h2>
                  </div>
                  <div>
                    <button class="text-button" type="button" @click="editingProject = { ...currentLegacyProject }">{{ t.edit }}</button>
                    <button class="text-button danger" type="button" @click="deleteProject(currentLegacyProject)">{{ t.remove }}</button>
                  </div>
                </div>
                <p class="section-meta">{{ projectTasks.length }} {{ t.tasks }}</p>
                <PdEmptyState v-if="!projectTasks.length" class="empty compact" :title="t.noTasks" />
                <PdTaskCard v-for="task in projectTasks" :key="task.id" class="task-row" :class="{ completed: task.complete }" :done="Boolean(task.complete)">
                  <button class="check" :aria-label="task.complete ? t.active : t.done" @click="toggleTask(task)">{{ task.complete ? '✓' : '' }}</button>
                  <div class="task-main">
                    <strong>{{ task.content }}</strong>
                    <div class="task-meta">
                      <span>{{ dateInput(task.scheduledDay) }}</span>
                      <span v-if="Number(task.estimate) > 0" class="pd-pill task-estimate">{{ task.estimate }} {{ t.estimateUnit }}</span>
                    </div>
                  </div>
                  <button class="text-button" type="button" @click="startTask(task)">{{ t.edit }}</button>
                  <button class="icon-button" type="button" :aria-label="t.remove" @click="deleteTask(task)">×</button>
                </PdTaskCard>
              </template>
              <PdEmptyState v-else class="empty" :title="t.projectTasks" :description="t.projectEmptyDetail">
                <template #icon>&#8594;</template>
              </PdEmptyState>
            </div>
          </div>
        </template>

        <template v-else-if="tab === 'history'">
          <div class="page-heading">
            <span class="eyebrow">WORK JOURNAL</span>
            <h1>{{ t.historyTitle }}</h1>
            <p>{{ t.historyIntro }}</p>
          </div>
          <div class="history-layout">
            <form class="episode-form card" @submit.prevent="saveEpisode">
              <h2>{{ editingEpisode ? t.editEpisode : t.addEpisode }}</h2>
              <label>{{ t.chooseTask }}
                <select v-model="episodeTask" required>
                  <option value="" disabled>{{ t.chooseTask }}</option>
                  <option v-for="task in activeTasks" :key="task.id" :value="task.id">{{ task.content }}</option>
                </select>
              </label>
              <div class="form-pair">
                <label>{{ t.started }}<input v-model="episodeStart" type="datetime-local" required></label>
                <label>{{ t.ended }}<input v-model="episodeEnd" type="datetime-local" required></label>
              </div>
              <label>{{ t.summary }}<textarea v-model="episodeNote" :placeholder="t.summaryPlaceholder" rows="5" required></textarea></label>
              <div class="form-actions">
                <button v-if="editingEpisode" type="button" class="text-button" @click="resetEpisode">{{ t.cancel }}</button>
                <PdActionButton tone="primary" type="submit">{{ editingEpisode ? t.save : t.addEpisode }}</PdActionButton>
              </div>
            </form>
            <div class="history-feed">
              <div class="section-head">
                <h2>{{ t.history }} <span class="muted-count">{{ activeEpisodes.length }}</span></h2>
              </div>
              <PdEmptyState v-if="!activeEpisodes.length" class="empty compact" :title="t.noEpisodes" :description="t.noEpisodesDetail">
                <template #icon>&#9687;</template>
              </PdEmptyState>
              <PdWorkEpisodeCard v-for="episode in activeEpisodes" :key="episode.id" class="episode-card">
                <div class="episode-top">
                  <span class="episode-date">{{ formatTime(episode.startedAt) }}</span>
                  <span class="episode-duration">{{ minutes(episode) }} {{ t.duration }}</span>
                </div>
                <h3>{{ taskName(episode.taskId) }}</h3>
                <p>{{ episode.note }}</p>
                <div class="episode-actions">
                  <button class="text-button" type="button" @click="startEpisode(episode)">{{ t.edit }}</button>
                  <button class="text-button danger" type="button" @click="deleteEpisode(episode)">{{ t.remove }}</button>
                </div>
              </PdWorkEpisodeCard>
            </div>
          </div>
        </template>

        <template v-else-if="tab === 'sync'">
          <div class="page-heading">
            <span class="eyebrow">PAIRED DESKTOP SYNC</span>
            <h1>{{ t.syncTitle }}</h1>
            <p>{{ t.syncIntro }}</p>
          </div>
          <div class="sync-layout">
            <form class="card sync-card" @submit.prevent="doSyncPair">
              <h2>{{ t.syncPairBtn }}</h2>
              <label>{{ t.syncPairPayload }}<textarea v-model="syncPairPayload" rows="4" :placeholder="t.syncPairPlaceholder"></textarea></label>
              <details class="sync-advanced">
                <summary>{{ t.syncEndpoint }}</summary>
                <label><input v-model="syncUrl" type="url" :placeholder="t.syncEndpointHint"></label>
              </details>
              <div class="form-actions">
                <PdActionButton tone="primary" type="submit" :disabled="syncBusy">{{ t.syncPairBtn }}</PdActionButton>
              </div>
            </form>

            <div class="card sync-card">
              <h2>{{ t.sync }}</h2>
              <p class="sync-state">
                <span v-if="syncCreds">
                  {{ t.syncPaired }} · {{ syncCreds.scope === 'WRITE' ? t.syncScopeWrite : t.syncScopeRead }} · {{ t.syncLastPull }} {{ lastPullAt ? formatTime(lastPullAt) : t.syncNever }}
                  <template v-if="pending"> · <strong>{{ pending }} {{ t.syncPending }}</strong></template>
                </span>
                <span v-else>{{ t.syncNotPaired }}</span>
              </p>
              <p class="sync-auto-note">{{ t.syncAutoNote }}</p>
              <p class="sync-warn">{{ t.dataClearWarning }}</p>
              <div class="form-actions">
                <PdActionButton tone="primary" :disabled="syncBusy || !syncCreds" @click="doSyncNow">{{ t.syncNowBtn }}</PdActionButton>
                <button v-if="syncCreds" type="button" class="pd-btn pd-btn--danger" :disabled="syncBusy" @click="doSyncUnpair">{{ t.syncUnpairBtn }}</button>
              </div>
              <details v-if="syncCreds" class="sync-advanced">
                <summary>{{ locale === 'zh-CN' ? '高级：单独拉取 / 推送' : 'Advanced: pull or push separately' }}</summary>
                <div class="form-actions" style="margin-top: 8px">
                  <PdActionButton tone="secondary" :disabled="syncBusy || !syncCreds" @click="doSyncPull">{{ t.syncPullBtn }}</PdActionButton>
                  <PdActionButton tone="secondary" :disabled="syncBusy || !syncCreds" @click="doSyncPush">{{ t.syncPushBtn }}</PdActionButton>
                </div>
              </details>
              <ul v-if="syncConflicts.length" class="sync-conflicts">
                <li v-for="c in syncConflicts" :key="c.store + ':' + c.id" class="conflict-item">
                  <div class="conflict-head">
                    <strong>{{ c.title }}</strong>
                    <span class="pd-pill pd-pill--warn">{{ c.store }} · {{ c.verdict }}</span>
                  </div>
                  <div class="conflict-sides">
                    <span v-if="c.local">{{ t.conflictLocalSide }}: {{ conflictRowLabel(c.local) }}</span>
                    <span v-if="c.remote">{{ t.conflictRemoteSide }}: {{ conflictRowLabel(c.remote) }}</span>
                  </div>
                  <div class="conflict-actions">
                    <button type="button" class="pd-btn" :disabled="syncBusy || !c.local" @click="resolveConflict(c, 'keep-local')">{{ t.conflictKeepLocal }}</button>
                    <button type="button" class="pd-btn pd-btn--primary" :disabled="syncBusy" @click="resolveConflict(c, 'take-remote')">{{ t.conflictTakeRemote }}</button>
                    <button type="button" class="pd-btn" :disabled="syncBusy || !c.local || !c.remote" @click="resolveConflict(c, 'keep-both')">{{ t.conflictKeepBoth }}</button>
                  </div>
                </li>
              </ul>
            </div>
          </div>
        </template>

        <template v-else>
          <div class="page-heading">
            <span class="eyebrow">DATA &amp; PORTABILITY</span>
            <h1>{{ t.backup }}</h1>
            <p>{{ t.backupIntro }}</p>
          </div>
          <div class="backup-card card">
            <div class="backup-icon">⇩</div>
            <div>
              <h2>{{ t.backupTitle }}</h2>
              <p>{{ t.backupIntro }}</p>
              <p class="sync-note">{{ t.dataClearWarning }}</p>
              <p class="sync-note">{{ t.syncNote }}</p>
              <div class="backup-actions">
                <PdActionButton tone="primary" @click="exportBackup">{{ t.export }}</PdActionButton>
                <PdActionButton tone="secondary" @click="fileInput.click()">{{ t.import }}</PdActionButton>
                <input ref="fileInput" type="file" accept=".json,application/json" hidden @change="importBackup">
              </div>
            </div>
          </div>
        </template>
      </main>
      <footer>{{ t.footer }}</footer>
    </div>

    <div v-if="editingTask || editingProject" class="modal-backdrop" @click.self="editingTask = null; editingProject = null">
      <form v-if="editingTask" class="modal card" @submit.prevent="saveTask">
        <div class="modal-head">
          <h2>{{ t.editTask }}</h2>
          <button type="button" class="icon-button" :aria-label="t.cancel" @click="editingTask = null">×</button>
        </div>
        <label>{{ t.taskDetails }}<input v-model="editingTask.content" required></label>
        <label>{{ t.description }}<textarea v-model="editingTask.description" :placeholder="t.descriptionPlaceholder" rows="4"></textarea></label>
        <div class="form-pair">
          <label>{{ t.project }}
            <select v-model.number="editingTask.categoryId">
              <option :value="0">{{ t.noProject }}</option>
              <option v-for="project in activeProjects" :key="project.id" :value="project.id">{{ project.name }}</option>
            </select>
          </label>
          <label>{{ t.schedule }}<input v-model="editingTask.scheduledDayInput" type="date"></label>
        </div>
        <div class="form-pair">
          <label>{{ t.estimateLabel }}<input v-model.number="editingTask.estimate" type="number" min="0" max="20" step="1"></label>
          <label v-if="projectsV2.length">{{ t.projectV2SelectLabel }}
            <select v-model="editingTask.projectId">
              <option value="">{{ t.noProjectV2 }}</option>
              <option v-for="project in projectsV2" :key="project.id" :value="project.id">{{ project.name }}</option>
            </select>
          </label>
        </div>
        <div class="form-actions">
          <button type="button" class="secondary" @click="editingTask = null">{{ t.cancel }}</button>
          <PdActionButton tone="primary" type="submit">{{ t.save }}</PdActionButton>
        </div>
      </form>

      <form v-else class="modal card" @submit.prevent="saveProject">
        <div class="modal-head"><h2>{{ t.edit }}{{ t.project }}</h2><button type="button" class="icon-button" :aria-label="t.cancel" @click="editingProject = null">×</button></div>
        <label>{{ t.projectName }}<input v-model="editingProject.name" required></label>
        <div class="form-actions"><button type="button" class="secondary" @click="editingProject = null">{{ t.cancel }}</button><PdActionButton tone="primary" type="submit">{{ t.save }}</PdActionButton></div>
      </form>
    </div>
  </div>
</template>
