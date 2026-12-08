/**
 * CI wait budget for the live-UI journeys.
 *
 * Journey try-counts are sized on an idle developer machine (10-15 × 400-500ms ≈ 4-7s). On a
 * shared CI runner the interaction pool competes with other work for the cores, and a journey
 * that spawns a SECOND Electron on top of the pool instance needs roughly 2-3× longer for the
 * same paint — so on CI the budget is scaled instead of the waits being rewritten.
 *
 * This scales the TRY COUNT, never the assertion: a genuinely broken flow still exhausts the
 * budget and fails with the same message. Nothing changes off CI (factor 1).
 */
export const waitFactor = () => (process.env.CI ? 3 : 1)

/** Scale a try-count budget for the machine we are on. */
export const waitTries = n => n * waitFactor()
