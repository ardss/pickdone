<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { openRepository } from './repository'
import { createPersistentBridgeClient } from './sync/pair-client.js'
import { mergePull, planPush, summarizePushResults } from './sync/sync-cycle.js'
import { resolveConflict, conflictSides } from './conflict-resolve.js'
import { classifyFirstScreen } from './firstscreen.js'
import { epochMsToScheduledDay } from '../../shared/cross-platform/dto.mjs'
import {
  DEFAULT_DAILY_CAPACITY,
  createPomodoroState,
  startFocus,
  pauseTimer,
  resumeTimer,
  abandonTimer,
  tickTimer,
  formatClock,
  computeWorkloadSummary
} from '../../shared/cross-platform/pomodoro-engine.mjs'
import { usePreferences } from './composables/usePreferences.js'
import logoUrl from '../../assets/img/favicon.svg'
import { PdActionButton, PdEmptyState, PdStatusChip, PdTaskCard, PdProjectCard, PdWorkEpisodeCard } from '../../shared/ui/index.js'

const {
  locale,
  copy,
  setLocale,
  themeMode,
  effectiveTheme,
  syncDocumentTheme,
  setThemeMode,
  toggleTheme,
  disposeThemeListener
} = usePreferences()

// ---- Core state ----
const repo = ref(null)
const booting = ref(true)
const tasks = ref([])
const projects = ref([])
const projectsV2 = ref([])
const episodes = ref([])
const tab = ref('today')
const error = ref('')
const editor = ref('')
const deleteConfirm = ref(false)
const activeProjectV2Id = ref('')
const taskForm = ref({
  id: '',
  content: '',
  description: '',
  categoryId: 0,
  projectId: '',
  scheduledDay: 0,
  complete: 0,
  priority: 0,
  estimate: 0
})
const projectName = ref('')
const episodeForm = ref({ taskId: '', startedAt: '', endedAt: '', note: '' })

const today = Number(new Date().toLocaleDateString('en-CA').replaceAll('-', ''))
const dateTitle = computed(() => new Intl.DateTimeFormat(locale.value, { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date()))
const priorityOptions = computed(() => [
  { value: 0, label: copy.value.priorityNone },
  { value: 1, label: copy.value.priorityLow },
  { value: 2, label: copy.value.priorityMed },
  { value: 3, label: copy.value.priorityHigh }
])
const estimateOptions = [0, 1, 2, 3, 4, 6, 8]

function projectV2ById(id) {
  if (!id) return null
  return projectsV2.value.find(p => String(p.id) === String(id)) || null
}

function taskProjectMeta(task) {
  const v2 = task?.projectId ? projectV2ById(task.projectId) : null
  if (v2) return { name: v2.name, color: v2.color || 'var(--pd-brand)', isV2: true }
  const cat = projects.value.find(project => project.id === task?.categoryId)
  if (cat) return { name: cat.name, color: cat.color || 'var(--pd-ink-3)', isV2: false }
  return { name: copy.value.inbox, color: 'var(--pd-ink-3)', isV2: false }
}

function priorityLabel(p) {
  if (p === 3) return copy.value.priorityHigh
  if (p === 2) return copy.value.priorityMed
  if (p === 1) return copy.value.priorityLow
  return ''
}

function priorityClass(p) {
  if (p === 3) return 'prio-high'
  if (p === 2) return 'prio-med'
  if (p === 1) return 'prio-low'
  return ''
}

const filteredTasks = computed(() => {
  if (!activeProjectV2Id.value) return tasks.value
  return tasks.value.filter(task => String(task.projectId || '') === activeProjectV2Id.value)
})

const completeTasks = computed(() => filteredTasks.value.filter(task => task.complete).sort((a, b) => b.updatedAt - a.updatedAt))
const sortedEpisodes = computed(() => [...episodes.value].sort((a, b) => b.startedAt - a.startedAt))

// ---- Today Workload Capacity (shared pomodoro-engine) ----
const todayWorkloadTasks = computed(() => filteredTasks.value.filter(task => {
  const day = epochMsToScheduledDay(task.scheduledDay)
  if (!task.complete) return !day || day <= today
  return day === today
}))
const todayWorkload = computed(() => computeWorkloadSummary(todayWorkloadTasks.value, DEFAULT_DAILY_CAPACITY))
const workloadPillClass = computed(() => {
  if (todayWorkload.value.overloaded) return 'pd-pill--danger'
  if (todayWorkload.value.utilizationPct >= 75) return 'pd-pill--warn'
  return 'pd-pill--brand'
})

// ---- Pomodoro Focus Engine (shared pomodoro-engine) ----
const pomodoro = ref(createPomodoroState())
const pomodoroNotice = ref('')
let pomodoroTimerHandle = null
let pomodoroLastTickMs = 0

const pomodoroClock = computed(() => formatClock(pomodoro.value.remainingSeconds))
const pomodoroProgressPct = computed(() => {
  const total = Math.max(1, pomodoro.value.totalSeconds || 1)
  return Math.min(100, Math.max(0, Math.round(((total - pomodoro.value.remainingSeconds) / total) * 100)))
})
const pomodoroPhaseLabel = computed(() => {
  if (pomodoro.value.phase === 'focus') return copy.value.pomodoroFocus
  if (pomodoro.value.phase === 'paused') return copy.value.pomodoroPaused
  if (pomodoro.value.phase === 'break') return copy.value.pomodoroBreak
  return ''
})

function stopPomodoroTicker() {
  if (pomodoroTimerHandle != null) {
    clearInterval(pomodoroTimerHandle)
    pomodoroTimerHandle = null
  }
}

async function handlePomodoroCompleted(episode) {
  if (!episode || !repo.value) return
  try {
    const taskId = episode.taskId || 'focus-session'
    const note = copy.value.pomodoroAutoNote.replace('{min}', String(episode.focusMinutes || 25))
    await repo.value.saveEpisode({
      taskId,
      startedAt: episode.startedAt,
      endedAt: episode.endedAt,
      note
    })
    await refresh()
    pomodoroNotice.value = copy.value.pomodoroCompletedNotice
  } catch (cause) {
    error.value = cause.message || String(cause)
  }
}

function ensurePomodoroTicker() {
  if (pomodoroTimerHandle != null) return
  pomodoroLastTickMs = Date.now()
  pomodoroTimerHandle = setInterval(() => {
    const now = Date.now()
    const delta = Math.max(1, Math.round((now - pomodoroLastTickMs) / 1000))
    pomodoroLastTickMs = now
    const result = tickTimer(pomodoro.value, delta, now)
    pomodoro.value = result.state
    if (result.completedEpisode) {
      handlePomodoroCompleted(result.completedEpisode)
    }
    if (pomodoro.value.phase !== 'focus' && pomodoro.value.phase !== 'break') {
      stopPomodoroTicker()
    }
  }, 1000)
}

function startTaskFocus(task) {
  pomodoroNotice.value = ''
  pomodoro.value = startFocus(pomodoro.value, {
    taskId: task?.id || null,
    taskTitle: task?.content || copy.value.pomodoroQuickFocus,
    now: Date.now()
  })
  ensurePomodoroTicker()
}

function startQuickFocus() {
  const firstPending = cockPit.value.push.rows[0]?.task || filteredTasks.value.find(t => !t.complete) || null
  startTaskFocus(firstPending)
}

function pausePomodoro() {
  pomodoro.value = pauseTimer(pomodoro.value)
  stopPomodoroTicker()
}

function resumePomodoro() {
  pomodoro.value = resumeTimer(pomodoro.value)
  if (pomodoro.value.phase === 'focus' || pomodoro.value.phase === 'break') {
    ensurePomodoroTicker()
  }
}

function abandonPomodoro() {
  pomodoro.value = abandonTimer(pomodoro.value)
  stopPomodoroTicker()
}

// ---- G2 Four-Zone Cockpit State ----
const DEVICE_ID = ref(localStorage.getItem('pickdone.deviceId') || 'android-1')
const showAllPush = ref(false)
const lastSyncAt = ref(Number(localStorage.getItem('pickdone.lastSyncAt') || 0))
const online = ref(navigator.onLine)
const goOnline = () => { online.value = true }
const goOffline = () => { online.value = false }

// ---- Persistent Paired-Desktop Sync (shared client-sdk + durable storage + auto /crossplatform/refresh) ----
const bridgeClient = createPersistentBridgeClient()
const syncEndpoint = ref('')
const syncPayload = ref('')
const syncCreds = ref(null)
const syncConflicts = ref([])
const syncBusy = ref(false)
const syncNotice = ref('')
const lastSyncError = ref('')

const cockPit = computed(() => classifyFirstScreen({
  tasks: filteredTasks.value,
  episodes: episodes.value,
  conflicts: syncConflicts.value,
  syncError: lastSyncError.value,
  lastSyncAt: lastSyncAt.value,
  today,
  deviceId: DEVICE_ID.value,
  showAll: showAllPush.value
}))

const lastSyncText = computed(() => cockPit.value.blocked.lastSyncAt
  ? copy.value.lastSyncLabel + ' ' + new Date(cockPit.value.blocked.lastSyncAt).toLocaleString(locale.value)
  : copy.value.neverSynced)

const deviceNameInput = ref(DEVICE_ID.value)
function saveDeviceName() {
  const name = deviceNameInput.value.trim()
  if (!name) return
  DEVICE_ID.value = name
  localStorage.setItem('pickdone.deviceId', name)
  syncNotice.value = copy.value.settingsDeviceSaved
}

const syncStateText = computed(() => syncCreds.value
  ? copy.value.syncPairedState + ' · ' + (syncCreds.value.scope === 'WRITE' ? copy.value.syncScopeWrite : copy.value.syncScopeRead)
  : copy.value.syncNotPaired)
const lastSyncShort = computed(() => lastSyncAt.value ? new Date(lastSyncAt.value).toLocaleString(locale.value) : copy.value.neverSynced)
const sessionExpiresShort = computed(() => syncCreds.value?.expiresAt ? new Date(syncCreds.value.expiresAt).toLocaleString(locale.value) : '')

async function refresh() {
  tasks.value = await repo.value.tasks()
  projects.value = await repo.value.projects()
  projectsV2.value = await repo.value.projectsV2()
  episodes.value = await repo.value.episodes()
  if (activeProjectV2Id.value && !projectsV2.value.some(p => String(p.id) === activeProjectV2Id.value)) {
    activeProjectV2Id.value = ''
  }
}

async function action(work) {
  error.value = ''
  try { await work(); await refresh() } catch (cause) { error.value = cause.message || String(cause) }
}

onMounted(async () => {
  syncDocumentTheme()
  document.documentElement.setAttribute('lang', locale.value)
  window.addEventListener('online', goOnline)
  window.addEventListener('offline', goOffline)
  try {
    repo.value = await openRepository()
    await refresh()
    const restoredSession = await bridgeClient.loadSession()
    if (restoredSession) {
      syncCreds.value = restoredSession
      syncEndpoint.value = restoredSession.endpoint || ''
      if (restoredSession.deviceId && !localStorage.getItem('pickdone.deviceId')) {
        DEVICE_ID.value = restoredSession.deviceId
        deviceNameInput.value = restoredSession.deviceId
      }
    }
  } catch (cause) {
    error.value = cause.message || String(cause)
  }
  booting.value = false
})

onUnmounted(() => {
  stopPomodoroTicker()
  window.removeEventListener('online', goOnline)
  window.removeEventListener('offline', goOffline)
  disposeThemeListener()
})

// ---- Pull-to-refresh ----
const ptrActive = ref(false)
let ptrStartY = 0
function ptrTouchStart(event) { ptrStartY = event.touches[0].clientY }
function ptrTouchMove(event) {
  ptrActive.value = window.scrollY <= 0 && event.touches[0].clientY - ptrStartY > 70
}
function ptrTouchEnd() {
  if (!ptrActive.value) return
  ptrActive.value = false
  action(refresh)
}

function trimSyncUrl() { return syncEndpoint.value.trim().replace(/\/+$/, '') }

async function syncAction(work) {
  error.value = ''
  syncNotice.value = ''
  syncBusy.value = true
  try {
    const conflicts = await work()
    await refresh()
    if (conflicts) syncConflicts.value = conflicts
    lastSyncError.value = ''
    lastSyncAt.value = Date.now()
    localStorage.setItem('pickdone.lastSyncAt', String(lastSyncAt.value))
    if (!syncNotice.value) {
      syncNotice.value = syncConflicts.value.length
        ? (syncConflicts.value.length + ' ' + copy.value.syncConflicts)
        : copy.value.syncDone
    }
  } catch (cause) {
    error.value = cause.message || String(cause)
    lastSyncError.value = error.value
  } finally {
    syncBusy.value = false
  }
}

async function doSyncPair() {
  let payload
  try { payload = JSON.parse(syncPayload.value) } catch { error.value = copy.value.syncInvalidPayload; return }
  if (!payload?.challengeId || payload.code == null || !payload.deviceId) {
    error.value = copy.value.syncInvalidPayload
    return
  }
  await syncAction(async () => {
    const res = await bridgeClient.pair({
      endpoint: trimSyncUrl(),
      challengeId: payload.challengeId,
      code: String(payload.code),
      deviceId: payload.deviceId
    })
    if (!res.ok) throw new Error('pairing failed: ' + (res.error || ('HTTP ' + (res.status || 0))))
    syncCreds.value = res.session
    syncPayload.value = ''
    syncNotice.value = copy.value.syncPairedState + ' (' + (res.session.scope === 'WRITE' ? copy.value.syncScopeWrite : copy.value.syncScopeRead) + ')'
    return []
  })
}

async function doSyncPull() {
  await syncAction(async () => {
    const res = await bridgeClient.pull()
    syncCreds.value = bridgeClient.getSession()
    if (!res.ok) throw new Error(res.error || ('HTTP ' + (res.status || 0)))
    const result = res.result || {}
    const raw = {
      todos: await repo.value.rawAll('todos'),
      categories: await repo.value.rawAll('categories'),
      work_episodes: await repo.value.rawAll('work_episodes')
    }
    const { changes, conflicts } = mergePull(raw, result.entities)
    for (const change of changes) await repo.value.applyPulled(change.entity, change.row)
    if (Array.isArray(result.projectsV2)) {
      await repo.value.saveProjectsV2(result.projectsV2)
    }
    return conflicts.map(c => ({ ...c, title: c.incoming?.content || c.incoming?.name || c.incoming?.note || c.id }))
  })
}

async function doSyncPush() {
  await syncAction(async () => {
    const raw = {
      todos: await repo.value.rawAll('todos'),
      categories: await repo.value.rawAll('categories'),
      work_episodes: await repo.value.rawAll('work_episodes')
    }
    const { ops } = planPush(raw)
    if (!ops.length) return []
    const res = await bridgeClient.push(ops)
    syncCreds.value = bridgeClient.getSession()
    if (!res.ok) throw new Error(res.error || ('HTTP ' + (res.status || 0)))
    return summarizePushResults(res.result?.results).conflicts
  })
}

async function doSyncRefresh() {
  await syncAction(async () => {
    const res = await bridgeClient.refresh()
    syncCreds.value = bridgeClient.getSession()
    if (!res.ok) throw new Error(res.error || ('HTTP ' + (res.status || 0)))
    syncNotice.value = copy.value.syncRefreshedNotice
    return null
  })
}

async function doSyncUnpair() {
  error.value = ''
  await bridgeClient.clearSession()
  syncCreds.value = null
  syncNotice.value = copy.value.syncUnpairedNotice
}

async function retryLastSync() {
  if (!syncCreds.value) { syncNotice.value = copy.value.syncNotPaired; return }
  await doSyncPull()
}

// ---- G10 Conflict Resolution Sheet ----
const conflictSheet = ref(null)
const conflictSidePanel = computed(() => (conflictSheet.value ? conflictSides(conflictSheet.value) : null))
function openConflict(row) {
  conflictSheet.value = syncConflicts.value.find(c => c.entity === row.entity && String(c.id) === String(row.refId)) || null
}

function buildConflictPushOps(plan) {
  const raw = { todos: [], categories: [], work_episodes: [] }
  for (const item of plan.push) raw[item.entity] = (raw[item.entity] || []).concat(item.row)
  return planPush(raw).ops
}

async function resolveConflictChoice(choice) {
  const conflict = conflictSheet.value
  if (!conflict) return
  await action(async () => {
    const plan = resolveConflict(conflict, choice)
    for (const change of plan.apply) await repo.value.applyPulled(change.entity, change.row)
    if (plan.push.length && syncCreds.value) {
      const res = await bridgeClient.push(buildConflictPushOps(plan))
      syncCreds.value = bridgeClient.getSession()
      if (!res.ok) throw new Error(res.error || 'conflict_push_failed')
    }
    syncConflicts.value = syncConflicts.value.filter(c => c !== conflict)
    const noticeKey = 'conflict_' + plan.resolution.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
    syncNotice.value = copy.value.conflictResolvedPrefix + ' ' + (copy.value[noticeKey] || plan.resolution)
  })
  conflictSheet.value = null
}

// ---- Task, Project & Episode Editors ----
function selectProjectV2Filter(projectId) {
  activeProjectV2Id.value = activeProjectV2Id.value === String(projectId) ? '' : String(projectId)
  tab.value = 'today'
}

function newTask() {
  deleteConfirm.value = false
  taskForm.value = {
    id: '',
    content: '',
    description: '',
    categoryId: 0,
    projectId: activeProjectV2Id.value || '',
    scheduledDay: today,
    complete: 0,
    priority: 0,
    estimate: 0
  }
  editor.value = 'task'
}

function editTask(task) {
  deleteConfirm.value = false
  taskForm.value = {
    ...task,
    priority: Number(task.priority || 0),
    estimate: Number(task.estimate || 0),
    projectId: task.projectId ? String(task.projectId) : ''
  }
  editor.value = 'task'
}

function closeEditor() {
  editor.value = ''
  deleteConfirm.value = false
}

async function saveTask() {
  await action(() => repo.value.saveTask({
    ...taskForm.value,
    projectId: taskForm.value.projectId || null
  }))
  if (!error.value) closeEditor()
}

async function deleteEditingTask() {
  if (!taskForm.value?.id) return
  if (!deleteConfirm.value) {
    deleteConfirm.value = true
    return
  }
  const targetId = taskForm.value.id
  await action(() => repo.value.deleteTask(targetId))
  if (!error.value) {
    if (pomodoro.value.taskId === targetId && pomodoro.value.phase !== 'idle') {
      abandonPomodoro()
    }
    closeEditor()
  }
}

async function toggleTask(task) {
  await action(() => repo.value.saveTask({ ...task, complete: task.complete ? 0 : 1, completedAt: task.complete ? 0 : Date.now() }))
}

async function saveProject() {
  await action(() => repo.value.saveProject({ name: projectName.value }))
  if (!error.value) { projectName.value = ''; closeEditor() }
}

function newEpisode(task) {
  const now = new Date()
  const earlier = new Date(now.getTime() - 30 * 60 * 1000)
  const local = value => new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  episodeForm.value = { taskId: task.id, startedAt: local(earlier), endedAt: local(now), note: '' }
  editor.value = 'episode'
}

async function saveEpisode() {
  const value = episodeForm.value
  await action(() => repo.value.saveEpisode({
    taskId: value.taskId,
    startedAt: new Date(value.startedAt).getTime(),
    endedAt: new Date(value.endedAt).getTime(),
    note: value.note
  }))
  if (!error.value) closeEditor()
}

const duration = episode => Math.max(1, Math.round((episode.endedAt - episode.startedAt) / 60000))
</script>

<template>
  <div class="app-shell" @touchstart="ptrTouchStart" @touchmove="ptrTouchMove" @touchend="ptrTouchEnd">
    <header class="masthead">
      <div class="brand">
        <img class="brand-mark" :src="logoUrl" alt="" />
        <span>PickDone</span>
      </div>
      <div class="masthead-actions">
        <button
          type="button"
          class="theme-toggle-btn"
          :aria-label="effectiveTheme === 'dark' ? copy.themeToggleToLight : copy.themeToggleToDark"
          @click="toggleTheme"
        >
          <span aria-hidden="true">{{ effectiveTheme === 'dark' ? '☀' : '☾' }}</span>
        </button>
        <PdStatusChip class="local-badge" tone="brand">
          {{ syncCreds ? copy.settingsPairedChip : copy.localRecord }}
        </PdStatusChip>
      </div>
    </header>
    <div v-if="!online" class="offline-banner" role="status">{{ copy.offlineBanner }}</div>
    <div v-if="ptrActive" class="ptr-indicator" aria-hidden="true">↓</div>

    <main>
      <div v-if="booting" class="cockpit-skeleton" aria-hidden="true">
        <div class="skel-line w60"></div>
        <div class="skel-line w90"></div>
        <div class="skel-line w80"></div>
        <div class="skel-line w40"></div>
      </div>

      <template v-else>
        <div v-if="error" class="error" role="alert">{{ error }}</div>
        <div v-if="pomodoroNotice" class="notice-banner" role="status">{{ pomodoroNotice }}</div>

        <!-- Interactive Pomodoro Focus Bar (visible whenever a focus/break timer is active) -->
        <section
          v-if="pomodoro.phase !== 'idle'"
          class="pomodoro-bar"
          :class="{ 'is-break': pomodoro.phase === 'break', 'is-paused': pomodoro.phase === 'paused' }"
          aria-live="polite"
        >
          <div class="pomodoro-top">
            <div class="pomodoro-info">
              <div class="pomodoro-title-row">
                <span
                  class="pd-pill"
                  :class="pomodoro.phase === 'break' ? 'pd-pill--ok' : pomodoro.phase === 'paused' ? 'pd-pill--warn' : 'pd-pill--brand'"
                >
                  {{ pomodoroPhaseLabel }}
                </span>
                <span class="pomodoro-task">{{ pomodoro.taskTitle || copy.pomodoroQuickFocus }}</span>
              </div>
            </div>
            <div class="pomodoro-clock">{{ pomodoroClock }}</div>
          </div>
          <div class="pomodoro-progress-track">
            <div class="pomodoro-progress-fill" :style="{ width: pomodoroProgressPct + '%' }"></div>
          </div>
          <div class="pomodoro-controls">
            <button
              v-if="pomodoro.phase === 'paused'"
              type="button"
              class="pd-btn pd-btn--primary"
              @click="resumePomodoro"
            >
              {{ copy.pomodoroResume }}
            </button>
            <button
              v-else
              type="button"
              class="pd-btn"
              @click="pausePomodoro"
            >
              {{ copy.pomodoroPause }}
            </button>
            <button type="button" class="pd-btn pd-btn--danger" @click="abandonPomodoro">
              {{ copy.pomodoroAbandon }}
            </button>
          </div>
        </section>

        <!-- Tab 1: Today Cockpit -->
        <section v-if="tab === 'today'">
          <div class="eyebrow">{{ copy.cockpitEyebrow }} · {{ dateTitle }}</div>
          <h1>{{ copy.todaySlogan }}</h1>

          <!-- Today Workload Capacity Pill + Quick Focus -->
          <div class="today-meta-bar">
            <span class="pd-pill workload-pill" :class="workloadPillClass">
              {{ copy.workloadLabel }} {{ todayWorkload.plannedUnits }} / {{ todayWorkload.capacity }}
              <span v-if="todayWorkload.overloaded" class="workload-overload-tag">
                · {{ copy.workloadOverload }} +{{ todayWorkload.overloadBy }}
              </span>
            </span>
            <span v-if="pomodoro.completedToday > 0" class="pd-pill pd-pill--ok workload-pill">
              {{ copy.pomodoroTodayCount }} {{ pomodoro.completedToday }}
            </span>
            <button
              v-if="pomodoro.phase === 'idle'"
              type="button"
              class="pd-btn quick-focus-btn"
              @click="startQuickFocus"
            >
              ▶ {{ copy.pomodoroQuickFocus }}
            </button>
          </div>

          <!-- Projects V2 Filter Pills (when Desktop projectsV2 have been pulled) -->
          <div v-if="projectsV2.length" class="project-filter-bar" role="group" :aria-label="copy.projectsV2Title">
            <button
              type="button"
              class="filter-pill"
              :class="{ active: !activeProjectV2Id }"
              @click="activeProjectV2Id = ''"
            >
              {{ copy.filterAll }}
            </button>
            <button
              v-for="proj in projectsV2"
              :key="proj.id"
              type="button"
              class="filter-pill"
              :class="{ active: activeProjectV2Id === String(proj.id) }"
              @click="activeProjectV2Id = activeProjectV2Id === String(proj.id) ? '' : String(proj.id)"
            >
              <span class="filter-dot" :style="{ background: proj.color || 'var(--pd-brand)' }"></span>
              <span>{{ proj.name }}</span>
            </button>
          </div>

          <PdActionButton class="primary-add" block @click="newTask"><span>＋</span> {{ copy.addTask }}</PdActionButton>

          <!-- Zone 1: Push Now -->
          <div class="zone-heading">
            <h2>{{ copy.zonePush }}</h2>
            <PdStatusChip>{{ cockPit.push.total }}</PdStatusChip>
          </div>
          <PdEmptyState v-if="!cockPit.push.total" class="empty" :description="copy.pushEmpty" />
          <PdTaskCard v-for="row in cockPit.push.rows" :key="row.id" class="task-card zone-row">
            <button
              class="check"
              type="button"
              :aria-label="copy.complete + row.task.content"
              @click="toggleTask(row.task)"
            ></button>
            <button class="task-main" type="button" @click="editTask(row.task)">
              <strong>{{ row.task.content }}</strong>
              <small class="task-badges">
                <span>
                  <span class="project-dot inline-dot" :style="{ background: taskProjectMeta(row.task).color }"></span>
                  {{ taskProjectMeta(row.task).name }}
                </span>
                <span v-if="row.task.priority > 0" class="pd-pill task-badge-pill">
                  <span class="prio-dot" :class="priorityClass(row.task.priority)"></span>
                  {{ priorityLabel(row.task.priority) }}
                </span>
                <span v-if="row.task.estimate > 0" class="pd-pill pd-pill--brand task-badge-pill">
                  {{ row.task.estimate }} {{ copy.estimateUnit }}
                </span>
              </small>
              <small v-if="row.nextAction" class="next-action">{{ copy.nextActionLabel }}：{{ row.nextAction }}</small>
            </button>
            <div class="task-actions-row">
              <PdActionButton
                class="mini mini-focus"
                tone="quiet"
                type="button"
                :aria-label="copy.pomodoroStartLabel + row.task.content"
                @click="startTaskFocus(row.task)"
              >
                ▶
              </PdActionButton>
              <PdActionButton
                class="mini"
                tone="quiet"
                type="button"
                :aria-label="copy.record + row.task.content + copy.recordSuffix"
                @click="newEpisode(row.task)"
              >
                ◷
              </PdActionButton>
            </div>
          </PdTaskCard>
          <button v-if="cockPit.push.hidden" class="zone-showall" type="button" @click="showAllPush = true">
            {{ copy.zoneShowAll }} ({{ cockPit.push.total }})
          </button>
          <button v-else-if="showAllPush && cockPit.push.total > 5" class="zone-showall" type="button" @click="showAllPush = false">
            {{ copy.zoneShowLess }}
          </button>

          <!-- Zone 2: Waiting on Me -->
          <div class="zone-heading">
            <h2>{{ copy.zoneWaiting }}</h2>
            <PdStatusChip>{{ cockPit.waiting.rows.length }}</PdStatusChip>
          </div>
          <p v-if="!cockPit.waiting.rows.length" class="zone-zero">
            {{ copy.waitingEmpty }}<span class="zone-gap-note">{{ copy.waitingGapNote }}</span>
          </p>
          <PdTaskCard v-for="row in cockPit.waiting.rows" :key="row.id" class="task-card zone-row">
            <span class="project-dot" :style="{ background: 'var(--pd-brand)' }"></span>
            <button class="task-main" type="button" @click="editTask(row.task)">
              <strong>{{ row.task.content }}</strong>
              <small>{{ copy.zoneWaiting }} ← {{ row.from }}</small>
              <small v-if="row.note" class="next-action">{{ row.note }}</small>
            </button>
            <div class="task-actions-row">
              <PdActionButton
                class="mini mini-focus"
                tone="quiet"
                type="button"
                :aria-label="copy.pomodoroStartLabel + row.task.content"
                @click="startTaskFocus(row.task)"
              >
                ▶
              </PdActionButton>
              <PdActionButton class="mini takeover" type="button" @click="editTask(row.task)">
                {{ copy.takeOver }}
              </PdActionButton>
            </div>
          </PdTaskCard>

          <!-- Zone 3: Agent Working -->
          <div class="zone-heading">
            <h2>{{ copy.zoneAgent }}</h2>
            <PdStatusChip>{{ cockPit.agent.rows.length }}</PdStatusChip>
          </div>
          <p v-if="!cockPit.agent.rows.length" class="zone-zero">{{ copy.agentEmpty }}</p>
          <button v-for="row in cockPit.agent.rows" :key="row.id" class="agent-row" type="button" @click="tab = 'history'">
            <span class="agent-dot" aria-hidden="true">◆</span>
            <span class="agent-main">
              <strong>{{ tasks.find(task => task.id === row.episode.taskId)?.content || copy.removedTask }}</strong>
              <small>
                {{ row.agentId }} · {{ copy.agentStarted }}
                {{ new Date(row.startedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) }}
                <template v-if="row.note"> · {{ row.note }}</template>
              </small>
            </span>
            <span class="agent-open">{{ copy.openTimeline }}</span>
          </button>

          <!-- Zone 4: Blocked / Conflict -->
          <div class="zone-heading">
            <h2>{{ copy.zoneBlocked }}</h2>
            <PdStatusChip :tone="cockPit.blocked.rows.length ? 'danger' : 'brand'">
              {{ cockPit.blocked.rows.length }}
            </PdStatusChip>
          </div>
          <p v-if="cockPit.blocked.healthy" class="zone-zero healthy">✓ {{ copy.noBlockers }} {{ lastSyncText }}</p>
          <div v-for="row in cockPit.blocked.rows" :key="row.id" class="blocked-row">
            <span class="blocker-text">
              {{ row.kind === 'conflict' ? row.title + '（' + row.verdict + '）' : row.title }}
            </span>
            <PdActionButton
              class="mini blocker-action"
              tone="quiet"
              type="button"
              @click="row.action === 'resolve-conflict' ? openConflict(row) : retryLastSync()"
            >
              {{ row.action === 'resolve-conflict' ? copy.resolveConflict : copy.retrySync }}
            </PdActionButton>
          </div>

          <!-- Completed -->
          <div v-if="completeTasks.length" class="section-heading completed-heading">
            <h2>{{ copy.completed }}</h2>
            <PdStatusChip>{{ completeTasks.length }}</PdStatusChip>
          </div>
          <PdTaskCard v-for="task in completeTasks.slice(0, 10)" :key="task.id" class="task-card done" :done="true">
            <button
              class="check checked"
              type="button"
              :aria-label="copy.restore + task.content"
              @click="toggleTask(task)"
            >
              ✓
            </button>
            <button class="task-main" type="button" @click="editTask(task)">
              <strong>{{ task.content }}</strong>
              <small>{{ taskProjectMeta(task).name }}</small>
            </button>
          </PdTaskCard>
        </section>

        <!-- Tab 2: Projects (Desktop ProjectsV2 + Local Projects) -->
        <section v-else-if="tab === 'projects'">
          <div class="eyebrow">{{ copy.yourSpace }}</div>
          <h1>{{ copy.projects }}</h1>
          <p class="intro">{{ copy.projectsIntro }}</p>
          <PdActionButton class="primary-add" block @click="editor = 'project'"><span>＋</span> {{ copy.newProject }}</PdActionButton>

          <!-- Synced Desktop V2 Projects -->
          <template v-if="projectsV2.length">
            <div class="section-heading">
              <h2>{{ copy.projectsV2Title }}</h2>
              <PdStatusChip tone="brand">{{ projectsV2.length }}</PdStatusChip>
            </div>
            <PdProjectCard
              v-for="proj in projectsV2"
              :key="'v2:' + proj.id"
              class="project-card project-card-clickable"
              role="button"
              tabindex="0"
              @click="selectProjectV2Filter(proj.id)"
              @keydown.enter="selectProjectV2Filter(proj.id)"
            >
              <span class="project-dot" :style="{ background: proj.color || 'var(--pd-brand)' }"></span>
              <div class="project-card-body">
                <strong>{{ proj.name }}</strong>
                <small>{{ tasks.filter(task => String(task.projectId || '') === String(proj.id) && !task.complete).length }} {{ copy.pendingCount }}</small>
              </div>
              <span class="pd-pill pd-pill--brand">{{ copy.projectV2Badge }}</span>
            </PdProjectCard>
          </template>

          <!-- Local / Category Projects -->
          <div v-if="projectsV2.length && projects.length" class="section-heading">
            <h2>{{ copy.projectsLocalTitle }}</h2>
            <PdStatusChip>{{ projects.length }}</PdStatusChip>
          </div>
          <PdEmptyState v-if="!projects.length && !projectsV2.length" class="empty" :description="copy.projectsEmpty" />
          <PdProjectCard v-for="project in projects" :key="project.id" class="project-card">
            <span class="project-dot" :style="{ background: project.color }"></span>
            <div class="project-card-body">
              <strong>{{ project.name }}</strong>
              <small>{{ tasks.filter(task => task.categoryId === project.id && !task.complete).length }} {{ copy.pendingCount }}</small>
            </div>
          </PdProjectCard>
        </section>

        <!-- Tab 3: Settings -->
        <section v-else-if="tab === 'settings'">
          <div class="eyebrow">{{ copy.settingsEyebrow }}</div>
          <h1>{{ copy.settingsTitle }}</h1>
          <p class="intro">{{ copy.settingsIntro }}</p>
          <div class="settings-group">
            <div class="settings-row">
              <div class="settings-label">
                <strong>{{ copy.settingsSyncStatus }}</strong>
                <small>{{ syncStateText }} · {{ copy.settingsLastSync }} {{ lastSyncShort }}</small>
              </div>
              <PdStatusChip :tone="syncCreds ? 'brand' : 'neutral'">
                {{ syncCreds ? copy.settingsPairedChip : copy.settingsUnpairedChip }}
              </PdStatusChip>
            </div>
            <div class="settings-row">
              <div class="settings-label">
                <strong>{{ copy.settingsOffline }}</strong>
                <small>{{ online ? copy.settingsOfflineOk : copy.offlineBanner }}</small>
              </div>
              <PdStatusChip :tone="online ? 'brand' : 'danger'">
                {{ online ? copy.settingsOnlineChip : copy.settingsOfflineChip }}
              </PdStatusChip>
            </div>
            <div class="settings-row settings-row-stack">
              <div class="settings-label">
                <strong>{{ copy.settingsTheme }}</strong>
                <small>{{ copy.settingsThemeFollow }}</small>
              </div>
              <div class="segmented-control" role="group" :aria-label="copy.settingsTheme">
                <button type="button" :class="{ active: themeMode === 'light' }" @click="setThemeMode('light')">
                  {{ copy.settingsThemeLight }}
                </button>
                <button type="button" :class="{ active: themeMode === 'dark' }" @click="setThemeMode('dark')">
                  {{ copy.settingsThemeDark }}
                </button>
                <button type="button" :class="{ active: themeMode === 'system' }" @click="setThemeMode('system')">
                  {{ copy.settingsThemeSystem }}
                </button>
              </div>
            </div>
            <div class="settings-row">
              <div class="settings-label">
                <strong>{{ copy.settingsLanguage }}</strong>
                <small>{{ copy.settingsLanguageDesc }}</small>
              </div>
              <div class="segmented-control" role="group" :aria-label="copy.settingsLanguage">
                <button type="button" :class="{ active: locale === 'zh-CN' }" @click="setLocale('zh-CN')">中文</button>
                <button type="button" :class="{ active: locale === 'en-US' }" @click="setLocale('en-US')">EN</button>
              </div>
            </div>
            <label class="settings-field">
              {{ copy.settingsDeviceName }}
              <input v-model="deviceNameInput" type="text" :placeholder="DEVICE_ID" />
            </label>
            <div class="settings-actions">
              <PdActionButton @click="saveDeviceName">{{ copy.settingsDeviceSave }}</PdActionButton>
              <PdActionButton tone="quiet" @click="tab = 'sync'">{{ copy.settingsPairingEntry }}</PdActionButton>
            </div>
          </div>
        </section>

        <!-- Tab 4: Sync -->
        <section v-else-if="tab === 'sync'">
          <div class="eyebrow">{{ copy.syncEyebrow }}</div>
          <h1>{{ copy.syncTitle }}</h1>
          <p class="intro">{{ copy.syncIntro }}</p>
          <div class="sync-card">
            <label>
              {{ copy.syncEndpoint }}
              <input v-model="syncEndpoint" type="url" :placeholder="copy.syncEndpointHint" />
            </label>
            <label>
              {{ copy.syncPairPayload }}
              <textarea
                v-model="syncPayload"
                rows="3"
                placeholder='{"challengeId":"…","code":"123456","deviceId":"android-1"}'
              ></textarea>
            </label>
            <div class="sync-actions">
              <PdActionButton :disabled="syncBusy" @click="doSyncPair">{{ copy.syncPairBtn }}</PdActionButton>
              <PdActionButton :disabled="syncBusy || !syncCreds" @click="doSyncPull">{{ copy.syncPullBtn }}</PdActionButton>
              <PdActionButton :disabled="syncBusy || !syncCreds" @click="doSyncPush">{{ copy.syncPushBtn }}</PdActionButton>
              <PdActionButton v-if="syncCreds" tone="quiet" :disabled="syncBusy" @click="doSyncRefresh">
                {{ copy.syncRefreshBtn }}
              </PdActionButton>
              <PdActionButton v-if="syncCreds" tone="danger" :disabled="syncBusy" @click="doSyncUnpair">
                {{ copy.syncUnpairBtn }}
              </PdActionButton>
            </div>
            <p class="sync-state">
              <span v-if="syncCreds">
                {{ copy.syncPairedState }} · {{ syncCreds.scope === 'WRITE' ? copy.syncScopeWrite : copy.syncScopeRead }}
                <template v-if="sessionExpiresShort"> · {{ copy.syncExpiresAt }} {{ sessionExpiresShort }}</template>
              </span>
              <span v-else>{{ copy.syncNotPaired }}</span>
              <span v-if="syncNotice">{{ syncNotice }}</span>
            </p>
            <ul v-if="syncConflicts.length" class="sync-conflicts">
              <li v-for="c in syncConflicts" :key="c.entity + ':' + c.id">{{ c.title }} · {{ c.verdict }}</li>
            </ul>
          </div>
        </section>

        <!-- Tab 5: Work History -->
        <section v-else>
          <div class="eyebrow">{{ copy.historyEyebrow }}</div>
          <h1>{{ copy.history }}</h1>
          <p class="intro">{{ copy.historyIntro }}</p>
          <PdEmptyState v-if="!sortedEpisodes.length" class="empty" :description="copy.historyEmpty" />
          <PdWorkEpisodeCard v-for="episode in sortedEpisodes" :key="episode.id" class="episode-card">
            <div class="episode-top">
              <strong>{{ tasks.find(task => task.id === episode.taskId)?.content || copy.removedTask }}</strong>
              <span>{{ duration(episode) }} {{ copy.minutes }}</span>
            </div>
            <p>{{ episode.note || copy.noNote }}</p>
            <small>
              {{ new Date(episode.startedAt).toLocaleString(locale) }} —
              {{ new Date(episode.endedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) }}
            </small>
          </PdWorkEpisodeCard>
        </section>
      </template>
    </main>

    <nav class="bottom-nav" :aria-label="copy.nav">
      <button :class="{ active: tab === 'today' }" @click="tab = 'today'"><span>◫</span>{{ copy.today }}</button>
      <button :class="{ active: tab === 'projects' }" @click="tab = 'projects'"><span>▦</span>{{ copy.projects }}</button>
      <button :class="{ active: tab === 'history' }" @click="tab = 'history'"><span>◷</span>{{ copy.historyShort }}</button>
      <button :class="{ active: tab === 'sync' }" @click="tab = 'sync'"><span>⇄</span>{{ copy.syncNav }}</button>
      <button :class="{ active: tab === 'settings' }" @click="tab = 'settings'"><span>⚙</span>{{ copy.settingsNav }}</button>
    </nav>

    <!-- G10 Conflict Resolution Sheet -->
    <div v-if="conflictSheet" class="scrim" @click.self="conflictSheet = null">
      <div class="sheet conflict-sheet" role="dialog" :aria-label="copy.conflictSheetTitle">
        <div class="sheet-handle"></div>
        <div class="sheet-header">
          <h2>{{ copy.conflictSheetTitle }}</h2>
          <button type="button" class="close-x" :aria-label="copy.close" @click="conflictSheet = null">×</button>
        </div>
        <p class="conflict-verdict">{{ conflictSheet.title }} · {{ conflictSheet.verdict }}</p>
        <div class="conflict-versus">
          <div class="conflict-side">
            <span class="conflict-side-tag">{{ copy.conflictLocalTag }}</span>
            <p>{{ conflictSidePanel.local ? conflictSidePanel.local.text : copy.conflictNoLocal }}</p>
            <small v-if="conflictSidePanel.local">
              {{ new Date(conflictSidePanel.local.updatedAt).toLocaleString(locale) }}
              <template v-if="conflictSidePanel.local.deleted"> · {{ copy.conflictDeletedTag }}</template>
            </small>
          </div>
          <div class="conflict-side incoming">
            <span class="conflict-side-tag">{{ copy.conflictIncomingTag }}</span>
            <p>{{ conflictSidePanel.incoming ? conflictSidePanel.incoming.text : copy.conflictNoIncoming }}</p>
            <small v-if="conflictSidePanel.incoming">
              {{ new Date(conflictSidePanel.incoming.updatedAt).toLocaleString(locale) }}
              <template v-if="conflictSidePanel.incoming.deleted"> · {{ copy.conflictDeletedTag }}</template>
            </small>
          </div>
        </div>
        <div class="conflict-actions">
          <PdActionButton block :disabled="syncBusy" @click="resolveConflictChoice('keep-local')">
            {{ copy.conflictKeepLocal }}
          </PdActionButton>
          <PdActionButton block tone="quiet" :disabled="syncBusy" @click="resolveConflictChoice('keep-incoming')">
            {{ copy.conflictKeepIncoming }}
          </PdActionButton>
          <PdActionButton block tone="quiet" :disabled="syncBusy" @click="resolveConflictChoice('keep-both')">
            {{ copy.conflictKeepBoth }}
          </PdActionButton>
        </div>
        <p class="conflict-note">{{ copy.conflictNote }}</p>
      </div>
    </div>

    <!-- Task / Project / Episode Editor Sheet -->
    <div v-if="editor" class="scrim" @click.self="closeEditor">
      <form class="sheet" @submit.prevent="editor === 'task' ? saveTask() : editor === 'project' ? saveProject() : saveEpisode()">
        <div class="sheet-handle"></div>
        <div class="sheet-header">
          <h2>{{ editor === 'task' ? (taskForm.id ? copy.editTask : copy.newTask) : editor === 'project' ? copy.newProject : copy.recordHistory }}</h2>
          <button type="button" class="close-x" :aria-label="copy.close" @click="closeEditor">×</button>
        </div>

        <template v-if="editor === 'task'">
          <label>
            {{ copy.taskName }}
            <input v-model="taskForm.content" required autofocus :placeholder="copy.taskPrompt" />
          </label>
          <label>
            {{ copy.description }}
            <textarea v-model="taskForm.description" rows="3" :placeholder="copy.descriptionPrompt"></textarea>
          </label>
          <label>
            {{ copy.taskProject }}
            <select v-model.number="taskForm.categoryId">
              <option :value="0">{{ copy.inbox }}</option>
              <option v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</option>
            </select>
          </label>
          <div v-if="projectsV2.length" class="sheet-field-group">
            <span>{{ copy.taskProjectV2 }}</span>
            <div class="chip-selector">
              <button
                type="button"
                class="chip-option"
                :class="{ active: !taskForm.projectId }"
                @click="taskForm.projectId = ''"
              >
                {{ copy.projectV2None }}
              </button>
              <button
                v-for="proj in projectsV2"
                :key="proj.id"
                type="button"
                class="chip-option"
                :class="{ active: String(taskForm.projectId || '') === String(proj.id) }"
                @click="taskForm.projectId = String(proj.id)"
              >
                {{ proj.name }}
              </button>
            </div>
          </div>
          <label>
            {{ copy.scheduleDate }}
            <input
              type="date"
              :value="taskForm.scheduledDay ? String(taskForm.scheduledDay).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : ''"
              @input="taskForm.scheduledDay = Number($event.target.value.replaceAll('-', ''))"
            />
          </label>
          <div class="sheet-field-group">
            <span>{{ copy.taskPriority }}</span>
            <div class="chip-selector">
              <button
                v-for="opt in priorityOptions"
                :key="opt.value"
                type="button"
                class="chip-option"
                :class="{ active: Number(taskForm.priority || 0) === opt.value }"
                @click="taskForm.priority = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>
          <div class="sheet-field-group">
            <span>{{ copy.taskEstimate }}</span>
            <div class="chip-selector">
              <button
                v-for="est in estimateOptions"
                :key="est"
                type="button"
                class="chip-option"
                :class="{ active: Number(taskForm.estimate || 0) === est }"
                @click="taskForm.estimate = est"
              >
                {{ est === 0 ? copy.priorityNone : est }}
              </button>
            </div>
          </div>
        </template>

        <template v-else-if="editor === 'project'">
          <label>
            {{ copy.projectName }}
            <input v-model="projectName" required autofocus :placeholder="copy.projectPrompt" />
          </label>
        </template>

        <template v-else>
          <label>{{ copy.startTime }}<input v-model="episodeForm.startedAt" type="datetime-local" required /></label>
          <label>{{ copy.endTime }}<input v-model="episodeForm.endedAt" type="datetime-local" required /></label>
          <label>{{ copy.whatDone }}<textarea v-model="episodeForm.note" rows="3" :placeholder="copy.episodePrompt"></textarea></label>
        </template>

        <div class="sheet-footer-actions">
          <PdActionButton class="save" type="submit" block>{{ copy.save }}</PdActionButton>
          <button
            v-if="editor === 'task' && taskForm.id"
            type="button"
            class="pd-btn pd-btn--danger delete-task-btn"
            @click="deleteEditingTask"
          >
            {{ deleteConfirm ? copy.deleteTaskConfirm : copy.deleteTask }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>
