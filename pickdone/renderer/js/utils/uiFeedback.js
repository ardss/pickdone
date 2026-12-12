/** UI feedback helpers extracted from main.js (structure-size ratchet):
 *  - installToastBelowChrome: ElMessage wrapper dropping every default toast 64px so it lands
 *    below the chrome (UX walk 2026-10-12); type shortcuts + closeAll preserved.
 *  - playFallbackBeep: [d21-A10] two-oscillator local chime when a reminder audio file is
 *    missing/unplayable — the reminder stays audible. No new IPC, no assets. */
export function installToastBelowChrome (ElementPlus, app) {
  const _epMessage = ElementPlus.ElMessage
  function toastBelowChrome (opts, ctx) {
    const o = typeof opts === 'string' ? { message: opts } : { ...(opts || {}) }
    if (o.offset == null) o.offset = 64
    return _epMessage(o, ctx)
  }
  for (const k of ['success', 'warning', 'info', 'error']) {
    toastBelowChrome[k] = (opts, ctx) =>
      toastBelowChrome(typeof opts === 'string' ? { message: opts, type: k } : { ...(opts || {}), type: k }, ctx)
  }
  toastBelowChrome.closeAll = _epMessage.closeAll
  app.config.globalProperties.$message = toastBelowChrome
  return toastBelowChrome
}

export function playFallbackBeep () {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const t0 = ctx.currentTime
    ;[880, 660].forEach((freq, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.08, t0 + i * 0.15)
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.15 + 0.12)
      osc.connect(gain).connect(ctx.destination)
      osc.start(t0 + i * 0.15)
      osc.stop(t0 + i * 0.15 + 0.13)
    })
    setTimeout(() => { try { ctx.close() } catch { /* already closed */ } }, 500)
  } catch (e) { /* no audio available — nothing further to do */ }
}
