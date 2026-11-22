/**
 * EditPanel repeat orchestration — extracted from EditPanel.vue (maint/dw-arch 2026-09-24, D1 knife 3).
 *
 * Pure move, zero behavior change: functions take the component as `ctx` and read/write the same
 * state (e/repeatCount) through it. askRepeatEdit/askRepeatDelete open the shared repeat modals via
 * the ui store; repeatGroupInfo keeps its stale-response race guard (task id captured before the
 * await, applied only if the panel still shows that task — see d5-ui-fixes anchor test).
 */
import { isRepeatTask } from '../../utils/confirm.js'

export function askRepeatEdit (ctx) { ctx.$store.commit('ui/askRepeatEdit', ctx.e.taskId) }
export function askRepeatDelete (ctx) { ctx.$store.commit('ui/askRepeatDelete', ctx.e.taskId) }

export async function repeatGroupInfo (ctx) {
  // [W41-F1] shared isRepeatTask predicate: the legacy repeatId==='null' string sentinel is not
  // a repeat — the old bare truthy check fired the group query (and exposed repeat UI) for
  // plain tasks from old libraries, contradicting the list row.
  if (!isRepeatTask(ctx.e)) { ctx.repeatCount = 0; return }
  try {
    // Capture the task id before the await: if the panel switches to another task while the
    // query is in flight, the stale result must not overwrite the new task's repeat count
    const taskId = ctx.e.taskId
    const rows = await window.todoAPI.dbCall('queryTodos', { deleted: 0, repeatId: ctx.e.repeatId })
    if (ctx.e && ctx.e.taskId === taskId) ctx.repeatCount = rows.length
  } catch (err) {
    // P2 fix (2026-09-25): the silent catch left repeatCount showing the PREVIOUS task's group
    // count. Reset and warn — a failed query must not render a wrong repeat count.
    // [A14 residual fix] null (rendered as an em-dash placeholder) instead of 0: with repeatId
    // still set the query failure is UNKNOWN, and "Repeat · 0 time(s)" stated a wrong count as fact.
    console.warn('[edit-panel] repeatGroupInfo query failed:', err && err.message ? err.message : err)
    ctx.repeatCount = null
  }
}
