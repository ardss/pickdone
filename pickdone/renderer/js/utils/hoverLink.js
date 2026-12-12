/**
 * W62 F1 (render-layer perf) — cross-highlight without the global store write amplification.
 *
 * Before: hovering a DayRail fact segment / plan chip committed ui/setHoverTask, and every
 * mounted TodoItem row derived its `pd-hoverlink` class from that SHARED store field, so
 * sweeping along the timeline re-rendered every mounted row per hover step. Now: rows keep the
 * highlight as LOCAL state (data `hoverLink`) and register themselves here; only the rows whose
 * flag actually flips re-render. DayRail still commits ui/setHoverTask for its own dim classes
 * and calls broadcastHoverTask to drive the rows — visible behavior unchanged.
 */

const rowsByTaskId = new Map() // taskId -> Set<TodoItem instance>
let lastHoverId = ''

/** TodoItem mounted / rebind: register the row and sync it to the current hover id. */
export function registerHoverRow (comp) {
  const key = comp && comp.todo && comp.todo.taskId
  if (key == null) return
  let set = rowsByTaskId.get(key)
  if (!set) { set = new Set(); rowsByTaskId.set(key, set) }
  set.add(comp)
  comp.hoverLink = lastHoverId === key
}

/** TodoItem beforeUnmount / rebind: drop the row; empty buckets are pruned. */
export function unregisterHoverRow (comp) {
  const key = comp && comp.todo && comp.todo.taskId
  if (key == null) return
  const set = rowsByTaskId.get(key)
  if (!set) return
  set.delete(comp)
  if (!set.size) rowsByTaskId.delete(key)
}

/** DayRail hover source of truth: flip only the rows whose highlight state changes. */
export function broadcastHoverTask (id) {
  id = id || ''
  const prev = lastHoverId
  lastHoverId = id
  if (prev === id) return
  const flip = (key, active) => {
    const set = rowsByTaskId.get(key)
    if (!set) return
    for (const c of set) if (c.hoverLink !== active) c.hoverLink = active
  }
  flip(prev, false)
  if (id) flip(id, true)
}

/** Test isolation: drop all registrations and the last hover id. */
export function resetHoverLinkForTest () {
  rowsByTaskId.clear()
  lastHoverId = ''
}
