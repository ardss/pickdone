/**
 * CSV import engine — one-time migration from other to-do apps (TickTick / dida365 / Todoist).
 * D3 (2026-09-24): moved verbatim from cli/import.js so the main process (src/main/import-worker.js,
 * handlers/csv-import.js) requires the engine from its in-tree home instead of reaching back into
 * cli/ for the parse surface; cli/import.js stays as a re-export shim for its 6 test files.
 * DECLARED EXCEPTION (D3 review 2026-09-24): importItems() below still lazy-requires
 * ../../../cli/lib as its write facade (lib.open/guessUserId/resolveCategory) — that is the
 * pre-existing shared write door, not a parse-surface reach-back; relocating the CLI lib facade
 * is out of scope and left untouched. Requires are the same modules, only the relative paths
 * differ; logic is byte-identical to the pre-move engine.
 * Parsers are written against the vendors' real export column layouts (research notes: docs/导入功能调研-*.md, Chinese-named files on disk):
 *   TickTick backup v3.0 (14 cols, leading "Date:"/"Version: 3.0" meta lines)
 *   dida365 backup (25-col superset: Folder Name/Tags/taskId/parentId, "Is Check list" with a space)
 *   Todoist backup/import template (TYPE,CONTENT,PRIORITY,INDENT,...)
 * Write path reuses lib.js/db.js row semantics (same shape as addTodo); the dedup fingerprint pool
 * is keyed on a tz-free content|due identity (W53 F2b, rebuilt in W77 F2 #1: rowsToItems carries
 * the raw due string on each item and the stored side reconstructs the creator-literal identity
 * from the row's tz + numeric todoTime, instead of only matching raw strings that survived
 * storage). Re-importing the same file twice is a no-op. Everything is previewable via
 * --dry-run; structurally unattachable rows (leading Todoist note rows, subtask rows carrying
 * their own date/priority) are surfaced in report.skipped with a reason instead of being dropped
 * silently (W68 F2 #2 / W77 F2 #5).
 * BEHAVIOR CHANGE (W77 F2 #2): dayjs/plugin/customParseFormat is now registered, so strict
 * multi-format parsing actually rejects out-of-range dates — "2026-02-31" imports as 0
 * (undated) where it previously silently rolled to 2026-03-03.
 */
const dayjs = require('dayjs')
// W77 F2 #2: the strict multi-format parse in parseCsvDate (3-arg `true`) is a no-op unless
// dayjs/plugin/customParseFormat is registered — grep-verified: nothing registered it, and the
// import worker thread (src/main/import-worker.js) builds no separate dayjs instance (it
// requires this same engine module inside its own thread registry), so this single
// registration covers both consumers.
dayjs.extend(require('dayjs/plugin/customParseFormat'))
const core = require('../core/todo-core.js')
const { localDayKey } = require('../fix-util.js') // P3-8: local-day key single source (inline copy removed)
// Phase-2 command-bus write door (docs/refactor-command-bus.md): import writes commit through
// the bus via the facade below — manifest write ops go through bus.commitOp (preserveStamp keeps
// payloads byte-identical to the legacy db.call path), reads pass through to the real handle.
// Same thin-alias pattern the Phase-1 preload kept for window.todoAPI.dbCall; the h7-1 guard
// test pins the `db.call('upsertMany', rows)` literal byte-for-byte (zero-test-edit rule).
const bus = require('../command-bus')
// W77 F2 #3: the dedup fingerprint must match what the DB stores. db.js upsertMany routes
// taskContent through db-rows.normalizeContent (this same sanitizeText), so a raw CSV title
// with tabs/double-spaces/control chars fingerprinted differently from its stored form and
// permanently double-imported. Sanitize with the SAME caliber before fingerprinting AND
// before writing.
const sanitizeText = require('../sanitize').sanitizeText
const makeBusFacade = real => ({
  call: (op, params) => bus.commandForOp(op) ? bus.commitOp(op, params, { preserveStamp: true }) : real.call(op, params)
})

/** P3 fix (2026-09-25): bump a generated numeric category id past every taken id. The bare
 *  `Date.now()+n` could equal an existing category's id, and db upsertCategory's ON CONFLICT
 *  silently overwrote that live row while the import still reported ok. Pure + exported for
 *  unit tests. */
function allocCategoryId (base, isTaken) {
  let id = Number(base) || 0
  while (isTaken(id)) id++
  return id
}

class ImportError extends Error {
  constructor (message, code = 'IMPORT_ERROR') { super(message); this.code = code }
}

/* ================= CSV parsing (RFC 4180: quoted fields, "" escapes, CRLF) ================= */
// Each parsed row carries a parallel `quoted` flag array (attached as a property on the row
// array): a field is flagged when it was wrapped in double quotes. cell() uses it to trim
// only UNQUOTED fields — W80 F7: trimming a quoted title silently corrupted content like
// "  padded title  " that the user's export deliberately quoted.
function parseCsv (text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1) // BOM
  const rows = []
  let row = [], rowQ = [], field = '', fieldQuoted = false, inQuotes = false
  const endField = () => { row.push(field); rowQ.push(fieldQuoted); field = ''; fieldQuoted = false }
  const endRow = () => {
    endField()
    if (row.length > 1 || row[0] !== '') {
      // Non-enumerable: deepEqual on parseCsv rows (the documented parser contract) must not
      // see the flag — only cell() consumes it.
      Object.defineProperty(row, 'quoted', { value: rowQ, enumerable: false })
      rows.push(row)
    }
    row = []; rowQ = []
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ } else inQuotes = false
      } else field += c
    } else if (c === '"' && field === '') { inQuotes = true; fieldQuoted = true }
    else if (c === ',') endField()
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      endRow()
    } else field += c
  }
  endRow()
  return rows
}

/** header row → lookup by lowercase trimmed name (TickTick and dida both quote headers) */
function headerMap (row) {
  const m = {}
  row.forEach((h, i) => { m[String(h).trim().toLowerCase()] = i })
  return m
}
const cell = (row, m, name) => {
  const i = m[name]
  if (i == null) return ''
  const raw = String(row[i] == null ? '' : row[i])
  return row.quoted && row.quoted[i] ? raw : raw.trim()
}

/* ================= format detection ================= */
function detectFormat (text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim() !== '')
  if (!lines.length) throw new ImportError('file is empty', 'EMPTY_FILE')
  const head = lines.slice(0, 3).join('\n').toLowerCase()
  if (/^version:\s*3\.0/m.test(head) || /"list name"/.test(head)) {
    return /"folder name"|"is check list"|\bparentid\b|"kind"/.test(head) ? 'dida365' : 'ticktick'
  }
  if (/^type\s*,\s*content\s*,\s*priority\s*,\s*indent/i.test(lines[0])) return 'todoist'
  throw new ImportError(
    'cannot recognize the CSV format (supported: TickTick backup, dida365 backup, Todoist template). ' +
    'Pass --format ticktick|dida365|todoist if the header is non-standard.', 'FORMAT_UNKNOWN')
}

/* ================= value normalizers ================= */
const DATE_FORMATS = ['YYYY-MM-DD HH:mm:ss', 'YYYY-MM-DD HH:mm', 'YYYY/MM/DD HH:mm', 'YYYY-MM-DD', 'YYYY/MM/DD', 'MM/DD/YYYY HH:mm', 'MM/DD/YYYY']
function parseCsvDate (s) {
  if (!s) return 0
  const v = dayjs(s, DATE_FORMATS, true)
  if (v.isValid()) return +v
  // W77 F2 #2: the lenient ISO 8601 fallback (TickTick sometimes exports with a timezone
  // suffix) would silently ACCEPT an out-of-range date by rolling it (2026-02-31 → 03-03),
  // undoing the strict rejection above. Validate the literal calendar date first; impossible
  // dates → 0 (undated). Real dates — including tz-suffixed ISO whose offset shifts the
  // instant across the reader's own midnight — still parse to their instant.
  const m = String(s).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?=$|[T\s])/)
  if (m) {
    const [y, mo, d] = [+m[1], +m[2], +m[3]]
    const probe = new Date(Date.UTC(y, mo - 1, d))
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return 0
  }
  const iso = dayjs(s)
  return iso.isValid() ? +iso : 0
}

/** priority → our numeric scale (0 none / 1 low / 2 mid / 3 high; the UI exposes only high/low two tiers) */
function normPriority (raw, scale) {
  const s = String(raw || '').trim().toLowerCase()
  if (!s || s === 'none' || s === '0') return 0
  if (scale === 'todoist') { const n = parseInt(s, 10); return n === 4 ? 3 : n === 3 ? 2 : n === 2 ? 1 : 0 }
  // ticktick/dida: 1=low 3=medium 5=high (or the words high/medium/low)
  if (s === 'high' || s === '5') return 3
  if (s === 'medium' || s === '3') return 2
  if (s === 'low' || s === '1') return 1
  return 0
}

/* ================= per-format rows → normalized items ================= */
/** item: { list, title, notes, tags, due, reminder, priority, done, completedAt, subs[] } */
function rowsToItems (text, format) {
  const rows = parseCsv(text)
  // TickTick backups lead with two meta lines ("Date: …" / "Version: 3.0") — locate the real header row first
  const hi = rows.findIndex(r => {
    const j = r.join(',').toLowerCase()
    return j.includes('list name') || j.includes('indent')
  })
  if (hi < 0 || rows.length <= hi + 1) throw new ImportError('CSV has a header but no data rows', 'EMPTY_FILE')
  const m = headerMap(rows[hi])
  const items = []
  if (format === 'todoist') {
    let lastTask = null
    for (const r of rows.slice(hi + 1)) {
      const type = cell(r, m, 'type').toLowerCase() || 'task'
      const content = cell(r, m, 'content')
      if (!content) continue
      const indent = parseInt(cell(r, m, 'indent'), 10) || 1
      // Completion column passthrough (same as the dida/TickTick path): Todoist exports use "checked" (x/1/true/yes = done)
      const checkedRaw = cell(r, m, 'checked').toLowerCase()
      const checked = ['x', '1', 'true', 'yes'].includes(checkedRaw)
      if (type === 'note') { // note rows belong to the preceding task (Todoist CSV has no note column)
        if (lastTask) {
          lastTask.notes = (lastTask.notes ? lastTask.notes + '\n' : '') + content
        } else {
          // W68 F2 #2 (2026-11-19): a note row BEFORE any task has nothing to attach to. Do NOT
          // invent parenting heuristics — surface it as an orphanNote item so importItems can
          // count it into report.skipped with a reason (same honesty contract as orphanSub).
          items.push({ list: '', title: content, notes: '', tags: [], due: 0, reminder: 0, priority: 0, done: false, completedAt: 0, orphanNote: true })
        }
        continue
      }
      const dateRaw = cell(r, m, 'date')
      // W77 F2 #5: the labels column used to be dropped (tags hardcoded []) while the
      // ticktick/dida path maps its tags column → #suffix content. Map labels the same way.
      const labels = cell(r, m, 'labels').split(/[,，;；]/).map(t => t.trim()).filter(Boolean)
      const item = {
        list: '', title: content, notes: '', tags: labels,
        due: dateRaw ? parseCsvDate(dateRaw) : 0,
        // W77 F2 #1: the raw due string rides along so importItems can derive the tz-free
        // identity production actually needs (it.due below is numeric ms, which
        // dueDayIdentity must bail on).
        rawDue: dateRaw || '',
        reminder: 0, done: checked, completedAt: 0,
        priority: normPriority(cell(r, m, 'priority'), 'todoist')
      }
      if (indent >= 2 && lastTask) { // INDENT 2..n = subtasks (we support one level; deeper ones are flattened)
        // W77 F2 #5: a subtask row's own date/priority cannot survive the sub model
        // ({text, checked}) — they used to be dropped SILENTLY. Flag them so importItems can
        // count the loss into report.skipped with a reason (honesty contract).
        const lost = []
        if (dateRaw) lost.push('date')
        if (normPriority(cell(r, m, 'priority'), 'todoist')) lost.push('priority')
        const subs = lastTask.subs || (lastTask.subs = [])
        // `lost` is attached ONLY when non-empty: plain subtask rows keep the exact
        // {text, checked} shape existing consumers (and the dedup write path) pin.
        const sub = { text: content, checked }
        if (lost.length) sub.lost = lost
        subs.push(sub)
        continue
      }
      // [P3 2026-10-08] An INDENT 2 row BEFORE any parent (e.g. after an empty content row) has
      // nothing to attach to. Do NOT invent parenting heuristics — import it as the top-level
      // task it structurally becomes, but flag it so the preview report can say so honestly.
      if (indent >= 2) item.orphanSub = true
      items.push(item)
      lastTask = item
    }
    return items
  }
  // ticktick / dida365 share the column family (dida is a superset)
  const byTaskId = {}
  const all = []
  for (const r of rows.slice(hi + 1)) {
    const title = cell(r, m, 'title')
    if (!title) continue
    const status = cell(r, m, 'status')
    const item = {
      list: cell(r, m, 'list name'),
      title,
      notes: cell(r, m, 'content'),
      tags: cell(r, m, 'tags') ? cell(r, m, 'tags').split(/[,，;；]/).map(t => t.trim()).filter(Boolean) : [],
      due: parseCsvDate(cell(r, m, 'due date')) || parseCsvDate(cell(r, m, 'start date')),
      reminder: parseCsvDate(cell(r, m, 'reminder')),
      priority: normPriority(cell(r, m, 'priority'), 'ticktick'),
      // W77 F2 #1: carry the raw due string for the tz-free identity (see rawDue above)
      rawDue: cell(r, m, 'due date') || cell(r, m, 'start date'),
      // dida365 marks completed rows with status -1 (0 = undone, 1/2 = TickTick done variants) —
      // missing -1 silently imported finished tasks as open
      done: status === '1' || status === '2' || status === '-1',
      completedAt: parseCsvDate(cell(r, m, 'completed time'))
    }
    all.push(item)
    const tid = cell(r, m, 'taskid')
    if (tid) byTaskId[tid] = item
    const pid = cell(r, m, 'parentid')
    if (pid) item.parentKey = pid
  }
  // dida365: parent/child via parentId (Kind=checklistitem rows also hang off their parent).
  // The plain TickTick template has no hierarchy column → all rows import as flat tasks.
  const roots = []
  for (const it of all) {
    const parent = it.parentKey && byTaskId[it.parentKey]
    if (parent && parent !== it) {
      // W96 F4 (W77 F2 #5 twin): a child row's own due/notes/tags/reminder/priority cannot
      // survive the sub model ({text, checked}) — the Todoist indent branch counts the loss
      // honestly, this branch used to drop it SILENTLY. Flag each unrepresentable field so
      // importItems counts the loss into report.skipped with a reason.
      const lost = []
      if (it.due) lost.push('date')
      if (it.notes) lost.push('notes')
      if (it.tags && it.tags.length) lost.push('tags')
      if (it.reminder) lost.push('reminder')
      if (it.priority) lost.push('priority')
      const subs = parent.subs || (parent.subs = [])
      // `lost` is attached ONLY when non-empty: plain child rows keep the exact
      // {text, checked} shape existing consumers (and the dedup write path) pin.
      const sub = { text: it.title, checked: it.done }
      if (lost.length) sub.lost = lost
      subs.push(sub)
    } else roots.push(it)
  }
  return roots
}

/* ================= dedup + write ================= */
// P2 2026-09-20: the dedup fingerprint's day component used the raw stored dayStart ms — a
// WRITE-machine local-midnight timestamp. Re-importing the same file against the same library
// from a machine in a DIFFERENT timezone (synced library / traveler) derived a different local
// midnight for the same calendar date, so every dated row double-imported. Fingerprint the day
// as the CREATOR's calendar date instead: todo rows carry the creator IANA tz (db-rows
// deviceTz), so the stored scheduledDay is re-expressed in the creator's own calendar
// deterministically on ANY reader machine; the import side derives the same YYYY-MM-DD bucket
// from the parsed due instant's local calendar (identical to the source string's date for the
// date-only exports every vendor ships).
function creatorDayBucket (t) {
  const ms = (t && t.dayStart) || 0
  if (!ms) return '0'
  if (t.tz) {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: t.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
    } catch { /* unknown tz id: fall back to the reader-local calendar */ }
  }
  return localDayKey(ms)
}
function dedupKeyOf (t) {
  return (t.taskContent || '').trim() + '|' + creatorDayBucket(t)
}

// W53 F2b: the legacy pair above is timezone-asymmetric for TIMED rows — the stored side
// re-expresses dayStart in the creator's tz while the import side derives the bucket from
// the READER-local calendar of the parsed instant. An ISO due with an offset
// ("2026-11-14T02:00:00+08:00") read west of the creator lands on the PREVIOUS calendar
// date → re-import double-inserted and the "re-importing is a no-op" contract broke.
// Both sides therefore ALSO fingerprint a tz-free identity derived from the raw due
// STRING itself: the literal calendar date (date-only rows keep the legacy YYYY-MM-DD
// shape exactly) plus 'T' + HH:mm when the row carries a time. Numeric stamps / empty
// strings yield '' → the caller falls back to the legacy key alone.
function dueDayIdentity (due) {
  const s = String(due == null ? '' : due).trim()
  if (!s || /^-?\d+(\.\d+)?$/.test(s)) return ''
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/)
  if (m) {
    const date = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
    return m[4] != null ? `${date}T${m[4].padStart(2, '0')}:${m[5]}` : date
  }
  m = s.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/) // ISO 8601 (with offset): the creator-literal local calendar
  return m ? `${m[1]}T${m[2]}` : ''
}

// W77 F2 #1: stored TIMED rows carry a NUMERIC todoTime (INTEGER column) and keep only the
// parsed instant — the raw due string does NOT survive storage, so dueDayIdentity(t.todoTime)
// mints nothing for exactly the rows production produces. The tz-free creator-literal identity
// is therefore RECONSTRUCTED from the row's creator tz + todoTime: re-expressing the instant in
// the creator's calendar reproduces the literal date (and HH:mm) the source CSV carried, on any
// reader machine — the same re-expression creatorDayBucket already does for the legacy bucket.
// A midnight stamp emits both forms (timed rows at exactly 00:00 vs date-only rows would
// otherwise be indistinguishable). Rows without a tz (pre-deviceTz legacy / app-created) fall
// back to the legacy key alone — same-machine re-import still dedupes through it.
function storedDueIdentities (t) {
  const ms = Number(t && t.todoTime)
  if (!Number.isFinite(ms) || ms <= 0 || !t.tz) return []
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: t.tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date(ms))
    const get = p => parts.find(x => x.type === p).value
    const date = `${get('year')}-${get('month')}-${get('day')}`
    const hhmm = `${String(get('hour')).padStart(2, '0')}:${String(get('minute')).padStart(2, '0')}`
    return hhmm === '00:00' ? [date, `${date}T00:00`] : [`${date}T${hhmm}`]
  } catch { return [] } // unknown tz id: the legacy bucket still covers same-machine dedup
}

/** Full fingerprint pool of a stored row: the legacy creator-calendar key PLUS the tz-free
 *  identity (raw string form when the stored todoTime is still a string with one, creator-tz
 *  reconstructed form for the numeric todoTime production always writes — W77 F2 #1). */
function dedupKeysOf (t) {
  const content = (t.taskContent || '').trim()
  const keys = new Set([dedupKeyOf(t)])
  const id = dueDayIdentity(t.todoTime)
  if (id) keys.add(content + '|' + id)
  for (const id2 of storedDueIdentities(t)) keys.add(content + '|' + id2)
  return keys
}

/**
 * Import normalized items. dryRun=true returns the report without writing anything.
 * Report: { format, total, imported, duplicates, skipped, categoriesCreated, tasks:[{title, action, reason?}] }
 */
function importItems (items, { dryRun = false, format, category = null, useLists = true } = {}) {
  const lib = require('../../../cli/lib')
  const db = makeBusFacade(lib.open())
  // Single source of truth for the owner id (lib.guessUserId): row-derived on a populated DB,
  // 840001 (same hard-code as the renderer) on an empty one. The old local `: 0` fallback created
  // rows the App could not associate with the logged-in user — the exact bug guessUserId fixed on
  // the addTodo path while import kept its own diverging copy.
  const userId = lib.guessUserId()

  // Fingerprint pool of existing tasks (live + recycle bin): importing the same file twice must not double-insert
  const existing = new Set()
  for (const t of db.call('queryTodos', { deleted: 0 })) for (const k of dedupKeysOf(t)) existing.add(k)
  for (const t of db.call('queryTodos', { deleted: 1 })) for (const k of dedupKeysOf(t)) existing.add(k)

  const fixedCategoryId = category != null ? lib.resolveCategory(category) : null
  const catCache = new Map()
  const createdCats = []
  const resolveCat = name => {
    // P2 2026-10-08 (defense in depth behind the upsertCategory empty-name choke point): the
    // upstream list-name derivation can hand through whitespace/zero-width-only strings; the
    // choke point silently no-ops those, so the import would report a category that never
    // landed. Fail LOUD here instead: trim (zero-width stripped for the emptiness probe), and
    // reject a name that is empty after trim with a coded ImportError.
    const probe = String(name == null ? '' : name).replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
    if (!probe) throw new ImportError(`empty category name from import source: ${JSON.stringify(name)}`, 'IMPORT_CAT_NAME_EMPTY')
    name = String(name).trim()
    if (catCache.has(name)) return catCache.get(name)
    const hit = db.call('getAllCategories').find(c => (c.categoryName || '') === name)
    if (hit) { catCache.set(name, hit.categoryId); return hit.categoryId }
    // A15 (2026-09-25): dry-run must still REPORT the would-be category creations — the report's
    // JSDoc (:223) promises categoriesCreated, and the preview dialog shows the list-name→category
    // mapping, but the dryRun branch returned 0 without touching createdCats, so preview always
    // claimed "0 categories" and the number only appeared after the real import. Preview still
    // writes nothing (cache maps to the 0 placeholder; the write path below is unreachable).
    if (dryRun) { createdCats.push(name); catCache.set(name, 0); return 0 }
    // P3 fix (2026-09-25): see allocCategoryId — probe the taken-id set before writing so a
    // colliding id can never ON-CONFLICT-overwrite a live category row.
    const taken = new Set((db.call('getAllCategories') || []).map(c => Number(c.categoryId)))
    const id = allocCategoryId(Date.now() + createdCats.length + 1, n => taken.has(Number(n)))
    db.call('upsertCategory', {
      id, userId, name,
      color: ['#0f9d8f', '#4076C4', '#519A54', '#7E57C2', '#e8543f', '#D9982F', '#2f8fbb', '#b85c8f'][createdCats.length % 8],
      createdAt: Date.now(), sort: 100 * (createdCats.length + 1), isFolder: 0, parentId: 0, deleted: 0
    })
    createdCats.push(name)
    catCache.set(name, id)
    return id
  }

  const report = { format, total: items.length, imported: 0, wouldImport: 0, duplicates: 0, skipped: 0, categoriesCreated: createdCats, tasks: [] }
  const pending = []
  // dayStart cache: repeated due timestamps (very common in vendor exports) must not re-run dayjs per row
  const dayStartCache = new Map()
  const dayStartOf = due => {
    if (dayStartCache.has(due)) return dayStartCache.get(due)
    const v = due ? +dayjs(due).startOf('day') : 0
    dayStartCache.set(due, v)
    return v
  }
  for (const it of items) {
    // W68 F2 #2: a Todoist note row with no preceding task was silently dropped at parse time.
    // It is now flagged orphanNote (see rowsToItems) and counted into report.skipped with a
    // reason, matching the orphan-sub honesty contract (:346).
    if (it.orphanNote) {
      report.skipped++
      report.tasks.push({ title: String(it.title || ''), action: 'skipped', reason: 'note row with no preceding task — dropped' })
      continue
    }
    const title = String(it.title || '').trim()
    if (!title) { report.skipped++; report.tasks.push({ title: it.title, action: 'skipped', reason: 'empty title' }); continue }
    const dayStart = dayStartOf(it.due)
    // Tag suffix must be part of the dedup key: dedupKeyOf fingerprints stored taskContent, which
    // now carries the '#tag' tail — comparing against the bare title would re-import every rerun.
    // The day component is the tz-stable YYYY-MM-DD bucket (see creatorDayBucket), not the raw ms.
    const tagSuffix = (it.tags || []).filter(Boolean).map(t => `#${String(t).replace(/\s+/g, '')}`).join(' ')
    // W77 F2 #3: sanitize BEFORE fingerprinting — the DB stores sanitizeText-normalized
    // content (db.js upsertMany → db-rows.normalizeContent), and the sanitized form is also
    // what gets written below, so key and stored side can no longer drift.
    const content = sanitizeText(tagSuffix ? `${title} ${tagSuffix}` : title)
    // Subtask field-loss accounting (W77 F2 #5): a sub row's own date/priority cannot be
    // represented in the sub model — count the loss honestly, independent of dedup.
    for (const s of (it.subs || [])) {
      if (s.lost && s.lost.length) {
        report.skipped++
        report.tasks.push({ title: s.text, action: 'skipped', reason: `subtask field(s) dropped: ${s.lost.join('/')} — subtasks support text only` })
      }
    }
    // W53 F2b / W77 F2 #1: the day component is the tz-free raw-string identity (see
    // dueDayIdentity / storedDueIdentities) — the reader-local calendar of the parsed instant
    // diverges from the stored creator-tz calendar on cross-timezone re-import. Production
    // always reaches importItems with NUMERIC dues (rowsToItems parses the string), so the
    // identity must come from the raw due string carried on the item (it.rawDue); a direct
    // caller passing a string due still works via the fallback below. The legacy
    // content|YYYY-MM-DD bucket stays in the pool for pre-fix rows and app-created tasks.
    const keys = new Set([content + '|' + (dayStart ? dayjs(dayStart).format('YYYY-MM-DD') : '0')])
    const identity = dueDayIdentity(it.rawDue != null ? it.rawDue : it.due)
    if (identity) keys.add(content + '|' + identity)
    if ([...keys].some(k => existing.has(k))) { report.duplicates++; report.tasks.push({ title, action: 'duplicate' }); continue }
    for (const k of keys) existing.add(k) // identical rows inside one file are deduped too
    const categoryId = fixedCategoryId != null ? fixedCategoryId
      : useLists && it.list ? resolveCat(it.list) : 0
    pending.push({ it, title, content, dayStart, categoryId })
    report.wouldImport++
    report.tasks.push({
      title, action: 'create', list: it.list || null,
      due: dayStart ? dayjs(dayStart).format('YYYY-MM-DD') : null,
      subtasks: (it.subs || []).length,
      // P3 2026-10-08: surfaced instead of silently flattening (see the parse-side orphanSub flag)
      reason: it.orphanSub ? 'indent-2 row with no parent — imported as a top-level task' : undefined
    })
  }

  if (dryRun || !pending.length) return report

  const audit = require('../../../cli/audit')
  // H7 (2026-09-12 P1): the write loop used to call queryTodos for EVERY row to recompute the day's
  // min taskSort — an O(N²) full-table scan that made ten-thousand-row imports take minutes. Build a
  // dayStart → nextSort snapshot pool ONCE and decrement it per insert (preserves the top-insert
  // min-100 chain semantics exactly, including "empty day → sort 0").
  const dayNextSort = new Map()
  for (const x of db.call('queryTodos', { deleted: 0 })) {
    if (x.taskSort == null) continue
    const day = x.dayStart || 0
    const cur = dayNextSort.get(day)
    if (cur === undefined || x.taskSort < cur) dayNextSort.set(day, x.taskSort)
  }
  // H7 (2026-09-12 P1): rows now land through the transactional upsertMany op (db.transaction in db.js)
  // instead of per-row upsert — a crash mid-import used to leave a half-imported database with no audit
  // line; now the whole batch commits atomically (all-or-nothing).
  const now = Date.now()
  const rows = pending.map(({ it, title, content, dayStart, categoryId }, i) => {
    const ts = now + i
    const prevMin = dayNextSort.get(dayStart)
    const taskSort = prevMin === undefined ? 0 : Math.fround(prevMin - 100)
    // Always write back, including the first row of an empty day (sort=0): otherwise every row of
    // that day stays at 0 (parallel tie instead of the historical 0/-100/-200 top-insert chain)
    dayNextSort.set(dayStart, taskSort)
    // Completed tasks without a source completion timestamp fall back to the due date (then createTime):
    // stamping every row with "import moment" inflated the import day's done stats
    const completedAt = it.done ? (it.completedAt || it.due || ts) : 0
    return {
      complete: !!it.done,
      completedAt,
      createTime: ts, delete: false,
      reminderTime: it.reminder || 0, reminderOffsets: [], reminderExtra: [],
      estimate: 0, difficulty: 0,
      // Quadrant derivation MUST stay aligned with lib.addTodo (cli/lib.js): high priority (3) implies
      // important=1 so imported high-priority tasks land in the same four-quadrant cell as CLI/App adds
      // (they used to import as quadrant-less and vanish from the matrix).
      priority: it.priority || 0, deadlineTs: 0, important: it.priority === 3 ? 1 : 0, urgent: 0,
      repeatId: null, // repeat rules are NOT auto-created (vendor RRULE dialects differ); imported as plain tasks
      subtasks: it.subs && it.subs.length ? JSON.stringify(it.subs.map(s => ({ text: s.text, checked: !!s.checked }))) : null,
      image: null, files: null,
      categoryId: categoryId || 0,
      updateTime: ts, syncTime: 0,
      // Vendor tags have no dedicated column in this app — tags live as #tag in the title/description
      // (cli/pickdone.js `tag` op, listTags). The parsed tags column used to be dropped wholesale;
      // append them to taskContent so they survive as real tags (and as dedup-fingerprinted content).
      taskContent: content,
      taskDescribe: it.notes || '',
      taskId: core.genTaskId(userId, ts),
      taskSort,
      todoTime: it.due || 0,
      userId, status: 'add', version: 0
    }
  })
  db.call('upsertMany', rows)
  const createdRows = rows.map(r => db.call('getById', r.taskId))
  report.imported = rows.length
  audit.record({
    action: 'import',
    targets: createdRows.slice(0, 50),
    note: `imported ${report.imported} task(s) from ${format} CSV (duplicates ${report.duplicates}, skipped ${report.skipped}` +
      (createdCats.length ? `, categories created: ${createdCats.join('/')}` : '') + ')'
  })
  return report
}

/** Full pipeline: read file → detect → parse → import. Used by the CLI command. */
function importFile (file, opts = {}) {
  const fs = require('fs')
  if (!fs.existsSync(file)) throw new ImportError(`file not found: ${file}`, 'FILE_NOT_FOUND')
  const text = fs.readFileSync(file, 'utf8')
  const format = opts.format && opts.format !== 'auto' ? opts.format : detectFormat(text)
  if (!['ticktick', 'dida365', 'todoist'].includes(format)) {
    throw new ImportError(`unknown format "${format}" (valid: auto|ticktick|dida365|todoist)`, 'USAGE')
  }
  const items = rowsToItems(text, format)
  return importItems(items, { ...opts, format })
}

module.exports = { parseCsv, detectFormat, rowsToItems, importItems, importFile, ImportError, dedupKeyOf, dedupKeysOf, dueDayIdentity, allocCategoryId }
