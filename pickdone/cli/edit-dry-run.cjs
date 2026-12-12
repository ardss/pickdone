'use strict'
/* Dry-run mirror builder for `edit` — extracted from cli/pickdone.js (size-gate split along the
 * responsibility boundary: the preview must compute EXACTLY what the real write path applies).
 *
 * W92 F3: the mirror previously ignored the trailing sub-ops (--remind-offset/--remind-extra/
 * --estimate) and the empty-content guard — `edit <t> --remind-offset 10,30 --dry-run` previewed
 * patch:{} while the real run wrote offsets, and `--content "" --dry-run` previewed clean while
 * the real run threw USAGE. The sub-ops are previewed under `wouldApply` as the raw values the
 * real path feeds lib.setReminderOffsets/setReminderExtra/setEstimate (those do their own
 * validation against the live task at write time). */
module.exports = ({ opts, lib, isDateClear, isReminderClear, range3 }) => {
  // Empty TITLE is rejected by the real path (USAGE) — the preview must fail the same way
  // (C1 fix 5 parity; an empty --desc stays legal, only the title is bounded).
  if (opts.content !== undefined && !String(opts.content).trim()) {
    throw new lib.CliError('--content cannot be empty (to remove the task use delete)', 'USAGE')
  }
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
  // W92 F3: trailing sub-ops preview — the real run applies these after the main patch (same taskId).
  if (opts.estimate === true) throw new lib.CliError('--estimate requires a value (0-20)', 'USAGE') // bare-flag parity with the real path
  const wouldApply = {}
  if (opts['remind-offset'] != null && opts['remind-offset'] !== true) wouldApply.reminderOffsets = opts['remind-offset']
  if (opts['remind-extra'] != null && opts['remind-extra'] !== true) wouldApply.reminderExtra = opts['remind-extra']
  if (opts.estimate != null) wouldApply.estimate = opts.estimate
  return { patch, target, wouldApply: Object.keys(wouldApply).length ? wouldApply : null }
}
