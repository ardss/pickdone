/**
 * Holds every timer the code under test arms, so a test can end by cancelling what is still
 * pending instead of sleeping until a debounce has fired.
 *
 *   const timers = trackPendingTimers()
 *   afterEach(() => timers.clearAll())
 *
 * Install it after the module under test is imported but before it arms anything: the module
 * looks `setTimeout` up on the global object each time it calls it, so timers it arms later go
 * through here. `uninstall` restores the original functions.
 */
export function trackPendingTimers () {
  const set = globalThis.setTimeout
  const clear = globalThis.clearTimeout
  const pending = new Set()
  globalThis.setTimeout = (fn, ms, ...args) => {
    const id = set(() => { pending.delete(id); fn(...args) }, ms)
    pending.add(id)
    return id
  }
  globalThis.clearTimeout = id => { pending.delete(id); clear(id) }
  return {
    clearAll () { for (const id of pending) clear(id); pending.clear() },
    get size () { return pending.size },
    uninstall () { globalThis.setTimeout = set; globalThis.clearTimeout = clear }
  }
}
