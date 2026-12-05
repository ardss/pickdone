/** DayRail progressive rail fold (2026-09-03 用户定稿) — extracted from DayRail.vue mounted
 *  (structure-size ratchet). Window <1140px auto-collapses the drawer (the date strip needs
 *  614px single-line; worst case with the drawer open fits at 1140); widening back to >=1140
 *  restores the pre-fold preference. A manual collapse (_railAutoFolded=false) is never
 *  undone on widen. Returns a dispose function for beforeUnmount. */
export function watchRailWidth (ctx, setRailCollapsed) {
  const mql = window.matchMedia('(max-width: 1139px)')
  const onChange = e => {
    if (e.matches) {
      if (!ctx.railCollapsed) { ctx._railAutoFolded = true; setRailCollapsed(true) }
    } else if (ctx._railAutoFolded && ctx.railCollapsed) {
      ctx._railAutoFolded = false
      setRailCollapsed(false)
    }
  }
  if (mql.matches && !ctx.railCollapsed) { ctx._railAutoFolded = true; setRailCollapsed(true) }
  if (mql.addEventListener) mql.addEventListener('change', onChange)
  else mql.addListener(onChange)
  return () => {
    if (mql.removeEventListener) mql.removeEventListener('change', onChange)
    else mql.removeListener(onChange)
  }
}
