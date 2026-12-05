/** Sidebar nav visibility gates (pure, unit-tested; consumed by SideNav's filteredNavOrder).
 *  Two-layer doctrine for the experimental surface: the developer-mode master switch AND the
 *  module's own switch must both be on (today-x only).
 *  [pd20 lane B 2026-11-07] Projects GRADUATED off the master gate: it rides its own switch
 *  alone and DEFAULT_SETTINGS ships showProjectsModule=true, so new users see the entry from a
 *  cold start. Existing blobs that persist showProjectsModule:false keep it hidden (an explicit
 *  preference is never overridden). The 2026-09-10 revert verdict covered the module while it
 *  was still raw; the pd20 cycle hardened ProjectView/overview/work-handoff, so the entry is a
 *  first-class surface now.
 *  [pd20 promotion 2026-12-04] The dependency view (showDepsModule) and work episodes
 *  (workEpisode) graduated the same way — own switch alone, defaults ON, no developerMode
 *  requirement. They never rode THIS sidebar list (their entry points are the Today view-mode
 *  segment, the project deps tab, the EditPanel sections and the project handoff); their gates
 *  live in TodayView/ProjectView/EditPanel and were lifted there in the same promotion.
 *  [settings-ux lane B 2026-12-04] Habit tracking (showHabitModule) PROMOTED off the master
 *  gate as well: cross-platform habit sync is complete, so the sidebar entry rides its own
 *  switch alone. DEFAULT_SETTINGS keeps showHabitModule=false (an opt-in Feature toggle in
 *  General → Features) so the entry stays out of the sidebar for users who do not use habits;
 *  an explicit stored value is never overridden. TodayX is unchanged: still the two-layer gate.
 *  Note: shared/settings-manifest.mjs (main-side mirror) defaults are kept in lockstep on each
 *  graduation — renderer's DEFAULT_SETTINGS wins on load, and renderer/js is this lane's boundary. */

export function visibleNavRoutes (st, order) {
  const s = st || {}
  let list = order
  if (!s.developerMode || s.showTodayXModule !== true) list = list.filter(n => n !== 'todo-list-today-x')
  if (!s.showHabitModule) list = list.filter(n => n !== 'todo-list-habit')
  if (!s.showProjectsModule) list = list.filter(n => n !== 'todo-list-projects')
  return list
}
