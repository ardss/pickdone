#!/usr/bin/env node
/**
 * Schedule/task-shape command groups (subtask/attachment/settings/plan/repeat) for
 * cli/pickdone.js — extracted unchanged from the switch cases (size ratchet: pure move).
 */
const { fmtTodoLine } = require('./cli-format.cjs')

/* ---- subtasks (subtasks, same structure as EditPanel) ---- */
function runSubtask ({ opts, lib, emit, emitNext, dry = false }) {
  const [op, task, ...rest] = opts._
  if (!op || !task) throw new lib.CliError('usage: subtask <add|check|uncheck|rm|move> <taskId|keyword> [n|subtask text]', 'USAGE')
  // W61-F2 #1: dry was never forwarded here, so `subtask --dry-run` executed the real write on
  // the caller's database. Preview: same usage guards + task resolution as the real path, then a
  // read-only envelope; nothing is written.
  if (dry) {
    if (!['add', 'check', 'uncheck', 'rm', 'move'].includes(op)) throw new lib.CliError(`unknown sub-operation "${op}" (valid: add/check/uncheck/rm/move)`, 'UNKNOWN_ARG')
    if (op !== 'add' && !rest[0]) throw new lib.CliError('subtask index or text required', 'USAGE')
    if (op === 'move' && (!rest[0] || !rest[1])) throw new lib.CliError('usage: subtask move <task> <n> up|down|top|bottom|to <m>', 'USAGE')
    // W90 F2 (P2): mirror the real add path's content guard (lib-subs.cjs addSubtask throws
    // EMPTY_CONTENT) — the dry branch exempted `add`, so `subtask <t> add --dry-run` previewed
    // success while the real run threw EMPTY_CONTENT (dry/real divergence).
    if (op === 'add' && !rest.join(' ').trim()) throw new lib.CliError('subtask content required', 'EMPTY_CONTENT')
    const t = lib.resolveTask(task)
    const would = op === 'add' ? 'add subtask "' + rest.join(' ') + '"'
      : op === 'move' ? 'move subtask ' + rest[0] + ' ' + rest[1] + (rest[2] ? ' to ' + rest[2] : '')
      : op + ' subtask ' + rest[0]
    return emitNext({ dryRun: true, op, taskId: t.taskId, content: t.taskContent, subtasks: lib.parseSubs(t), would }, ['remove --dry-run to actually run'])
  }
  let t
  if (op === 'add') {
    const text = rest.join(' ')
    t = lib.addSubtask(task, text)
  } else if (op === 'check' || op === 'uncheck') {
    if (!rest[0]) throw new lib.CliError('subtask index or text required', 'USAGE')
    t = lib.checkSubtask(task, rest[0], op === 'check')
  } else if (op === 'rm') {
    if (!rest[0]) throw new lib.CliError('subtask index or text required', 'USAGE')
    t = lib.removeSubtask(task, rest[0])
  } else if (op === 'move') {
    // move <task> <n> up|down|top|bottom|to <m> — same subtasks order as EditPanel drag
    const [n, where, target] = rest
    if (!n || !where) throw new lib.CliError('usage: subtask move <task> <n> up|down|top|bottom|to <m>', 'USAGE')
    const r = lib.moveSubtask(task, n, where, target)
    if (opts.json) return emit(r)
    console.log('✓ moved. order now:')
    r.order.forEach(x => console.log('    ' + x))
    return
  } else throw new lib.CliError(`unknown sub-operation "${op}" (valid: add/check/uncheck/rm/move)`, 'UNKNOWN_ARG')
  const subs = lib.parseSubs(t)
  // W61-F2 #5: was emit({ data: t, ... }) → emit wrapped it into data.data — the only write
  // command with a doubly-nested payload. Aligned to { task, subtasks } like the attachment
  // family's named-key shape; consumers reading data.data must switch to data.task.
  if (opts.json) return emit({ task: t, subtasks: subs })
  console.log('✓ ' + fmtTodoLine(t))
  subs.forEach((x, i) => console.log(`    ${i + 1}. ${x.checked ? '[x]' : '[ ]'} ${x.text}`))
  return
}

/* ---- attachments: copies the file into userData/files and appends to the task's img/file list (same storage as UI uploads) ---- */
function runAttachment ({ opts, lib, emit, emitNext, okMsg }) {
  const [op, task, ...files] = opts._
  if (op === 'add') {
    if (!task || !files.length) throw new lib.CliError('usage: attachment add <taskId|keyword> <file...>  (50MB max, extension whitelist)', 'USAGE')
    // W60-F2 #3: files.map(addAttachment) had no partial-failure contract — file 1 landed on disk
    // AND in the task row, then file 2 threw and the whole command exited 1 with the caller unable
    // to tell what was attached. Same contract as lib-tags batchRun: per-file try/catch, keep going,
    // collect failures[], exitCode = 2, partial reporting in the JSON body.
    const results = []
    const failures = []
    for (const f of files) {
      try { results.push(lib.addAttachment(task, f)) } catch (e) { failures.push({ file: f, error: String((e && e.message) || e) }) }
    }
    if (failures.length) process.exitCode = 2
    // W60-F2 #9: single-file emitted the bare result object, multi-file emitted
    // { attached: N, files: [names] } — two schemas for one sub-operation. Unified to always
    // { attached: [perFileResult...] } (+ failed/failures only on a partial run).
    const data = { attached: results, ok: !failures.length }
    if (failures.length) { data.failed = failures.length; data.failures = failures }
    if (opts.json) return emitNext(data, failures.length ? ['some files failed — see failures[] for per-file errors'] : [])
    results.forEach(r => console.log(`✓ attached ${r.name} → ${r.taskId} (${r.kind} #${r.index})`))
    failures.forEach(f => console.log(`✗ ${f.file}: ${f.error}`))
    if (failures.length) console.log(`-- ${results.length} attached, ${failures.length} failed (${files.length} total)`)
    return
  }
  if (op === 'list') {
    if (!task) throw new lib.CliError('usage: attachment list <taskId|keyword>', 'USAGE')
    const r = lib.listAttachments(task)
    if (opts.json) return emit(r)
    const show = (label, arr) => arr.forEach((a, i) => console.log(`  ${label}${i + 1}. ${a.name}  (${Math.round((a.size || 0) / 1024)}KB)`))
    show('img', r.images); show('file', r.files)
    if (!r.images.length && !r.files.length) console.log('(no attachments)')
    return
  }
  if (op === 'rm' || op === 'remove') {
    const [kind, n] = files
    if (!kind || !n) throw new lib.CliError('usage: attachment rm <taskId|keyword> img|file <n>  (n from attachment list)', 'USAGE')
    // W60-F2 #1: opts were never forwarded — the parsed --force never reached
    // lib-attachments removeAttachment's ATTACH_SHARED_REF guard, so the "re-run with --force"
    // advice was a dead end (the retry threw the same error forever).
    const r = lib.removeAttachment(task, kind, n, { force: !!opts.force })
    return okMsg(r, null, `removed ${r.removed} attachment(s) from ${r.taskId}`)
  }
  throw new lib.CliError('unknown sub-operation "' + op + '" (valid: add/list/rm)', 'UNKNOWN_ARG')
}

/* ---- settings: read current values, set a key (hot-synced to the running App via the db watcher) ---- */
function runSettings ({ opts, lib, emit, okMsg }) {
  const [op, key, ...srest] = opts._
  if (!op || op === 'list') {
    const rows = lib.settingsList()
    if (opts.json) return emit(rows)
    for (const r of rows) console.log(`${r.key}  =  ${JSON.stringify(r.value)}   [${r.type}${r.options ? ': ' + r.options.join('|') : ''}]`)
    console.log('-- settings set <key> <value> to change; a running App picks it up within ~2s')
    return
  }
  if (op === 'get') {
    if (!key) throw new lib.CliError('usage: settings get <key>', 'USAGE')
    const row = lib.settingsList().find(r => r.key === key)
    if (!row) throw new lib.CliError('unknown setting "' + key + '"', 'UNKNOWN_KEY')
    return opts.json ? emit(row) : console.log(`${row.key} = ${JSON.stringify(row.value)}`)
  }
  if (op === 'set') {
    const value = srest.join(' ')
    // W84-F2 fix 2: a bare value used to be REQUIRED truthy, so the string family (backupDir,
    // weatherCity, searchDateRange, … — manifest type 'string', where '' is the legal clear
    // value) could never be emptied from the CLI. The reserved token `clear`/`none` (single
    // word) now maps to the empty string; multi-word values containing the token pass through.
    if (!key || srest.length === 0) throw new lib.CliError('usage: settings set <key> <value|clear>   e.g. settings set backupDir "D:\\backups" / settings set colorMode dark / settings set backupDir clear (empty string)', 'USAGE')
    const resolved = (srest.length === 1 && (value === 'clear' || value === 'none')) ? '' : value
    const s = lib.settingsSet(key, resolved, { force: !!opts.force })
    return okMsg(s, ['settings list --json to verify', 'a running App applies it within ~2s'],
      `setting ${s.key} = ${JSON.stringify(s.value)} (was ${JSON.stringify(s.previous)})`)
  }
  throw new lib.CliError('unknown sub-operation "' + op + '" (valid: list/get/set)', 'UNKNOWN_ARG')
}

/* ---- day-timeline plan chips: SQLite plan_chips rows, same store the App's DayRail timeline reads/writes ---- */
function runPlan ({ opts, lib, emit, okMsg }) {
  const [op, a, b] = opts._
  if (op === 'list' || !op) {
    const r = lib.planList(a != null && a !== 'list' ? a : opts.date)
    if (opts.json) return emit(r)
    if (!r.tasks.length) return console.log('(no chips on ' + r.day + ')')
    for (const t of r.tasks) console.log(`${t.chips.join(' + ')}  [${t.complete ? 'x' : ' '}] ${t.content}`)
    return
  }
  // `plan <date>` read form (advertised in cli-help/pickdone usage): a single positional that is
  // not a sub-operation is a date — route it through the same planList path `plan list <date>`
  // uses. Un-parseable input still falls through to the UNKNOWN_ARG error below (the single-
  // positional shortcut form doesn't exist, so there is nothing else it could mean).
  if (a == null && !['set', 'list', 'rm', 'remove'].includes(op)) {
    let ok = true
    try { lib.parseDate(op) } catch { ok = false }
    if (ok) {
      const r = lib.planList(op)
      if (opts.json) return emit(r)
      if (!r.tasks.length) return console.log('(no chips on ' + r.day + ')')
      for (const t of r.tasks) console.log(`${t.chips.join(' + ')}  [${t.complete ? 'x' : ' '}] ${t.content}`)
      return
    }
  }
  if (op === 'set') {
    if (!a || !b) throw new lib.CliError('usage: plan set <taskId|keyword> <HH:mm> [--date D] [--replace]', 'USAGE')
    const p = lib.planSet(a, b, { date: opts.date, replace: !!opts.replace })
    return okMsg(p, ['plan list --json to see the day timeline'], `plan [${p.day}] ${p.content}: ${p.chips.join(' + ')}`)
  }
  if (op === 'rm' || op === 'remove') {
    if (!a) throw new lib.CliError('usage: plan rm <taskId|keyword> [--at HH:mm] [--date D]', 'USAGE')
    // W60-F2 #4: a bare `--at` flag parsed as `true` and was silently coerced to undefined —
    // `plan rm task --at` then fell into the remove-ALL branch and wiped every chip on the day.
    // Same caliber as the bare --at/--minutes family: report USAGE instead of guessing.
    if (opts.at === true) throw new lib.CliError('--at needs a value (HH:mm, 24h)', 'USAGE')
    const p = lib.planRemove(a, { date: opts.date, at: opts.at })
    return okMsg(p, null, `plan [${p.day}] ${p.taskId}: removed ${p.removed} chip(s)`)
  }
  // Shortcut form: plan <task> <HH:mm> schedules directly
  if (a && !['set', 'list', 'rm', 'remove'].includes(op)) {
    const p = lib.planSet(op, a, { date: opts.date, replace: !!opts.replace })
    return okMsg(p, ['plan list --json to see the day timeline'], `plan [${p.day}] ${p.content}: ${p.chips.join(' + ')}`)
  }
  throw new lib.CliError('unknown sub-operation "' + op + '" (valid: set/list/rm, or plan <task> <HH:mm>)', 'UNKNOWN_ARG')
}

/* ---- repeat rules ---- */
function runRepeat ({ opts, lib, emit, emitNext, dry = false }) {
  const [op, task] = opts._
  if (op === 'on') {
    if (!task) throw new lib.CliError('usage: repeat on <task> [--type daily|weekly|monthly|yearly] [--interval N] [--weekdays 1,3,5] [--count N]', 'USAGE')
    const rule = lib.buildRepeatRule(opts)
    // W61-F2 #1: dry was never forwarded — `repeat on --dry-run` created the whole repeat group
    // and its generated instances for real. Preview: resolve the task + build/validate the rule,
    // write nothing.
    if (dry) {
      const t = lib.resolveTask(task)
      return emitNext({ dryRun: true, taskId: t.taskId, rule, would: 'create repeat group and generate up to ' + (parseInt(opts.count, 10) || 0) + ' future instance(s)' }, ['remove --dry-run to actually run'])
    }
    const r = lib.repeatOn(task, rule, parseInt(opts.count, 10) || 0)
    if (opts.json) return emitNext({ rid: r.rid, rule, made: r.made }, ['list --json to see generated instances', 'repeat rule ' + task + ' to inspect'])
    console.log('✓ repeat set: group ' + r.rid + ', generated ' + r.made + ' future instance(s)')
    return
  }
  if (op === 'off') {
    // Usage guard: without a task argument repeatOff used to receive undefined and fail as
    // `task not found: "undefined"` — report the usage line instead.
    if (!task) throw new lib.CliError('usage: repeat off <taskId|keyword> [--all]   (--all dissolves the whole repeat group)', 'USAGE')
    // W61-F2 #1: dry preview — repeatOff soft-deletes rows for real, nothing is written here
    if (dry) {
      const t = lib.resolveTask(task)
      return emitNext({ dryRun: true, taskId: t.taskId, would: opts.all ? 'dissolve repeat group (soft-delete all instances, completed included)' : 'soft-delete this instance (this event only)' }, ['remove --dry-run to actually run'])
    }
    const r = lib.repeatOff(task, opts.all)
    if (opts.json) return emitNext(r, ['list --json to read back'])
    // D18-DOM2 #2/#3: both scopes now DELETE (App RepeatDeleteModal parity) — the single scope
    // soft-deletes the instance ([A2 fix]: "the user pressed Delete and nothing disappeared"),
    // --all dissolves the whole group (completed instances included)
    console.log('✓ repeat off' + (opts.all ? ': group dissolved (soft-deleted ' + r.removed + ' instance(s), completed included)' : ': instance soft-deleted (this event only)'))
    return
  }
  if (op === 'rule') {
    // W60-F2 #5: `repeat rule` without a task used to skip the guard `repeat off` already had and
    // fail as a misleading `task not found: "undefined"` NOT_FOUND — report the usage line instead.
    if (!task) throw new lib.CliError('usage: repeat rule <taskId|keyword>', 'USAGE')
    const info = lib.repeatRuleInfo(task)
    if (opts.json) return emit(info)
    console.log(JSON.stringify(info, null, 2))
    return
  }
  throw new lib.CliError('usage: repeat <on|off|rule>', 'USAGE')
}

module.exports = { runSubtask, runAttachment, runSettings, runPlan, runRepeat }
