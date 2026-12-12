/** DepView canvas layout — pure functions extracted from DepView.vue (structure-size ratchet).
 *  Auto-layout doctrine (user feedback 2026-09-07: the naive depth-grid looked messy):
 *  1) lane = topological depth; 2) order inside each lane by barycenter of already-placed
 *  neighbours (two passes, left→right then right→left) so wires cross as little as possible;
 *  3) y stacks by the card's REAL measured height + gap; 4) each lane is vertically centered
 *  against the tallest lane, keeping predecessors roughly level with their dependents. */

/** Topological-depth bucketing: column i holds tasks whose longest prerequisite chain (inside
 *  the scope) has length i. Cycle-safe via a visiting set (cycles are rejected at the store
 *  write; here we only avoid infinite recursion). `predsOf` maps a task to its in-scope
 *  predecessor ids (already filtered by the caller). */
export function buildDepthBuckets (list, predsOf) {
  const byId = {}
  for (let i = 0; i < list.length; i++) byId[list[i].taskId] = list[i]
  const memo = {}
  const visiting = {}
  const depthOf = (t) => {
    if (memo[t.taskId] != null) return memo[t.taskId]
    if (visiting[t.taskId]) return 0 // cycle: rejected at store write; here just avoid infinite loop
    visiting[t.taskId] = true
    const preds = predsOf(t)
    let l = 0
    for (let k = 0; k < preds.length; k++) l = Math.max(l, depthOf(byId[preds[k]]) + 1)
    visiting[t.taskId] = false
    memo[t.taskId] = l
    return l
  }
  const buckets = []
  for (let j = 0; j < list.length; j++) {
    const t = list[j]
    const l = depthOf(t)
    ;(buckets[l] = buckets[l] || []).push(t)
  }
  return buckets
}

/** Barycenter ordering, two passes (forward by predecessor average row, backward by successor
 *  average row — the backward pass must use successors or it would undo the forward pass).
 *  Cards with no placed neighbours keep their relative order (stable, excluded from the numeric
 *  comparison); both passes sort ascending by average row. `order` is an array of lanes (arrays
 *  of task ids); returns a NEW order array. */
export function barycenterOrder (order0, predsOf) {
  const byLane = {}
  order0.forEach((lane, li) => lane.forEach(id => { byLane[id] = li }))
  const succsOf = {}
  for (const id0 in predsOf) {
    if (!succsOf[id0]) succsOf[id0] = []
    for (let p0 = 0; p0 < predsOf[id0].length; p0++) {
      const up = predsOf[id0][p0]
      if (!succsOf[up]) succsOf[up] = []
      succsOf[up].push(id0)
    }
  }
  const order = order0.map(lane => lane.slice())
  for (let pass = 0; pass < 2; pass++) {
    const seq = pass === 0 ? order : order.slice().reverse()
    for (let s = 0; s < seq.length; s++) {
      const laneArr = seq[s]
      if (!laneArr || !laneArr.length) continue
      const li = order.indexOf(laneArr) // backward pass walks a reversed copy; write back via real index
      if (li < 0) continue
      const nbsOf = pass === 0 ? predsOf : succsOf
      const avgOf = function (id) {
        const nbs = nbsOf[id] || []
        const ys = []
        for (let k = 0; k < nbs.length; k++) {
          const at = order[byLane[nbs[k]]].indexOf(nbs[k])
          if (at >= 0) ys.push(at)
        }
        return ys.length ? ys.reduce(function (a, b) { return a + b }, 0) / ys.length : null
      }
      order[li] = laneArr
        .map(function (id, idx) { return { id, idx, avg: avgOf(id) } })
        .sort(function (a, b) {
          if (a.avg == null && b.avg == null) return a.idx - b.idx
          if (a.avg == null) return 1
          if (b.avg == null) return -1
          return a.avg - b.avg
        })
        .map(function (x) { return x.id })
    }
  }
  return order
}

/** Grid placement: x = lane column, y stacks by measured card height + gap, then each lane is
 *  vertically centered against the tallest lane (predecessors and dependents end up roughly
 *  level, so wires come out shorter and flatter). `heights` maps id → measured px (fallback 84). */
export function placeLanes (order, heights) {
  const CARD_W = 236, GAP_X = 24, GAP_Y = 20, TOP = 20, LEFT = 24
  const map = {}
  const laneHeight = []
  for (let li2 = 0; li2 < order.length; li2++) {
    let y = TOP
    for (let j = 0; j < order[li2].length; j++) {
      const h = heights[order[li2][j]] || 84
      map[order[li2][j]] = { x: LEFT + li2 * (CARD_W + GAP_X), y: Math.round(y), h }
      y += h + GAP_Y
    }
    laneHeight[li2] = y - TOP - GAP_Y
  }
  const maxLane = Math.max.apply(null, laneHeight.concat([0]))
  // 各层垂直居中:前置与依赖大致等高,连线更短更平
  for (let li3 = 0; li3 < order.length; li3++) {
    const offset = Math.round((maxLane - laneHeight[li3]) / 2)
    if (offset > 0) for (let j2 = 0; j2 < order[li3].length; j2++) {
      const id2 = order[li3][j2]
      map[id2].y += offset
    }
  }
  for (const k2 in map) delete map[k2].h
  return map
}

/** Wire geometry: for each in-scope task, one cubic bezier per in-scope prerequisite, from the
 *  prerequisite card's right edge to the dependent card's left edge (vertical midpoint). The
 *  control-point offset keeps wires short and flat. `posByTid` maps taskId → DOMRect (track-
 *  relative math applied here); tasks without placed endpoints are skipped. */
export function buildWirePaths (posByTid, wrect, tasks, parsePreds) {
  const wires = []
  for (const t of tasks) {
    const preds = parsePreds(t.predecessors)
    const to = posByTid[t.taskId]
    if (!to) continue
    for (const pid of preds) {
      const from = posByTid[pid]
      if (!from) continue
      const x1 = from.right - wrect.left
      const y1 = from.top - wrect.top + from.height / 2
      const x2 = to.left - wrect.left
      const y2 = to.top - wrect.top + to.height / 2
      const dx = Math.max(24, Math.abs(x2 - x1) / 2)
      wires.push({ d: 'M' + x1 + ',' + y1 + ' C' + (x1 + dx) + ',' + y1 + ' ' + (x2 - dx) + ',' + y2 + ' ' + x2 + ',' + y2 })
    }
  }
  return wires
}
