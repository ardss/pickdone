/* global chrome */
import { DEFAULT_CAPTURE_ENDPOINT, validateCaptureEndpoint } from './shared/endpoint-contract.js'
import { probeDoor } from './shared/door-probe.js'
import { isValidAccessKey } from './shared/external-connect.js'
import { detectSite } from './shared/site-detect.js'
import { suggestSchedule } from './shared/suggest-schedule.js'
import { extractPageDuration } from './shared/page-duration.js'

const THEME_STORAGE_KEY = 'pdPopupTheme'

const keyInput = document.getElementById('apiKey')
const toggleKeyBtn = document.getElementById('toggleKey')
const endpointInput = document.getElementById('endpoint')
const endpointMessage = document.getElementById('endpointError')
const connStateEl = document.getElementById('connState')
const connMessageEl = document.getElementById('connMessage')
const connActionsEl = document.getElementById('connActions')
const statusBadgeEl = document.getElementById('statusBadge')
const statusBadgeTextEl = document.getElementById('statusBadgeText')
const settingsPanel = document.getElementById('settingsPanel')
const connectHintEl = document.getElementById('connectHint')
const themeToggleBtn = document.getElementById('themeToggle')
const themeIconSun = document.getElementById('themeIconSun')
const themeIconMoon = document.getElementById('themeIconMoon')

const captureForm = document.getElementById('captureForm')
const captureTitleInput = document.getElementById('captureTitle')
const captureNoteInput = document.getElementById('captureNote')
const captureUrlPreview = document.getElementById('captureUrlPreview')
const captureBtn = document.getElementById('captureBtn')
const captureFeedback = document.getElementById('captureFeedback')
const summaryEl = document.getElementById('summary')
const entriesEl = document.getElementById('entries')
const flushBtn = document.getElementById('flush')

// Site-aware "Add to schedule" block (recognized video/note pages only)
const scheduleCard = document.getElementById('scheduleCard')
const scheduleSiteEl = document.getElementById('scheduleSite')
const scheduleForm = document.getElementById('scheduleForm')
const scheduleTitleInput = document.getElementById('scheduleTitle')
const scheduleMinutesInput = document.getElementById('scheduleMinutes')
const scheduleDayInput = document.getElementById('scheduleDay')
const scheduleHint = document.getElementById('scheduleHint')
const scheduleBtn = document.getElementById('scheduleBtn')
const scheduleFeedback = document.getElementById('scheduleFeedback')

let activeTabUrl = ''
let latestProbe = null
let pendingCount = 0
let failedCount = 0
let scheduleContext = null // { site, kind } of the recognized video/note tab, or null

function isSystemDark () {
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
}

function getEffectiveTheme () {
  const explicit = document.documentElement.getAttribute('data-theme')
  if (explicit === 'dark' || explicit === 'light') return explicit
  return isSystemDark() ? 'dark' : 'light'
}

function syncThemeToggleIcon () {
  const dark = getEffectiveTheme() === 'dark'
  // Show sun icon when in dark mode (click switches to light), moon when in light mode.
  themeIconSun.hidden = !dark
  themeIconMoon.hidden = dark
  themeToggleBtn.title = dark ? 'Switch to light theme' : 'Switch to dark theme'
  themeToggleBtn.setAttribute('aria-label', themeToggleBtn.title)
}

function applyTheme (theme) {
  if (theme === 'dark' || theme === 'light') {
    document.documentElement.setAttribute('data-theme', theme)
  } else {
    document.documentElement.removeAttribute('data-theme')
  }
  syncThemeToggleIcon()
}

themeToggleBtn.addEventListener('click', async () => {
  const next = getEffectiveTheme() === 'dark' ? 'light' : 'dark'
  applyTheme(next)
  await chrome.storage.local.set({ [THEME_STORAGE_KEY]: next })
})

if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncThemeToggleIcon)
}

function setFeedback (el, text, tone = '') {
  el.textContent = text || ''
  el.className = 'feedback-line' + (tone ? ' is-' + tone : '')
}

function setStatusBadge (label, tone) {
  statusBadgeTextEl.textContent = label
  statusBadgeEl.className = 'pd-pill' + (tone ? ' pd-pill--' + tone : '')
}

function formatStatusHint (entry) {
  if (entry.lastStatus === 423) return 'Locked (423)'
  if (entry.lastStatus === 503) return 'Disabled (503)'
  if (entry.lastStatus === 401) return 'Auth error (401)'
  if (entry.lastStatus) return 'HTTP ' + entry.lastStatus
  if (entry.attempts > 0) return 'Offline'
  return 'Pending'
}

function updateBadgeFromState () {
  if (!latestProbe) return
  const r = latestProbe
  const queuedTotal = pendingCount + failedCount
  if (r.state === 'ok') {
    setStatusBadge(r.port ? 'Connected :' + r.port : 'Connected', 'ok')
  } else if (r.state === 'locked') {
    setStatusBadge('Locked (423)', 'warn')
  } else if (r.state === 'disabled') {
    setStatusBadge('Disabled (503)', 'warn')
  } else if (r.state === 'auth-error') {
    setStatusBadge('Auth Error (401)', 'danger')
  } else if (r.state === 'port-moved') {
    setStatusBadge('Port :' + r.port, 'warn')
  } else if (r.state === 'foreign') {
    setStatusBadge('Port Conflict', 'danger')
  } else {
    setStatusBadge(queuedTotal > 0 ? 'Offline · ' + queuedTotal + ' queued' : 'Offline', 'warn')
  }
}

async function renderConnState () {
  const ep = endpointInput.value.trim() || DEFAULT_CAPTURE_ENDPOINT
  const apiKey = keyInput.value.trim()
  const r = await probeDoor(ep, { apiKey })
  latestProbe = r
  updateBadgeFromState()
  updateConnectHint(apiKey)

  connActionsEl.innerHTML = ''
  connActionsEl.hidden = true

  if (r.state === 'ok') {
    connStateEl.className = ''
    connMessageEl.textContent = ''
  } else {
    const tone = (r.state === 'auth-error' || r.state === 'foreign') ? 'is-danger' : 'is-warn'
    connStateEl.className = 'visible ' + tone
    connMessageEl.textContent = r.message

    if (r.state === 'port-moved' && r.port) {
      const fixBtn = document.createElement('button')
      fixBtn.type = 'button'
      fixBtn.className = 'pd-btn pd-btn--sm'
      fixBtn.textContent = 'Switch to port ' + r.port
      fixBtn.addEventListener('click', async () => {
        const nextUrl = 'http://127.0.0.1:' + r.port + '/capture'
        endpointInput.value = nextUrl
        await chrome.storage.local.set({ pdCaptureEndpoint: nextUrl })
        setFeedback(endpointMessage, 'Updated capture address to ' + nextUrl + '.', 'ok')
        await renderConnState()
      })
      connActionsEl.appendChild(fixBtn)
      connActionsEl.hidden = false
    }

    if (r.state === 'auth-error' || r.state === 'foreign' || r.state === 'port-moved') {
      settingsPanel.open = true
    }
  }
  return r
}

/**
 * One-click connect hint (loopback handshake, 2026-12-04 redesign): while no key is
 * stored, the connection-settings area points at the DESKTOP button instead of a popup
 * card — the desktop opens its local /connect page, which pairs this extension by its
 * fixed id. With a key stored the hint disappears (the manual fields take over).
 */
function updateConnectHint (apiKey) {
  if (apiKey) {
    connectHintEl.hidden = true
    connectHintEl.textContent = ''
    return
  }
  const zh = String(navigator.language || '').toLowerCase().startsWith('zh')
  connectHintEl.textContent = zh
    ? '在 PickDone 桌面端点「一键连接浏览器扩展」即可自动连接'
    : 'In the PickDone desktop app, click "One-click connect browser extension" to connect automatically.'
  connectHintEl.hidden = false
}

/**
 * The 401 self-heal tip: a rejected key is fixed by the desktop one-click reconnect
 * (it mints a fresh key and re-pairs this extension automatically).
 */
function reconnectTip () {
  const zh = String(navigator.language || '').toLowerCase().startsWith('zh')
  return zh
    ? '重新在 PickDone「设置 → 连接」点击「一键连接浏览器扩展」即可自动修复。'
    : 'In PickDone, open Settings -> Connections and click "One-click connect browser extension" to fix this automatically.'
}

async function loadActiveTab () {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true })
    const tab = tabs && tabs[0]
    const rawUrl = tab?.url || ''
    let supported = false
    try {
      const u = new URL(rawUrl)
      supported = u.protocol === 'http:' || u.protocol === 'https:'
    } catch {
      supported = false
    }
    if (supported) {
      activeTabUrl = rawUrl
      captureTitleInput.value = (tab.title || '').trim() || rawUrl
      captureUrlPreview.textContent = rawUrl
      captureUrlPreview.title = rawUrl
      captureUrlPreview.className = 'url-chip'
      captureBtn.disabled = false
      await updateScheduleBlock(tab)
    } else {
      activeTabUrl = ''
      captureTitleInput.value = ''
      captureUrlPreview.textContent = 'Current tab is not a capturable http/https page.'
      captureUrlPreview.title = rawUrl
      captureUrlPreview.className = 'url-chip unsupported'
      captureBtn.disabled = true
      hideScheduleBlock()
    }
  } catch {
    activeTabUrl = ''
    captureUrlPreview.textContent = 'Unable to read active tab URL.'
    captureUrlPreview.className = 'url-chip unsupported'
    captureBtn.disabled = true
    hideScheduleBlock()
  }
}

function hideScheduleBlock () {
  scheduleContext = null
  scheduleCard.hidden = true
}

/**
 * Show the compact "Add to schedule" block when the active tab is a recognized
 * video/note page. Prefills day (20:00 local rule) and, when the page exposes a
 * duration, the minutes estimate read via chrome.scripting in the MAIN world.
 */
async function updateScheduleBlock (tab) {
  const detect = detectSite(activeTabUrl)
  if (!detect || (detect.kind !== 'video' && detect.kind !== 'note')) {
    hideScheduleBlock()
    return
  }
  scheduleContext = { site: detect.site, kind: detect.kind }
  scheduleCard.hidden = false
  scheduleSiteEl.textContent = detect.site
  scheduleTitleInput.value = (tab?.title || '').trim() || detect.canonicalUri
  const initial = suggestSchedule({
    site: detect.site,
    kind: detect.kind,
    durationSeconds: null,
    now: new Date()
  })
  scheduleDayInput.value = initial.suggestedDay
  scheduleMinutesInput.value = ''
  setFeedback(scheduleHint, initial.reason, '')
  // Best-effort duration probe. activeTab grants the scripting right on this tab; any
  // failure (restricted page, reader-mode, ...) just leaves minutes empty for the user.
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: extractPageDuration
    })
    const seconds = results && results[0] ? results[0].result : null
    if (
      scheduleContext &&
      Number.isFinite(seconds) &&
      seconds > 0 &&
      !scheduleMinutesInput.value
    ) {
      const withEstimate = suggestSchedule({
        site: detect.site,
        kind: detect.kind,
        durationSeconds: seconds,
        now: new Date()
      })
      scheduleMinutesInput.value = withEstimate.suggestedMinutes != null
        ? String(withEstimate.suggestedMinutes)
        : ''
      setFeedback(scheduleHint, withEstimate.reason, 'ok')
    }
  } catch {
    // No duration available: keep the manual "type minutes" hint as-is.
  }
}

/**
 * Shared delivery feedback ladder for both capture forms (identical queue/offline
 * semantics; only the success text differs).
 */
function handleDeliveryFeedback (res, feedbackEl, successText) {
  if (res?.error) {
    setFeedback(feedbackEl, res.error, 'danger')
  } else if (res?.delivered) {
    setFeedback(feedbackEl, successText, 'ok')
  } else if (res?.locked || res?.lastStatus === 423) {
    setFeedback(feedbackEl, 'PickDone is locked — saved to queue and will sync once unlocked.', 'warn')
  } else if (res?.lastStatus === 503) {
    setFeedback(feedbackEl, 'Capture endpoint is disabled — queued locally. Enable it in Settings -> Connections.', 'warn')
  } else if (res?.lastStatus === 401) {
    setFeedback(feedbackEl, 'Access key rejected (401) — queued locally. ' + reconnectTip(), 'danger')
    settingsPanel.open = true
  } else {
    setFeedback(feedbackEl, 'Desktop offline — queued locally and will retry automatically.', 'warn')
  }
}

async function loadSettings () {
  const v = await chrome.storage.local.get(['pdCaptureKey', 'pdCaptureEndpoint', THEME_STORAGE_KEY])
  applyTheme(v[THEME_STORAGE_KEY] || '')
  keyInput.value = v.pdCaptureKey || ''
  endpointInput.value = v.pdCaptureEndpoint || DEFAULT_CAPTURE_ENDPOINT
  if (!keyInput.value) settingsPanel.open = true
  try {
    validateCaptureEndpoint(endpointInput.value)
  } catch (e) {
    setFeedback(endpointMessage, e.message, 'danger')
    settingsPanel.open = true
  }
}

toggleKeyBtn.addEventListener('click', () => {
  const showing = keyInput.type === 'text'
  keyInput.type = showing ? 'password' : 'text'
  toggleKeyBtn.textContent = showing ? 'Show' : 'Hide'
})

keyInput.addEventListener('change', async () => {
  const key = keyInput.value.trim()
  // Only accept a well-formed 48-hex key: a truncated or fat-fingered value must not
  // silently replace a working one (it would 401 on every capture).
  if (key && !isValidAccessKey(key)) {
    setFeedback(endpointMessage, 'Invalid access key format — a key is exactly 48 hex characters (copy it again from PickDone Settings -> Connections).', 'danger')
    settingsPanel.open = true
    return
  }
  await chrome.storage.local.set({ pdCaptureKey: key })
  setFeedback(endpointMessage, key ? 'Access key saved.' : 'Access key cleared.', key ? 'ok' : 'warn')
  await renderConnState()
})

endpointInput.addEventListener('change', async () => {
  try {
    const safe = validateCaptureEndpoint(endpointInput.value)
    await chrome.storage.local.set({ pdCaptureEndpoint: safe })
    endpointInput.value = safe
    setFeedback(endpointMessage, 'Saved capture address.', 'ok')
    await renderConnState()
  } catch (e) {
    setFeedback(endpointMessage, e.message + ' Previous address kept.', 'danger')
  }
})

document.getElementById('checkConn').addEventListener('click', async () => {
  setStatusBadge('Checking...', '')
  await renderConnState()
})

captureNoteInput.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault()
    captureForm.requestSubmit()
  }
})

captureForm.addEventListener('submit', async (e) => {
  e.preventDefault()
  if (!activeTabUrl) return
  captureBtn.disabled = true
  captureBtn.textContent = 'Capturing...'
  setFeedback(captureFeedback, '')
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'pd-capture-page',
      url: activeTabUrl,
      title: captureTitleInput.value.trim(),
      note: captureNoteInput.value.trim()
    })
    await refreshQueue()
    await renderConnState()
    handleDeliveryFeedback(res, captureFeedback, 'Captured to PickDone.')
    if (res?.delivered) captureNoteInput.value = ''
  } catch {
    setFeedback(captureFeedback, 'Failed to queue capture. Try again.', 'danger')
  } finally {
    captureBtn.disabled = !activeTabUrl
    captureBtn.textContent = 'Capture to PickDone'
  }
})

// "Add to schedule": sends title + minutes + day; the service worker appends the stable
// schedule note to the capture because the desktop door has no dedicated due/estimate
// fields yet (see sw.js captureScheduledPage).
scheduleForm.addEventListener('submit', async (e) => {
  e.preventDefault()
  if (!activeTabUrl || !scheduleContext) return
  scheduleBtn.disabled = true
  scheduleBtn.textContent = 'Adding...'
  setFeedback(scheduleFeedback, '')
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'pd-capture-schedule',
      url: activeTabUrl,
      title: scheduleTitleInput.value.trim(),
      minutes: scheduleMinutesInput.value.trim(),
      day: scheduleDayInput.value
    })
    await refreshQueue()
    await renderConnState()
    handleDeliveryFeedback(res, scheduleFeedback, 'Added to schedule in PickDone.')
  } catch {
    setFeedback(scheduleFeedback, 'Failed to queue schedule. Try again.', 'danger')
  } finally {
    scheduleBtn.disabled = false
    scheduleBtn.textContent = 'Add to PickDone'
  }
})

function renderQueue (entries) {
  const queued = entries.filter(e => e.status === 'queued')
  const failed = entries.filter(e => e.status === 'failed')
  pendingCount = queued.length
  failedCount = failed.length

  if (queued.length === 0 && failed.length === 0) {
    summaryEl.textContent = '0 pending'
    summaryEl.className = 'pd-pill'
  } else if (failed.length > 0) {
    summaryEl.textContent = queued.length + ' queued · ' + failed.length + ' failed'
    summaryEl.className = 'pd-pill pd-pill--danger'
  } else {
    summaryEl.textContent = queued.length + ' queued'
    summaryEl.className = 'pd-pill pd-pill--warn'
  }

  updateBadgeFromState()

  entriesEl.innerHTML = ''
  if (entries.length === 0) {
    const empty = document.createElement('li')
    empty.className = 'queue-empty'
    empty.textContent = 'All caught up — no pending captures.'
    entriesEl.appendChild(empty)
    return
  }

  for (const e of entries.slice(-20).reverse()) {
    const li = document.createElement('li')
    li.className = 'queue-item'

    const top = document.createElement('div')
    top.className = 'queue-item-top'

    const title = document.createElement('span')
    title.className = 'queue-item-title'
    title.textContent = e.title || e.canonicalUri
    title.title = e.canonicalUri

    const pill = document.createElement('span')
    pill.className = 'pd-pill ' + (e.status === 'failed' ? 'pd-pill--danger' : 'pd-pill--warn')
    pill.textContent = e.status === 'failed' ? 'Failed' : 'Queued'

    top.appendChild(title)
    top.appendChild(pill)

    const sub = document.createElement('div')
    sub.className = 'queue-item-sub'
    const hint = document.createElement('span')
    hint.textContent = formatStatusHint(e)
    const tries = document.createElement('span')
    tries.textContent = e.attempts + (e.attempts === 1 ? ' try' : ' tries')
    sub.appendChild(hint)
    sub.appendChild(tries)

    li.appendChild(top)
    li.appendChild(sub)
    entriesEl.appendChild(li)
  }
}

async function refreshQueue () {
  try {
    const r = await chrome.runtime.sendMessage({ type: 'pd-queue-list' })
    renderQueue(r?.entries || [])
  } catch {
    renderQueue([])
  }
}

flushBtn.addEventListener('click', async () => {
  flushBtn.disabled = true
  flushBtn.textContent = 'Retrying...'
  try {
    const r = await chrome.runtime.sendMessage({ type: 'pd-queue-flush', force: true })
    await refreshQueue()
    await renderConnState()
    if (r?.locked || r?.lastStatus === 423) {
      setFeedback(captureFeedback, 'PickDone is locked (423). Unlock desktop app, then retry.', 'warn')
    } else if (r?.lastStatus === 503) {
      setFeedback(captureFeedback, 'Capture endpoint is disabled (503). Enable it in Settings -> Connections.', 'warn')
    } else if (r?.lastStatus === 401) {
      setFeedback(captureFeedback, 'Invalid access key (401). ' + reconnectTip(), 'danger')
      settingsPanel.open = true
    } else if (r?.pending || r?.failedIds?.length) {
      setFeedback(captureFeedback, 'Still pending: check desktop connection and retry.', 'warn')
    } else {
      const count = r?.sent?.length || 0
      setFeedback(captureFeedback, count > 0 ? 'Delivered ' + count + ' queued capture(s).' : 'Queue is empty.', 'ok')
    }
  } catch {
    setFeedback(captureFeedback, 'Desktop unavailable. Check connection settings and retry.', 'danger')
  } finally {
    flushBtn.disabled = false
    flushBtn.textContent = 'Retry now'
  }
})

Promise.all([loadSettings(), loadActiveTab(), refreshQueue()]).then(renderConnState)
