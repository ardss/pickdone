#!/usr/bin/env node
/**
 * Todo CLI —— unified task management entry for AI agents and terminal users.
 * Usage: node cli/pickdone.js <command> [args] [options]
 * Human-readable output by default; --json for structured results (AI consumption).
 * All reads/writes go through lib.js (SQLite); a running App auto-refreshes via
 * DB file watching — no restart needed. CLI output is English-only by design:
 * the primary consumer is AI agents, so it stays locale-independent.
 */
const lib = require('./lib.js')
const fixUtil = require('../src/main/fix-util.js') // P3-8: localDayKey single source
const importer = require('./import.js')
const runTomato = require('./lib-tomato.cjs')
const runSync = require('./lib-sync.cjs')
const { runCategory, runTag, runProjects, runProject, runMilestone, runView } = require('./lib-taxonomy.cjs')
const { runSubtask, runAttachment, runSettings, runPlan, runRepeat } = require('./lib-schedule.cjs')
const { runWork } = require('./lib-work.cjs') // pd20 P0-4: agent same-source work interface (context/episodes/handoff/add-episode/add-source)
const dayjs = require('dayjs')
const fs = require('fs')
const path = require('path')
// Single source: the App package version (CLI ships inside the same package)
const CLI_VERSION = require('../package.json').version
const RELEASES_API = 'https://api.github.com/repos/ardss/pickdone/releases/latest'

// Audit context: inject raw argv so every write lands one audit line
lib.audit.setContext(process.argv.slice(2))

/* ================= arg parsing / error envelope ================= */
// Extracted to cli-entry-helpers.cjs (file-size gate): parseArgs (W69-F2 flag parity), the
// process-level fail() envelope writer, and the `category cleanup-empty` output wrapper.
const { HELP, assertKnownFlags } = require('./cli-help.cjs')
const { parseArgs, fail, runCategoryCleanupEmpty, GATED_WRITE_SUBOPS, resolveWriteSub, preserveReminderAcrossDateClear } = require('./cli-entry-helpers.cjs')
const { isDateClear, isReminderClear, fmtTodoLine, summarizeChanges } = require('./cli-format.cjs')

/* ================= command dispatch ================= */
async function main () {
  const argv = process.argv.slice(2)
  if (!argv.length || ['-h', '--help', 'help'].includes(argv[0])) { console.log(HELP); return }
  if (['--version', '-v', 'version'].includes(argv[0])) {
    if (argv.includes('--json')) console.log(JSON.stringify({ ok: true, command: 'version', data: { version: CLI_VERSION } }, null, 2))
    else {
      console.log(`PickDone CLI v${CLI_VERSION} (matches the installed App version)`)
      console.log('run "update" to check GitHub for a newer release')
    }
    return
  }
  const cmd = argv[0]
  const opts = parseArgs(argv.slice(1))
  if (opts.help) { console.log(HELP); return }
  assertKnownFlags(lib.CliError, cmd, opts) // C1 fix 1: unknown flags fail with USAGE instead of being ignored
  // W69-F2 fix 2: a negative --limit used to diverge per path — list silently fell back to the
  // 200-row default while search passed it raw and db-rows blew up with a plain Error (INTERNAL
  // + stack). Both paths now reject negatives up front at parse time (USAGE-class, same class as
  // the other flag-value errors). 0 stays legal (B12 contract: db fails closed → zero rows).
  if (opts.limit != null && opts.limit !== true && parseInt(opts.limit, 10) < 0) {
    throw new lib.CliError('--limit must be >= 0; got ' + JSON.stringify(opts.limit), 'USAGE')
  }

  const WRITE_CMDS = ['add', 'edit', 'done', 'undo', 'delete', 'restore', 'subtask', 'repeat', 'events', 'deps', 'batch', 'sort'] // events 入列让 --dry-run 真预览(原为死分支:永远真跑); W61-F2: sort 入列让 --dry-run 真预览(原 gate 了但 dry 恒 false)
  // P0 isolation gate (structural root fix): without an explicit isolation dir the CLI's default
  // path IS the real user database (%APPDATA%/pickdone). Gate every write-side invocation at the
  // single dispatch point — the gate implementation itself lives in cli/lib.js
  // (assertIsolationForWrite, same contract as e2e-walkthrough's assertIsolationEnv).
  // --dry-run previews are read-only and pass; `open` is gated inside lib.launchApp (both spawn
  // branches) so a cold-start can never attach to the real DB either.
  // cli-2: `clean` is gated too — it bulk-deletes directories (system temp isolation dirs, repo
  // residue) and used to run its destructive pass with no gate and no confirmation at all.
  // W61-F2 #1: `sort` moved into WRITE_CMDS — it was gated but NOT in WRITE_CMDS, so `const dry`
  // below stayed false even with --dry-run and the case body ran the real sortTask write. Now
  // --dry-run reaches the case and previews read-only (gate contract: dry passes, non-dry gates).
  const GATED_WRITE = new Set([...WRITE_CMDS, 'import', 'purge', 'clean'])
  // W80 (size-split): GATED_WRITE_SUBOPS + resolveWriteSub moved to cli-entry-helpers.cjs
  const isGatedWrite = (cmd, opts) => {
    if (GATED_WRITE.has(cmd) && !opts['dry-run']) return true
    const sub = opts._[0]
    if (cmd === 'tomato' && sub === 'record') return true // record fix/rm mutate the ledger directly
    if (cmd === 'project') return !!(opts.on || opts.off || opts.status !== undefined || opts.deadline !== undefined)
    if (cmd === 'project-v2') return ['add','rename','status','archive','restore','assign','unassign','recover'].includes(sub) || (sub === 'migrate' && !!opts.yes && !opts['dry-run'])
    // EVERY sync form writes: even `sync status` inserts a cliSyncCmd command row via
    // lib.writeSyncCmd for the running App to consume (adversarial round: bare `sync status`
    // created todos.db/db.key in the default dir), so the whole family is gated
    if (cmd === 'sync') return true
    // plan shortcut form `plan <task> <HH:mm>` writes via planSet without the `set` sub-op:
    // two positionals whose first is not `list` can only be the shortcut (the read forms are
    // bare `plan`, `plan list [date]` or `plan <date>` with a single positional)
    if (cmd === 'plan') return opts._.length >= 2 && sub !== 'list'
    // W90 F2 (P3): `category cleanup-empty` without --yes is a pure read — exempt; --yes stays gated below.
    if (cmd === 'category' && sub === 'cleanup-empty' && !opts.yes) return false
    return !!(GATED_WRITE_SUBOPS[cmd] && GATED_WRITE_SUBOPS[cmd].includes(resolveWriteSub(cmd, opts)))
  }
  if (isGatedWrite(cmd, opts) && !opts.yesIKnow) lib.assertIsolationForWrite()
  const dry = !!opts['dry-run'] && WRITE_CMDS.includes(cmd)
  const emit = data => {
    if (opts.json) console.log(JSON.stringify({ ok: true, command: cmd, data }, null, 2))
    else console.log(data)
  }
  const emitNext = (data, next) => {
    if (opts.json) console.log(JSON.stringify({ ok: true, command: cmd, data, next }, null, 2))
    // review P2 (2026-09-10): non-JSON dry-run previews pass objects here — printing them raw produced "[object Object]"
    else console.log(typeof data === 'object' && data !== null ? JSON.stringify(data, null, 2) : data)
  }
  // M-12: estimate COLUMN is dead post-X2 — overlay the LIVE meta estimate (`tomatoEstimate` kept as alias)
  const withEstimate = rows => rows.map(t => { try { const v = lib.getEstimateOf(t.taskId); t.estimate = t.tomatoEstimate = v } catch { /* keep column */ } return t })
  const emitList = (rows, lunarOf) => {
    rows = withEstimate(rows) // M-12: live estimate on every list/search row (JSON + text)
    if (opts.json) return emit(rows)
    if (!rows.length) return console.log('(no tasks)')
    console.log(rows.map(t => fmtTodoLine(t, lunarOf)).join('\n'))
    console.log(`-- ${rows.length} task(s)`)
  }
  // `text` carries a preformatted line for non-todo results (settings/plan/attachment ops return their own shapes — { key, value, previous } / { taskId, content, day, chips } / { taskId, removed }); the todo template printed "✓ [ ]  undefined".
  const okMsg = (t, next, text) => {
    if (opts.json) console.log(JSON.stringify({ ok: true, command: cmd, data: t, next: next || [] }, null, 2))
    else {
      console.log('✓ ' + (text || fmtTodoLine(t)))
      if (!text && t && t.taskId !== undefined) console.log('  taskId: ' + t.taskId)
    }
  }

  switch (cmd) {
    /* ---- read ---- */
    case 'overview': {
      const d = lib.overview()
      if (opts.json) return emit(d)
      console.log(`Today: ${d.today.done}/${d.today.total} done`)
      console.log(`Overdue (undone): ${d.overdue}`)
      console.log(`No date: ${d.noDate}   Next 7 days: ${d.upcoming7days}`)
      console.log(`Completed total: ${d.completedTotal}   Recycle bin: ${d.recycleBin}   Categories: ${d.categories}`)
      return
    }
    case 'list': {
      const first = opts._[0]
      // --view <name|id>: saved smart-list conditions applied first (same semantics as the App's FilterView: undone tasks
      // only); any inline filters below narrow it further. With --view the absent range no longer defaults to 'today' —
      // the saved view owns the date window (an overdue/no-date view must not be clipped to today).
      const view = opts.view != null && opts.view !== true ? lib.resolveView(opts.view) : null
      const validRange = ['today', 'tomorrow', 'week', 'next7d', 'overdue', 'future'].includes(first)
      const range = validRange ? first : (opts.all || view ? null : 'today')
      if (view && opts.on != null && opts.on !== true) throw new lib.CliError('--view and --on are mutually exclusive (--view owns the date window)', 'USAGE')
      // Unknown first token must throw even with --all/--view: a typo like `list tommorow` previously
      // fell through to today's list with exit 0 (silent wrong dataset for JSON/agent consumers).
      const hasOn = opts.on != null && opts.on !== true
      if (first && !validRange && !hasOn) throw new lib.CliError(`unknown range "${first}" (valid: today/tomorrow/week/next7d/overdue/future or --all or --on <date>)`, 'USAGE') // W91-F2: the last bare CliError — every other input rejection carries a structured code
      // --on <date>: what's scheduled on one specific day (with times) — the "what should I slot at 11am tomorrow" view
      if (opts.on != null && opts.on !== true) {
        // W61-F2 #2: the --on path used to silently drop --quad/--keyword/--done/--undone/--no-date (all declared in
        // cli-help) — the caller believed the dataset was filtered. listOn has no such filters, so refuse the
        // combination explicitly (USAGE) instead of returning a silently-wrong dataset. parseArgs maps --done/--undone → opts.done and --no-date → opts.noDate
        const unsupported = ['quad', 'keyword', 'done', 'noDate'].filter(f => opts[f] !== undefined)
        if (unsupported.length) throw new lib.CliError(`--on <date> does not combine with --${unsupported.join(' --')} (day timeline has no quad/keyword/done filters) — drop the flags or use plain list`, 'USAGE')
        let rows = lib.listOn(opts.on)
        // --lunar parity with the main list path (was silently ignored here) — additive JSON field only
        if (opts.lunar) rows = rows.map(t => ({ ...t, lunar: lib.lunarAnnotate(t) }))
        if (opts.json) return emit(withEstimate(rows)) // M-12: --on gains the live estimate field
        if (!rows.length) return console.log('(nothing scheduled on ' + opts.on + ')')
        console.log(withEstimate(rows).map(t => `${t.time ? t.time : 'all-day'}  [${t.complete ? 'x' : ' '}] ${t.content}${t.tomatoEstimate ? '  (est ' + t.tomatoEstimate + '🍅)' : ''}${t.lunar ? '  (' + t.lunar + ')' : ''}`).join('\n'))
        console.log(`-- ${rows.length} task(s) on ${opts.on}`)
        return
      }
      // quadrants: q1=important&urgent q2=important q3=urgent q4=neither (same mapping as MatrixGrid)
      let quad = null
      if (opts.quad != null) {
        const q = String(opts.quad).toLowerCase().replace(/^q/, '')
        if (!['1', '2', '3', '4'].includes(q)) throw new lib.CliError('--quad accepts q1|q2|q3|q4', 'USAGE')
        quad = { important: q === '1' || q === '2' ? 1 : 0, urgent: q === '1' || q === '3' ? 1 : 0 }
      }
      // --view pushes its conds into the fetch (dateMode/category/done/limit cap) so the row cap can't truncate
      // matching tasks before filtering; applyViewConds stays the post-filter. Inline flags win over view presets (a saved view is undone-only, but `list --view X --done` must show done).
      const viewOpts = view ? lib.viewFetchOpts(view.conds) : null
      const doneOpt = opts.done !== undefined ? (opts.done === 'false' ? false : opts.done) : (view ? viewOpts.done : undefined)
      const noDateOpt = opts.noDate != null ? opts.noDate : (view ? viewOpts.noDate : undefined)
      // --limit: pass the RAW value through to lib.listTodos (W69-F2 fix 1, B12 parity with the search path): an
      // explicit 0 means zero rows (db.js fails closed), a bare/invalid flag falls back to the default cap —
      // the old `> 0` truthy check folded an explicit 0 into the default, contradicting lib-tasks.cjs.
      const limitN = (opts.limit !== undefined && opts.limit !== true) ? opts.limit : null
      let rows = lib.listTodos({
        range: view ? viewOpts.range : (quad ? null : range),
        done: doneOpt,
        noDate: noDateOpt,
        category: opts.category != null ? lib.resolveCategory(opts.category) : (view ? viewOpts.category : null),
        // W91-F2: with a view active the view's 5000 push-down cap ALWAYS governs the fetch — an explicit --limit rode the fetch and truncated BEFORE applyViewConds post-filtered (priority conds are not pushed down), silently dropping rows and the C2 sentinel; --limit slices after the post-filter (below). Without a view the raw --limit semantics are unchanged.
        keyword: opts.keyword, limit: view ? viewOpts.limit : (limitN != null ? limitN : undefined), quad
      })
      if (view) {
        rows = lib.applyViewConds(view.conds, rows, { done: doneOpt === undefined ? false : doneOpt })
        if (limitN != null) rows = rows.slice(0, limitN)
      }
      // --lunar: additive only — JSON rows gain `lunar: "YYYY-MM-DD · 七月廿九"`, text dates gain "· 七月廿九"
      if (opts.lunar) rows = rows.map(t => ({ ...t, lunar: lib.lunarAnnotate(t) }))
      emitList(rows, opts.lunar ? lib.lunarOf : null)
      return
    }
    case 'search': {
      const kw = opts._[0]
      if (!kw) throw new lib.CliError('usage: search <keyword>', 'USAGE')
      let rows = lib.listTodos({ keyword: kw, done: opts.done === 'false' ? false : opts.done, range: opts.all ? null : undefined, limit: opts.limit })
      // --lunar parity with `list` (was silently ignored on this path)
      if (opts.lunar) rows = rows.map(t => ({ ...t, lunar: lib.lunarAnnotate(t) }))
      emitList(rows, opts.lunar ? lib.lunarOf : null)
      return
    }
    case 'get': {
      if (!opts._[0]) throw new lib.CliError('usage: get <taskId|keyword>', 'USAGE')
      const t = lib.resolveTask(opts._[0])
      // QC r2: the estimate COLUMN is dead (authoritative value lives in meta keys post-X2) —
      // get is the documented read-back, so surface the LIVE meta value under its own
      // `tomatoEstimate` field: overwriting the estimate COLUMN clobbered the DB row's own
      // field (accumulated focus minutes per db.js bumpSnow) and clashed with the UI export's
      // same-name caliber.
      try { t.tomatoEstimate = lib.getEstimateOf(t.taskId) } catch { /* read failure: keep row as-is */ }
      if (opts.json) return emit(t)
      console.log(JSON.stringify(t, null, 2))
      return
    }
    case 'categories': {
      // JSON stays the flat db row list (additive parentName only); text renders the hierarchy like the App's sidebar
      if (opts.json) return emit(lib.categoryRows())
      const tree = lib.categoryHierarchy()
      if (!tree.length) return console.log('(no categories)')
      console.log(tree.map(({ row: c, depth }) => {
        const pad = '  '.repeat(depth)
        const mark = c.folderIs ? '[folder] ' : ''
        return `${pad}${c.categoryId}\t${mark}${c.categoryName}${c.categoryColor ? '\t' + c.categoryColor : ''}`
      }).join('\n'))
      return
    }
    case 'category':
      if (opts._[0] === 'cleanup-empty') return runCategoryCleanupEmpty({ opts, lib, emit })
      return runCategory({ opts, lib, emit, emitNext }) // W69-F2 fix 7: emitNext forwarded so `category add --json` can carry next suggestions
    case 'tag': return runTag({ opts, lib, emit })
    case 'projects': return runProjects({ opts, lib, emit })
    case 'project-v2': return require('./run-project-v2.cjs')({ opts, lib, emit })
    case 'project': return runProject({ opts, lib, emit })
    case 'milestone': return runMilestone({ opts, lib, emit })
    case 'stats': {
      const d = lib.stats({ from: opts.from, to: opts.to })
      if (opts.json) return emit(d)
      console.log('Date\tDone/Total\tFocus (min)')
      d.forEach(r => console.log(`${r.day}\t${r.done}/${r.total}\t${r.focusMinutes}`))
      return
    }
    case 'recycle': {
      const rows = lib.recycleTasks()
      if (opts.json) return emit(rows)
      console.log(rows.length ? rows.map(t => `${t.taskContent}  (deleted at ${dayjs(t.updateTime).format('YYYY-MM-DD HH:mm')})`).join('\n') : '(recycle bin is empty)')
      return
    }
    case 'view': return runView({ opts, lib, emit, emitNext })
    case 'work': return runWork({ opts, lib, emit })
    case 'log': {
      // W69-F2 fix 9: --n -5 inverted slice(-n) into a nearly-whole-log dump and --n 0 silently
      // meant 20; clamp to [1, 200] (same bound as the old upper clamp)
      const entries = lib.readAuditLog({ n: Math.max(1, Math.min(parseInt(opts.n, 10) || 20, 200)), action: opts.action })
      if (opts.json) return emit(entries)
      if (!entries.length) return console.log('(no audit entries)')
      console.log(entries.map(e => {
        const target = (e.targets || []).map(t => t.content).join('、') || (e.changes || []).map(c => {
          const s = c.before || c.after || {}
          return s.taskContent || ''
        }).join('、')
        const diff = summarizeChanges(e.changes)
        return `${e.time}  [${e.action}]  ${target}${diff ? '  ' + diff : ''}${e.note ? '  # ' + e.note : ''}`
      }).join('\n'))
      return
    }

    /* ---- write ---- */
    case 'add': {
      // Preview must match real semantics: without --date, addTodo creates a no-date task (not today) — this previously misled AI decisions
      if (dry) {
        // W91-F2: mirror the real addTodo guards (lib.js) so --dry-run fails with the same EMPTY_CONTENT/USAGE error the actual write would throw — the preview used to validate nothing, so input the real path rejects previewed clean and only died on the write. Date clear-words are a caller mistake here: a new task has no date to clear.
        const dryContent = opts._.join(' ')
        const rng = v => v == null || v === true || (Number(v) >= 0 && Number(v) <= 3)
        if (!dryContent.trim()) throw new lib.CliError('task content required', 'EMPTY_CONTENT')
        if (opts.date != null && opts.date !== true && isDateClear(opts.date)) throw new lib.CliError(`--date "${opts.date}" is a clear word; add has no date to clear — omit --date for a no-date (inbox) task`, 'USAGE')
        if (!rng(opts.priority) || !rng(opts.difficulty)) throw new lib.CliError('priority/difficulty must be within 0-3 (App parity)', 'USAGE')
        return emitNext({ dryRun: true, content: dryContent, date: opts.date || null, category: opts.category != null && opts.category !== true ? lib.resolveCategory(opts.category) : null }, ['remove --dry-run to actually create'])
      }
      const content = opts._.join(' ')
      // --after <taskId|keyword>: resolve to a real taskId up front (FS dependency edge). The raw string used to
      // land in predecessors verbatim — a keyword/typo read as "ready" forever; unknown refs fail fast non-zero.
      const afterRef = opts.after != null && opts.after !== true ? opts.after : null
      const afterIds = afterRef ? [lib.resolveTask(afterRef).taskId] : null
      let t = lib.addTodo({
        content, desc: opts.desc, date: opts.date, reminder: opts.reminder,
        category: opts.category, difficulty: opts.difficulty,
        priority: opts.priority != null && opts.priority !== true ? opts.priority : undefined,
        important: opts.important != null && opts.important !== true ? opts.important : undefined,
        urgent: opts.urgent != null && opts.urgent !== true ? opts.urgent : undefined,
        createTime: opts['created-at'] || null,
        after: afterIds
      })
      if (opts.estimate != null && opts.estimate !== true) lib.setEstimate(t.taskId, opts.estimate)
      // --deadline at creation (edit parity, same parser): reuses the patchTodo pipeline; --important/--urgent/--priority were already wired through lib.addTodo's quadrant derivation above.
      if (opts.deadline != null && opts.deadline !== true && !isDateClear(opts.deadline)) {
        t = lib.patchTodo(t.taskId, { deadlineTs: lib.parseDate(opts.deadline) }, { action: 'edit', note: 'deadline set at creation' })
      }
      const hints = [`get ${t.taskId} --json to verify`, `done ${t.taskId} to complete it`, 'list --json to read back']
      // No-date tasks land in the inbox (not the today list) — in practice even agents assume add=today, so an inline hint is mandatory
      if (!opts.date) {
        hints.push('NOTE: no --date given, task is in the inbox (not today); edit ' + t.taskId + ' --date today to schedule it')
        if (!opts.json) console.log('  ! no --date given: task went to the todo box (not on today list); run edit ' + t.taskId + ' --date today to schedule it')
      }
      return okMsg(t, hints)
    }
    case 'deps': {
      // deps <task> list|add|rm [pred]; W90 F2 (P3): bare `deps` died TASK_NOT_FOUND 'undefined' — C1-fix-4 usage-first doctrine
      if (!opts._[0]) throw new lib.CliError('usage: deps <taskId|keyword> [list|add|rm] [predecessor]', 'USAGE')
      const [target, verb, ...rest] = opts._
      const cur = lib.getTask(target)
      if (verb === 'list' || !verb) {
        const ids = lib.parsePredecessors(cur.predecessors)
        const preds = ids.map(id => {
          let p = null
          try { p = lib.getTask(id) } catch { }
          return { taskId: id, content: p ? p.taskContent : null, complete: p ? !!p.complete : null, missing: !p }
        })
        // --json parity with the other read commands (was text-only regardless of the flag)
        if (opts.json) return emit({ taskId: cur.taskId, content: cur.taskContent, predecessors: preds })
        console.log('predecessors of [' + cur.taskContent + ']: ' + ids.length)
        for (const p of preds) console.log('  ' + (p.missing ? '[?] ' : (p.complete ? '[x] ' : '[ ] ')) + (p.content || p.taskId) + (p.missing ? ' (missing)' : ''))
        return null
      }
      const pred = rest[0]
      if (!pred) throw new lib.CliError('deps ' + verb + ' needs a predecessor task id/keyword', 'USAGE')
      const pt = lib.getTask(pred)
      const curIds = lib.parsePredecessors(cur.predecessors)
      // W61-F2 #1: the deps case ignored `dry` entirely — --dry-run fell through to the real
      // patchTodo write on the caller's database. Preview instead (same validation, no write).
      if (dry) {
        if (verb !== 'add' && verb !== 'rm') throw new lib.CliError('unknown deps verb: ' + verb + ' (use list|add|rm)', 'USAGE')
        if (verb === 'add' && curIds.includes(pt.taskId)) return okMsg(cur, ['already a predecessor: ' + pt.taskContent])
        // W88 F2: mirror the real-run membership guard — without it the dry run previewed success
        // while the actual run throws NOT_A_PREDECESSOR (dry/real divergence).
        if (verb === 'rm' && !curIds.includes(pt.taskId)) throw new lib.CliError(pt.taskContent + ' (' + pt.taskId + ') is not a predecessor of ' + cur.taskContent + ' — nothing to remove (deps list to see the current edges)', 'NOT_A_PREDECESSOR')
        return emitNext({ dryRun: true, taskId: cur.taskId, would: (verb === 'add' ? 'add predecessor ' : 'remove predecessor ') + pt.taskId, predecessor: { taskId: pt.taskId, content: pt.taskContent } }, ['remove --dry-run to actually run'])
      }
      let next
      if (verb === 'add') {
        if (curIds.includes(pt.taskId)) return okMsg(cur, ['already a predecessor: ' + pt.taskContent])
        next = curIds.concat(pt.taskId)
      } else if (verb === 'rm') {
        // cli-16 membership guard: rm of a NON-predecessor used to fall through to patchTodo with an
        // unchanged list — a real DB write + audit row ("deps-rm") for a mutation that never happened,
        // poisoning the audit trail. Fail loudly instead.
        if (!curIds.includes(pt.taskId)) throw new lib.CliError(pt.taskContent + ' (' + pt.taskId + ') is not a predecessor of ' + cur.taskContent + ' — nothing to remove (deps list to see the current edges)', 'NOT_A_PREDECESSOR')
        next = curIds.filter(x => x !== pt.taskId)
      } else throw new lib.CliError('unknown deps verb: ' + verb + ' (use list|add|rm)', 'USAGE')
      const out = lib.patchTodo(cur.taskId, { predecessors: next }, { action: 'deps-' + verb })
      return okMsg(out, verb === 'add' ? 'pred set: ' + next.join(', ') : 'pred removed: ' + pt.taskContent)
    }
    case 'ready': {
      // ready [--project <name|id>] — undone tasks whose predecessors are all complete (or none); the "what can I do next" read
      const scope = opts.project != null && opts.project !== true ? lib.resolveCategory(opts.project) : null
      const items = lib.listReady(scope)
      // --json parity (was text-only regardless of the flag); default stays the compact text form for backward compat
      if (opts.json) return emit(items)
      console.log('ready: ' + items.length)
      for (const t of items.slice(0, 50)) console.log('  ' + t.taskContent + ' (' + t.taskId + ')')
      return null
    }
    /* ---- batch: explicit taskIds only (no keyword matching); per-task failures never abort the remaining tasks ---- */
    case 'batch': {
      const [op, ...ids] = opts._
      if (!op) throw new lib.CliError('usage: batch <done|date|category|tag> <taskId...> [--to <date|name|id>] [--add <tag>|--rm <tag>] [--dry-run]', 'USAGE')
      if (dry) {
        const r = lib.batchRun(op, ids, { to: opts.to, add: opts.add, rm: opts.rm, dryRun: true })
        // review P2 (2026-09-10): exit-code parity with the real run below — a dry-run with failures must be
        // visible to script pipelines too (it used to always exit 0)
        if (r.failures.length) process.exitCode = 2
        if (opts.json) return emitNext(r, ['remove --dry-run to actually run'])
        if (!r.outcomes.length) return console.log('(no tasks)')
        for (const o of r.outcomes) o.ok ? console.log('= would ' + o.label + '  (' + o.taskId + ')') : console.log('✗ ' + o.taskId + ' ' + o.error)
        console.log(`-- dry run: ${r.plan.length} task(s) would change, ${r.failures.length} failure(s), nothing written`)
        return
      }
      const r = lib.batchRun(op, ids, { to: opts.to, add: opts.add, rm: opts.rm })
      // Partial-failure contract mirrors `events import`: ok flag in JSON + exit code 2 so script pipelines notice
      const ok = !r.failures.length
      if (!ok) process.exitCode = 2
      if (opts.json) return emitNext({ op: r.op, matched: r.matched, changed: r.changed, failures: r.failures, ok }, ok ? ['log --n 20 to audit the changes'] : ['some tasks failed — see failures[] for per-task errors'])
      for (const o of r.outcomes) o.ok ? console.log('✓ ' + o.taskId + '  ' + o.label) : console.log('✗ ' + o.taskId + ' ' + o.error)
      console.log(`-- ${r.changed} changed, ${r.failures.length} failed (${r.matched} total)`)
      return
    }

    case 'sort': {
      const [target, pos, ...rest] = opts._
      if (!target || !pos) throw new lib.CliError('usage: sort <taskId|keyword> top|up|down|bottom|before <task2>|after <task2>  (order is scoped to the task\'s own day; use edit --date first to co-locate)', 'USAGE')
      // W61-F2 #1: no dry branch existed — `sort --dry-run` executed the real sortTask write
      // (and before this round it could not even reach here as dry, see WRITE_CMDS). Preview
      // via lib.sortTask's dryRun mode: same computation/validation, nothing written.
      if (dry) {
        const r = lib.sortTask(target, pos, rest.join(' ') || undefined, { dryRun: true })
        if (opts.json) return emitNext(r, ['remove --dry-run to actually run'])
        console.log('= would move (dry run, nothing written). day order would be:')
        r.dayOrder.forEach((c, i) => console.log(`  ${i + 1}. ${c}`))
        return
      }
      if (opts.json) {
        const r = lib.sortTask(target, pos, rest.join(' ') || undefined)
        return emit({ ...r, note: 'dayOrder shows ★ at the moved task' })
      }
      const r = lib.sortTask(target, pos, rest.join(' ') || undefined)
      console.log('✓ moved. day order now:')
      r.dayOrder.forEach((c, i) => console.log(`  ${i + 1}. ${c}`))
      return
    }
    case 'done': {
      if (!opts._[0]) throw new lib.CliError('usage: done <taskId|keyword>', 'USAGE')
      if (dry) return emitNext({ dryRun: true, taskId: lib.resolveTask(opts._[0]).taskId, would: 'complete (with subtask cascade / repeat renewal)' }, ['remove --dry-run to actually run'])
      const at = opts.at ? lib.parseDate(opts.at) : null // done --at "YYYY-MM-DD HH:mm": backdated completion for backfill/reconstruction
      // Only the explicit override reaches lib; absent flag defers to the isCompleteWithSubtasks setting (lib default)
      const r = lib.toggleComplete(opts._[0], true, { withSubtasks: opts['no-sub-cascade'] ? false : undefined, completedAt: at })
      if (r.skipped) {
        // Already-complete skip (review P2 2026-09-10, batch parity): nothing was written, no audit entry
        // C1 fix 8: emitNext already stamps the top-level ok/command — nesting them inside data made this envelope's shape diverge from every other done response
        // W69-F2 fix 8: the already-complete envelope was missing the `next` field every other
        // write envelope carries (emitNext's second arg is NOT optional in the JSON contract)
        if (opts.json) return emitNext({ skipped: true, taskId: r.completed.taskId, completedAt: r.completed.completedAt, renewed: null, note: 'already complete — completedAt untouched' }, [])
        return console.log('= already complete: ' + r.completed.taskId + ' (nothing written, completedAt untouched)')
      }
      if (opts.json) {
        // JSON contract: renewed always present (null when no renewal); smoke/agents rely on this field
        console.log(JSON.stringify({ ok: true, command: cmd, data: r.completed, renewed: r.renewed ?? null, next: ['undo ' + r.completed.taskId + ' to revert', 'stats --json to see today completions'] }, null, 2))
        return
      }
      if (r.renewed) console.log('↻ renewed next instance: ' + fmtTodoLine(r.renewed))
      return okMsg(r.completed, ['undo ' + r.completed.taskId + ' to revert', 'stats --json to see today completions'])
    }
    case 'undo': {
      // C1 fix 4: usage check BEFORE the dry-run branch — a bare `undo --dry-run` used to hit
      // resolveTask(undefined) and surface as INTERNAL instead of the structured usage error
      if (!opts._[0]) throw new lib.CliError('usage: undo <taskId|keyword>', 'USAGE')
      if (dry) return emitNext({ dryRun: true, taskId: lib.resolveTask(opts._[0]).taskId, would: 'undo complete' }, ['remove --dry-run to actually run'])
      // Pass the explicit override through like `done` does; absent flag defers to the setting (lib default)
      return okMsg(lib.toggleComplete(opts._[0], false, { withSubtasks: opts['no-sub-cascade'] ? false : undefined }))

    }
    case 'edit': {
      // C1 fix 4: usage check BEFORE the dry-run branch (same contract as `done`) — otherwise a
      // bare `edit --content x --dry-run` dies on resolveTask(undefined) with a raw INTERNAL
      if (!opts._[0]) throw new lib.CliError('usage: edit <taskId|keyword> [--content ..] [--desc ..] [--date ..|none] [--reminder ..] [--category ..] [--important 0|1] [--urgent 0|1] [--priority 0-3] [--deadline date|none] [--estimate 0-20] [--difficulty 0-3]', 'USAGE')
      // B10-P3 (App parity EditPanel): priority/difficulty are bounded 0-3 (the add path validates the
      // same bound in cli/lib.js addTodo). W42 F3: hoisted above the dry branch so --difficulty's
      // dry-run mirror validates the same 0-3 bound as the real write.
      const range3 = (v, name) => {
        const n = parseInt(v, 10)
        if (!(n >= 0 && n <= 3)) throw new lib.CliError(name + ' must be within 0-3 (App parity)', 'USAGE')
        return n
      }
      if (dry) {
        const patch = {}
        if (opts.content !== undefined) patch.taskContent = opts.content // C1 fix 5: presence check, not truthiness — an explicit value must show in the preview
        // W89 F2: mirror the real --date-none clear — reminders die with the date (B3/B13) and chips are removed; an explicit --reminder wins (since W90 F2 the real path preserves it too)
        if (opts.date !== undefined) {
          if (isDateClear(opts.date)) { patch.todoTime = 0; patch.reminderTime = 0; patch.reminderOffsets = []; patch.reminderExtra = []; patch.wouldClearChips = true }
          else patch.todoTime = lib.parseDate(opts.date)
        }
        // B3/B13 (dry-run mirror): a reminder clear also drops the anchored rows (EditPanel onRemindersClear contract) — otherwise the dry-run patch would not show what the real write does
        if (opts.reminder !== undefined) {
          if (isReminderClear(opts.reminder)) { patch.reminderTime = 0; patch.reminderOffsets = []; patch.reminderExtra = [] } else patch.reminderTime = lib.parseDate(opts.reminder)
        }
        if (opts.important != null) patch.important = parseInt(opts.important, 10) ? 1 : 0
        if (opts.urgent != null) patch.urgent = parseInt(opts.urgent, 10) ? 1 : 0
        // W89 F2: dry must validate --priority with the same range3 bound as the real write —
        // the W42 F3 hoist covered --difficulty only; an out-of-range --priority in a dry-run
        // previewed a patch the real run throws USAGE on.
        if (opts.priority != null) patch.priority = range3(opts.priority, 'priority')
        // D17 dry-run mirror: the priority⇔important coupling below is part of the real write — the preview must equal it
        if (opts.priority != null && opts.important == null) patch.important = range3(opts.priority, 'priority') === 3 ? 1 : 0
        if (opts.important != null && opts.priority == null) patch.priority = parseInt(opts.important, 10) ? 3 : 1
        // --deadline accepts the same clear words as --date/--reminder (isReminderClear: none|clear):
        // `--deadline clear` used to fall through to parseDate and throw a raw parse error.
        if (opts.deadline) patch.deadlineTs = isReminderClear(opts.deadline) ? 0 : lib.parseDate(opts.deadline)
        // W42 F3 (#1) dry-run mirror: the real path converts --desc/--category/--difficulty to
        // taskDescribe/categoryId/difficulty — the preview must equal it (0-3 bound via range3).
        if (opts.desc !== undefined) patch.taskDescribe = opts.desc
        if (opts.category !== undefined) patch.categoryId = lib.resolveCategory(opts.category) || 0
        if (opts.difficulty != null && opts.difficulty !== true) patch.difficulty = range3(opts.difficulty, 'difficulty')
        // D19-DOM2 (#3) mirror: dateless backfill, resolve ONCE; W90 F2: skipped on a date CLEAR (the real backfill reads before.todoTime, not the preview's display-only todoTime=0)
        const target = lib.resolveTask(opts._[0])
        if (!isDateClear(opts.date)) lib.reminderDateBackfill(target, patch)
        // W42 F3 (#2) dry-run mirror: the reschedule re-anchor carries reminders along with the moved day (suppressed by an explicit --reminder)
        if (patch.todoTime && opts.reminder === undefined) Object.assign(patch, lib.dateChangeReminderPatch(target, patch.todoTime))
        return emitNext({ dryRun: true, taskId: target.taskId, patch }, ['remove --dry-run to actually run'])
      }
      const dateClear = isDateClear(opts.date)
      const patch = {}
      // C1 fix 5: presence checks (`!== undefined`), not truthiness — `--desc ""` used to be treated
      // as "not given" and tripped "edit requires at least one field", so a description could never
      // be cleared. An empty TITLE is still rejected: addTodo/patchTodo trim content into the row
      // (String(content).trim()), so a blank title would write an invisible unmatchable task.
      if (opts.content !== undefined) {
        if (!String(opts.content).trim()) throw new lib.CliError('--content cannot be empty (to remove the task use delete)', 'USAGE')
        patch.taskContent = opts.content
      }
      if (opts.desc !== undefined) patch.taskDescribe = opts.desc
      if (opts.date !== undefined && !dateClear) patch.todoTime = lib.parseDate(opts.date)
      // B3/B13: a reminder clear must also drop reminderOffsets/reminderExtra (EditPanel onRemindersClear
      // contract): offsets are anchored to the main reminder, so zeroing only reminderTime left stale
      // offsets that silently revived old early-warning chips when a reminder was re-added.
      if (opts.reminder !== undefined) {
        if (isReminderClear(opts.reminder)) { patch.reminderTime = 0; patch.reminderOffsets = []; patch.reminderExtra = [] } else patch.reminderTime = lib.parseDate(opts.reminder)
      }
      if (opts.category !== undefined) patch.categoryId = lib.resolveCategory(opts.category) || 0
      // B10-P3 (App parity EditPanel): priority/difficulty are bounded 0-3 — range3 is hoisted
      // above the dry branch so the preview validates the same bound.
      if (opts.important != null) patch.important = parseInt(opts.important, 10) ? 1 : 0
      if (opts.urgent != null) patch.urgent = parseInt(opts.urgent, 10) ? 1 : 0
      if (opts.priority != null) patch.priority = range3(opts.priority, 'priority')
      // priority ↔ important quadrant two-way coupling (same semantics as EditPanel fieldPatch / MatrixGrid drag, one ledger):
      // high(3)↔important=1, low/none↔important=0; whichever is explicitly specified wins
      if (opts.priority != null && opts.important == null) patch.important = parseInt(opts.priority, 10) === 3 ? 1 : 0
      if (opts.important != null && opts.priority == null) patch.priority = parseInt(opts.important, 10) ? 3 : 1
      // --deadline accepts the same clear words as --date/--reminder (isReminderClear: none|clear):
      // `--deadline clear` used to fall through to parseDate and throw a raw parse error.
      if (opts.deadline) patch.deadlineTs = isReminderClear(opts.deadline) ? 0 : lib.parseDate(opts.deadline)
      if (opts.difficulty != null && opts.difficulty !== true) patch.difficulty = range3(opts.difficulty, 'difficulty')
      if (!Object.keys(patch).length && !dateClear && opts.estimate == null && opts['remind-offset'] == null && opts['remind-extra'] == null) throw new lib.CliError('edit requires at least one field')
      // Apply the main patch before reminder/tomato branches: with --reminder + --remind-offset in one command, the main reminder must be written first (offsets anchor to it)
      // Resolve exactly ONCE for the whole command (review P2 2026-09-12): the main patch used to commit with the
      // pre-rename task while --remind-offset/--remind-extra/--estimate re-resolved the keyword afterwards — a
      // --content rename could leave those trailing sub-ops mutating a different (or ambiguous) match. taskId is
      // immutable, so every sub-op below reuses the same id.
      const before = lib.resolveTask(opts._[0])
      const tid2 = before.taskId
      // D19-DOM2 (#3, EditPanel.onRemindersCommit parity): a reminder set on a DATELESS task
      // backfills todoTime to the start of the reminder's day (dry-run mirror below shares it).
      lib.reminderDateBackfill(before, patch)
      // Reschedule re-anchor (review P1 2026-09-10; renderer parity: EditPanel.applyDate) — moving the date must
      // carry reminders along. The rule lives in lib.dateChangeReminderPatch, shared with `batch date` (review P1
      // 2026-09-11: the batch channel used to bypass this and leave the main reminder on the old day). An explicit
      // --reminder on the same command owns the reminders and suppresses the re-anchor.
      if (patch.todoTime && opts.reminder === undefined) {
        Object.assign(patch, lib.dateChangeReminderPatch(before, patch.todoTime))
      }
      if (Object.keys(patch).length) lib.patchTodo(tid2, patch)
      // cleared/sub-ops reuse the same taskId — no re-resolution after a possible --content rename
      const cleared = dateClear ? lib.clearTodoDate(tid2) : null
      preserveReminderAcrossDateClear({ cleared, opts, patch, lib, tid: tid2 }) // W90 F2 (P1): explicit --reminder wins the --date none clear
      const updated = lib.open().call('getById', tid2)
      // Timeline chips follow the task (UI moveTaskChips semantics, 2026-09-03 review): day change →
      // EXISTING chips migrate (times unchanged, no collapsing). D17: an edit never MINTS a chip —
      // chips are creation-time only in the App (addTodo), so `edit --date <explicit time>` on a
      // chipless task no longer fabricates one.
      if (opts.date !== undefined && !dateClear) {
        const dayStr = fixUtil.localDayKey // P3-8: single source (src/main/fix-util.js), inline copy removed
        const oldDay = before && before.dayStart ? dayStr(before.dayStart) : null
        const newDay = updated && updated.dayStart ? dayStr(updated.dayStart) : null
        try {
          if (oldDay && newDay && oldDay !== newDay) lib.commit('plan', 'moveTask', { taskId: tid2, fromDay: oldDay, toDay: newDay })
        } catch (e) { console.error('[plan] chip follow-up failed (non-blocking):', e.message) }
      }
      // Documented no-op semantics: `--date none` on an already undated task = changed:0 (nothing written, no audit entry);
      // only short-circuits when no trailing sub-op still needs processing; W90 F2: an explicit --reminder HAS written — never report "nothing written"
      if (cleared && !cleared.changed && opts.reminder === undefined && opts['remind-offset'] == null && opts['remind-extra'] == null && opts.estimate == null) {
        if (opts.json) return emitNext({ taskId: tid2, changed: 0, dateCleared: false, note: 'already undated — nothing written' }, ['get ' + tid2 + ' --json to read back'])
        console.log('= no change: task already has no date (still in the todo box)')
        return
      }
      if (opts['remind-offset'] != null && opts['remind-offset'] !== true) return okMsg(lib.setReminderOffsets(tid2, opts['remind-offset']))
      if (opts['remind-extra'] != null && opts['remind-extra'] !== true) return okMsg(lib.setReminderExtra(tid2, opts['remind-extra']))
      // C1 fix 3: a bare `--estimate` (boolean true from the parser) used to pass the `!= null`
      // check and silently write estimate=1 (Number(true)=1). parseArgs now rejects a value-key
      // followed by another flag, but a trailing bare flag still lands here — fail loud.
      if (opts.estimate === true) throw new lib.CliError('--estimate requires a value (0-20)', 'USAGE')
      if (opts.estimate != null) return okMsg(lib.setEstimate(tid2, opts.estimate), ['get ' + tid2 + ' --json to read back'])
      return okMsg(updated || { taskId: tid2 }, cleared
        ? ['task is back in the todo box (list --no-date)', 'get ' + tid2 + ' --json to read back']
        : ['get ' + tid2 + ' --json to read back'])
    }
    case 'delete': {
      // C1 fix 4: usage check before the dry-run branch (INTERNAL on resolveTask(undefined) otherwise)
      if (!opts._[0]) throw new lib.CliError('usage: delete <taskId|keyword>', 'USAGE')
      if (dry) return emitNext({ dryRun: true, taskId: lib.resolveTask(opts._[0]).taskId, would: 'soft delete → recycle bin' }, ['remove --dry-run to actually run'])
      return okMsg(lib.deleteTodo(opts._[0]), ['restore ' + opts._[0] + ' to revert', 'recycle to view recycle bin'])
    }
    case 'import': {
      const file = opts._[0]
      if (!file) throw new lib.CliError('usage: import <file.csv> [--format auto|ticktick|dida365|todoist] [--dry-run] [--category <name>] [--no-lists]', 'USAGE')
      const r = importer.importFile(file, {
        format: opts.format || 'auto',
        dryRun: !!opts['dry-run'],
        category: opts.category != null && opts.category !== true ? opts.category : null,
        // W64-F4 #2: `--lists` used to disable lists too (`!opts.lists && !opts['no-lists']` —
        // both flags were equivalent). It is now the positive form: list names become categories
        // by default, `--no-lists` opts out, `--lists` keeps it explicitly. No other caller reads
        // opts.lists (grep-verified); the importer honors useLists truthiness only.
        useLists: !opts['no-lists']
      })
      if (opts.json) {
        return emitNext(r, r.imported ? ['list --all --json to read back', 're-run the same command: duplicates are detected and skipped']
          : ['nothing to import — every row was a duplicate or skipped'])
      }
      console.log(`format: ${r.format}   rows: ${r.total}`)
      if (opts['dry-run']) console.log(`= dry run: would import ${r.wouldImport}   duplicates ${r.duplicates}   skipped ${r.skipped} (nothing written)`)
      else console.log(`✓ imported ${r.imported}   duplicates ${r.duplicates}   skipped ${r.skipped}`)
      if (r.categoriesCreated.length) console.log('  categories created: ' + r.categoriesCreated.join(', '))
      if (r.imported) console.log('  repeat rules from the source app are not carried over — re-create them with `repeat on`')
      return
    }
    case 'restore': {
      // C1 fix 4: usage check before the dry-run branch (INTERNAL on resolveTask(undefined) otherwise)
      if (!opts._[0]) throw new lib.CliError('usage: restore <taskId|keyword>', 'USAGE')
      if (dry) return emitNext({ dryRun: true, taskId: lib.resolveTask(opts._[0]).taskId, would: 'restore from recycle' }, ['remove --dry-run to actually run'])
      return okMsg(lib.restoreTodo(opts._[0]), ['list --all --json to read back'])
    }
    case 'open': {
      const r = lib.launchApp({ dev: !!opts.dev, allowReal: !!opts.yesIKnow })
      if (opts.json) return emit({ launched: true, pid: r.pid, dev: r.dev, note: 'single-instance lock brings the existing window to front when already running' })
      console.log('✓ launched' + (r.dev ? ' (--dev)' : '') + '; if the App is already running, the existing window comes to front')
      return
    }
    case 'doctor': {
      const d = lib.doctor()
      if (opts.json) return emit(d)
      d.checks.forEach(c => console.log(`${c.ok === true ? '✓' : c.ok === false ? '✗' : '·'} ${c.check}: ${c.detail}`))
      console.log(d.ok ? '== environment OK ==' : '== issues found ==')
      return
    }
    case 'clean': {
      // Environment cleanup (same implementation as cli/env-clean.js): only touches regenerable test/dev residue, never real user data directories.
      let appRoot = path.resolve(__dirname, '..')
      let probe = __dirname
      for (let i = 0; i < 6; i++) {
        try {
          if (JSON.parse(fs.readFileSync(path.join(probe, 'package.json'), 'utf8')).name === 'pickdone') { appRoot = probe; break }
        } catch {}
        const up = path.dirname(probe)
        if (up === probe) break
        probe = up
      }
      // cli-2 --yes opt-in: `clean` used to delete immediately on a bare invocation. Mirror `purge`:
      // --dry-run previews freely; the destructive pass needs explicit --yes (agents must have user
      // authorization before bulk rm, even of regenerable residue).
      if (!opts['dry-run'] && !opts.dry && !opts.yes) {
        throw new lib.CliError('clean bulk-deletes regenerable test/dev residue (temp isolation dirs, tests/.artifacts, .dev-data). Run --dry-run first to preview, then add --yes to execute', 'NEEDS_CONFIRM')
      }
      const r = require('./env-clean.js').cleanEnv({
        all: !!opts.all,
        dry: !!(opts['dry-run'] || opts.dry),
        appRoot
      })
      if (opts.json) return emit(r)
      for (const it of r.list) {
        console.log(`${opts.dry || opts['dry-run'] ? '[dry-run] ' : it.cleaned ? 'cleaned  ' : 'skip(in use)  '}${it.label}  ${it.sizeText}  ${it.path}`)
      }
      console.log(opts.dry || opts['dry-run']
        ? `dry-run: ${r.list.length} item(s), total ${r.totalText}`
        : `done: ${r.list.filter(i => i.cleaned).length} cleaned(${r.totalText}), ${r.failedCount} skipped(in use)`)
      return
    }
    case 'restore-backup': {
      // Read-only safety command: discover + validate + guide. Body lives in lib-restore-backup.cjs
      // (structural ratchet: extracted unchanged from this file).
      require('./lib-restore-backup.cjs')({ opts, lib, emit })
      return
    }

    case 'purge': {
      const rows = lib.recycleTasks()
      if (opts['dry-run'] || opts.dryRun) {
        if (opts.json) return emit({ dryRun: true, count: rows.length, data: rows })
        console.log(rows.length ? rows.map(t => `  will purge: ${t.taskContent} (${t.taskId})`).join('\n') : '(recycle bin is empty, nothing to purge)')
        return
      }
      if (!opts.yes) throw new lib.CliError('purge empties the recycle bin irreversibly. Run --dry-run first to preview, then add --yes to execute (agents must have explicit user authorization)', 'NEEDS_CONFIRM')
      lib.purgeRecycleBin()
      if (opts.json) return emit({ purged: rows.length })
      console.log(`✓ recycle bin emptied (${rows.length} item(s))`)
      return
    }

    case 'subtask': return runSubtask({ opts, lib, emit, emitNext, dry }) // W61-F2 #1: dry was not forwarded — --dry-run wrote for real
    case 'attachment': return runAttachment({ opts, lib, emit, emitNext, okMsg })
    case 'settings': return runSettings({ opts, lib, emit, okMsg })
    case 'plan': return runPlan({ opts, lib, emit, okMsg })
    case 'repeat': return runRepeat({ opts, lib, emit, emitNext, dry }) // W61-F2 #1: dry was not forwarded — --dry-run wrote for real

    /* ---- tomato command channel: write meta command → running App dispatches existing tomato action → writes back cliTomatoState ---- */
    case 'tomato': return runTomato({ opts, lib, emit, emitNext })

    case 'sync': return runSync({ opts, lib, emit })

    case 'events': {
      if (opts._[0] !== 'import') throw new lib.CliError('usage: events import --file <events.json>', 'USAGE')
      const file = typeof opts.file === 'string' ? opts.file : null
      if (!file || !require('fs').existsSync(file)) throw new lib.CliError('bad --file "' + opts.file + '" (JSON array of events)', 'USAGE')
      // W61-F2 #3: malformed JSON used to surface as a raw SyntaxError → INTERNAL + stack, while
      // the two neighboring failure modes (missing file / non-array) are structured USAGE-class
      // errors. Parse failures get the same treatment, with the parser's own reason attached.
      let events
      try { events = JSON.parse(require('fs').readFileSync(file, 'utf8')) } catch (e) {
        throw new lib.CliError('events file is not valid JSON: ' + String(e.message || e).split('\n')[0], 'BAD_JSON')
      }
      // F4 fix (2026-10-15): a non-array JSON file (object, string, number) hit the dry-run preview
      // with a raw TypeError (events.length of undefined) → INTERNAL, while the REAL path threw the
      // structured EMPTY_EVENTS CliError from lib.importEvents. Validate BEFORE the dry-run split so
      // both paths report the same structured error.
      if (!Array.isArray(events) || !events.length) throw new lib.CliError('events file must be a non-empty JSON array', 'EMPTY_EVENTS')
      if (dry) return emitNext({ dryRun: true, total: events.length, sample: events.slice(0, 3) }, ['events import --file <events.json> to actually run'])
      const result = await lib.importEvents(events, { onProgress: p => {
        if (!opts.json) process.stdout.write((p.status === 'failed' ? '✗ ' : p.status === 'created' ? '✓ ' : '· ') + p.label + '\n')
      } })
      // 契约:部分失败 = 退出码 2 + 顶层 ok 字段(2026-09-04 深审 P0:恒 0 曾让脚本管道把部分失败当成功)
      // 退出码必须在 opts.json return 之前设置——放 return 后 JSON 路径(恰是脚本消费者)恒 0(二轮深审 P0)
      if (result.failed.length) process.exitCode = 2
      const ok = result.failed.length === 0
      if (opts.json) return emitNext({ ok, created: result.created, skipped: result.skipped, failed: result.failed, total: result.total }, ['stats --from <d> --to <d> to verify', 'log --n 40 to audit'])
      console.log('DONE created=' + result.created + ' skipped=' + result.skipped + ' failed=' + result.failed.length + '/' + result.total)
      if (result.failed.length) console.log(result.failed.map(f => '✗ ' + f.label + ': ' + f.error).join('\n'))
      return
    }


    case 'update': {
      // Compare local version against the latest GitHub release (no download here;
      // installing stays in the App's built-in updater). Degrades gracefully while the repo is private.
      let latest = null
      let note = ''
      try {
        const res = await fetch(RELEASES_API, { headers: { 'User-Agent': 'pickdone-cli' }, signal: AbortSignal.timeout(8000) })
        if (res.status === 404) note = 'no published release yet (repo is private or has no releases)'
        else if (!res.ok) note = `GitHub API returned ${res.status}`
        else {
          const body = await res.json()
          latest = { tag: body.tag_name, name: body.name || body.tag_name, url: body.html_url, publishedAt: body.published_at }
        }
      } catch (e) {
        note = `cannot reach GitHub (${e.name === 'TimeoutError' ? 'timeout' : e.message})`
      }
      // lib.compareVersions: numeric segments (0.10.0 > 0.2.0) AND semver prerelease ordering —
      // the old Number-split comparator NaN'd the beta segment into "up to date" forever.
      const newer = (a, b) => lib.compareVersions(a, b) > 0
      const upToDate = !latest || !newer(latest.tag, CLI_VERSION)
      const data = { local: CLI_VERSION, latest: latest ? latest.tag : null, upToDate, url: latest ? latest.url : null, note: note || undefined }
      if (opts.json) return emit(data)
      console.log(`local:  v${CLI_VERSION}`)
      if (!latest) console.log(`latest: unavailable — ${note}`)
      else if (upToDate) console.log(`latest: ${latest.tag} — you are up to date`)
      else {
        console.log(`latest: ${latest.tag} — a newer release is available`)
        console.log(`install: open the App → Settings → check for updates (${latest.url})`)
      }
      return
    }

    case 'skill': {
      // Install the bundled SKILL.md so local AI agents (ZCode / Claude Code) discover the CLI.
      if (argv[1] !== 'install') throw new lib.CliError('usage: skill install', 'USAGE')
      const src = path.join(__dirname, 'SKILL.md')
      if (!fs.existsSync(src)) throw new lib.CliError('SKILL.md not found next to pickdone.js', 'NOT_FOUND')
      const content = fs.readFileSync(src, 'utf8')
      const home = process.env.USERPROFILE || process.env.HOME
      // F4 fix (2026-10-15): an empty/undefined home (both env vars unset — stripped-service
      // contexts, sandboxed schedulers) hit path.join(undefined, ...) → raw TypeError → INTERNAL.
      // Fail with a readable structured error instead.
      if (!home || !String(home).trim()) throw new lib.CliError('cannot determine the home directory (USERPROFILE and HOME are both unset) — set one of them and retry skill install', 'NO_HOME')
      const targets = [
        path.join(home, '.zcode', 'skills', 'pickdone', 'SKILL.md'),
        path.join(home, '.claude', 'skills', 'pickdone', 'SKILL.md'),
        path.join(home, '.cursor', 'skills', 'pickdone', 'SKILL.md')
      ]
      const results = targets.map(dest => {
        const exists = fs.existsSync(dest) && fs.readFileSync(dest, 'utf8') === content
        if (!exists) {
          fs.mkdirSync(path.dirname(dest), { recursive: true })
          fs.writeFileSync(dest, content)
        }
        return { dest, installed: !exists }
      })
      // Legacy install name from earlier builds — clean up so agents don't see a stale duplicate skill
      for (const root of ['.zcode', '.claude']) {
        // Install already succeeded at this point — a locked/EPERM legacy dir must not fail the whole command
        try { fs.rmSync(path.join(home, root, 'skills', 'todo-cli'), { recursive: true, force: true }) } catch { /* note below */ }
      }
      const data = { source: src, results }
      if (opts.json) return emit(data)
      for (const r of results) console.log(`${r.installed ? '✓ installed' : '• up to date'}  ${r.dest}`)
      return
    }

    case 'mcp': {
      // MCP server (Model Context Protocol over stdio) — zero third-party dependencies, delegates
      // all data access to cli/lib.js. Read-only unless --allow-writes, and even then the lib's
      // isolation gate (TODO_DB_DIR) is enforced per write-tool call.
      const { startServer } = await import('./mcp-server.mjs')
      if (opts['allow-writes']) process.env.MCP_ALLOW_WRITES = '1'
      startServer()
      return new Promise(() => {}) // keep the process alive while the stdio loop runs
    }

    default:
      throw new lib.CliError(`unknown command "${cmd}"\n\n${HELP}`, 'UNKNOWN_COMMAND')
  }
}

main().catch(e => fail(e, process.argv[2]))
