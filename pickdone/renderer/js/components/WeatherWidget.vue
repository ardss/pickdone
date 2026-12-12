<template>

  <div class="weather-widget" :class="{ 'is-loading': loading, 'is-stale': stale }" v-if="enabled"
       role="button" tabindex="0" :title="widgetTitle"
       @click="refresh" @keydown="onActivateKey">
    <span class="w-icon">{{icon}}</span>
    <span class="w-temp">{{ temp !== null ? temp + '°' : (loading ? '…' : '--') }}</span>
    <span class="w-desc" v-if="error">{{error}}</span>
    <span class="w-desc" v-else>{{desc}}</span>
    <!-- D6-F8: after the final retry failure the cached temp is stale — dim it and show an explicit
         refresh affordance instead of silently presenting hours-old data as current -->
    <span v-if="stale" class="w-stale-chip" aria-live="polite">{{ $t('statsD.WeatherWidget.staleChip') }} ⟳</span>
    <!-- [D19] honest labeling: the Beijing fallback must not present itself as the user's located city -->
    <span v-if="locUnavailable" class="w-stale-chip" aria-live="polite">{{ $t('statsD.WeatherWidget.locFallback') }}</span>
    <!-- City outline sits next to the city name (user-finalized), not occupying the widget's leftmost position -->
    <svg v-if="shape" class="w-shape" :viewBox="shape.vb" aria-hidden="true">
      <path :d="shape.d"/>
    </svg>
    <span class="w-city" v-if="city">{{city}}</span>
  </div>
</template>

<script lang="ts">
/** Weather widget -- Open-Meteo, free without a key; city = province/city cascade selection in Settings, IP-based location if left empty. Works only when enabled in Settings.
 *  City outline mini icon: fetches the boundary polygon once from OSM Nominatim (free, no key), simplifies it to an outline, and caches locally per city,
 *  rendered as a 26px SVG stroked icon. Refresh = click anywhere on the widget.
 *
 *  Stability contract (user-finalized in the 2026-08-29 release review, fixing "this top block is unstable"):
 *  1. When enabled, the shell always stays mounted -- loading/failure no longer unmounts the component (the old v-if unmount caused sidebar collapse jitter);
 *  2. The last successful result is cached persistently (localStorage weatherCache), showing cached data at startup then refreshing in the background;
 *  3. All fetches time out at 8s (AbortController); on failure the old data is kept and an error state shown;
 *  4. Auto-refresh every 30 minutes (timer cleaned up in beforeUnmount). */

// Values are i18n key tail segments (statsD.WeatherWidget.wmo*), resolved with $t at render time
const WMO = {
  0: 'wmo0', 1: 'wmo1', 2: 'wmo2', 3: 'wmo3',
  45: 'wmo45', 48: 'wmo48',
  51: 'wmo51', 53: 'wmo53', 55: 'wmo55',
  61: 'wmo61', 63: 'wmo63', 65: 'wmo65',
  71: 'wmo71', 73: 'wmo73', 75: 'wmo75',
  80: 'wmo80', 81: 'wmo81', 82: 'wmo82',
  95: 'wmo95', 96: 'wmo96', 99: 'wmo99'
}
const ICON = {
  0: '☀', 1: '🌤', 2: '⛅', 3: '☁',
  45: '🌫', 48: '🌫',
  51: '🌦', 53: '🌧', 55: '🌧',
  61: '🌧', 63: '🌧', 65: '⛈',
  71: '🌨', 73: '🌨', 75: '❄',
  80: '🌦', 81: '🌧', 82: '⛈',
  95: '⛈', 96: '⛈', 99: '⛈'
}

const CACHE_KEY = 'weatherCache'
const FETCH_TIMEOUT = 8000
const AUTO_REFRESH_MS = 30 * 60 * 1000
// Negative-result cache TTL for city-outline lookups: a Nominatim miss is remembered for 1 hour so the
// 30-minute auto-refresh does not re-fire up to 3 variant requests per refresh for cities with no boundary
const SHAPE_MISS_TTL_MS = 60 * 60 * 1000
// [Fault-16] cap on persisted city outlines: geoShape-v2-<city> entries used to accumulate forever
// (every city ever viewed stays in localStorage for the app's lifetime). Keep the most recent ones.
const SHAPE_CACHE_MAX = 40

// [d12-fixes] pure-start
/** [Fault-16] Pure eviction planner: given the stored shape-cache entries ({key, at}), return the
 *  keys to delete so at most `max` newest entries remain. Exported via the pure block for tests. */
function planShapeCacheEviction (entries, max = SHAPE_CACHE_MAX) {
  const sorted = [...entries].filter(e => e && e.key).sort((a, b) => (b.at || 0) - (a.at || 0))
  return sorted.slice(max).map(e => e.key)
}
// [d12-fixes] pure-end

/** [Fault-16] Enforce the cap after a write: enumerate geoShape-v2-* keys, parse their stored
 *  {at, shape} wrapper (legacy raw-shape entries sort last), delete the oldest overflow. */
function pruneShapeCache () {
  try {
    const entries = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key || !key.startsWith('geoShape-v2-')) continue
      let at = 0
      try {
        const parsed = JSON.parse(localStorage.getItem(key))
        if (parsed && typeof parsed === 'object' && parsed.at) at = +parsed.at
      } catch { /* legacy/garbage entry: treat as oldest */ }
      entries.push({ key, at })
    }
    for (const key of planShapeCacheEviction(entries)) {
      try { localStorage.removeItem(key) } catch {}
    }
    // [fix 2026-10-09] sweep EXPIRED geoShapeMiss-<name> negative-cache entries too — they were
    // only read against SHAPE_MISS_TTL_MS but never removed, so every never-resolving city
    // leaked one key into localStorage forever. Backward iteration: removing key i cannot
    // shift indices below it. Value is a plain ms timestamp (see loadShape's miss write).
    const nowMs = Date.now()
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (!key || !key.startsWith('geoShapeMiss-')) continue
      const missAt = +localStorage.getItem(key)
      if (missAt && nowMs - missAt >= SHAPE_MISS_TTL_MS) {
        try { localStorage.removeItem(key) } catch {}
      }
    }
  } catch { /* localStorage unavailable — nothing to prune */ }
}

import { lookupCity, geocodeOnline } from '../utils/cnCities.js'
import { roleButtonActivate } from '../utils/roleButtonKey.js'
import CITY_SHAPES from '../utils/city-shapes-data.js'

/** fetch with timeout (AbortController) */
function fetchWithTimeout (url, ms = FETCH_TIMEOUT) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), ms)
  return fetch(url, { signal: ac.signal }).finally(() => clearTimeout(timer))
}

/** Outline simplification: sample points from the first GeoJSON ring, compressed to within ~60 points (enough at icon size) */
function ringToPath (ring) {
  const step = Math.max(1, Math.ceil(ring.length / 60))
  const pts = []
  for (let i = 0; i < ring.length; i += step) pts.push(ring[i])
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity
  for (const [x, y] of pts) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y) }
  // Normalize to 0 0 60 60: the scale factor must subtract the padding on both sides, otherwise a shape spanning full width/height
  // would reach 63 and be clipped by the viewBox (showing as the outline's lower/right half being cut off); Y is flipped because geographic Y points up
  const PAD = 3
  const span = Math.max(maxX - minX, maxY - minY) || 1
  const k = (60 - PAD * 2) / span
  const d = pts.map(([x, y], i) => {
    const nx = ((x - minX) * k + PAD).toFixed(2)
    const ny = (60 - PAD - (y - minY) * k).toFixed(2)
    return (i ? 'L' : 'M') + nx + ' ' + ny
  }).join('') + 'Z'
  return { d, vb: '0 0 60 60' }
}

/** Extract the largest ring from the Nominatim boundary GeoJSON and simplify it -> { d, vb } */
function geojsonToShape (gj) {
  let ring = null
  const g = gj.geometry || gj
  if (g.type === 'Polygon') ring = g.coordinates[0]
  else if (g.type === 'MultiPolygon') {
    let best = 0
    for (const poly of g.coordinates) {
      if (poly[0].length > best) { best = poly[0].length; ring = poly[0] }
    }
  }
  if (!ring || ring.length < 8) return null
  return ringToPath(ring)
}

/** City outline: built-in China dataset first (zero network, mainland-reliable) -> local cache -> Nominatim online fallback
 *  (Nominatim is DNS-poisoned on mainland networks but reachable from US/EU, so overseas cities resolve there) */
async function loadShape (city) {
  const now = Date.now()
  for (const name of cityVariants(city)) {
    // World city keys are lowercase English names, so do a lowercase fallback (sources may be "New York"/"New York City" etc. with mixed casing)
    const builtin = CITY_SHAPES[name] || CITY_SHAPES[name.toLowerCase()] || CITY_SHAPES[name.toLowerCase().replace(/\s+city$/, '')]
    if (builtin) return builtin
    const key = 'geoShape-v2-' + name
    try {
      const cached = localStorage.getItem(key)
      if (cached) {
        const parsed = JSON.parse(cached)
        // [Fault-16] wrapper form {at, shape}; legacy entries stored the raw {d, vb} shape directly
        const shape = parsed && typeof parsed === 'object' && parsed.shape ? parsed.shape : parsed
        if (shape) return shape
      }
    } catch {}
    // Negative-result cache: a recent miss skips the network round-trip (auto-refresh would otherwise
    // re-query Nominatim with up to 3 variants every 30 minutes for cities that never resolve)
    const missKey = 'geoShapeMiss-' + name
    try {
      const missAt = +localStorage.getItem(missKey)
      if (missAt && now - missAt < SHAPE_MISS_TTL_MS) continue
    } catch {}
    const r = await fetchWithTimeout(`https://nominatim.openstreetmap.org/search?city=${encodeURIComponent(name)}&format=json&polygon_geojson=1&limit=1&accept-language=zh`)
    const j = await r.json()
    const shape = j[0] ? geojsonToShape(j[0].geojson) : null
    if (shape) {
      try { localStorage.setItem(key, JSON.stringify({ at: now, shape })) } catch {}
      pruneShapeCache() // [Fault-16] keep the persistent outline cache bounded

      return shape
    }
    // Record the miss with a timestamp; entries expire after SHAPE_MISS_TTL_MS
    try { localStorage.setItem(missKey, String(now)) } catch {}
  }
  return null
}

/** City name candidate variants: original name first, then successively strip 市/地区/盟/自治州 and 省/自治区/特别行政区 suffixes --
 *  Open-Meteo geocoding and Nominatim fail to resolve suffixed names like "北京市"; stripping the suffix hits */
function cityVariants (city) {
  const list = [city]
  const t1 = city.replace(/(市|地区|盟|自治州)$/, '')
  if (t1 && t1 !== city) list.push(t1)
  const t2 = t1.replace(/(省|自治区|特别行政区)$/, '')
  if (t2 && !list.includes(t2)) list.push(t2)
  return list
}

/** Persistent cache of the last successful result: show cached data at startup then refresh in the background, avoiding "fetching from scratch on every launch" */
function readCache () {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null') } catch { return null }
}
function writeCache (data) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ...data, at: Date.now() })) } catch {}
}

export default {
  name: 'WeatherWidget',
  data () {
    const cached = readCache()
    return {
      temp: cached ? cached.temp : null,
      code: cached ? cached.code : null,
      city: cached ? cached.city : '',
      shape: null as any,
      loading: false,
      error: '',
      // D6-F8: true after the final retry failure with only cached data left — dims the temp and
      // shows the explicit refresh chip until a successful fetch lands
      stale: false,
      // [D19] true while the hardcoded Beijing fallback is being shown after IP location failed
      locUnavailable: false
    }
  },
  computed: {
    enabled () { return !!this.$store.state.settings.weatherEnabled },
    manualCity () { return String(this.$store.state.settings.weatherCity || '').trim() },
    source () { return this.$store.state.settings.weatherSource === 'wttr' ? 'wttr' : 'open-meteo' },
    desc () { const k = WMO[this.code]; return k ? this.$t('statsD.WeatherWidget.' + k) : '' },
    icon () { return ICON[this.code] || '🌡' },
    widgetTitle () {
      return this.stale
        ? this.$t('statsD.WeatherWidget.staleTitle', { temp: this.temp != null ? this.temp : '--' })
        : this.$t('statsD.WeatherWidget.refresh')
    }
  },
  watch: {
    enabled (v) { if (v) this.fetchWeather(); else this.reset() },
    manualCity () {
      // [W37 P3] a city switch means a NEW target: the old city's retry budget and stale flag
      // must not carry over (the new city used to inherit the exhausted budget and go stale
      // with zero retries before its first success).
      this._retryCount = 0
      this.stale = false
      // [W42-F1] the old city's error (e.g. cityNotFound) must not stay on screen next to the
      // new city's result — same clean-slate contract fetchWeather's own [D19] comment declares
      this.error = ''
      clearTimeout(this._retryTimer)
      if (!this.enabled) return
      // [D19] a city change during an in-flight fetch (loading lock up to ~24s with retries)
      // used to be silently dropped — queue exactly one re-run for the newest desired city
      if (this.loading) { this._pendingFetch = true; return }
      this.fetchWeather()
    },
    // W12 fix (2026-10-26): a source switch during an in-flight fetch (loading lock up to ~24s
    // with retries) called fetchWeather() bare, whose re-entry guard silently swallowed the call
    // — the source change was lost until the next 30-min auto refresh. Mirror the manualCity
    // [D19] pattern: queue exactly one re-run when loading instead.
    source () {
      if (!this.enabled) return
      if (this.loading) { this._pendingFetch = true; return }
      this.fetchWeather()
    }
  },
  mounted () {
    this._dead = false // [w27] re-mounted instance (keep-alive reuse) must clear the unmount tombstone
    if (this.enabled) this.fetchWeather()
    // Auto-refresh every 30 minutes (skipped while the tab is hidden, reducing needless network traffic)
    this._autoTimer = setInterval(() => {
      if (this.enabled && document.visibilityState === 'visible') this.fetchWeather()
    }, AUTO_REFRESH_MS)
  },
  beforeUnmount () {
    // [w27 P3 fix 2026-11-01] unmount tombstone: an in-flight fetch used to re-enter
    // fetchWeather via its finally block (pendingFetch re-run / retry chain) after the timers
    // were cleared, keeping the dead widget fetching forever. Every re-entry path checks this.
    this._dead = true
    clearInterval(this._autoTimer)
    clearTimeout(this._retryTimer)
  },
  methods: {
    // [D15-A13] ARIA button pattern: Space activates too (was Enter-only)
    onActivateKey: roleButtonActivate(function (e) { this.refresh() }),
    reset () {
      // [Fault-4] bump the shape sequence: an in-flight outline load for the old state must not
      // land after the reset and repopulate the cleared widget
      this._shapeSeq = (this._shapeSeq || 0) + 1
      this.temp = null; this.code = null; this.city = ''; this.shape = null; this.error = ''
      this.locUnavailable = false
      // [W72-F1] disable->re-enable must be a clean lineage (same contract as the manualCity/source
      // [W37 P3] watchers): the exhausted retry budget, stale chip and pending-fetch flag used to
      // survive reset() and the re-enabled widget went stale with zero retries.
      this._retryCount = 0
      this.stale = false
      this._pendingFetch = false
    },
    /** City outline mini icon (async, may fail -- failure just means no icon).
     *  [Fault-4] response-order token: loadCityShape runs concurrently (auto-refresh + failure-path
     *  reload for a different city); the SLOWER stale response used to overwrite this.shape with the
     *  PREVIOUS city's outline. Only the latest-issued load may assign. */
    async loadCityShape (city) {
      const seq = this._shapeSeq = (this._shapeSeq || 0) + 1
      this.shape = null
      try {
        const s = await loadShape(city)
        if (seq === this._shapeSeq) this.shape = s
      } catch (e) { /* outline fetch failure does not affect weather display */ }
    },
    /** wttr.in (j1 JSON) current weather, weatherCode matches the WMO table */
    async fetchWttr (cityQuery) {
      const r = await fetchWithTimeout(`https://wttr.in/${encodeURIComponent(cityQuery)}?format=j1`)
      const j = await r.json()
      const cur = j.current_condition && j.current_condition[0]
      if (!cur) throw new Error('no data')
      const area = j.nearest_area && j.nearest_area[0]
      return {
        temp: Math.round(+cur.temp_C),
        code: +cur.weatherCode,
        // wttr occasionally returns nearest_area with empty areaName/region arrays — guard every index access, fall back to the queried city
        city: (area && ((area.areaName && area.areaName[0] && area.areaName[0].value) || (area.region && area.region[0] && area.region[0].value))) || cityQuery
      }
    },
    /** Open-Meteo current weather */
    async fetchOpenMeteo (lat, lon, city) {
      const wr = await fetchWithTimeout(
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current_weather=true&timezone=auto`
      )
      const wj = await wr.json()
      // Missing current_weather must throw (same contract as fetchWttr's `no data`): returning null
      // once fell through both branches silently, freezing the widget on hours-old cached data
      if (!wj.current_weather) throw new Error('no current weather payload')
      return { temp: Math.round(wj.current_weather.temperature), code: wj.current_weather.weathercode, city }
    },
    async fetchWeather () {
      if (this._dead || !this.enabled) return // _dead stops post-unmount re-entry [w27]
      // W55-F1: a refresh() during an in-flight fetch used to be silently swallowed by the
      // loading re-entry guard — a user clicking refresh during the up-to-24s lock saw nothing
      // happen. Queue exactly one re-run instead, same _pendingFetch contract as the
      // manualCity/source watchers ([D19]/W12 above).
      if (this.loading) { this._pendingFetch = true; return }
      // [D19] a fresh fetch starts from a clean slate: neither a leftover cityNotFound error nor a
      // stale Beijing-fallback label may survive next to the new result
      this.locUnavailable = false
      // [W42-F1] the comment above claimed a clean slate but error was never cleared: an old
      // city's cityNotFound copy stayed on screen while the new city loaded
      this.error = ''
      this.loading = true
      try {
        // 1) Location: manual city from Settings takes priority (wttr source passes the city name directly; open-meteo geocodes first), otherwise IP location
        let lat, lon, city
        const manual = this.manualCity
        if (manual && this.source === 'wttr') {
          city = manual // wttr.in resolves cities itself; fall back to IP on query failure
          const local = lookupCity(manual)
          if (local) { lat = local.lat; lon = local.lon } // coordinates ready for fallback when wttr fails
        } else if (manual) {
          // Primary path: offline city table (full Chinese coverage, zero network); next, Photon online as fallback;
          // only then try Open-Meteo geocoding (incomplete Chinese entries for prefecture-level cities, used only as the last line of defense)
          const local = lookupCity(manual)
          if (local) {
            lat = local.lat; lon = local.lon; city = local.name
          } else {
            try {
              const on = await geocodeOnline(manual)
              if (on) { lat = on.lat; lon = on.lon; city = on.name }
            } catch (e) { /* on network failure, continue with the open-meteo geocoding fallback */ }
          }
          if (!lat) {
            for (const name of cityVariants(manual)) {
              const gr = await fetchWithTimeout(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=zh&format=json`)
              const gj = await gr.json()
              const hit = gj.results && gj.results[0]
              if (hit) { lat = hit.latitude; lon = hit.longitude; city = hit.name; break }
            }
          }
          if (!lat) {
            this.error = this.$t('statsD.WeatherWidget.cityNotFound', { city: manual })
            // [D19] clear the stale temp/code too — they belonged to another city and rendered
            // beside the error as if they described the city that was not found
            this.city = ''
            this.temp = null; this.code = null
            this.loading = false
            return
          }
        } else {
          try {
            const r = await fetchWithTimeout('https://ipapi.co/json/')
            const j = await r.json()
            lat = j.latitude; lon = j.longitude
            city = j.city || j.region || ''
          } catch (e) { /* IP failure -> default coordinates */ }
          if (!lat) {
            lat = 39.9; lon = 116.4
            city = city || this.$t('statsD.WeatherWidget.fallbackCity') // fallback
            // [D19] honest labeling: keep the data, but say the location lookup failed instead of
            // presenting hardcoded Beijing as the user's current location
            this.locUnavailable = true
          }
        }

        // 2) Query by data source (every step has a fallback: wttr <- open-meteo coordinates, open-meteo <- wttr lat/lon)
        let cur = null
        if (this.source === 'wttr') {
          try { cur = await this.fetchWttr(city) } catch (e) {
            if (!lat) {
              // [W42-F1] this branch's comment promised an IP-location fallback for wttr query
              // failures but the code rethrew: a manual city absent from the offline table (wttr
              // resolves cities itself, so no coordinates were pre-fetched) just failed. Resolve
              // coordinates via IP (same as the no-manual-city path above) and retry through
              // open-meteo; if the IP lookup fails too, rethrow to the shared failure handler.
              try {
                const r = await fetchWithTimeout('https://ipapi.co/json/')
                const j = await r.json()
                if (j.latitude) { lat = j.latitude; lon = j.longitude; city = j.city || city }
                cur = await this.fetchOpenMeteo(lat, lon, city)
              } catch (e2) { throw e }
            } else {
              cur = await this.fetchOpenMeteo(lat, lon, city)
            }
          }
        } else {
          try {
            cur = await this.fetchOpenMeteo(lat, lon, city)
          } catch (e) {
            const w = await this.fetchWttr(`${lat},${lon}`)
            cur = { temp: w.temp, code: w.code, city }
          }
        }
        if (cur) {
          this.temp = cur.temp
          this.code = cur.code
          this.city = cur.city
          this.error = ''
          this.stale = false
          this._retryCount = 0
          clearTimeout(this._retryTimer)
          writeCache({ temp: this.temp, code: this.code, city: this.city })
        }
        // 3) City outline mini icon (async, fails independently)
        if (city) this.loadCityShape(city)
      } catch (e) {
        // On failure keep the already-displayed old data, only mark the error state + auto retry (up to 2 times, at 15s/30s intervals)
        this.error = this.$t('statsD.WeatherWidget.fetchFailed')
        // City outline is decoupled from weather success (user feedback: the outline also vanished on failure) — with a city name it loads as usual (local cache hits mean zero network)
        const c = this.city || this.manualCity
        if (c && !this.shape) this.loadCityShape(c)
        this._retryCount = (this._retryCount || 0) + 1
        // Retries exhausted with cached data still showing: flag it as stale (D6-F8)
        if (this._retryCount > 2 && this.temp !== null) this.stale = true
        if (this._retryCount <= 2) {
          clearTimeout(this._retryTimer)
          // Increment only, never decrement: only a monotonically growing counter can truly stop after two failures
          this._retryTimer = setTimeout(() => {
            if (!this._dead && this.enabled) this.fetchWeather()
          }, this._retryCount === 1 ? 15000 : 30000)
        }
      } finally {
        this.loading = false
        // [D19] run the queued city-change fetch once, now that the loading lock is released
        // ([w27] not after unmount — the tombstone stops the in-flight fetch from re-entering)
        if (this._pendingFetch && !this._dead) {
          this._pendingFetch = false
          this.fetchWeather()
        }
      }
    },
    refresh () { this.fetchWeather() }
  },

}
</script>
<style>/* 刷新按钮已移除：点击组件任意位置即刷新；w-shape = 城市轮廓小图标（Nominatim 边界简化描边） */
/* [D15-A14] 'is-loading' was bound but never styled: with a cached temp the placeholder never
   shows and a refresh in flight (up to the 8s timeout, plus retries) looked dead. The cached
   temp breathes while a fetch is pending — visible feedback without layout shift. */
.weather-widget {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  box-sizing: border-box;
}
.weather-widget .w-icon,
.weather-widget .w-temp,
.weather-widget .w-desc {
  white-space: nowrap;
  flex-shrink: 0;
}
.weather-widget .w-city {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.weather-widget.is-loading .w-temp { animation: w-breathe 1.2s ease-in-out infinite; }
/* D6-F8: stale state — dim temperature, explicit refresh chip */
.weather-widget.is-stale .w-temp { opacity: .45; }
.w-stale-chip {
  font-size: var(--fs-xs, 11px); color: var(--text-3, #8a8f98);
  border: 1px solid var(--border, rgba(0,0,0,.12)); border-radius: 999px;
  padding: 0 6px; line-height: 16px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  box-sizing: border-box;
}
.w-shape {
  width: 26px; height: 26px; flex-shrink: 0; margin-left: auto; /* 右对齐且紧贴城市名左侧 */
}
.w-shape path {
  fill: rgba(15, 157, 143, .12);
  stroke: var(--brand, var(--brand, #0f9d8f));
  stroke-width: 3; /* viewBox 已归一为 0 0 60 60，3 单位 ≈ 图标上 1.3px */
  stroke-linejoin: round;
}
@keyframes w-spin { to { transform: rotate(360deg); } }
@keyframes w-breathe { 50% { opacity: .35; } }
</style>
