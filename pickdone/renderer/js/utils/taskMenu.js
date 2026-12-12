/**
 * Unified task context-menu builder: all views (card / four-quadrant / timeline / calendar / todo box / filter) share one action set,
 * trimmed per view capability via caps (e.g. views without sorting don't get move-up/move-down items).
 * Inline action semantics all go through the unified utils-layer exits: deleteWithUndo (includes repeating-task confirmation) / tomato attach.
 */
import { dayjs, FMT } from './core.js'
import { FOCUS_MAX_MINUTES } from '../../../shared/limits.mjs'
import { deleteWithUndo, moveWithUndo } from './confirm.js'
import { crossDayMovePatch, crossDayRevertPatch } from './crossDayMove.js'
import { toggleCompleteWithUndo } from './completeAction.js'

/** [w36 F1] shared same-task/same-day focus-overlap guard (sibling of TaskAccountModal's
 *  overlapsExisting, message statsE.w7.accountTimeOverlap): two focus records of the same task
 *  on the same day (dateKey) may not book overlapping focus intervals. Works on RAW
 *  tomatoRecordList rows (endTime/focusDuration/focusTaskId/dateKey); selfId excludes the row
 *  being edited (manual-add paths pass null). Returns true when any overlap exists. */
export function overlapsTaskDayRecord (records, { dayKey, taskId, startTs, endTs, selfId = null }) {
  if (taskId == null || !dayKey) return false
  return (records || []).some(r => {
    if (!r || r.tomatoId === selfId) return false
    if (r.focusTaskId !== taskId || r.dateKey !== dayKey) return false
    const rDur = (Number(r.focusDuration) || 0) * 60000
    const rEnd = Number(r.endTime) || 0
    const rStart = rEnd - rDur
    return startTs < rEnd && rStart < endTs
  })
}

/**
 * @param {Object} vm component instance (needs $t/$store/$message)
 * @param {Object} t task object (the raw record in the store)
 * @param {Object} [caps] capability switches: { edit, complete, move, tomato, copy, del }, all on by default
 */
export function buildTaskMenu (vm, t, caps = {}, extra = []) {
  const c = { edit: true, complete: true, move: true, tomato: true, copy: true, del: true, recycle: false, winbind: false, ...caps }
  // recycle view passes rows with t.delete=true: skip the soft-delete guard; menu items come entirely from extra (restore/purge)
  if (!t || (t.delete && !c.recycle)) return []
  const raw = () => vm.$store.state.todo.todoList.find(x => x.taskId === t.taskId) || t
  const items = []
  if (c.edit) {
    items.push({ icon: 'edit', label: vm.$t('statsE.TodoItem.openEditor'), fn: () => vm.$store.commit('ui/openEdit', raw()) })
  }
  if (c.complete) {
    items.push({
      icon: 'check',
      label: t.complete ? vm.$t('statsE.TodoItem.markIncomplete') : vm.$t('statsJ.TodoItem.markDone'),
      fn: () => toggleCompleteWithUndo({ store: vm.$store, message: vm.$message, todo: raw(), announce: m => vm.$announce && vm.$announce(m) })
    })
  }
  // [c-wave 20261013] 已完成任务不再提供"移到今天/推迟到明天":与番茄项的 !t.complete 守卫、
  // TodoItem 行内 moveUp/moveDown 的 !complete 守卫同型——对完成态行移动日期语义上无意义
  if (c.move && !t.complete) {
    // Same semantics as TodoItem.moveDay: the target day lands on todoTime (dayStart derived by updateTodoFields);
    // [maint-0925 A1] the patch itself comes from crossDayMovePatch — the same single source as the
    // drag path — so a 14:30 schedule keeps its 14:30 and reminderTime/reminderExtra follow the new
    // day instead of being orphaned on the old one (the hand-written { todoTime: target } patch
    // rewrote only todoTime and silently dropped everything else).
    // menu click = explicit operation, must carry the 5s undo toast (same layer as row-inline moveDay; drag stays silent by design)
    const move = (offset) => {
      const cur = raw()
      // [w18] base prefers the task's own dayStart (same fix as TodoItem.moveDay): a PURE-DATE task
      // (dayStart in the future, no todoTime) used to be Math.max-pulled back to tomorrow on
      // "postpone", because the base defaulted to bare today and ignored the scheduled date.
      const base = cur.dayStart
        ? dayjs(cur.dayStart).startOf('day')
        : (cur.todoTime ? dayjs(cur.todoTime) : dayjs().startOf('day'))
      const target = offset === 0
        ? +dayjs().startOf('day')
        : Math.max(+dayjs().add(offset, 'day').startOf('day'), +base.add(offset, 'day').startOf('day'))
      const startOf = ts => +dayjs(ts).startOf('day')
      const patch = crossDayMovePatch(cur, target, startOf)
      const revertPatch = crossDayRevertPatch(cur, patch)
      moveWithUndo(vm, {
        // [D17-DOM4] honest copy: same rationale as TodoItem.moveDay — the postpone target is
        // max(today+1, base+1); announce the real destination date instead of a flat "tomorrow"
        label: vm.$t(offset === 0 ? 'statsJ.TodoItem.movedToToday' : 'statsJ.TodoItem.movedTo', { d: dayjs(target).format(FMT.cnDate) }),
        apply: () => vm.$store.dispatch('todo/updateTodoFields', { taskId: cur.taskId, patch: { ...patch, status: 'update' } }),
        revert: () => vm.$store.dispatch('todo/updateTodoFields', { taskId: cur.taskId, patch: { ...revertPatch, status: 'update' } })
      })
    }
    items.push({ icon: 'calendar', label: vm.$t('statsE.TodoItem.moveToToday'), fn: () => move(0) })
    items.push({ icon: 'clock', label: vm.$t('statsE.TodoItem.postponeToTomorrow'), fn: () => move(1) })
  }
  if (c.tomato && !t.complete) {
    items.push({
      // D6 (P3 2026-10-22): 'timer' — it shared 'clock' with postpone-to-tomorrow above, two
      // different actions under one glyph in the same menu
      icon: 'timer',
      label: vm.$t('statsE.TodoItem.togglePomodoroFocus'),
      fn: () => {
        const st = vm.$store.state.tomato
        const attach = st.attachTodo && st.attachTodo.taskId === t.taskId ? null : t.taskId
        vm.$store.dispatch('tomato/attach', attach)
      }
    })
  }
  if (c.tomato) {
    // One-step backfill (user feedback: "actual" in the panel is read-only, missed focus needs an entry point) — creates a real record already linked to this task; actual tomatoes +1 and reconcilable on the timeline
    const backfill = (min) => {
      const cur = raw()
      // clamp 1..600 = the DB-layer single source (db.js _recToRow clamps 600): a renderer-side cap of 240 used to
      // silently drop the tail of any focus longer than 4h on next reload
      const min2 = Math.max(1, Math.min(FOCUS_MAX_MINUTES, min))
      const startTs = Math.max(+dayjs().startOf('day'), Date.now() - min2 * 60000)
      // [w29 P3] when the 00:00 clamp fired (backfilling more minutes than have elapsed since
      // midnight), the raw startTs+min2 landed in the FUTURE: dateKey (derived from endTime) and
      // the timeline slot both sat ahead of now. Clamp the end to now too — the record always
      // reads as already-elapsed time; the DB keeps the user's requested focusDuration either way.
      const endTime = Math.min(startTs + min2 * 60000, Date.now())
      // [W87 F1] when the midnight clamp fired, the real [startTs, endTime] window is SHORTER than
      // the requested min2 — booking min2 as focusDuration inflated stats/timeline with phantom
      // minutes past the wall clock. Book the focus from the actual clamped window instead.
      const focusMin = endTime < startTs + min2 * 60000
        ? Math.max(1, Math.round((endTime - startTs) / 60000))
        : min2
      // [w36 F1] same-task/same-day overlap guard (sibling of TaskAccountModal): a backfill must
      // not book minutes this task's ledger already covers on this day
      if (overlapsTaskDayRecord(vm.$store.state.tomato && vm.$store.state.tomato.tomatoRecordList, {
        dayKey: dayjs(endTime).format(FMT.date), taskId: cur.taskId, startTs, endTs: endTime
      })) {
        vm.$message.error(vm.$t('statsE.w7.accountTimeOverlap'))
        return
      }
      // [w25 P2] random tail: two backfills of the SAME duration for the SAME task in the same
      // minute are legitimate (the startTs clamp pulls both to today's 00:00 after midnight, so
      // startTs+min2+taskId all coincide) — the idempotent id shape let tomatoAppendMany's
      // ON CONFLICT DO UPDATE silently overwrite the first ledger row. Salted the same way as
      // DayRail.vue saveEntry / TaskAccountModal (same-mint collision family, third entry point).
      vm.$store.commit('tomato/addRecord', {
        tomatoId: 'tmt_m_' + startTs + '_' + min2 + '_' + String(cur.taskId || 'free') + Math.random().toString(36).slice(2, 7),
        endTime,
        // dateKey derives from endTime: the DB layer unconditionally re-derives it from endTime (tomatoAppendMany /
        // tomatoUpdateById), so deriving from startTs here split the two across midnight backfills
        dateKey: dayjs(endTime).format(FMT.date),
        focus: cur.taskContent || '', focusTaskId: cur.taskId, focusDuration: focusMin, rest: 0, restDuration: 0,
        succeed: true, status: 'local', manual: true
      })
      vm.$message.success(vm.$t('statsJ.TodoItem.backfilled', { n: focusMin, name: cur.taskContent || vm.$t('statsJ.TodoItem.untitled') }))
    }
    items.push({
      // D6 (P3 2026-10-22): was 'timer' — the pomodoro item above now owns that glyph, the
      // manual-backfill entry moves to 'plus' (in the AppIcon set)
      icon: 'plus',
      label: vm.$t('statsG.DayRail.manualAdd'),
      fn: () => {
        vm.$prompt(vm.$t('statsG.DayRail.manualPrompt'), vm.$t('statsG.DayRail.manualAdd'), {
          inputValue: '25',
          // [W89 F1] /^[1-9]\d{0,2}$/ — the old \d{1,3} accepted "0", and backfill's
          // Math.max(1, ·) clamp then booked a 1-minute phantom focus for a zero input.
          // Zero is rejected at the prompt itself; the >FOCUS_MAX_MINUTES over-cap warning
          // below stays the explicit guard for 601..999 input.
          inputPattern: /^[1-9]\d{0,2}$/,
          inputErrorMessage: vm.$t('statsG.DayRail.manualInvalid')
        }).then(({ value }) => {
          const n = parseInt(value, 10)
          // [maint-0925 A14] a silent clamp dropped the tail of any focus longer than the cap;
          // over-limit input now gets an explicit rejection toast instead
          if (n > FOCUS_MAX_MINUTES) {
            vm.$message.warning(vm.$t('statsG.DayRail.manualInvalid'))
            return
          }
          backfill(n)
        }).catch(() => {})
      }
    })
  }
  // [win-bind T8] workspace rows appear only for tasks WITH at least one bound entry, and only in
  // views that opted in via caps.winbind (scope freeze: TodoItem today/list rows; other views
  // unchanged). One row opens the whole workspace (several windows/pages), one clears it.
  // Defensive module read: stub stores in unit tests may not register the winbind module.
  if (c.winbind) {
    const wb = vm.$store.state.winbind
    const wbOwn = (wb && wb.bindings && wb.bindings[t.taskId]) || null
    const wbEntries = Array.isArray(wbOwn) ? wbOwn : []
    if (wbEntries.length) {
      items.push({
        icon: 'locate',
        label: vm.$t('statsJ.winbind.activateMenu', { n: wbEntries.length }),
        fn: () => vm.$store.dispatch('winbind/activate', { taskId: t.taskId })
      })
      items.push({
        icon: 'x',
        label: vm.$t('statsJ.winbind.unbindMenu'),
        fn: () => vm.$store.dispatch('winbind/unbind', { taskId: t.taskId })
      })
    }
  }
  if (c.copy) {
    items.push({
      icon: 'copy',
      label: vm.$t('statsE.TodoItem.copyTitleDesc'),
      fn: async () => {
        // Clipboard API can reject (focus loss / permission denial); surface it instead of an unhandled rejection — same guard as TodoItem.vue's twin implementation
        try {
          await navigator.clipboard.writeText((t.taskContent || '') + '\n' + (t.taskDescribe || ''))
          vm.$message.success(vm.$t('statsE.TodoItem.copiedMsg'))
        } catch {
          vm.$message.error(vm.$t('statsE.TodoItem.copyFailMsg'))
        }
      }
    })
  }
  if (c.del) {
    items.push({ sep: true })
    items.push({ icon: 'trash', label: vm.$t('statsE.TodoItem.moveToRecycleBin'), danger: true, fn: () => deleteWithUndo(vm, vm.$store, raw()) })
  }
  if (extra.length && items.length) items.push({ sep: true })
  items.push(...extra)
  return items
}

/** Generic @contextmenu handler for view rows: builds the menu and opens it */
export function taskContextMenu (vm, t, e, caps, extra) {
  e.preventDefault()
  const items = buildTaskMenu(vm, t, caps, extra)
  if (!items.length) return
  vm.$store.commit('ui/openMenu', { x: e.clientX + 2, y: e.clientY + 2, items })
}
