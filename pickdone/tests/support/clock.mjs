/**
 * Clock determinism helper — the one rule for "today" inside tests.
 *
 * A real-clock `new Date()` evaluated near midnight makes "today" shift by a day between a
 * module-top-level evaluation and an assertion that runs after 00:00 — a flake across midnight
 * and time zones.
 *
 * Rule: every "today" is anchored at local NOON (12:00 local time) — noon has a 12-hour margin
 * to either midnight boundary, the smallest misalignment window for a process that survives
 * across midnight. Midnight values (aligned with the store's dayStart) are derived by zeroing a
 * noon value to 00:00. Companion rule: TZ is injected externally at node start (UTC and
 * Asia/Shanghai must give identical results — that is this domain's regression bar); never
 * change TZ inside the process (POSIX/Win32 differ on when it takes effect).
 *
 * Usage:
 *   const today0 = todayMidnightMs()      // instead of (() => { const d = new Date(); d.setHours(0,0,0,0); return +d })()
 *   const key  = dayKeyOf()               // 'YYYY-MM-DD' (local time), instead of dayKey(new Date())
 *   const past = dayKeyOf(-14)            // relative day offset
 */
export function todayNoon (offsetDays = 0) {
  const d = new Date()
  d.setHours(12, 0, 0, 0)
  if (offsetDays) d.setDate(d.getDate() + offsetDays)
  return d
}

export function todayMidnight (offsetDays = 0) {
  const d = todayNoon(offsetDays)
  d.setHours(0, 0, 0, 0)
  return d
}

export function todayMidnightMs (offsetDays = 0) {
  return +todayMidnight(offsetDays)
}

export function dayKeyOf (offsetDays = 0) {
  const d = todayNoon(offsetDays)
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}
