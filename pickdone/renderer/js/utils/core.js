/**
 * Core utilities — taskId generation / sort scores / field parsing / formatting
 * Rules aligned with the project's baseline reference analysis
 */
import i18n, { lookupMessage, getLocale } from '../i18n/index.js'
import { crossDayMovePatch } from './crossDayMove.js'
import { dayStart } from './todayBounds.js' // W80-F2: day-midnight single source (no new inline startOf('day') sites — counted ratchet)
// UMD globals (index.html script tags): read once at top level (node tests inject window first via setup.mjs, then import);
// when missing, the error is deferred to first call — no longer blowing up the import chain (audit S4)
function g (k) {
  if (typeof window !== 'undefined' && window[k]) return window[k]
  if (typeof globalThis !== 'undefined' && globalThis[k]) return globalThis[k]
  return null
}
export const dayjs = g('dayjs') || (() => { throw new Error('dayjs UMD global not loaded') })
const pinyin = g('pinyinPro') ? window.pinyinPro.pinyin : ((...a) => { throw new Error('pinyinPro not loaded') })
/** Fallback color when no category (same origin as CSS --brand; referenced uniformly wherever a category color is missing) */
export const DEFAULT_CAT_COLOR = '#0f9d8f'
/** Single definition of date/time format strings (dayjs format) — change display conventions only here */
const FMT_LOCALES = {
  'zh-CN': { cnDate: 'M月D日', cnMonth: 'YYYY年M月', cnFull: 'YYYY年M月D日' },
  'en-US': { cnDate: 'MMM D', cnMonth: 'MMM YYYY', cnFull: 'MMM D, YYYY' }
}
// W74-F1: delegate to i18n getLocale() — the raw-LS read with a zh-CN fallback rendered
// Chinese-style dates on an ENGLISH-system first run (no LS appLocale yet) under an English UI,
// while EditPanel fmtMd uses getLocale for the same row, mixing the two formats. getLocale()
// validates against SUPPORTED and falls back via navigator.language (i18n/index.js imports no
// renderer util, so this delegation is circularity-free).
function fmtLocaleOf () {
  return getLocale()
}
export const FMT = {
  date: 'YYYY-MM-DD',
  time: 'HH:mm',
  dateTime: 'YYYY-MM-DD HH:mm',
  dateSec: 'YYYY-MM-DD HH:mm:ss', // Per-second time span for focus records (full timestamp)
  // cn* series (legacy naming) emits formats per current language: the English UI no longer shows Chinese-style dates like "Aug 31" (8月31日)
  get cnDate () { return (FMT_LOCALES[fmtLocaleOf()] || FMT_LOCALES['zh-CN']).cnDate },
  get cnMonth () { return (FMT_LOCALES[fmtLocaleOf()] || FMT_LOCALES['zh-CN']).cnMonth },
  get cnFull () { return (FMT_LOCALES[fmtLocaleOf()] || FMT_LOCALES['zh-CN']).cnFull }
}

/** Snow point: tomato focus minutes → estimate */

/** taskId: tid_<userId><6 random chars>_<millisecond timestamp> */
const RAND_CHARS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
export function genTaskId (userId, now = Date.now()) {
  let r = ''
  for (let i = 0; i < 6; i++) r += RAND_CHARS[Math.floor(Math.random() * RAND_CHARS.length)]
  return `tid_${userId}${r}_${now}`
}
export function genTomatoId () { return `tmt_${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}` }

/** Sort score (midpoint insertion, fround precision aligned with project baseline).
 *  custom mode displays by taskSort descending: addToTop = above the max; appending to the bottom must go below the min (minS-512),
 *  the original midpoint algorithm landed inside (min,max) = new tasks inserted mid-list instead of at the bottom (2026-09-02 4th review P1)
 *  P3-7 (dw wave): the implementation moved to shared/sort-core.mjs (single source — the CLI's
 *  nextSortCli verbatim copy is gone); re-exported here under the established name (limits.js pattern). */
export { nextSort } from '../../../shared/sort-core.mjs'

const IMG_EXT = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp']
export function isImageName (n) {
  const e = String(n).split('.').pop().toLowerCase()
  return IMG_EXT.includes(e)
}
export function firstImageOfList (jsonText) {
  try {
    const arr = JSON.parse(jsonText || 'null')
    if (!Array.isArray(arr)) return null
    return arr.find(x => x && x.name && isImageName(x.name)) || arr[0] || null
  } catch { return null }
}
/** Subtask completion rule moved to shared/subs-core.mjs (D17: single source with cli/lib-subs.cjs,
 *  which consumes the same module via require(esm)); re-exported so TodoItem / EditPanel keep their import paths */
export { allSubsDone, subsCompleteTarget } from '../../../shared/subs-core.mjs'
/** Milliseconds in a day (named constant for 86400000, used uniformly across the project) */
export const DAY_MS = 86400000
/** Global error reporting: unified exit for store/utility layers without component context (currently console.error, may hook into toast later) */
export function reportError (where, err) {
  console.error('[todo:' + where + ']', err)
}
/**
 * "Reschedule overdue incomplete tasks to today": shared by the three list views (Category/Tag/Recent).
 * @returns { n, snap } — n = entries actually changed; snap = original-value snapshot for batchMoveWithUndo
 */
export async function rescheduleExpired (dispatch, todos, todayTs) {
  let n = 0
  const snap = []
  for (const t of todos) {
    // [w36 F1] recycle-bin rows (t.delete) are inert: rescheduling them used to silently rewrite
    // their dayStart/todoTime/reminderTime while they sat in the bin
    if (t.delete) continue
    if (!t.complete && t.dayStart && t.dayStart < todayTs) {
      const startOfTs = ts => dayjs(ts).startOf('day').valueOf()
      const patch = crossDayMovePatch(t, todayTs, startOfTs)
      // [reschedule-undo-reminder fix] the snapshot used to carry only {id, dayStart, todoTime},
      // but crossDayMovePatch also re-anchors reminderTime/reminderExtra onto the new day — the
      // two-field revert in the views left reminders stranded on the expired day. Keep the full
      // original row (deep copy) plus the forward patch so views can build an exact revert via
      // crossDayRevertPatch(orig, patch); legacy id/dayStart/todoTime fields stay for compat.
      snap.push({ id: t.taskId, dayStart: t.dayStart, todoTime: t.todoTime, orig: JSON.parse(JSON.stringify(t)), patch: { ...patch } })
      await dispatch('todo/updateTodoFields', { taskId: t.taskId, patch })
      n++
    }
  }
  return { n, snap }
}
// F-C6 (maint/dw wave3): parse-once cache keyed by the raw subtasks JSON text. Search re-parses the
// same row text once per keyword per keystroke (matchTodo calls parseSubtasks per term), and every
// TodoItem row re-parses on each render. Capped Map, same eviction shape as pinyinCache below.
const _subtasksCache = new Map()
export function parseSubtasks (jsonText) {
  let v = _subtasksCache.get(jsonText)
  if (v === undefined) {
    v = []
    try {
      const p = JSON.parse(jsonText || 'null')
      if (typeof p === 'string') v = JSON.parse(p)
      else if (Array.isArray(p)) v = p
    } catch {}
    // round3-startup-perf-15: LRU eviction (oldest-inserted) instead of wholesale clear —
    // clear() dropped the whole hot set once the cap was crossed, forcing a ~5000-entry
    // re-parse burst on the next distinct key. Same returned values; only the victim differs.
    if (_subtasksCache.size >= 5000) _subtasksCache.delete(_subtasksCache.keys().next().value)
    _subtasksCache.set(jsonText, v)
  } else {
    // touch on hit: re-insert to mark recency (Map insertion order = LRU order)
    _subtasksCache.delete(jsonText)
    _subtasksCache.set(jsonText, v)
  }
  // Hand out shallow per-item clones: consumers may mutate the returned rows (EditPanel subtask
  // checkboxes) — exposing the cached array itself would let those edits corrupt the cache.
  return Array.isArray(v) ? v.map(e => (e && typeof e === 'object') ? { ...e } : e) : v
}
export function parseJSONSafe (t) { try { return t ? JSON.parse(t) : null } catch { return null } }

/* ---------- Pinyin helpers ---------- */
const pinyinCache = new Map()
export function toPinyinLower (s) {
  const hit = pinyinCache.get(s)
  if (hit !== undefined) {
    // round3-startup-perf-15: touch on hit (Map insertion order = LRU order)
    pinyinCache.delete(s)
    pinyinCache.set(s, hit)
    return hit
  }
  let out = ''
  try { out = pinyin(String(s), { toneType: 'none', type: 'array' }).join('').toLowerCase() } catch {}
  // LRU eviction instead of wholesale clear — clear() dropped the whole hot set at the cap,
  // so the next keystroke recomputed pinyin for ~5000 strings on the UI thread (jank cliff).
  if (pinyinCache.size >= 5000) pinyinCache.delete(pinyinCache.keys().next().value)
  pinyinCache.set(s, out)
  return out
}
export function hasChinese (s) { return /[\u4e00-\u9fa5]/.test(String(s)) }

/* ---------- Display formatting ---------- */
// Use i18n keys: the caller passes $t; utility functions don't depend on this
function interp (str, params) {
  if (!params) return str
  return String(str).replace(/\{(\w+)\}/g, (m, p) => params[p] !== undefined ? params[p] : m)
}

// Entry point for looking up words without component context (used by store/utils layers); falls back to the flat table when the instance is unavailable or the key misses
export function tt (k, params) {
  try {
    const v = i18n.global.t(k, params)
    if (v !== k) return v
  } catch (e) { /* instance unavailable (node unit tests etc.), fall back to the flat table */ }
  const f = lookupMessage(k)
  return f !== undefined ? interp(f, params) : k
}

// Display copy for the "range" enum values in settings (the values themselves are stable keys, must never be shown directly)
const RANGE_KEY = {
  today: 'statsE.SettingsModal.rangeToday',
  '7d': 'statsH.SettingsModal.range7d',
  '15d': 'statsH.SettingsModal.range15d',
  '30d': 'statsH.SettingsModal.range30d',
  '90d': 'statsH.SettingsModal.range90d'
}
/** Expired-range enum → day count: today/yesterday are semantic options, can't extract a number (would NaN-fallback), same criterion as daysRangeTs */
export function rangeDays (v, fallback = 7) {
  const t = String(v || '')
  if (t === 'today') return 1
  if (t === 'yesterday') return 2
  return parseInt(t.replace(/[^0-9]/g, ''), 10) || fallback
}

export function rangeLabel (v, $t) {
  const k = RANGE_KEY[v]
  if (!k) return v
  return $t ? $t(k) : tt(k)
}

export function formatDayLabel (ts, today = Date.now(), $t) {
  if (!ts) return ''
  const d = dayjs(ts); const t = dayjs(today)
  const diffDays = d.startOf('day').diff(t.startOf('day'), 'day')
  if (diffDays === 0) return $t ? $t('statsA.core.today') : '今天'
  if (diffDays === 1) return $t ? $t('statsA.core.tomorrow') : '明天'
  if (diffDays === 2) return $t ? $t('statsA.core.dayAfterTomorrow') : '后天'
  if (diffDays === -1) return $t ? $t('statsA.core.yesterday') : '昨天'
  const sameYear = d.year() === t.year()
  const md = $t ? $t('statsA.core.md', { m: d.month() + 1, d: d.date() }) : `${d.month() + 1}月${d.date()}日`
  return sameYear ? md : d.format(FMT.cnFull)
}

export function dateBadgeColor (todo, store) {
  // today green / overdue red / future gray-blue; grayed out when complete
  if (todo.complete) return 'var(--text-4)'
  const t = store?.state?.todo?.todayTimestamp || Date.now()
  // W80-F2 P3: the badge must follow the grouping key (dayStart), not the raw todoTime — all
  // grouping buckets use dayStart, so a row with drifted todoTime but dayStart today used to
  // render a false overdue (red) badge while sitting in a today group. Falls back to the
  // day-start of todoTime when dayStart is absent (undated = BOTH absent). Day bounds route
  // through todayBounds.dayStart (the day-caliber single source).
  const base = todo.dayStart || (todo.todoTime ? dayStart(todo.todoTime) : 0)
  if (!base) return 'var(--text-3)'
  const diff = Math.round((dayStart(base) - dayStart(t)) / 86400000)
  if (diff < 0) return '#ce3a31'
  if (diff === 0) return '#457f0e'
  return 'var(--text-3)'
}

/* ---------- User ---- (offline local profile) ---------- */
const LS_USER = 'user'
export function loadLocalUser () {
  try {
    const u = JSON.parse(localStorage.getItem(LS_USER))
    if (u && u.userId) {
      // Old profiles baked the translated default name into storage (still showed the old language after switching); migrate to the default flag
      if (u.userAccount === 'offline@local' && !u.userRenamed) { u.userNameDefault = true; u.userName = '' }
      return u
    }
  } catch {}
  const u = {
    userId: 840001,
    deviceId: 'OFFLINE-DEVICE',
    deviceType: 'PC',
    createTime: Date.now(),
    userAccount: 'offline@local',
    userName: '',
    userNameDefault: true,
    head: null,
    vip: true,
    vipStatusText: '',
    vipDeadTime: 4819564723696,
    snow: 888,
    usedSnow: 0,
    tomatoGain: 0,
    taskCompleted: 0,
    token: 'local-offline-token',
    packageName: 'com.pickdone.app',
    appName: 'PickDone',
    channelCode: 'PC',
    versionCode: versionCodeOf(appVersion())
  }
  safeSet(LS_USER, JSON.stringify(u))
  return u
}

/** Single source for the app version number: Electron gets it injected via preload (main process app.getVersion()), browser hosts via shim */
export function appVersion () {
  return (typeof window !== 'undefined' && window.todoAPI && window.todoAPI.version) || '0.0.0'
}

/** Version number encoding: x.y.z -> fixed-width numeric code (each part zero-padded to 3 digits,
 *  9 digits total) so part-wise numeric ORDER is preserved: the old 2-digit-part encoding inverted
 *  ordering once a minor/patch component reached 100 (1.10.0 vs 1.9.100). Supported component range
 *  is 0-999 — app versions never exceed that; a wider component would break the fixed width and is
 *  out of contract. Note: codes produced before W87-F1 for versions with all parts <10 are NOT
 *  stable across this change (the encoding is total, not incremental); the only consumer is the
 *  LS user blob's versionCode stamp, which is informational — no stored numeric ordering exists. */
export function versionCodeOf (v) {
  const main = String(v).split('-')[0]
  const parts = main.split('.').map(p => String(Math.min(999, parseInt(p, 10) || 0)).padStart(3, '0'))
  return parseInt(parts.join(''), 10)
}


/** Safe localStorage write: doesn't throw on quota exceeded/private mode, only warns.
 *  TQ-6 (2026-10-03): the return value is a FAIL-SILENT signal — verify your consumer before
 *  using this for a durability asset. The comment here used to claim tomato persistState
 *  compensates on false; no caller ever did, which let a silently failed write retire data that
 *  existed nowhere. The tomato store's durability writes (pending-queue mirror, quarantines)
 *  now use the RAW throwing localStorage.setItem; safeSet remains for transient preference
 *  blobs where loud degradation is handled by the caller (e.g. tomato persistState's own
 *  degraded-flag try/catch around its direct setItem). */
export function safeSet (key, value) {
  try { localStorage.setItem(key, value); return true } catch (e) { console.warn('[storage] write failed:', key, e); return false }
}

/** Read a :root CSS variable (Canvas scenarios like charts can't use var() directly, read at runtime) */
export function cssVar (name) {
  try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() } catch { return '' }
}

/** 任务前置依赖解析:predecessors TEXT 列存 JSON 数组(前置 taskId);依赖功能(实验性,devMode 门控)的唯一渲染端解析口 */
export function parsePredecessors (v) {
  if (Array.isArray(v)) return v.filter(Boolean)
  try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.filter(Boolean) : [] } catch { return [] }
}

/** sec-synced-remote-img-beacon (2026-10-02, pure): may this url be rendered as an attachment
 *  image? The todo row `image` JSON flows straight from sync — a peer (or an attacker shaping a
 *  synced row) can put ANY https url in it, and rendering it as <img src> turns every list paint
 *  into a tracking beacon / IP leak. Only locally minted attachment urls (saveAttachment in
 *  main/attachments.js returns `local://<encoded-key>`; no data:/app:/http image path exists in
 *  the minting sites) are renderable. Non-local urls get a placeholder cell that cannot emit
 *  'preview' and never binds :src. NOTE: callers must NOT strip non-local entries from the
 *  persisted lists — EditPanel writes imgList back into the unified save pipeline, so dropping
 *  entries would delete the peer's attachment record on next save. */
export function isRenderableAttachmentUrl (url) {
  return typeof url === 'string' && /^local:\/\//.test(url)
}

/** U-18 (2026-09-20): batch meta read — consume the main process's getMetaMany op (preload
 *  window.todoAPI.getMetaMany, returns an ALIGNED [{ key, value }] list) instead of an O(N)
 *  sequential per-key dbCall loop. DEFENSIVE: when the op is absent (older preload) or fails,
 *  fall back to the per-key loop so callers never regress. Absent keys resolve to null. */
export async function getMetaManyWithFallback (keys) {
  const list = Array.isArray(keys) ? keys : []
  if (typeof window !== 'undefined' && window.todoAPI && typeof window.todoAPI.getMetaMany === 'function') {
    try {
      const res = await window.todoAPI.getMetaMany(list)
      if (Array.isArray(res) && res.length === list.length) {
        const byKey = new Map(res.map(e => [e && e.key, e && e.value != null ? e.value : null]))
        return list.map(k => (byKey.has(k) ? byKey.get(k) : null))
      }
      // misaligned/legacy-shaped response → treat as unavailable, fall through to the loop
    } catch (e) { /* fall through to the per-key loop */ }
  }
  const out = []
  for (const k of list) {
    try { out.push(await window.todoAPI.dbCall('getMeta', k)) } catch (e) { out.push(null) }
  }
  return out
}
