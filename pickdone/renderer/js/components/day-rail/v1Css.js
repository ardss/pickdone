/* V1 today page styles (time rail / row layout) — extracted verbatim from DayRail.vue
 * (structure-size ratchet); injected once as a <style id="today-v1-style"> element by
 * injectV1Style() in DayRail.vue. */

export const V1_CSS = `
.today-v1 .today-body { display: flex; gap: 20px; align-items: flex-start; }
/* Main column stretch fills the column height: only then does the empty-day placeholder text have a "remaining empty area" to center in (the min-height centering chain migrated from retired style-3 depends on this height) */
.today-v1 .today-main { flex: 1; min-width: 0; align-self: stretch; display: flex; flex-direction: column; }
.today-v1 .today-body .day-rail { width: 236px; flex-shrink: 0; position: sticky; top: 0; height: calc(100vh - 120px); display: flex; flex-direction: column; overflow-y: auto; transition: width .2s cubic-bezier(.2,.8,.2,1); }
/* Collapsed state = the whole rail is the expand button: no separate expand button; hover uses an outer edge line + a slight background tint to hint clickability */
.today-v1 .today-body .day-rail.collapsed { cursor: pointer; transition: border-color .15s, background .15s, width .2s cubic-bezier(.2,.8,.2,1); }
.today-v1 .today-body .day-rail.collapsed:hover { border-color: var(--brand, #0f9d8f); background: var(--hover-bg, #fbfbfb); }
.day-rail.collapsed .dr-head, .day-rail.collapsed .dr-plan, .day-rail.collapsed .dr-blk, .day-rail.collapsed .dr-rail { display: none; }
.day-rail.collapsed .dr-track { flex: 0 0 auto; }
.day-rail.collapsed .dr-slot { min-height: 18px; padding: 1px 0; justify-content: center; flex: 0 0 auto; }
.day-rail.collapsed .dr-h { font-size: 8.5px; letter-spacing: -0.2px; pointer-events: none; }
.today-v1 .today-body .today-list { flex: 1; min-width: 0; }
/* —— Collapsed state = full-day miniature bar (design-final option 1): no shrunken 24-hour numbers; instead a focus-facts bar + current-time line + 5 reference ticks —— */
.today-v1 .today-body .day-rail.collapsed .dr-track { display: none; }
.day-rail.collapsed .dr-mini { display: block; cursor: pointer; }
.dr-mini { position: relative; flex: 1 1 auto; min-height: 480px; display: none; pointer-events: none; }
.dr-mini-rail { position: absolute; left: 24px; right: 8px; top: 0; bottom: 0; border-radius: 5px; background: var(--gray-bg, #f8f8f8); }
/* Mini segments: .dr-seg is position:absolute with left/right:0 and its positioned ancestor is
   .dr-mini-rail (not .dr-mini), so the 24/8 mini-rail inset already applies to segments — do NOT
   add left/right offsets here or segments would double-inset past the rail edge. */
.dr-mini .dr-seg { min-height: 2px; }
/* Reference ticks: only 00/06/12/18/24 are labeled; other times are read against the current-time line and focus segments */
.dr-mini-t { position: absolute; left: 0; width: 17px; text-align: right; font-style: normal; font-size: 8.5px; line-height: 1; color: var(--text-3, #6d7278); font-variant-numeric: tabular-nums; transform: translateY(-50%); }
.dr-mini-now { position: absolute; left: 22px; right: 6px; height: 2px; border-radius: 1px; background: var(--brand, #0f9d8f); transform: translateY(-1px); box-shadow: 0 0 0 2px var(--panel, #fff); }
.day-rail { background: var(--panel, #fff); border: 1px solid var(--line, #f3f3f3); border-radius: var(--radius-lg, 10px); padding: 14px 12px 16px; }
.day-rail .dr-head { display: flex; align-items: flex-start; gap: 6px; padding: 4px 6px 10px; border-bottom: 1px solid var(--line, #f3f3f3); flex-shrink: 0; cursor: pointer; border-radius: var(--radius-md, 8px); transition: background .15s; }
.day-rail.collapsed .dr-head:hover { background: var(--hover-bg, #fbfbfb); }
.day-rail .dr-head:focus-visible { outline: 2px solid var(--brand, #0f9d8f); outline-offset: -2px; }
.day-rail .dr-head__text { flex: 1; min-width: 0; }
/* Bare rail (no plan chip today): the column shrinks to the hour ticks, so the one-line hint
   would wrap; the header keeps the day label and the load badge only */
.day-rail.bare .dr-head__text > span:not(.dr-load-warn) { display: none; }
.day-rail.bare .dr-slot { padding-right: 0; }
.day-rail .dr-fold-ico { flex-shrink: 0; margin-top: 1px; color: var(--text-3, #6d7278); transition: color .15s; }
.day-rail.collapsed .dr-head:hover .dr-fold-ico { color: var(--brand, #0f9d8f); }
.day-rail .dr-head b { font-size: 13.5px; display: block; }
.day-rail .dr-head span { font-size: 11px; color: var(--text-3, #6d7278); line-height: 1.5; display: block; margin-top: 2px; }
/* Elastic timeline: with empty/few schedule entries the 24 slots split evenly to fill the available height; with many entries slots grow with content and scroll past one screen */
.day-rail .dr-track { flex: 1 1 auto; min-height: 480px; display: flex; flex-direction: column; }
/* Continuous fact axis: a single rail spans 0-24h, focus blocks are positioned by their real proportion of the day's minutes; hour rows give way on the left for the axis width */
.day-rail .dr-track { position: relative; }
.day-rail .dr-rail { position: absolute; left: 0; top: 0; bottom: 0; width: 10px; border-radius: 5px; background: var(--gray-bg, #f8f8f8); z-index: 1; }
.day-rail .dr-seg { position: absolute; left: 0; right: 0; background: var(--brand, #0f9d8f); min-height: 3px; cursor: pointer; z-index: 1; }
.day-rail .dr-seg:hover { filter: brightness(1.12); }
.day-rail .dr-seg.pd-is-dim { opacity: .3; }
/* Hovering a dragged task over a record segment: bold outline hints that dropping here re-corrects the link */
.day-rail .dr-seg.pd-is-over { outline: 2px solid var(--brand); outline-offset: 1px; filter: brightness(1.12); }
/* Fact lane reserved area: left padding = rail width 10px + 8px gap; planned content never intrudes into the fact track's territory */
.day-rail .dr-slot { display: flex; gap: 8px; align-items: flex-start; padding: 1px 0 1px 18px; min-height: 20px; flex: 1 0 auto; border-radius: 7px; }
/* Current-hour whole-block highlight (user-finalized: row-level; second round: whole block gets a plain weak background, drop the left bar — the bar made the highlight read as two elements; dashed form abandoned, dashes already belong to the drop-target language) */
.day-rail .dr-slot.now { background: color-mix(in srgb, var(--brand, #0f9d8f) 8%, transparent); }
.day-rail .dr-slot.over { background: var(--brand-light, #e2f4f1); }
/* Drop feedback (owner report 2026-12-05): the dashed outline on a 20px row was easy to miss.
   The rail itself switches to an accepting state, the hovered hour becomes a solid tinted band
   with its time label in brand colour, and a ghost chip names the task about to land there. */
.day-rail.armed { border-color: var(--brand); box-shadow: 0 0 0 3px var(--brand-focus-ring, rgba(15,157,143,.18)); }
.day-rail.armed .dr-head { border-bottom-color: var(--brand); }
.day-rail.armed .dr-head span { color: var(--brand-text); font-weight: 600; }
.day-rail .dr-slot.over { outline: 2px solid var(--brand); outline-offset: -2px; border-radius: 7px; }
.day-rail .dr-slot.over .dr-h { color: var(--brand-text); font-weight: 700; }
.day-rail .dr-drop-ghost { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; border: 1px solid var(--brand); background: var(--panel, #fff); color: var(--brand-text); border-radius: 6px; padding: 1px 6px; font-size: 10.5px; line-height: 1.5; }
.day-rail .dr-h { width: 34px; text-align: right; font-style: normal; font-size: 11.5px; color: var(--text-3, #6d7278); font-variant-numeric: tabular-nums; line-height: 18px; flex-shrink: 0; }
.day-rail .dr-h--now { color: var(--brand-text, #0a6f62); font-weight: 600; }
.day-rail .dr-cells { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
/* Plan-A shell language unification: plan chips drop the dashed border (no dashed-container language anywhere in the project); switched to solid pastel pills = same language as the date/difficulty pills on the right */
.day-rail .dr-plan { display: flex; align-items: center; gap: 6px; font-size: 10.5px; border: 1px solid transparent; background: color-mix(in srgb, var(--brand, #0f9d8f) 10%, transparent); color: var(--brand-text, #0a6f62); border-radius: 6px; padding: 2px 6px; cursor: grab; }
.day-rail .dr-plan-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Multi-instance badge: the Nth estimated pomodoro (one task can have multiple chips) */
.day-rail .dr-plan-seq { font-style: normal; margin-left: 4px; flex-shrink: 0; font-size: 9.5px; font-weight: 600; }
.day-rail .dr-plan-x { margin-left: auto; } /* Visuals (X shape/hover danger) are owned by the unified close-x system */
.day-rail .dr-plan-chk { width: 12px; height: 12px; flex-shrink: 0; border: 1.5px solid currentColor; border-radius: 50%; background: transparent; cursor: pointer; padding: 0; position: relative; opacity: .8; }
.day-rail .dr-plan-chk:hover { opacity: 1; background: var(--hover-bg, rgba(255,255,255,.35)); }
.day-rail .dr-plan-tom { border: 0; background: none; color: inherit; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; padding: 0; flex-shrink: 0; border-radius: 4px; opacity: .75; }
.day-rail .dr-plan-tom:hover, .day-rail .dr-plan-tom.pd-is-active { opacity: 1; background: color-mix(in srgb, var(--brand, #0f9d8f) 16%, transparent); }
/* Selected state (2026-09-02 second-round final): dropped solid brand teal + white text (white text clashed on dark backgrounds / white-block hover overlay was incoherent),
   switched to the pill's own language: "brand outline + 18% tint + bold" — same color family as the normal state with just more intensity, works in both light and dark themes */
.day-rail .dr-plan.pd-is-active { background: color-mix(in srgb, var(--brand, #0f9d8f) 18%, transparent); color: var(--brand-text, #0a6f62); border: 1px solid var(--brand, #0f9d8f); font-weight: 600; }
.day-rail .dr-plan.pd-is-dim { opacity: .35; }
/* Completed scheduling: filled check + strikethrough name; the block stays draggable — a plan's completion is a receipt, not a reason to delete (user-finalized) */
.day-rail .dr-plan.pd-is-done { opacity: .72; }
.day-rail .dr-plan .dr-plan-chk.done { background: var(--brand, #0f9d8f); opacity: 1; }
.day-rail .dr-plan.pd-is-done .dr-plan-name { text-decoration: line-through; }
.day-rail .dr-plan .dr-plan-name { cursor: pointer; }
.day-rail .td-tomcount, .td-tomcount { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--danger-strong, #d9534f); background: var(--danger-soft, #fef0f0); border-radius: 6px; padding: 1.5px 7px; font-variant-numeric: tabular-nums; }
/* Today capacity band: day = a budget sheet — denominator = total estimated tomatoes for today's + overdue incomplete, numerator = invested today */
/* Tomato ledger: progress pips (invested = solid brand color) + numeric ledger 2/4 — list item = unit of outcome, tomato = currency of work (design-final) */
.td-tom-pips { display: inline-flex; gap: 2px; align-items: center; }
.td-tom-pips i { width: 5px; height: 5px; border-radius: 50%; background: var(--line, #f3f3f3); }
.td-tom-pips i.done { background: var(--brand, #0f9d8f); }
.td-tom-n { font-weight: 600; }
/* Schedule-load warning pill (v0.2 loadWarn): amber = today's planned load above the threshold; tokens only (--warn), translucent tint adapts to both themes */
.day-rail .dr-load-warn { display: inline-flex; align-items: center; margin-top: 3px; font-size: 10.5px; font-weight: 600; color: var(--warn, #e6a23c); background: color-mix(in srgb, var(--warn, #e6a23c) 14%, transparent); border-radius: 6px; padding: 1.5px 7px; font-variant-numeric: tabular-nums; cursor: default; }
/* Entry card: unified correction panel for fact entries (single-click block / double-click or right-click empty rail to summon), minute-level editing */
.day-rail .dr-card-hint { font-size: 10.5px; color: var(--text-4, #c0c4cc); line-height: 1.5; }
.day-rail .dr-card { position: absolute; left: 18px; right: 6px; z-index: 30; background: var(--panel, #fff); border: 1px solid var(--line, #f3f3f3); border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,.14); padding: 10px 12px; display: flex; flex-direction: column; gap: 7px; font-size: 11px; }
.day-rail .dr-card > b { font-size: 12px; padding-right: 18px; }
.day-rail .dr-card-x { position: absolute; top: 8px; right: 8px; }
.day-rail .dr-card-row { display: flex; align-items: center; gap: 8px; min-height: 24px; }
.day-rail .dr-card-row > span { width: 60px; flex-shrink: 0; color: var(--text-2, #606266); font-size: 11px; }
.day-rail .dr-card-row .el-time-picker, .day-rail .dr-card-row .el-input-number, .day-rail .dr-card-row .el-select { flex: 1; min-width: 0; }
.day-rail .dr-card-row em { font-style: normal; color: var(--text-3, #6d7278); }
.day-rail .dr-card-btns { display: flex; gap: 8px; margin-top: 2px; }
.day-rail .dr-card-btns button { flex: 1; border: 0; border-radius: 6px; padding: 4px 0; font: inherit; cursor: pointer; }
.day-rail .dr-card-save { background: var(--brand, #0f9d8f); color: var(--brand-contrast, #fff); }
.day-rail .dr-card-save:hover { filter: brightness(1.1); }
.day-rail .dr-card-del { background: var(--danger-soft, #fef0f0); color: var(--danger-strong, #d9534f); }
.day-rail .dr-card-del:hover { background: var(--danger-strong, #d9534f); color: var(--brand-contrast, #fff); }
/* Cross-highlight: list row of the task hovered on the fact lane (brand left accent, same visual family as seg outline) */
.today-v1 .td-item.pd-hoverlink { box-shadow: inset 3px 0 0 var(--brand, #0f9d8f); background: var(--hover-bg, #fbfbfb); }
.today-v1 .pd-task-item { padding-top: 9px; padding-bottom: 9px; }
.today-v1 .pd-task-item .td-check { border-radius: 50%; width: 19px; height: 19px; }
.today-v1 .pd-task-item .pd-task-title { font-size: 14.5px; }
`
