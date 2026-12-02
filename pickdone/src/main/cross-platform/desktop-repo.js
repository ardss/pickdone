'use strict'
/**
 * Desktop repo adapter for the cross-platform bridge (Lane A wiring, 2026-11-07).
 *
 * Maps the bridge's five authoritative entities onto the EXISTING db abstraction ops
 * (db.call) — no direct SQL at the bridge boundary, no second data model. The desktop
 * db.js module is injected (already initialized by the app); tests inject the same
 * interface backed by a temp SQLite with the canonical SCHEMA DDL.
 *
 * Tombstone discipline: episodePut/sourcePut/taskSourcePut only ever write LIVE rows
 * (they force deleted=0); inbound tombstones therefore go through the matching
 * *RemoveIds op with wire-carried stamps so LWW ordering survives the hop (same doctrine
 * as the LAN sync-apply ingress, db-episode-ops.cjs).
 */

const { createBus } = require('../command-bus')
const { packReminders } = require('../db/rows')

const ENTITIES = ['todos', 'categories', 'work_episodes', 'source_refs', 'task_source_links']
const ESTIMATE_PREFIX = 'tomatoEstimateState:'

function parseEstimateMeta (raw) {
  if (raw == null || raw === '') return null
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.round(raw))
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (typeof parsed === 'number' && Number.isFinite(parsed)) return Math.max(0, Math.round(parsed))
    if (parsed && typeof parsed === 'object') {
      const n = Number(parsed.estimate ?? parsed.value ?? parsed.count)
      if (Number.isFinite(n)) return Math.max(0, Math.round(n))
    }
  } catch {
    const n = Number(raw)
    if (Number.isFinite(n)) return Math.max(0, Math.round(n))
  }
  return null
}

function todoVmToCanonical (row) {
  const t = row
  if (!t || typeof t !== 'object') return t
  if (t.id != null && t.taskId == null) return t // already canonical (raw-row inject/test stubs)
  const reminders = t.remindersRaw != null
    ? String(t.remindersRaw)
    : packReminders(t.reminderOffsets, t.reminderExtra)
  return {
    id: t.taskId,
    content: t.taskContent,
    description: t.taskDescribe || '',
    complete: t.complete ? 1 : 0,
    completedAt: t.completedAt || 0,
    scheduledAt: t.todoTime || 0,
    scheduledDay: t.dayStart || 0,
    remindAt: t.reminderTime || 0,
    ...(reminders != null ? { reminders } : {}),
    deadlineTs: t.deadlineTs || 0,
    createdAt: t.createTime || 0,
    updatedAt: t.updateTime || 0,
    syncTime: t.syncTime || 0,
    deleted: t.delete ? 1 : 0,
    deletedAt: t.deletedAt || 0,
    categoryId: t.categoryId != null ? t.categoryId : 0,
    version: t.version || 0,
    syncAuthor: t.syncAuthor || null,
    handoffTo: t.handoffTo || null,
    handoffFrom: t.handoffFrom || null,
    handoffNote: t.handoffNote || null,
    handoffAckedAt: t.handoffAckedAt || 0,
    // View-model `t.estimate` maps the DB column `focusMinutes` (actual logged minutes).
    // Planned pomodoro units live in meta `tomatoEstimateState:<taskId>` and are attached below.
    focusMinutes: t.estimate != null ? Number(t.estimate) || 0 : 0,
    ...(t.priority != null ? { priority: Number(t.priority) || 0 } : {}),
    ...(t.taskSort != null ? { sort: Number(t.taskSort) || 0 } : {}),
    ...(t.difficulty != null ? { difficulty: t.difficulty } : {}),
    ...(t.important != null ? { important: Number(t.important) || 0 } : {}),
    ...(t.urgent != null ? { urgent: Number(t.urgent) || 0 } : {}),
    ...(t.repeatId != null ? { recurGroupId: t.repeatId } : {}),
    ...(t.subtasks != null ? { subtasks: t.subtasks } : {}),
    ...(t.predecessors != null ? { predecessors: t.predecessors } : {}),
    ...(t.image != null ? { imageUrls: t.image } : {}),
    ...(t.files != null ? { fileAttach: t.files } : {}),
    ...(t.status != null ? { status: t.status } : {}),
    ...(t.tz != null ? { tz: t.tz } : {}),
    ...(t.projectId ? { projectId: String(t.projectId) } : {})
  }
}

function readEstimatesMap (dbCall, taskIds) {
  const out = new Map()
  if (!Array.isArray(taskIds) || !taskIds.length) return out
  try {
    const keys = taskIds.map(id => `${ESTIMATE_PREFIX}${id}`)
    const map = dbCall('getMetaMany', keys) || {}
    for (const id of taskIds) {
      const est = parseEstimateMeta(map[`${ESTIMATE_PREFIX}${id}`])
      if (est != null) out.set(String(id), est)
    }
  } catch { /* minimal unit-test stubs without getMetaMany */ }
  return out
}

function readProjectsV2Map (dbCall) {
  const projects = []
  const taskToProject = new Map()
  try {
    const keys = dbCall('projectV2Keys') || []
    if (!Array.isArray(keys) || !keys.length) return { projects, taskToProject }
    const map = dbCall('getMetaMany', keys) || {}
    for (const k of keys) {
      if (typeof k !== 'string') continue
      if (k.startsWith('pd.project.v2:')) {
        try {
          const raw = map[k]
          const p = typeof raw === 'string' ? JSON.parse(raw) : raw
          if (p && p.id && !p.deleted) projects.push(p)
        } catch { /* skip corrupt row */ }
      } else if (k.startsWith('pd.taskProject.v2:')) {
        const tid = k.slice('pd.taskProject.v2:'.length)
        const pid = map[k]
        if (tid && pid) taskToProject.set(tid, String(pid))
      }
    }
  } catch { /* minimal unit-test stubs without projectV2Keys */ }
  return { projects, taskToProject }
}

function createDesktopRepo (dbCall) {
  if (typeof dbCall !== 'function') throw new TypeError('createDesktopRepo: dbCall(op, params) required')
  const metaBus = createBus(dbCall)

  return {
    entities: ENTITIES,

    get (entity, id) {
      switch (entity) {
        case 'todos': {
          const c = todoVmToCanonical(dbCall('getById', id)) || null
          if (c && c.id) {
            const estMap = readEstimatesMap(dbCall, [c.id])
            if (estMap.has(String(c.id))) c.estimate = estMap.get(String(c.id))
            const { taskToProject } = readProjectsV2Map(dbCall)
            if (!c.projectId && taskToProject.has(String(c.id))) c.projectId = taskToProject.get(String(c.id))
          }
          return c
        }
        case 'categories': {
          const all = dbCall('getAllCategories', {}) || []
          return all.find(c => String(c.id) === String(id)) || null
        }
        case 'work_episodes': {
          const all = dbCall('episodeAllRows', {}) || []
          return all.find(e => String(e.id) === String(id)) || null
        }
        case 'source_refs': {
          const all = dbCall('sourceAllRows', {}) || []
          return all.find(r => String(r.id) === String(id)) || null
        }
        case 'task_source_links': {
          const all = dbCall('taskSourceAllRows', {}) || []
          return all.find(l => String(l.id) === String(id)) || null
        }
        default:
          throw new Error(`desktop-repo: unknown entity ${entity}`)
      }
    },

    put (entity, row) {
      switch (entity) {
        case 'todos': {
          const res = dbCall('upsert', row)
          if (row && row.id && Object.prototype.hasOwnProperty.call(row, 'projectId')) {
            try {
              const key = `pd.taskProject.v2:${row.id}`
              if (row.projectId) metaBus.commit('meta', 'put', [key, String(row.projectId)], { preserveStamp: true })
              else metaBus.commit('meta', 'delete', key, { preserveStamp: true })
            } catch { /* best-effort projectV2 binding */ }
          }
          if (row && row.id && Object.prototype.hasOwnProperty.call(row, 'estimate')) {
            try {
              const estKey = `${ESTIMATE_PREFIX}${row.id}`
              const n = Math.max(0, Math.round(Number(row.estimate) || 0))
              if (n > 0) metaBus.commit('meta', 'put', [estKey, String(n)], { preserveStamp: true })
              else metaBus.commit('meta', 'delete', estKey, { preserveStamp: true })
            } catch { /* best-effort tomato estimate sync */ }
          }
          return res
        }
        case 'categories':
          return dbCall('upsertCategory', row)
        case 'work_episodes':
          if (row && row.deleted) {
            // inbound tombstone: stamp-preserving remove, never a live-row upsert
            return dbCall('episodeRemoveIds', [{ id: row.id, deletedAt: row.deletedAt, updatedAt: row.updatedAt }])
          }
          return dbCall('episodePut', row)
        case 'source_refs':
          if (row && row.deleted) {
            return dbCall('sourceRemoveByIds', [{ id: row.id, deletedAt: row.deletedAt, updatedAt: row.updatedAt }])
          }
          return dbCall('sourcePut', row)
        case 'task_source_links':
          if (row && row.deleted) {
            return dbCall('taskSourceRemove', [{ id: row.id, deletedAt: row.deletedAt, updatedAt: row.updatedAt }])
          }
          return dbCall('taskSourcePut', row)
        default:
          throw new Error(`desktop-repo: unknown entity ${entity}`)
      }
    },

    /**
     * Pull side: raw rows per entity (storage columns, tombstones included) — the same
     * raw-shape doctrine as lan-sync-egress; the HTTP layer maps them through dto.mjs.
     */
    allRows (entity) {
      switch (entity) {
        case 'todos': {
          const { taskToProject } = readProjectsV2Map(dbCall)
          const rows = (dbCall('getAll', { deleted: null }) || []).map(r => todoVmToCanonical(r))
          const estMap = readEstimatesMap(dbCall, rows.filter(c => c && c.id).map(c => c.id))
          return rows.map(c => {
            if (c && c.id && !c.projectId && taskToProject.has(String(c.id))) {
              c.projectId = taskToProject.get(String(c.id))
            }
            if (c && c.id && estMap.has(String(c.id))) {
              c.estimate = estMap.get(String(c.id))
            }
            return c
          })
        }
        case 'categories':
          return dbCall('getAllCategories', {}) || []
        case 'work_episodes':
          return dbCall('episodeAllRows', {}) || []
        case 'source_refs':
          return dbCall('sourceAllRows', {}) || []
        case 'task_source_links':
          return dbCall('taskSourceAllRows', {}) || []
        default:
          throw new Error(`desktop-repo: unknown entity ${entity}`)
      }
    },

    listProjectsV2 () {
      return readProjectsV2Map(dbCall).projects
    }
  }
}

module.exports = { createDesktopRepo, ENTITIES }
