// PickDone capture extension — page duration extractor.
//
// `extractPageDuration` is injected into the ACTIVE TAB with chrome.scripting.executeScript
// ({ world: 'MAIN' }) so it can read page JS state (ytInitialPlayerResponse,
// __INITIAL_STATE__). It must therefore stay a SELF-CONTAINED function: no imports, no
// closure references, and defensive against every single lookup — a page that hides or
// reshapes any of these fields must yield null, never a throw.
//
// Lookup order (first hit wins):
//   1. YouTube  window.ytInitialPlayerResponse.videoDetails.lengthSeconds (string seconds)
//   2. JSON-LD  <script type="application/ld+json"> VideoObject duration/timeRequired (ISO 8601)
//   3. Bilibili window.__INITIAL_STATE__.videoData.duration (seconds)
//   4. Meta     meta[property=video:duration] / meta[itemprop=duration] / meta[name=duration]
//               (plain seconds or ISO 8601, e.g. Douyin share pages)
//   5. DOM      first <video> element .duration (media element fallback)
//
// Returns the duration in whole seconds (rounded up, min 1) or null.

export function extractPageDuration (scope) {
  const w = scope || globalThis

  function toSeconds (value) {
    try {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return Math.max(1, Math.ceil(value))
      }
      if (typeof value !== 'string') return null
      const trimmed = value.trim()
      if (!trimmed) return null
      if (/^\d+(\.\d+)?$/.test(trimmed)) {
        const n = Number(trimmed)
        return n > 0 ? Math.max(1, Math.ceil(n)) : null
      }
      // ISO 8601 duration, e.g. PT90S / PT4M13S / PT1H2M30S (the T and P are optional-ish)
      const m = trimmed.replace(/^P/i, '').replace(/^T/i, '')
        .match(/^(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i)
      if (!m || (!m[1] && !m[2] && !m[3])) return null
      const total = (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0)
      return total > 0 ? Math.max(1, Math.ceil(total)) : null
    } catch {
      return null
    }
  }

  function firstPositive (...values) {
    for (const v of values) {
      const s = toSeconds(v)
      if (s != null) return s
    }
    return null
  }

  try {
    // 1. YouTube player response
    try {
      const details = w.ytInitialPlayerResponse && w.ytInitialPlayerResponse.videoDetails
      const s = toSeconds(details && details.lengthSeconds)
      if (s != null) return s
    } catch { /* keep looking */ }

    // 2. JSON-LD VideoObject blocks
    try {
      const scripts = w.document
        ? w.document.querySelectorAll('script[type="application/ld+json"]')
        : []
      for (const el of scripts || []) {
        let data
        try {
          data = JSON.parse(el.textContent || '')
        } catch { /* malformed ld+json: skip */ }
        const items = Array.isArray(data) ? data : [data]
        for (const item of items) {
          if (!item || typeof item !== 'object') continue
          const types = Array.isArray(item['@type']) ? item['@type'] : [item['@type']]
          if (!types.some(t => typeof t === 'string' && /VideoObject/i.test(t))) continue
          const s = firstPositive(item.duration, item.timeRequired)
          if (s != null) return s
        }
      }
    } catch { /* keep looking */ }

    // 3. Bilibili initial state
    try {
      const state = w.__INITIAL_STATE__
      const s = toSeconds(state && state.videoData && state.videoData.duration)
      if (s != null) return s
    } catch { /* keep looking */ }

    // 4. Duration meta tags (Douyin share pages and friends)
    try {
      const doc = w.document
      if (doc && typeof doc.querySelector === 'function') {
        for (const sel of [
          'meta[property="video:duration"]',
          'meta[itemprop="duration"]',
          'meta[name="duration"]'
        ]) {
          const el = doc.querySelector(sel)
          if (!el) continue
          const s = toSeconds(el.content)
          if (s != null) return s
        }
      }
    } catch { /* keep looking */ }

    // 5. Any <video> media element already buffered by the player
    try {
      const doc = w.document
      if (doc && typeof doc.querySelector === 'function') {
        const video = doc.querySelector('video')
        const s = video ? toSeconds(video.duration) : null
        if (s != null) return s
      }
    } catch { /* keep looking */ }
  } catch {
    return null
  }
  return null
}
