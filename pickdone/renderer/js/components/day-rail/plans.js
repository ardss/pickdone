/** DayRail plan-chip pure helpers — extracted from DayRail.vue (structure-size ratchet).
 *  Chip ids / shape migration / day-bucket mutations: no component state, no DOM. */

/* Stable per-instance id: selection/drag-move/delete all anchor to that specific chip, not the taskId */
export function planUid () { return 'pl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7) }

/* [F7 P3] same-ms drops could mint a duplicate planUid and the db-plan-ops upsert would then rewrite an unrelated chip; dedup against loaded chip ids, extend randomness after 5 rolls */
export function uniquePlanUid (usedIds) {
  for (let i = 0; i < 5; i++) {
    const id = planUid()
    if (!usedIds.has(id)) return id
  }
  return planUid() + Math.random().toString(36).slice(2, 9)
}

/* mm validity: a time string starting with a two-digit 00-23 hour (e.g. "15:00"/"09:30"); invalid entries are dropped outright to keep ghost data from persisting forever */
export function validPlanMm (mm) { return typeof mm === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(mm) }

/* Three-generation format migration: string (one task one slot) → string array → instance objects {mm,id}; both restore paths (LS and DB meta) must go through here */
export function migratePlansShape (d) {
  if (!d || typeof d !== 'object') return {}
  for (const day of Object.values(d)) {
    if (!day || typeof day !== 'object') continue
    for (const k of Object.keys(day)) {
      if (typeof day[k] === 'string') day[k] = [day[k]]
      if (Array.isArray(day[k])) {
        day[k] = day[k]
          .map(e => {
            const mm = typeof e === 'string' ? e : (e && e.mm)
            if (!validPlanMm(mm)) return null
            return { mm, id: (e && typeof e === 'object' && e.id) || planUid() }
          })
          .filter(Boolean)
      } else delete day[k]
    }
  }
  return d
}

/* [F7 P3] a fresh chip must not reuse a loaded chip id (the upsert would rewrite it):
 * collect every chip id already present in the plans map. */
export function collectUsedPlanIds (plans) {
  const usedIds = new Set()
  for (const dayPlansMap of Object.values(plans)) {
    for (const chips of Object.values(dayPlansMap || {})) {
      if (Array.isArray(chips)) chips.forEach(c => { if (c && c.id) usedIds.add(c.id) })
    }
  }
  return usedIds
}

/* Today's plans -> bucketed by hour [{taskId, mm, planId, idx, count, name, done}]; multiple
 * instances per task = multiple estimated pomodoros. `t` is the translate function (name of
 * deleted tasks). */
export function bucketPlansByHour (dayMap, todoList, t) {
  const map = {}
  for (const [taskId, arr] of Object.entries(dayMap || {})) {
    const list = Array.isArray(arr) ? arr : []
    const task = (todoList || []).find(x => x.taskId === taskId)
    list.forEach((e, idx) => {
      const h = parseInt(String(e.mm).split(':')[0], 10)
      if (isNaN(h)) return
      if (!map[h]) map[h] = []
      map[h].push({ taskId, mm: e.mm, planId: e.id, idx, count: list.length, name: task ? task.taskContent : t('statsG.DayRail.planDeleted'), done: !!(task && task.complete) })
    })
  }
  return map
}

/* Apply a rail drop to the local plans map (optimistic UI). Returns the list of DB ops to run:
 * [{ op: 'updateChip', planId, day, mm }] or [{ op: 'addChips', chips: [...] }].
 * [W54 F1] in-rail chip drag resolves the slot by planId (a stale drag-time idx replaced the
 * wrong chip after an async reload reordered the array). */
export function applyDropToPlans (plans, dayKey, taskId, mm, move, usedIds) {
  const day = plans[dayKey] || (plans[dayKey] = {})
  const ops = []
  if (move && move.taskId === taskId && Array.isArray(day[taskId])) {
    const i = day[taskId].findIndex(c => c && c.id === move.planId)
    if (i >= 0) day[taskId].splice(i, 1, { mm, id: move.planId }) /* In-rail chip drag = move that instance (id unchanged) */
    ops.push({ op: 'updateChip', planId: move.planId, day: dayKey, mm })
  } else if (Array.isArray(day[taskId])) {
    const id = uniquePlanUid(usedIds)
    day[taskId].push({ mm, id }) /* Second drop = append */
    ops.push({ op: 'addChips', chips: [{ taskId, day: dayKey, mm, id }] })
  } else {
    const id = uniquePlanUid(usedIds)
    day[taskId] = [{ mm, id }]
    ops.push({ op: 'addChips', chips: [{ taskId, day: dayKey, mm, id }] })
  }
  return ops
}

/* Prune keep-window key set: [-7d, +366d] (call-site contract: keep the past week plus the
 * ~1-year reachable future horizon) via the shared localDayKey with calendar day stepping
 * routed through dayShift (todayBounds) — NOT a second Date#setDate stepper and NOT
 * n*86400000 ms arithmetic. The loop's `-i` fold turns the [-7,+366] counter into that window. */
export function collectPruneKeepKeys (now, localDayKey, dayShift) {
  const keep = new Set()
  for (let i = -366; i <= 7; i++) keep.add(localDayKey(dayShift(now, -i)))
  return keep
}

/* Drop expired plan buckets in place; returns true when anything was removed. */
export function prunePlansInPlace (plans, keep) {
  let dirty = false
  for (const k of Object.keys(plans)) {
    if (!keep.has(k)) { delete plans[k]; dirty = true }
  }
  return dirty
}
