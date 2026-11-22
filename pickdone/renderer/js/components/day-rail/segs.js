/** DayRail fact-lane segment geometry — extracted from DayRail.vue's railSegs computed
 *  (structure-size ratchet). Pure loop; the component injects colors/tips/axis mapping.
 *  Positioning doctrine: focus blocks sit on the whole continuous axis by their real proportion
 *  of the day's 1440 minutes (undistorted by slot compression); the record window intersects
 *  the selected day (dateKey is unified to the endTime day, so cross-midnight records must be
 *  intersected, not bucketed — 2026-09-04 二轮深审 P1). */

export function buildRailSegs ({ records, base, axisPx, railCollapsed, segY, colorOf, tipOf }) {
  const segs = []
  const dayStart = Number(base) || 0
  const dayEnd = dayStart + 1440 * 60000
  for (const r of (records || [])) {
    const rend = Number(r.endTime) || 0
    const rdur = Number(r.focusDuration || 0)
    if (!rend || !rdur) continue
    const rstart = rend - rdur * 60000
    if (rstart >= dayEnd || rend <= dayStart) continue
    // Tomato atomic block: success = full focus + rest duration (standard 25+5=30); give-up has no rest, only the actual focus segment is drawn
    const end = Number(r.endTime) || 0
    const dur = Number(r.focusDuration || 0)
    const abandoned = r.succeed === false
    const rest = abandoned ? 0 : Number(r.restDuration || 0)
    const startTs = end - dur * 60000
    const blockEndTs = end + rest * 60000
    const segColor = colorOf(r, abandoned)
    const tip = tipOf(r, startTs, blockEndTs, abandoned)
    const startMin = (startTs - base) / 60000
    const endMin = (blockEndTs - base) / 60000
    const from = Math.max(0, Math.min(startMin, 1440))
    const to = Math.max(0, Math.min(endMin, 1440))
    if (to <= from) continue
    if (!axisPx) {
      // Collapsed mini rail = whole-day proportional container, positioned by 1440-minute percentages.
      // [w18] continue, not return: the old in-loop return stopped after the FIRST record — the collapsed rail rendered only one focus block per day
      if (railCollapsed) {
        segs.push({
          style: { top: (from / 1440 * 100) + '%', height: Math.max(0.2, (to - from) / 1440 * 100) + '%', background: segColor },
          tip, taskId: r.focusTaskId, tomatoId: r.tomatoId
        })
        continue
      }
      return segs // Expanded state not yet measured; re-rendered by the watcher/timer after measurement
    }
    const yFrom = segY(from)
    const yTo = segY(to)
    segs.push({
      style: { top: yFrom + 'px', height: Math.max(3, yTo - yFrom) + 'px', background: segColor },
      tip, taskId: r.focusTaskId, tomatoId: r.tomatoId
    })
  }
  return segs
}
