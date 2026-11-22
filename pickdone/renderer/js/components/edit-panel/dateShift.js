/** EditPanel date→reminder re-anchoring pure computation — extracted from EditPanel.vue
 *  applyDate (structure-size ratchet). No component state; takes the task snapshot `e`.
 *  [B13] offsets/extra die with the main reminder: zeroing the reminder while keeping
 *  reminderOffsets let stale offsets silently revive the next time a reminder was set.
 *  Multiple reminders: extra absolute reminders shift by the same number of days when the
 *  date changes (keeping their own time of day), otherwise they would all become past dates
 *  after a date change. */
import { dayjs } from '../../utils/core.js'

export function computeDateChange (e, ts) {
  const oldDay = e.dateTs ? dayjs(e.dateTs).startOf('day') : null
  let remind = e.remindTs
  let offsetsCleared = false
  if (e.remindTs && ts) {
    const t = dayjs(e.remindTs)
    remind = dayjs(ts).hour(t.hour()).minute(t.minute()).valueOf()
  } else if (!ts) {
    remind = 0
    offsetsCleared = true
  }
  const extras = Array.isArray(e.reminderExtra) ? e.reminderExtra : []
  let next = extras
  if (extras.length && ts && oldDay) {
    const shift = dayjs(ts).startOf('day').diff(oldDay, 'day')
    if (shift) next = extras.map(x => dayjs(x).add(shift, 'day').valueOf())
  }
  if (offsetsCleared) next = []
  return { remind, next, offsetsCleared }
}
