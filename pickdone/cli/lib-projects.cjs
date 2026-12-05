'use strict'
/* Projects / milestones / explicit-status commands extracted verbatim from cli/lib.js (2026-09-23,
   #132 skipped P3-11 continuation: god-module split). Pure move — no behavior change; deps injected
   by lib.js so the db/bus/audit seams stay single. */
module.exports = (deps) => {
  const { open, CliError, dayjs, commit, audit, resolveCategory, resolveTask, liveTasks, tomatoRecords, parseDate, dayStartOf, parseMilestoneDateCore } = deps
/* ================= Projects (X3 2026-09-20: per-category flags `projectCategoryFlag:<categoryId>` = '1'; legacy whole-doc projectCategoryIds array is a read-only fallback union) ================= */
const PROJECT_IDS_KEY = 'projectCategoryIds'
const PROJECT_FLAG_PREFIX = 'projectCategoryFlag:'
const projectFlagKey = id => PROJECT_FLAG_PREFIX + String(id)

/** Single project four-question stats: when it started / how it is progressing / how much focus was invested / most recent activity */
function projectStatus (c) {
  const list = open().call('queryTodos', { deleted: 0, categoryId: c.categoryId })
  const done = list.filter(t => t.complete)
  // 真实专注口径:聚合挂在本项目任务上的 actual 专注记录(与 stats/tomato list 同源,预计番茄口径退役)
  const idset = new Set(list.map(t => t.taskId))
  const actualFocus = tomatoRecords().reduce((s, r) => s + (r.succeed !== false && r.focusTaskId && idset.has(r.focusTaskId) ? (Number(r.focusDuration) || 0) : 0), 0)
  const today0 = +dayjs().startOf('day')
  const week24 = +dayjs().add(7, 'day').endOf('day')
  const started = list.reduce((m, t) => Math.min(m, t.createTime || m), Infinity)
  return {
    categoryId: c.categoryId, name: c.categoryName, color: c.categoryColor,
    total: list.length, done: done.length,
    progress: list.length ? Math.round(done.length / list.length * 100) : 0,
    focusMinutes: actualFocus,
    startedAt: isFinite(started) ? started : 0,
    lastActivity: done.reduce((m, t) => Math.max(m, t.completedAt || 0), 0),
    overdue: list.filter(t => !t.complete && t.dayStart > 0 && t.dayStart < today0).length,
    next7days: list.filter(t => !t.complete && t.dayStart >= today0 && t.dayStart <= week24).length,
    deadline: getProjectDeadline(c.categoryId),
    // explicit user-set status (see setProjectStatus) — separate concern from the derived progress stats above
    status: explicitStatus(c.categoryId)
  }
}

function getProjectIds () {
  // X3 readers: per-category flags are the source of truth; the legacy whole-doc array is a
  // read-only fallback — UNION both so data written by an old renderer/CLI still shows.
  const ids = new Set()
  for (const k of open().call('listMetaKeys') || []) if (String(k).startsWith(PROJECT_FLAG_PREFIX)) ids.add(String(k).slice(PROJECT_FLAG_PREFIX.length))
  try { const a = JSON.parse(open().call('getMeta', PROJECT_IDS_KEY) || '[]'); if (Array.isArray(a)) for (const x of a) ids.add(String(x)) } catch { /* corrupt → ignore */ }
  return [...ids]
}

function getProjects () {
  const ids = getProjectIds()
  // Absorbed from the archive tip's uncommitted work: a category row with an empty/whitespace
  // name is junk (cleanup-empty territory) and must not surface as a project card.
  return open().call('getAllCategories').filter(c => ids.includes(String(c.categoryId)) && typeof c.categoryName === 'string' && c.categoryName.trim()).map(projectStatus)
}

/** Set/unset as project (category name or id), with audit trail */
function setProjectFlag (input, flag) {
  const db = open()
  const id = resolveCategory(input)
  const c = db.call('getAllCategories').find(x => x.categoryId === id)
  // X3: set = setMeta '1', unmark = deleteMeta (tombstone) — per-key writes never clobber a
  // peer's concurrent flag the way the old whole-doc array did. Legacy array stays untouched.
  if (flag) commit('meta', 'put', [projectFlagKey(id), '1'])
  else {
    commit('meta', 'delete', projectFlagKey(id))
    // Round-3 P1 (renderer parity, category.js rewriteLegacyProjectIdsWithout / U-5): unmark must
    // ALSO scrub the id from the legacy whole-doc array — getProjectIds unions both sources, so
    // the stale blob resurrected the unset project on the next read.
    try {
      const arr = JSON.parse(open().call('getMeta', PROJECT_IDS_KEY) || '[]')
      if (Array.isArray(arr) && arr.map(String).includes(String(id))) {
        commit('meta', 'put', [PROJECT_IDS_KEY, JSON.stringify(arr.filter(x => String(x) !== String(id)))])
      }
    } catch { /* corrupt blob → leave alone (renderer init heals it) */ }
  }
  audit.record({ action: 'project.set', targets: [{ taskId: 'cat:' + id, content: c ? c.categoryName : String(id) }], note: (flag ? 'set as project' : 'unset project') })
  return { categoryId: id, name: c ? c.categoryName : String(id), isProject: !!flag }
}

/* ================= Milestones (meta projectMilestones:<categoryId>, same source as the UI timeline) ================= */
const MS_KEY = id => 'projectMilestones:' + id

function msNormalize (list) {
  return (Array.isArray(list) ? list : []).filter(m => m && m.title && m.date)
    .map(m => ({
      id: m.id || msMint(list),
      title: String(m.title),
      date: Number(m.date),
      taskIds: Array.isArray(m.taskIds) ? m.taskIds.filter(Boolean) : []
    }))
    .sort((a, b) => a.date - b.date)
}
// B9b-P3 (2026-10-02, D20-DOMB9 parity): the old mint (`Date.now()` + 4 random base36 chars) was
// weaker than the task-id mints — two milestones created in the same millisecond silently collapsed
// onto one id (later `list.find(m => m.id === added.id)` echoed the WRONG row). Longer randomness
// plus a collision re-mint against the ids already in the blob before write.
function msMint (existing) {
  const taken = new Set((Array.isArray(existing) ? existing : []).map(m => m && m.id))
  let id = 'ms_' + Date.now() + Math.random().toString(36).slice(2, 10)
  for (let i = 0; taken.has(id) && i < 16; i++) id = 'ms_' + Date.now() + Math.random().toString(36).slice(2, 12)
  // W83 F2 (mirrors src/main/db/plans.js W40-F2 fail-closed): the loop used to exhaust silently
  // and still return the TAKEN id — the second milestone collapsed onto the first row and
  // `list.find(m => m.id === added.id)` echoed the WRONG entry. Fail loud instead.
  if (taken.has(id)) throw new CliError('cannot mint a unique milestone id after 16 attempts (persistent id collision) — retry the command', 'MS_ID_COLLISION')
  return id
}

/** Milestone progress (N2): linked tasks → completion ratio; none linked → null (purely date-driven) */
function msProgress (m, tasks) {
  const ids = new Set(m.taskIds || [])
  if (!ids.size) return null
  const linked = tasks.filter(t => ids.has(t.taskId))
  if (!linked.length) return null
  const done = linked.filter(t => t.complete).length
  return { done, total: linked.length, pct: Math.round(done / linked.length * 100) }
}

/** C2 P2 (2026-10-21): the old read folded a corrupt blob into `[]` — not only silently HIDING the
 *  milestones, but every writer then PERSISTED that [] (whole-key put), permanently destroying the
 *  blob. Fail loud with a structured code; the message points at recovery (meta conflict backup /
 *  renderer init heal) instead of letting a read quietly zero the data. */
function msParseRaw (categoryId) {
  const raw = open().call('getMeta', MS_KEY(categoryId))
  if (raw == null || raw === '') return { raw: null, list: [] }
  let list
  try { list = JSON.parse(raw) } catch (e) {
    throw new CliError(`milestones blob for category ${categoryId} is corrupt (projectMilestones:${categoryId} is not valid JSON: ${e.message}) — do NOT rewrite it; restore from the meta conflict backup (sync metaConflictBackup / catProjectMetaBak) or open the App once so the renderer heals it`, 'MILESTONES_CORRUPT')
  }
  if (!Array.isArray(list)) {
    throw new CliError(`milestones blob for category ${categoryId} is corrupt (projectMilestones:${categoryId} is not an array) — do NOT rewrite it; restore from the meta conflict backup or open the App once so the renderer heals it`, 'MILESTONES_CORRUPT')
  }
  return { raw, list }
}

/** C2 P2 (2026-10-21): the add/rm/link writers did read → mutate → whole-key PUT. A peer write
 *  (renderer / second CLI) landing between the read and the put was silently overwritten. The
 *  concurrent window is narrowed (not closed — no transactions across meta): re-read the raw blob
 *  immediately before the write; when it moved since the first read, UNION by id —
 *   - ids we dropped (removal) or rewrote stay OURS (never resurrected / never clobbered back),
 *   - peer-NEW ids (absent from both our first read and our mutation) merge in before the write.
 *  `mutated` must already be msNormalize()d (the write is its normalized form). */
function msPersist (categoryId, mutated, firstRaw) {
  const freshRaw = open().call('getMeta', MS_KEY(categoryId))
  if (freshRaw != null && freshRaw !== (firstRaw == null ? '' : firstRaw)) {
    try {
      const fresh = JSON.parse(freshRaw)
      if (Array.isArray(fresh)) {
        const ours = new Set(mutated.map(m => m && m.id))
        const firstIds = new Set((JSON.parse(firstRaw || '[]')).map(m => m && m.id))
        for (const m of fresh) {
          if (m && m.id != null && !ours.has(m.id) && !firstIds.has(m.id)) { mutated.push(m); ours.add(m.id) }
        }
      }
    } catch { /* fresh read turned corrupt mid-flight: write our clean copy (the loud MILESTONES_CORRUPT read path covers the steady state) */ }
  }
  commit('meta', 'put', [MS_KEY(categoryId), JSON.stringify(mutated)])
  return mutated
}

function findIndependentProject (input) {
  const q = String(input || '')
  for (const key of open().call('listMetaKeys') || []) {
    if (!String(key).startsWith('pd.project.v2:')) continue
    try {
      const p = JSON.parse(open().call('getMeta', key))
      if (!p || p.deleted || !p.projectId) continue
      if (q === p.projectId || q === p.name || (p.legacyCategoryId && q === String(p.legacyCategoryId))) return p
    } catch { /* a damaged project record cannot be mistaken for a valid one */ }
  }
  return null
}
function resolveMilestoneScope (input) {
  const p = findIndependentProject(input)
  if (p) return p.legacyCategoryId || p.projectId
  return resolveCategory(input)
}
function milestoneTasks (input) {
  const p = findIndependentProject(input)
  if (!p) return open().call('queryTodos', { deleted: 0, categoryId: resolveCategory(input) })
  const ids = new Set()
  for (const key of open().call('listMetaKeys') || []) {
    if (!String(key).startsWith('pd.taskProject.v2:')) continue
    if (open().call('getMeta', key) === p.projectId) ids.add(String(key).slice('pd.taskProject.v2:'.length))
  }
  return (open().call('queryTodos', { deleted: 0 }) || []).filter(t => ids.has(t.taskId))
}

function getMilestones (categoryInput) {
  const id = resolveMilestoneScope(categoryInput)
  const { list } = msParseRaw(id)
  return { categoryId: id, milestones: msNormalize(list) }
}

/** Milestone date parsing: YYYY-MM-DD / M-D, M/D, M.D (current year) / today | +Nd (明天 supported in core).
 *  Single source: shared/parse-date.mjs (same core as renderer milestones.js). */
function parseMilestoneDate (input) {
  return parseMilestoneDateCore(input, dayjs)
}

function addMilestone (categoryInput, title, dateInput) {
  const categoryId = resolveMilestoneScope(categoryInput)
  if (!title || !String(title).trim()) throw new CliError('milestone title required', 'EMPTY_CONTENT')
  const date = parseMilestoneDate(dateInput)
  if (!date) throw new CliError(`cannot parse date: "${dateInput}" (supported: YYYY-MM-DD / MM-DD / today / +14d)`, 'BAD_DATE')
  const cat = open().call('getAllCategories').find(c => c.categoryId === categoryId)
  // D20-DOMB9 (2026-10-02): pre-stamp the id BEFORE the write (same mint as the renderer's
  // newMilestoneId in renderer/js/utils/milestones.js — saveMilestones keeps caller ids) and
  // echo by id. The old title+date match echoed the FIRST equal row, i.e. a PRE-EXISTING
  // duplicate milestone whenever one with the same title/date was already in the list.
  // C2 P2: single loud read + union re-read before the put (msPersist) instead of three
  // independent whole-blob reads/writes.
  const { raw, list } = msParseRaw(categoryId)
  const milestones = msNormalize(list)
  const added = { id: msMint(milestones), title: String(title).trim(), date }
  const finalList = msPersist(categoryId, msNormalize(milestones.concat([added])), raw)
  audit.record({ action: 'milestone.add', targets: [{ taskId: 'cat:' + categoryId, content: cat ? cat.categoryName : String(categoryId) }], note: `milestone "${title.trim()}" → ${dayjs(date).format('YYYY-MM-DD')}` })
  const stored = finalList.find(m => m.id === added.id) || added
  return { categoryId, milestones: finalList, added: stored }
}

function removeMilestone (categoryInput, index) {
  const categoryId = resolveMilestoneScope(categoryInput)
  const { raw, list } = msParseRaw(categoryId)
  const milestones = msNormalize(list)
  // W95 (maintenance wave): parseInt('2.9')===2 used to slip past the range check and delete
  // the WRONG milestone with a success message. Strict integer guard (same /^\d+$/ convention
  // as lib-focus.cjs) — fractional/garbage input is a USAGE error, never a silent floor.
  if (!/^\d+$/.test(String(index).trim())) throw new CliError(`milestone index must be a positive integer (1-based); got ${JSON.stringify(String(index))}`, 'USAGE')
  const i = parseInt(index, 10) - 1
  if (!(i >= 0 && i < milestones.length)) throw new CliError(`milestone index out of range: ${index} (${milestones.length} total; use milestone list)`, 'MS_NOT_FOUND')
  const [removed] = milestones.splice(i, 1)
  // C2 P2: union re-read before the put — a peer add between our read and write survives (the
  // removed id stays removed: it is in the first read but not in the mutated list).
  const finalList = msPersist(categoryId, milestones, raw)
  audit.record({ action: 'milestone.rm', targets: [{ taskId: 'cat:' + categoryId, content: removed.title }], note: 'milestone removed' })
  return { categoryId, milestones: finalList, removed }
}

/** Link/unlink a task to a milestone (N2): progress = completion ratio of linked tasks, same source as the UI */
function linkMilestone (categoryInput, index, taskInput, link = true) {
  const categoryId = resolveMilestoneScope(categoryInput)
  const { raw, list } = msParseRaw(categoryId)
  const milestones = msNormalize(list)
  // W95 (maintenance wave): same strict integer guard as removeMilestone — parseInt('2.9')===2
  // used to link the task to the WRONG milestone with a success message.
  if (!/^\d+$/.test(String(index).trim())) throw new CliError(`milestone index must be a positive integer (1-based); got ${JSON.stringify(String(index))}`, 'USAGE')
  const i = parseInt(index, 10) - 1
  if (!(i >= 0 && i < milestones.length)) throw new CliError(`milestone index out of range: ${index} (${milestones.length} total)`, 'MS_NOT_FOUND')
  const t = resolveTask(taskInput, liveTasks())
  const ms = milestones[i]
  const ids = new Set(ms.taskIds || [])
  link ? ids.add(t.taskId) : ids.delete(t.taskId)
  ms.taskIds = [...ids]
  // C2 P2: union re-read before the put — peer-NEW milestones survive the whole-key rewrite
  msPersist(categoryId, milestones, raw)
  audit.record({
    action: link ? 'milestone.link' : 'milestone.unlink',
    targets: [{ taskId: 'cat:' + categoryId, content: ms.title }, t],
    note: (link ? 'link task to milestone (' : 'unlink task from milestone (') + ms.title + ')'
  })
  return { categoryId, milestone: ms, progress: msProgress(ms, milestoneTasks(categoryInput)) }
}

/** Project deadline (meta projectDeadline:<id>, same source as the UI). Pass none/empty in dateInput to clear */
function setProjectDeadline (input, dateInput) {
  const id = resolveMilestoneScope(input)
  const cat = open().call('getAllCategories').find(c => c.categoryId === id)
  const key = 'projectDeadline:' + id
  let deadline = 0
  if (dateInput != null && dateInput !== '' && !/^(none|clear|清除|取消)$/i.test(dateInput)) {
    // review P2 (2026-09-10): delegate to the same parser as `edit --deadline` (parseDate) — the milestone
    // parser rejected "tomorrow"/"+3d 09:00" here while `edit --deadline` accepted them. Deadlines stay day-granular via startOf('day'). (parseMilestoneDate remains milestone-command-only.)
    try {
      deadline = dayStartOf(parseDate(dateInput))
    } catch (e) {
      throw new CliError(`cannot parse date: "${dateInput}" (supported: YYYY-MM-DD / today / tomorrow / +14d / none to clear)`, 'BAD_DATE')
    }
    if (!deadline) throw new CliError(`cannot parse date: "${dateInput}" (supported: YYYY-MM-DD / today / tomorrow / +14d / none to clear)`, 'BAD_DATE')
  }
  commit('meta', 'put', [key, String(deadline)])
  audit.record({
    action: 'project.deadline',
    targets: [{ taskId: 'cat:' + id, content: cat ? cat.categoryName : String(id) }],
    note: deadline ? `deadline → ${dayjs(deadline).format('YYYY-MM-DD')}` : 'deadline cleared'
  })
  return { categoryId: id, name: cat ? cat.categoryName : String(id), deadline }
}

/** Read the project deadline (0 = not set) */
function getProjectDeadline (categoryId) {
  const v = open().call('getMeta', 'projectDeadline:' + categoryId)
  const n = Number(v) || 0
  return n
}

/* ---------------- Project explicit status (meta projectStatus:<categoryId>; same key the App reads; absent = 'active') ----------------
   This is a user-set lifecycle field, distinct from the derived progress stats in projectStatus() above. */
const PROJECT_STATUS_VALUES = ['active', 'paused', 'done', 'cancelled']
const projectStatusKey = id => 'projectStatus:' + id

/** Explicit project status; absent/invalid meta value falls back to 'active' */
function explicitStatus (categoryId) {
  const v = open().call('getMeta', projectStatusKey(categoryId))
  return PROJECT_STATUS_VALUES.includes(v) ? v : 'active'
}

/** Set the explicit project status; 'none' deletes the meta key so both ends fall back to 'active' */
function setProjectStatus (input, status) {
  const id = resolveCategory(input)
  const cat = open().call('getAllCategories').find(c => c.categoryId === id)
  const name = cat ? cat.categoryName : String(id)
  const before = explicitStatus(id)
  if (String(status || '').toLowerCase() === 'none' || status == null || status === '') {
    commit('meta', 'delete', projectStatusKey(id))
    audit.record({ action: 'project.status', targets: [{ taskId: 'cat:' + id, content: name }], changes: [{ before: { status: before }, after: { status: 'active' } }], note: 'project status cleared (falls back to active)' })
    return { categoryId: id, name, status: 'active', cleared: true }
  }
  const next = String(status).toLowerCase()
  if (!PROJECT_STATUS_VALUES.includes(next)) throw new CliError(`--status accepts ${PROJECT_STATUS_VALUES.join('|')}|none (got "${status}")`, 'USAGE')
  commit('meta', 'put', [projectStatusKey(id), next])
  audit.record({ action: 'project.status', targets: [{ taskId: 'cat:' + id, content: name }], changes: [{ before: { status: before }, after: { status: next } }], note: 'project status → ' + next })
  return { categoryId: id, name, status: next }
}


  return {
    getProjects, getProjectIds, setProjectFlag, projectStatus,
    // key builders re-exported: lib.js deleteCategory still scrubs/backups these meta keys (U-4 parity)
    PROJECT_IDS_KEY, projectFlagKey, projectStatusKey, MS_KEY,
    getMilestones, parseMilestoneDate, addMilestone, removeMilestone, linkMilestone, msProgress, resolveMilestoneScope, milestoneTasks,
    msMint, // exported for the collision fail-closed regression test only
    setProjectDeadline, getProjectDeadline,
    PROJECT_STATUS_VALUES, explicitStatus, setProjectStatus,
  }
}
