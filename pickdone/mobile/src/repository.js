import { Capacitor } from '@capacitor/core'
import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite'
import { epochMsToScheduledDay } from '../../shared/cross-platform/dto.mjs'

const schema = [
  // Canonical mobile schema aligned with desktop todos + v13 handoff + rich task columns.
  'CREATE TABLE IF NOT EXISTS todos (id TEXT PRIMARY KEY, content TEXT, description TEXT, categoryId INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0, completedAt INTEGER NOT NULL DEFAULT 0, scheduledDay INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0, deletedAt INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0, syncAuthor TEXT, handoffTo TEXT, handoffFrom TEXT, handoffNote TEXT, handoffAckedAt INTEGER NOT NULL DEFAULT 0, priority INTEGER NOT NULL DEFAULT 0, estimate INTEGER NOT NULL DEFAULT 0, projectId TEXT, subtasks TEXT, reminders TEXT, extras TEXT)',
  'CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY, name TEXT, color TEXT, isFolder INTEGER DEFAULT 0, parentId INTEGER DEFAULT 0, createdAt INTEGER, updatedAt INTEGER NOT NULL DEFAULT 0, deleted INTEGER DEFAULT 0, deletedAt INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)',
  'CREATE TABLE IF NOT EXISTS work_episodes (id TEXT PRIMARY KEY, taskId TEXT NOT NULL, startedAt INTEGER NOT NULL DEFAULT 0, endedAt INTEGER NOT NULL DEFAULT 0, note TEXT, actorType TEXT, role TEXT, deleted INTEGER NOT NULL DEFAULT 0, deletedAt INTEGER NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS habits (id TEXT PRIMARY KEY, name TEXT, color TEXT, createdAt INTEGER NOT NULL DEFAULT 0, frequency TEXT, records TEXT, recordsAt TEXT, uncheckedAt TEXT, deleted INTEGER NOT NULL DEFAULT 0, deletedAt INTEGER NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL DEFAULT 0, extras TEXT)'
]

// Idempotent probe-add migration: ensures existing installs gain v13 + rich task columns without data loss.
const migrationColumns = {
  todos: [
    ['handoffTo', 'TEXT'],
    ['handoffFrom', 'TEXT'],
    ['handoffNote', 'TEXT'],
    ['handoffAckedAt', 'INTEGER NOT NULL DEFAULT 0'],
    ['priority', 'INTEGER NOT NULL DEFAULT 0'],
    ['estimate', 'INTEGER NOT NULL DEFAULT 0'],
    ['projectId', 'TEXT'],
    ['subtasks', 'TEXT'],
    ['reminders', 'TEXT'],
    ['extras', 'TEXT']
  ],
  work_episodes: [
    ['actorType', 'TEXT'],
    ['role', 'TEXT']
  ]
}

const TODO_SQLITE_COLUMNS = [
  'id', 'content', 'description', 'categoryId', 'complete', 'completedAt',
  'scheduledDay', 'createdAt', 'updatedAt', 'deleted', 'deletedAt', 'version',
  'syncAuthor', 'handoffTo', 'handoffFrom', 'handoffNote', 'handoffAckedAt',
  'priority', 'estimate', 'projectId', 'subtasks', 'reminders', 'extras'
]

const TODO_SQLITE_COLUMN_SET = new Set(TODO_SQLITE_COLUMNS)

const EXTRA_TASK_PASSTHROUGH_FIELDS = [
  'scheduledAt', 'remindAt', 'deadlineTs', 'syncTime', 'status', 'tz',
  'sort', 'focusMinutes', 'difficulty', 'important', 'urgent',
  'recurGroupId', 'predecessors', 'imageUrls'
]

const PROJECTS_V2_META_KEY = 'projectsV2'

function serializeJsonField(value) {
  if (value === undefined || value === null) return null
  if (typeof value === 'string') return value
  try { return JSON.stringify(value) } catch { return null }
}

function parseJsonField(value) {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return value }
}

function extractTodoExtras(row) {
  const extras = {}
  let hasExtra = false
  for (const key of Object.keys(row)) {
    if (!TODO_SQLITE_COLUMN_SET.has(key) && row[key] !== undefined) {
      extras[key] = row[key]
      hasExtra = true
    }
  }
  return hasExtra ? JSON.stringify(extras) : null
}

function todoToSqliteParams(row) {
  return [
    row.id,
    row.content ?? '',
    row.description ?? '',
    Number(row.categoryId || 0),
    Number(row.complete || 0),
    Number(row.completedAt || 0),
    epochMsToScheduledDay(row.scheduledDay),
    Number(row.createdAt || row.updatedAt || 0),
    Number(row.updatedAt || 0),
    row.deleted ? 1 : 0,
    Number(row.deletedAt || 0),
    Number(row.version || 0),
    row.syncAuthor ?? null,
    row.handoffTo ?? null,
    row.handoffFrom ?? null,
    row.handoffNote ?? null,
    Number(row.handoffAckedAt || 0),
    Number(row.priority || 0),
    Math.max(0, Number(row.estimate || 0)),
    row.projectId ? String(row.projectId) : null,
    serializeJsonField(row.subtasks),
    serializeJsonField(row.reminders),
    extractTodoExtras(row)
  ]
}

function hydrateTodoRow(rawRow) {
  if (!rawRow || typeof rawRow !== 'object') return rawRow
  const extras = parseJsonField(rawRow.extras)
  const out = { ...(extras && typeof extras === 'object' ? extras : {}), ...rawRow }
  delete out.extras
  if (out.scheduledDay) out.scheduledDay = epochMsToScheduledDay(out.scheduledDay)
  if (out.subtasks !== undefined && out.subtasks !== null) {
    out.subtasks = parseJsonField(out.subtasks)
  } else {
    delete out.subtasks
  }
  if (out.reminders !== undefined && out.reminders !== null) {
    out.reminders = parseJsonField(out.reminders)
  } else {
    delete out.reminders
  }
  if (out.projectId == null || out.projectId === '') delete out.projectId
  if (out.handoffTo == null) delete out.handoffTo
  if (out.handoffFrom == null) delete out.handoffFrom
  if (out.handoffNote == null) delete out.handoffNote
  return out
}

const TODO_UPSERT_SQL = `INSERT OR REPLACE INTO todos (${TODO_SQLITE_COLUMNS.join(',')}) VALUES (${TODO_SQLITE_COLUMNS.map(() => '?').join(',')})`

const HABIT_SQLITE_COLUMNS = [
  'id', 'name', 'color', 'createdAt', 'frequency', 'records',
  'recordsAt', 'uncheckedAt', 'deleted', 'deletedAt', 'updatedAt', 'extras'
]
const HABIT_SQLITE_COLUMN_SET = new Set(HABIT_SQLITE_COLUMNS)
const HABIT_UPSERT_SQL = `INSERT OR REPLACE INTO habits (${HABIT_SQLITE_COLUMNS.join(',')}) VALUES (${HABIT_SQLITE_COLUMNS.map(() => '?').join(',')})`

function extractHabitExtras(row) {
  const extras = {}
  let hasExtra = false
  for (const key of Object.keys(row)) {
    if (!HABIT_SQLITE_COLUMN_SET.has(key) && row[key] !== undefined) {
      extras[key] = row[key]
      hasExtra = true
    }
  }
  return hasExtra ? JSON.stringify(extras) : null
}

function habitToSqliteParams(row) {
  return [
    String(row.id),
    row.name ?? '',
    row.color ?? '#0f9d8f',
    Number(row.createdAt || row.updatedAt || 0),
    serializeJsonField(row.frequency || { type: 'daily' }),
    serializeJsonField(row.records || {}),
    serializeJsonField(row.recordsAt || {}),
    serializeJsonField(row.uncheckedAt || {}),
    row.deleted ? 1 : 0,
    Number(row.deletedAt || 0),
    Number(row.updatedAt || 0),
    extractHabitExtras(row)
  ]
}

function hydrateHabitRow(rawRow) {
  if (!rawRow || typeof rawRow !== 'object') return rawRow
  const extras = parseJsonField(rawRow.extras)
  const out = { ...(extras && typeof extras === 'object' ? extras : {}), ...rawRow }
  delete out.extras
  const freq = parseJsonField(out.frequency)
  out.frequency = (freq && typeof freq === 'object') ? freq : { type: 'daily' }
  const rec = parseJsonField(out.records)
  out.records = (rec && typeof rec === 'object' && !Array.isArray(rec)) ? rec : {}
  const recAt = parseJsonField(out.recordsAt)
  out.recordsAt = (recAt && typeof recAt === 'object' && !Array.isArray(recAt)) ? recAt : {}
  const unAt = parseJsonField(out.uncheckedAt)
  out.uncheckedAt = (unAt && typeof unAt === 'object' && !Array.isArray(unAt)) ? unAt : {}
  return out
}

function browserStore() {
  const open = new Promise((resolve, reject) => {
    const request = indexedDB.open('pickdone-mobile-v1', 2)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const name of ['todos', 'categories', 'meta', 'work_episodes', 'habits']) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: name === 'meta' ? 'key' : 'id' })
        }
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  async function operation(name, mode, action) {
    const db = await open
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(name, mode)
      const request = action(transaction.objectStore(name))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
      transaction.onerror = () => reject(transaction.error)
    })
  }
  return {
    all: name => operation(name, 'readonly', store => store.getAll()),
    put: (name, row) => operation(name, 'readwrite', store => store.put(row)),
    get: (name, key) => operation(name, 'readonly', store => store.get(key))
  }
}

export async function openRepository() {
  let native
  let browser
  if (Capacitor.isNativePlatform()) {
    const sqlite = new SQLiteConnection(CapacitorSQLite)
    native = await sqlite.createConnection('pickdone_mobile', false, 'no-encryption', 1, false)
    await native.open()
    for (const statement of schema) await native.execute(statement)
    for (const [table, columns] of Object.entries(migrationColumns)) {
      const existing = new Set(((await native.query('SELECT name FROM pragma_table_info(?)', [table])).values || []).map(row => row.name))
      for (const [name, ddl] of columns) {
        if (!existing.has(name)) await native.execute('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + ddl)
      }
    }
  } else {
    browser = browserStore()
    await browser.all('todos')
  }

  const all = async (name, where = '') => {
    const rows = native
      ? (await native.query('SELECT * FROM ' + name + where)).values || []
      : await browser.all(name)
    if (name === 'todos') {
      return rows.map(row => native ? hydrateTodoRow(row) : (row?.scheduledDay ? { ...row, scheduledDay: epochMsToScheduledDay(row.scheduledDay) } : row))
    }
    if (name === 'habits') {
      return rows.map(row => hydrateHabitRow(row))
    }
    return rows
  }
  const run = async (statement, values) => native.run(statement, values)
  const putBrowser = async (name, row) => browser.put(name, row)
  const getMeta = async key => {
    if (native) {
      const rows = (await native.query('SELECT value FROM meta WHERE key = ?', [key])).values || []
      return rows[0]?.value ?? null
    }
    const row = await browser.get('meta', key)
    return row?.value ?? null
  }
  const setMeta = async (key, value) => {
    if (native) {
      await run('INSERT INTO meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, String(value)])
    } else {
      await putBrowser('meta', { key, value: String(value) })
    }
  }
  const isDeleted = row => Boolean(row?.deleted || row?.delete)
  const live = rows => rows.filter(row => !isDeleted(row))
  const nextStamp = row => Math.max(Date.now(), Number(row?.updatedAt || row?.updateTime || 0) + 1, Number(row?.deletedAt || 0) + 1)

  const repo = {
    async tasks() { return live(await all('todos')) },
    async projects() {
      const categories = live(await all('categories'))
      const flags = native
        ? await all('meta', " WHERE key LIKE 'projectCategoryFlag:%' AND value = '1'")
        : await browser.all('meta')
      const ids = new Set(flags.filter(flag => flag.value === '1' && String(flag.key).startsWith('projectCategoryFlag:')).map(flag => Number(flag.key.split(':')[1])))
      return categories.filter(category => ids.has(category.id))
    },
    async projectsV2() {
      const raw = await getMeta(PROJECTS_V2_META_KEY)
      if (!raw) return []
      try {
        const parsed = JSON.parse(raw)
        if (!Array.isArray(parsed)) return []
        return parsed.filter(p => p && p.id && !p.deleted && !p.archived)
      } catch {
        return []
      }
    },
    async saveProjectsV2(list) {
      const normalized = Array.isArray(list)
        ? list
          .filter(p => p && p.id)
          .map(p => ({
            ...p,
            id: String(p.id),
            name: String(p.name || p.title || p.id),
            color: p.color || '#0f9d8f'
          }))
        : []
      await setMeta(PROJECTS_V2_META_KEY, JSON.stringify(normalized))
      return normalized.filter(p => !p.deleted && !p.archived)
    },
    async episodes() { return live(await all('work_episodes')) },
    async habits() { return live(await all('habits')) },
    // Sync doors: raw rows INCLUDING tombstones in, tombstone-preserving stamp-verbatim writes out.
    async rawAll(entity) {
      if (!['todos', 'categories', 'work_episodes', 'habits'].includes(entity)) throw new Error('Unknown entity: ' + entity)
      return all(entity)
    },
    async applyPulled(entity, row) {
      // The caller (sync-cycle mergePull) has already adjudicated LWW; this door writes the
      // row VERBATIM — stamps, tombstone metadata, rich fields and unknown columns are preserved,
      // nothing is re-minted. A row without an id is rejected.
      if (!row || row.id == null) throw new Error('applyPulled: row with id required')
      if (entity === 'todos') {
        const normalized = row.scheduledDay ? { ...row, scheduledDay: epochMsToScheduledDay(row.scheduledDay) } : row
        if (native) await run(TODO_UPSERT_SQL, todoToSqliteParams(normalized))
        else await putBrowser('todos', normalized)
        return
      }
      if (entity === 'categories') {
        if (native) {
          await run('INSERT OR REPLACE INTO categories (id,name,color,isFolder,parentId,createdAt,updatedAt,deleted,deletedAt) VALUES (?,?,?,?,?,?,?,?,?)', [Number(row.id), row.name ?? '', row.color ?? '#0f9d8f', Number(row.isFolder || 0), Number(row.parentId || 0), Number(row.createdAt || row.updatedAt || 0), Number(row.updatedAt || 0), row.deleted ? 1 : 0, Number(row.deletedAt || 0)])
          await setMeta('projectCategoryFlag:' + Number(row.id), '1')
        } else {
          await putBrowser('categories', row)
          await putBrowser('meta', { key: 'projectCategoryFlag:' + Number(row.id), value: '1' })
        }
        return
      }
      if (entity === 'work_episodes') {
        if (native) await run('INSERT OR REPLACE INTO work_episodes (id,taskId,startedAt,endedAt,note,actorType,role,deleted,deletedAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?)', [row.id, row.taskId ?? '', Number(row.startedAt || 0), Number(row.endedAt || 0), row.note ?? '', row.actorType ?? null, row.role ?? null, row.deleted ? 1 : 0, Number(row.deletedAt || 0), Number(row.updatedAt || 0)])
        else await putBrowser('work_episodes', row)
        return
      }
      if (entity === 'habits') {
        const normalized = hydrateHabitRow(row)
        if (native) await run(HABIT_UPSERT_SQL, habitToSqliteParams(normalized))
        else await putBrowser('habits', normalized)
        return
      }
      throw new Error('Unknown entity: ' + entity)
    },
    async saveHabit(input) {
      if (!input || !input.id) throw new Error('Habit id is required')
      const previous = (await all('habits')).find(row => String(row.id) === String(input.id))
      const now = Math.max(Number(input.updatedAt) || 0, nextStamp(previous))
      const row = hydrateHabitRow({
        ...previous,
        ...input,
        id: String(input.id),
        deleted: input.deleted ? 1 : 0,
        deletedAt: input.deleted ? Number(input.deletedAt || now) : 0,
        updatedAt: now
      })
      if (native) await run(HABIT_UPSERT_SQL, habitToSqliteParams(row))
      else await putBrowser('habits', row)
      return row
    },
    async saveTask(input) {
      const previous = input.id ? (await all('todos')).find(row => row.id === input.id) : undefined
      // An EXPLICIT input.deleted=1 is a deletion, not a stale edit — it must propagate as a
      // tombstone, while editing a row that is ALREADY a stored tombstone stays refused.
      if (previous && isDeleted(previous) && input.deleted !== 1) throw new Error('Deleted task cannot be edited')
      // A FIRST-SIGHT write carrying an explicit peer stamp (input.updatedAt given, no local row)
      // is a seed/sync-apply — the peer's LWW age, version and tombstone stamps are preserved
      // verbatim; only a LOCAL edit mints now().
      const seeding = !previous && input.updatedAt != null
      const now = seeding ? Number(input.updatedAt) : nextStamp(previous)
      const deleting = input.deleted === 1
      const row = {
        ...previous,
        id: input.id || previous?.id || crypto.randomUUID(),
        content: input.content !== undefined ? String(input.content ?? '').trim() : String(previous?.content ?? '').trim(),
        description: input.description !== undefined ? (input.description || '') : (previous?.description || ''),
        categoryId: input.categoryId !== undefined ? Number(input.categoryId || 0) : Number(previous?.categoryId || 0),
        complete: input.complete !== undefined ? Number(input.complete || 0) : Number(previous?.complete || 0),
        scheduledDay: input.scheduledDay !== undefined ? epochMsToScheduledDay(input.scheduledDay) : epochMsToScheduledDay(previous?.scheduledDay || 0),
        priority: input.priority !== undefined ? Number(input.priority || 0) : Number(previous?.priority || 0),
        estimate: input.estimate !== undefined ? Math.max(0, Number(input.estimate || 0)) : Math.max(0, Number(previous?.estimate || 0)),
        createdAt: seeding ? Number(input.createdAt || input.updatedAt) : (previous?.createdAt || now),
        syncAuthor: input.syncAuthor !== undefined ? (input.syncAuthor || null) : (previous?.syncAuthor || null)
      }
      row.completedAt = row.complete ? (input.completedAt || previous?.completedAt || now) : 0

      // Preserve and update rich optional fields (projectId, subtasks, reminders, handoff*, extra DTO fields)
      if (input.projectId !== undefined) {
        if (input.projectId) row.projectId = String(input.projectId)
        else delete row.projectId
      }
      if (input.subtasks !== undefined) row.subtasks = input.subtasks
      if (input.reminders !== undefined) row.reminders = input.reminders
      if (input.handoffTo !== undefined) {
        if (input.handoffTo) row.handoffTo = input.handoffTo
        else delete row.handoffTo
      }
      if (input.handoffFrom !== undefined) {
        if (input.handoffFrom) row.handoffFrom = input.handoffFrom
        else delete row.handoffFrom
      }
      if (input.handoffNote !== undefined) {
        if (input.handoffNote) row.handoffNote = input.handoffNote
        else delete row.handoffNote
      }
      if (input.handoffAckedAt !== undefined) row.handoffAckedAt = Number(input.handoffAckedAt || 0)

      for (const field of EXTRA_TASK_PASSTHROUGH_FIELDS) {
        if (Object.hasOwn(input, field)) row[field] = input[field]
      }

      if (seeding) {
        // Peer stamps win verbatim — never reset the LWW age a desktop peer set
        row.createdAt = Number(input.createdAt || input.updatedAt)
        row.updatedAt = Number(input.updatedAt)
        row.version = Number(input.version || 0)
        row.deleted = input.deleted ? 1 : 0
        row.deletedAt = Number(input.deletedAt || 0)
        row.syncAuthor = input.syncAuthor || null
      } else if (deleting) {
        const prevUpdated = Number(previous?.updatedAt || previous?.updateTime || 0)
        const deleteStamp = input.updatedAt != null && Number(input.updatedAt) > prevUpdated
          ? Number(input.updatedAt)
          : now
        row.updatedAt = deleteStamp
        row.deleted = 1
        row.deletedAt = input.deletedAt != null ? Number(input.deletedAt) : deleteStamp
        row.version = (previous?.version || 0) + 1
      } else {
        row.updatedAt = now
        row.deleted = 0
        row.deletedAt = 0
        row.version = (previous?.version || 0) + 1
      }

      if (!row.content && !deleting) throw new Error('Task title is required')
      if (native) await run(TODO_UPSERT_SQL, todoToSqliteParams(row))
      else await putBrowser('todos', row)
      return row
    },
    async deleteTask(id, { now: ts } = {}) {
      if (!id) throw new Error('Task id is required')
      const stamp = Number(ts || Date.now())
      return repo.saveTask({ id, deleted: 1, deletedAt: stamp })
    },
    async saveProject(input) {
      const current = await all('categories')
      const id = input.id || Math.max(0, ...current.map(item => Number(item.id))) + 1
      const previous = current.find(item => item.id === id)
      if (isDeleted(previous)) throw new Error('Deleted project cannot be edited')
      const now = nextStamp(previous)

      const row = { ...previous, id, name: input.name.trim(), color: input.color || '#0f9d8f', isFolder: 0, parentId: 0, createdAt: previous?.createdAt || now, updatedAt: now, deleted: 0, deletedAt: 0 }
      if (!row.name) throw new Error('Project name is required')
      if (native) {
        await run('INSERT INTO categories (id,name,color,isFolder,parentId,createdAt,updatedAt,deleted,deletedAt) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color,updatedAt=excluded.updatedAt', [row.id, row.name, row.color, row.isFolder, row.parentId, row.createdAt, row.updatedAt, row.deleted, row.deletedAt])
        await setMeta('projectCategoryFlag:' + id, '1')
      } else {
        await putBrowser('categories', row)
        await putBrowser('meta', { key: 'projectCategoryFlag:' + id, value: '1' })
      }
      return row
    },
    async saveEpisode(input) {
      const previous = input.id ? (await all('work_episodes')).find(item => item.id === input.id) : undefined
      if (isDeleted(previous)) throw new Error('Deleted work episode cannot be edited')
      const now = nextStamp(previous)
      const row = {
        ...previous,
        id: input.id || crypto.randomUUID(),
        taskId: input.taskId,
        startedAt: Number(input.startedAt),
        endedAt: Number(input.endedAt),
        note: input.note || '',
        deleted: 0,
        deletedAt: 0,
        updatedAt: now
      }
      if (input.actorType !== undefined) row.actorType = input.actorType
      if (input.role !== undefined) row.role = input.role
      if (!row.taskId || !Number.isFinite(row.startedAt) || !Number.isFinite(row.endedAt) || row.endedAt < row.startedAt) throw new Error('Invalid work episode')
      if (native) await run('INSERT INTO work_episodes (id,taskId,startedAt,endedAt,note,actorType,role,deleted,deletedAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET startedAt=excluded.startedAt,endedAt=excluded.endedAt,note=excluded.note,actorType=excluded.actorType,role=excluded.role,updatedAt=excluded.updatedAt', [row.id, row.taskId, row.startedAt, row.endedAt, row.note, row.actorType ?? null, row.role ?? null, row.deleted, row.deletedAt, row.updatedAt])
      else await putBrowser('work_episodes', row)
      return row
    }
  }

  return repo
}
