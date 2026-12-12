/**
 * Stats/day-bounds ops extracted verbatim from db.js (structure-size ratchet). Pure relocation:
 * db.js keeps thin delegates in OPS (`statsByDay: (...a) => statsOps.statsByDay(db, ...a)` and a
 * `_dayBounds` delegate preserving the internal op surface), so db.call behavior is unchanged.
 */
const dayjs = require('dayjs')
// utc plugin: provides .utcOffset(n) — an explicit-offset render (dayjs core formats in the
// machine-local timezone only, which is exactly the split this module must avoid vs the SQL).
dayjs.extend(require('dayjs/plugin/utc'))

// Per-day task total/completed counts (by due date), plus completion counts by "completion day" (unaffected by due date)
// scheduledDay stores millisecond timestamps; callers may pass a YYYYMMDD integer (CLI), uniformly converted to a millisecond range
exports._dayBounds = ({ from, to }) => {
  // W68 F2 #3 (2026-11-19): a 12-digit YYYYMMDDHHmm value (202611140930 ≈ 2.03e11) falls inside
// the 1e11 epoch-ms band but is a calendar stamp — taking the ms shortcut bound it to 1973 and
// produced silently empty stats. When a band value ALSO parses as a plausible
// YYYYMMDDHHmm slice (year 1900-2100, valid month/day/hour/minute), treat it as a date and fall
// through to the strict YYYYMMDD path below; genuinely non-date-shaped band values keep the ms
// shortcut, so real 1973-1976 epoch-ms stamps and every modern timestamp are unaffected.
const looksLikeYYYYMMDDHHmm = s => {
  if (!/^\d{12}$/.test(s)) return false
  const y = +s.slice(0, 4); const mo = +s.slice(4, 6); const d = +s.slice(6, 8)
  const hh = +s.slice(8, 10); const mi = +s.slice(10, 12)
  return y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && hh <= 23 && mi <= 59
}
const conv = v => {
    if (v == null) return null
    if (v >= 1e11 && !(v < 2.1e11 && looksLikeYYYYMMDDHHmm(String(v)))) return v // already in milliseconds
    const s = String(v)
    const y = +s.slice(0, 4); const mo = +s.slice(4, 6); const d = +s.slice(6, 8)
    // F2/H2: digit-slicing a 9-11 digit Unix-seconds value (e.g. 1758000000) yields a
    // "valid but wrong" date (year 1757, month 00) that is NOT NaN and silently poisons stats.
    // Validate the sliced calendar fields; anything outside month 1-12 / day 1-31 is a USAGE error.
    if (!(mo >= 1 && mo <= 12) || !(d >= 1 && d <= 31)) {
      throw new Error('[TodoDB] _dayBounds: ' + v + ' is not a parseable date (YYYYMMDD slices to month ' + mo + ', day ' + d + '), refusing to run BETWEEN a bogus range')
    }
    // W8 fix (2026-10-25): the range check alone admits non-existent dates — 20260231 passes
    // (month 2, day 31) but new Date(2026, 1, 31) silently rolls over to Mar 3, so stats for
    // "February" quietly drifted into March. Round-trip validation (same approach as
    // shared/repeat-core.mjs lunarToSolar): reject any (y, mo, d) that dayjs does not reproduce.
    const cand = dayjs(new Date(y, mo - 1, d))
    if (cand.date() !== d || cand.month() + 1 !== mo) {
      throw new Error('[TodoDB] _dayBounds: ' + v + ' is not a valid calendar date (month ' + mo + ' day ' + d + ' does not exist), refusing to silently drift the range')
    }
    return new Date(y, mo - 1, d).getTime()
  }
  const f = conv(from)
  const t = conv(to)
  // F2 2026-09-15:new Date('垃圾').getTime()=NaN 可通过 == null 检查,SQL BETWEEN NaN 绑定成 NULL
  // → 静默恒空统计(CLI stats 场景下"空结果"比报错更骗人)。NaN = 调用方传了无法解析的日期,USAGE 错误如实上抛。
  for (const [name, v] of [['from', f], ['to', t]]) {
    if (v != null && Number.isNaN(v)) throw new Error('[TodoDB] _dayBounds: ' + name + ' is not a parseable date, refusing to run BETWEEN NaN (silent empty stats)')
  }
  // 终点=to 当日本地日末:用 dayjs 加一天再减 1ms,夏令时切换日(23/25h)不错位 1 小时(2026-09-05 终审 P2;固定 +86400000 只对中国时区成立)
  return [f == null ? null : f, t == null ? null : +dayjs(t).add(1, 'day').startOf('day') - 1]
}

exports.statsByDay = (db, { from, to }) => {
  const [f, t] = exports._dayBounds({ from, to })
  // P2 2026-09-17: null bounds used to bind SQL BETWEEN NULL → silently always-empty, unlike
  // tomatoByDay which substitutes open-ended sentinels. scheduledDay is a millisecond timestamp;
  // 0 / 8.64e15 bracket every representable day (same sentinel semantics as tomatoByDay's
  // '0000-00-00'/'9999-99-99'). The completion-day keys are YYYYMMDD integers: 0 / 99991231.
  const fLo = f == null ? 0 : f
  const tHi = t == null ? 8640000000000000 : t
  // B12 (P3 2026-09-24) planned 口径对齐渲染端 metrics.js windowCounts:
  //   ds = dayStart || (todoTime ? startOf(todoTime).day : 0) —— 纯 todoTime(无 scheduledDay)任务
  // 也要计入当日 planned。旧行集只按 scheduledDay 分组,这类任务从所有统计里消失。
  // 候选集 = scheduledDay 落界 OR (scheduledDay=0 且 scheduledAt 落界);时刻→当日的换算在 JS 侧用
  // dayjs startOf('day')(本地时区正确;SQL strftime/julianday 的 UTC 取整在非 UTC 时区错日)。
  // scheduledAt is the row column for the app-shape todoTime (see db-rows.rowToTodo).
  const raw = db.prepare(`SELECT scheduledDay dsRaw, scheduledAt, SUM(complete) done, COUNT(*) total FROM todos
    WHERE deleted=0 AND ((scheduledDay BETWEEN ? AND ?) OR (scheduledDay = 0 AND scheduledAt BETWEEN ? AND ?))
    GROUP BY scheduledDay, scheduledAt`).all(fLo, tHi, fLo, tHi)
  const byDay = new Map()
  for (const r of raw) {
    const ds = r.dsRaw || (r.scheduledAt ? +dayjs(r.scheduledAt).startOf('day') : 0)
    if (!ds) continue
    const cur = byDay.get(ds) || { ds, done: 0, total: 0 }
    cur.done += r.done || 0
    cur.total += r.total || 0
    byDay.set(ds, cur)
  }
  const rows = [...byDay.values()].sort((a, b) => a.ds - b.ds)
  // W35 (P3 2026-11-04): ONE day-bounds caliber for the whole function. The planned side above
  // buckets by MACHINE-LOCAL dayjs startOf('day') over the fLo..tHi millisecond window, while
  // the completion side used to pin its day keys to +8 via utcOffset(480) — two calibers in one
  // function. On a +8 machine they coincide (behavior unchanged); on any other machine a
  // completion in the machine-local 0am..(+8 offset) window landed on the PREVIOUS +8 day, so
  // "done" was attributed to a day whose "planned" bucket did not contain it (mis-dayed stats).
  // The completion rows are now selected by the SAME fLo..tHi millisecond bounds as planned and
  // bucketed in JS by the SAME machine-local dayjs startOf('day') → identical convention by
  // construction. (SQL strftime cannot render machine-local days portably — the sqlite CRT TZ
  // split that forced the explicit '+8 hours' in the first place — so the bucketing moves to
  // JS, next to the planned bucketing that already does this correctly.)
  // P3 2026-09-23 完成日口径对齐(与渲染端 metrics.js doneTsOf 一致): completedAt=0 的历史/异常完成行
  // 按 updateTime 兜底落日 — 旧行 `completedAt > 0` 把这类行从所有完成日统计里永久剔除,App 侧却计入
  // W96 F2 (documented hazard, KNOWN CALIBER DECISION): the completedAt=0 → updatedAt fallback
  // means a LEGACY row's completion DAY follows every subsequent edit — each edit re-stamps
  // updatedAt, so the row migrates to the edit's day in these stats ("edit-follows" hazard).
  // Accepted as a known caliber trade-off for legacy/abnormal rows, not a bug to silently change.
  // W57 F2: the completion side keeps the FULL-MILLISECOND caliber like the planned side — the old
  // SQL `/1000` integer division truncated the completion timestamp to whole seconds, a W35-caliber
  // split point (sub-second completions lost their ms before the JS day bucketing).
  const doneRaw = db.prepare(`SELECT COALESCE(NULLIF(completedAt,0), updatedAt)/1000.0 AS doneS, COUNT(*) n
    FROM todos
    WHERE deleted=0 AND complete=1 AND COALESCE(NULLIF(completedAt,0), updatedAt) > 0
      AND COALESCE(NULLIF(completedAt,0), updatedAt) BETWEEN ? AND ?
    GROUP BY doneS`).all(fLo, tHi)
  const doneMap = new Map()
  for (const r of doneRaw) {
    const ds = Number(dayjs(r.doneS * 1000).startOf('day').format('YYYYMMDD'))
    const cur = doneMap.get(ds) || { ds, n: 0 }
    cur.n += r.n || 0
    doneMap.set(ds, cur)
  }
  const doneByCompletionDay = [...doneMap.values()].sort((a, b) => a.ds - b.ds)
  return { rows, doneByCompletionDay }
}

// 真实专注账:聚合 tomato_records 行表按 dateKey 求和(2026-09-04 起账本唯一事实源=行表,不再读 meta blob);
// 旧实现查 todos.focusMinutes(=预计番茄)导致"补录的专注在 stats 里恒为 0/缺天"
exports.tomatoByDay = (db, { from, to }) => {
  const [f, t] = exports._dayBounds({ from, to })
  const fKey = f == null ? null : dayjs(f).format('YYYY-MM-DD')
  const tKey = t == null ? null : dayjs(t).format('YYYY-MM-DD')
  // 2026-09-04 根修:账本迁 tomato_records 行表后聚合一跳完成
  // succeed=1 only: abandoned pomodoros are not focus time — same filter as the renderer's StatisticsView
  const rows = db.prepare(`SELECT dateKey ds, SUM(focusDuration) focus FROM tomato_records
    WHERE succeed = 1 AND deleted = 0 AND dateKey BETWEEN ? AND ? GROUP BY dateKey`).all(
      fKey ? fKey : '0000-00-00', tKey ? tKey : '9999-99-99')
  return rows.map(r => ({ ds: r.ds, focus: r.focus || 0 }))
}
