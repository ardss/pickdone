/** CLI entry helpers extracted from pickdone.js (file-size gate: the entry file must stay <= 800
 *  lines after the W42/W60/W61/W64/W69 port). Pure plumbing, no command logic of its own:
 *  - parseArgs: the single argv parser (boolean-flag space/eq parity, W69-F2 fixes 4+10)
 *  - fail: the process-level error envelope writer (flush-safe exit, C1 fix 7 / F4 P3)
 *  - runCategoryCleanupEmpty: the `category cleanup-empty` human output wrapper (d24)
 */
const lib = require('./lib.js')
const { VALUE_KEYS } = require('./cli-help.cjs')

// W69-F2 fixes 4+10 (ported from the archive's runners.cjs): the special-cased boolean flags
// (--done/--undone/--no-date/--yes-i-know) must behave identically in the space form (--done false)
// and the eq form (--done=false), and the eq form must apply the same rename map the bare form uses
// (--no-date -> opts.noDate etc.) so assertKnownFlags does not reject the stored raw key with a
// misleading unknown-flag error.
const FLAG_RENAME_MAP = { done: 'done', undone: 'done', 'no-date': 'noDate', 'yes-i-know': 'yesIKnow' }

// W84-F2 fix 1: the eq form used to store the literal string, so `--replace=false` yielded
// opts.replace === 'false' (truthy) and every downstream `!!opts.replace` judged TRUE —
// `plan set --replace=false` really cleared the old chips, `category add --folder=false`
// really created a folder, `clean --all=false` widened its scope. Same coercion class the
// W69-F2 space-form special cases use, now applied to the eq form.
// Interpretation boundary (deliberate, keep narrow):
//  - VALUE_KEYS (cli-help.cjs) are value-carrying flags (estimate, weekdays, status, rest, …)
//    and are NEVER interpreted — `--estimate=0` / `--rest=0` must stay the string '0';
//  - any other key: ONLY an exact lowercase 'true'/'false' value is read as a boolean
//    ('0'/'no' are NOT interpreted for unknown keys — numeric value flags that are not
//    manifest-declared VALUE_KEYS, e.g. --limit=0 / --n=0, must keep their literal '0');
//  - the known boolean flags (below) additionally accept 1/yes/0/no, matching the truthiness
//    vocabulary settingsSet already uses for booleans.
// W93 F4: 'allow-writes' joins the boolean set — `mcp server --allow-writes false` used to
// store the literal string 'false' (truthy → MCP_ALLOW_WRITES=1!), and `--allow-writes
// config` in the space form swallowed 'config' as the flag's value.
const BOOLEAN_FLAGS = new Set(['done', 'undone', 'no-date', 'yes-i-know', 'all', 'yes', 'force', 'replace', 'folder', 'allow-writes'])
function coerceEqValue (rawKey, value) {
  if (VALUE_KEYS.includes(rawKey)) return value
  if (BOOLEAN_FLAGS.has(rawKey)) {
    if (/^(true|1|yes)$/.test(value)) return true
    if (/^(false|0|no)$/.test(value)) return false
    return value
  }
  if (value === 'true') return true
  if (value === 'false') return false
  return value
}

function parseArgs (argv) {
  const opts = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json') opts.json = true
    else if (a === '--help' || a === '-h') opts.help = true
    else if (BOOLEAN_FLAGS.has(a.slice(2))) {
      // W69-F2 fix 4, widened W87-F2: EVERY BOOLEAN_FLAGS key now goes through the same
      // coercion in the space form that the eq form uses (coerceEqValue). The old branch
      // special-cased only the original four flags, so the widened set (`--replace false`,
      // `--folder false`, `--all false`) stored the literal string 'false' — truthy
      // downstream, the exact W84-F2 bug class — and leaked a stray positional.
      // A bare flag keeps its historical default (done=true, undone=false, rest=true);
      // an explicit value is consumed only when it matches the boolean vocabulary, so a
      // real positional after a bare flag is never eaten.
      const raw = a.slice(2)
      const key = FLAG_RENAME_MAP[raw] || raw
      const next = argv[i + 1]
      if (next !== undefined && /^(true|1|yes|false|0|no)$/.test(next)) { opts[key] = coerceEqValue(raw, next); i++ }
      else opts[key] = raw !== 'undone'
    } else if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      if (eq > 0) {
        // W69-F2 fix 10: the eq form applies the same rename map as the bare form
        // (--yes-i-know=true used to store the raw key 'yes-i-know' and later die as
        // "unknown flag --yes-i-know" even though the bare form works)
        const rawKey = a.slice(2, eq)
        opts[FLAG_RENAME_MAP[rawKey] || rawKey] = coerceEqValue(rawKey, a.slice(eq + 1)); continue
      }
      const key = a.slice(2)
      const next = argv[i + 1]
      if (VALUE_KEYS.includes(key) && (next === undefined || next.startsWith('--'))) {
        throw new lib.CliError(`--${key} requires a value (use --${key}=<value> if the value itself starts with --)`, 'USAGE')
      }
      if (next !== undefined && !next.startsWith('--')) { opts[key] = next; i++ } else opts[key] = true
    } else opts._.push(a)
  }
  return opts
}

function fail (e, command) {
  // C1 fix 7: an INTERNAL error used to lose its stack — the JSON envelope only carries the
  // message, so a bare "TypeError: cannot read properties of undefined" was undebuggable.
  // stderr is the error channel regardless of --json, so the stack goes there always.
  if (!(e instanceof lib.CliError) && e && e.stack) {
    try { process.stderr.write(String(e.stack) + '\n') } catch { /* stderr gone */ }
  }
  // The error envelope mirrors the success side {ok:true,command,data}: AI parsers need one judgment path, not two
  const base = { ok: false, command: command || null }
  const envelope = e instanceof lib.CliError
    ? { ...base, error: e.code, message: e.message }
    : { ...base, error: 'INTERNAL', message: String(e && e.message || e) }
  // F4 P3 (2026-10-18): console.error followed by a synchronous process.exit(1) could truncate
  // the JSON envelope under a piped consumer (stderr buffered, process torn down before the
  // flush) — the AI side then saw a half-envelope and misparsed it as success/silence. Write
  // through stderr with a completion callback and exit only after the write drained; a safety
  // timer covers a never-firing callback (closed fd).
  const text = JSON.stringify(envelope) + '\n'
  let exited = false
  const exitOnce = () => { if (exited) return; exited = true; process.exit(1) }
  try {
    process.stderr.write(text, () => exitOnce())
    const guard = setTimeout(exitOnce, 1000)
    guard.unref?.()
  } catch {
    exitOnce()
  }
}

/* ---- maint/d24 NEW: `category cleanup-empty` — hygiene tool for empty/whitespace-named categories.
   Dry-run (default) lists the plan; --yes executes the re-point + tombstone after a JSON backup. ---- */
function runCategoryCleanupEmpty ({ opts, lib, emit }) {
  const repoint = opts.repoint != null && opts.repoint !== true ? String(opts.repoint) : undefined
  const r = lib.cleanupEmptyCategories({ repoint, yes: !!opts.yes })
  if (opts.json) return emit(r)
  if (!r.junk.length) return console.log('no empty/whitespace-named categories — nothing to clean')
  console.log('empty/whitespace-named categories:')
  for (const c of r.junk) console.log('  ' + c.id + '\t"' + (c.name == null ? '' : c.name) + '"')
  if (r.dryRun) {
    console.log(`= dry run: would re-point ${r.taskCount} task(s) → ${r.targetId || '0 (unfiled)'} and tombstone ${r.junk.length} category row(s). Re-run with --yes to execute.`)
    return
  }
  console.log(`✓ re-pointed ${r.taskCount} task(s) → ${r.targetId || '0 (unfiled)'}, tombstoned ${r.junk.length} empty category row(s)`)
  if (r.backupFile) console.log('  backup: ' + r.backupFile)
  return
}

/* ---- W80 F1 (size-split): isolation-gate policy tables, moved verbatim from pickdone.js ---- */
const GATED_WRITE_SUBOPS = {
  category: ['add', 'rename', 'move', 'rm', 'delete', 'cleanup-empty'],
  tag: ['rename', 'rm', 'delete'],
  view: ['add', 'rm', 'delete'],
  plan: ['set', 'rm', 'remove'],
  attachment: ['add', 'rm', 'remove'],
  milestone: ['add', 'rm', 'link', 'unlink'],
  settings: ['set'],
  tomato: ['start', 'stop', 'attach', 'backfill'],
  // pd20 (2026-11-05) P0-4: the work sub-commands that WRITE (episode/source recording,
  // W80: plus finding/decision recording) — reads (context/episodes/handoff/list-*) stay ungated.
  work: ['add-episode', 'add-source', 'add-finding', 'add-decision']
  // (sync not listed here: gated whole-command above — every sub-op writes a cliSyncCmd row)
}
// The `work` command follows the worktaskId convention (cli/lib-work.cjs runWork) and the
// `milestone` command follows `<project> <op> …` (cli/lib-taxonomy.cjs runMilestone):
// opts._[0] is the TASK/PROJECT reference and opts._[1] is the sub-command, so for both the
// write sub-op lives one positional later than for every other command. Comparing
// opts._[0] directly against the gated list never matched — W61-class sibling bypasses where
// `work <id> add-*` (W80 F1) and `milestone <project> add|rm|link|unlink` (W90 F2) wrote the
// real user DB ungated.
const SHIFTED_SUBOP_CMDS = new Set(['work', 'milestone'])
const resolveWriteSub = (cmd, opts) => (SHIFTED_SUBOP_CMDS.has(cmd) ? opts._[1] : opts._[0])

/* ---- W90 F2 (P1): `edit <t> --date none --reminder <time>` — clearTodoDate zeroes the reminder
   the SAME command just wrote; documented contract "explicit --reminder wins" → re-apply the
   reminder subset of the edit patch after the clear (lib.js clearTodoDate contract untouched). ---- */
function preserveReminderAcrossDateClear ({ cleared, opts, patch, lib, tid }) {
  if (!cleared || opts.reminder === undefined) return null
  const keys = ['reminderTime', 'reminderOffsets', 'reminderExtra'].filter(k => patch[k] !== undefined)
  if (!keys.length) return null
  const restored = Object.fromEntries(keys.map(k => [k, patch[k]]))
  lib.patchTodo(tid, restored, { action: 'edit', note: 'reminder preserved across --date none (explicit --reminder wins)' })
  return restored
}

module.exports = { parseArgs, fail, runCategoryCleanupEmpty, GATED_WRITE_SUBOPS, resolveWriteSub, preserveReminderAcrossDateClear }
