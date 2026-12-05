/* Dependency-graph helpers extracted from store/todo.js (2026-09-15 size-ratchet split).
 * FS semantics: a task is ready only when all predecessors are complete; wouldCycle is the
 * write-time DFS cycle guard (the CLI mirrors this helper — they share no code by design). */
import { parsePredecessors } from './core.js'

// ---- Task dependencies (own-switch gated since the pd20 promotion; no developerMode requirement) ----
// predecessors: JSON array of predecessor taskId strings, stored in a TEXT column (same pattern as subtasks)
// FS semantics: a task is ready only when all of its predecessors are complete. Write-time DFS cycle guard — both renderer store and CLI
// mirror this helper (they bypass each other and share no code).
// parsePredecessors lives in utils/core.js (shared with DepView)
function wouldCycle (list, taskId, newPreds) {
  const byId = {}
  for (const t of list) { if (!t.delete) byId[t.taskId] = t }
  byId[taskId] = Object.assign({}, byId[taskId] || { taskId }, { predecessors: JSON.stringify(newPreds) })
  const done = {}
  const visiting = {}
  const walk = id => {
    if (done[id]) return false
    if (visiting[id]) return true
    visiting[id] = true
    const t = byId[id]
    if (t) {
      for (const p of parsePredecessors(t.predecessors)) {
        if (byId[p] && walk(p)) return true
      }
    }
    visiting[id] = false; done[id] = true
    return false
  }
  return walk(taskId)
}
/** `pre` (optional) lets a caller that already parsed the whole list reuse its work:
 *  byId — a prebuilt id→row map (only !delete rows, same rule as the local build);
 *  predsOf — t => parsed predecessors for t (avoids re-parsing per candidate).
 *  The 2-arg signature is unchanged for every existing caller. */
function isTaskReady (list, t, pre) {
  const preds = (pre && pre.predsOf) ? pre.predsOf(t) : parsePredecessors(t.predecessors)
  if (!preds.length) return true
  let byId
  if (pre && pre.byId) { byId = pre.byId } else {
    byId = {}
    for (const x of list) { if (!x.delete) byId[x.taskId] = x }
  }
  return preds.every(pid => { const p = byId[pid]; return !p || p.complete })
}

export { wouldCycle, isTaskReady }
