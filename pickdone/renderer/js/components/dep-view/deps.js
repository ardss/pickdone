/** DepView dependency-edge pure helpers — extracted from DepView.vue (structure-size ratchet).
 *  FS 语义与 store/todo.js 的 isTaskReady 同源;parsePredecessors 单源在 utils/core.js. */
import { dayjs, FMT, parsePredecessors } from '../../utils/core.js'

/** Blocking (uncompleted) prerequisites of `t`, first 3, shaped for the "等谁" chips. */
export function missingDeps (t, byId) {
  return parse(t.predecessors, byId)
    .filter(x => x.p && !x.p.complete)
    .slice(0, 3)
    .map(x => ({ id: x.id, name: x.p.taskContent || x.id }))
}

/** Total count of blocking (uncompleted) prerequisites. */
export function missingCount (t, byId) {
  return parse(t.predecessors, byId).filter(x => x.p && !x.p.complete).length
}

/** Cycle check for "prereq becomes a prerequisite of target": walks the FULL live list (allLiveById),
 *  not the in-scope subset — a cross-project predecessor chain bypassed the byId lookups and
 *  silently skipped a real cycle ([A14 fix]). */
export function createsCycle (target, prereqId, byId) {
  const seen = {}
  const stack = [prereqId]
  while (stack.length) {
    const id = stack.pop()
    if (id === target.taskId) return true
    if (seen[id]) continue
    seen[id] = true
    const p = byId[id]
    if (p) parse(p.predecessors, byId).forEach(x => stack.push(x.id))
  }
  return false
}

function parse (predecessors, byId) {
  return parsePredecessors(predecessors).map(id => ({ id, p: byId[id] }))
}

/** Project header aggregation (milestone / deadline / progress) — moved verbatim from
 *  DepView.vue projectInfo (structure-size ratchet). [w27] today0 must be the reactive store
 *  timestamp: a bare dayjs() had no dep and froze overdue/today past midnight. */
export function projectHeaderInfo ({ cat, meta, list, msList, today0, t }) {
  const done = list.filter(x => x.complete).length
  const total = list.length
  const future = msList.filter(m => m.date >= today0)
  const next = future[0] || null
  const idx = next ? msList.indexOf(next) : msList.length - 1
  const dl = meta.deadline || 0
  return {
    name: cat ? cat.categoryName : '',
    color: cat ? cat.categoryColor : 'var(--brand)',
    msTitle: next ? next.title : '',
    msIndex: Math.max(0, idx),
    msState: next ? (next.date === today0 ? 'today' : 'future') : 'none',
    msDateLabel: next ? dayjs(next.date).format(FMT.cnDate) : '',
    deadline: dl,
    dlLabel: dl ? dayjs(dl).format(FMT.cnDate) : '',
    dlOver: !!dl && dl < today0,
    pct: total ? Math.round(done / total * 100) : 0,
    progressLabel: t('statsA.DepView.progress', { done, total })
  }
}
