/** Small pure helpers for SettingsModal — extracted (structure-size ratchet). */

/** Restore the last-open settings tab; unknown/corrupt values fall back to 'general'. */
export function restoreSettingsTab () {
  let tab0 = 'general'
  try { tab0 = localStorage.getItem('settingsTab') || 'general' } catch (e) { /* privacy mode etc. */ }
  return ['general', 'appearance', 'calendar', 'shortcuts', 'tomato', 'ai', 'sync', 'cross', 'capture', 'data', 'about'].indexOf(tab0) >= 0 ? tab0 : 'general'
}

/** Human label for a custom white-noise entry: file: URLs show the decoded file name,
 *  local: entries show the picked name (or a generic fallback). */
export function customAudioLabel (audio, fallback) {
  const f = audio || ''
  if (f.startsWith('file:')) return decodeURIComponent(f.slice(5))
  if (f.startsWith('local:')) return fallback
  return ''
}

/** Replay onboarding: clear the tour ledger and run the FULL hands-on first journey
 *  (onboardingTours.runJourney — seeds a sample task, then walks create -> pick -> drag ->
 *  focus -> done). NOT a today-page spotlight: the journey's first stage has no visible UI
 *  until the user creates a task (live-verified 2026-10-22, journey audit). */
export function replayOnboarding (ctx) {
  import('../../utils/onboardingTours.js').then(m => {
    m.resetToursSeen()
    ctx.$store.commit('ui/toggleSettings', false)
    ctx.$router.push('/todo-list/today').catch(() => {})
    setTimeout(() => m.runJourney(true), 600)
  })
}
