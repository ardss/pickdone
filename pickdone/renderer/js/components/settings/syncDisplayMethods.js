import { peerDotClass, feedIcon, relTimeParts } from './sync-tab-helpers.js'

/** Display-only formatters mixed into SettingsSyncTab.vue (2026-12-04 size split, same
 *  convention as syncLanPairMethods.js / syncRelayMethods.js): pure `this`-bound readers of
 *  component state for the device list + feed. Each touches `relTick` so relative times
 * re-render on the shared ticker. */
export const syncDisplayMethods = {
    dotClass (p) {
      void this.relTick
      return peerDotClass(p)
    },
    feedIcon (k) { return feedIcon(k) },
    peerStatusLabel (p) {
      void this.relTick
      const info = this.peerStatusInfo(p)
      if (!info || !info.labelKey) return ''
      if (info.labelKey === 'sync.errorPrefix') return this.$t('sync.errorPrefix', { msg: String(p.lastError || '').slice(0, 60) })
      if (info.labelKey === 'sync.hibernatingNotice') return this.$t('sync.hibernatingNotice', { n: info.retryInSec != null ? info.retryInSec : 0 })
      return this.$t(info.labelKey)
    },
    dotTip (p) {
      void this.relTick
      if (p && p.lastError && p.lastErrorAt && (Date.now() - p.lastErrorAt) < 5 * 60 * 1000) return this.$t('sync.errTip')
      return this.$t(p && p.online ? 'sync.onlineTip' : 'sync.offlineTip')
    },
    feedLine (it) {
      const kindKey = { push: 'sync.kindPush', pull: 'sync.kindPull', error: 'sync.kindError', pair: 'sync.kindPair', snapshot: 'sync.kindSnapshot' }[it.kind] || 'sync.kindPush'
      const who = it.peer ? `${it.peer} · ` : ''
      const detail = it.detail ? ` ${it.detail}` : ''
      return `${this.$t(kindKey)} · ${who}${detail}`.trim()
    },
    relTime (ts) {
      void this.relTick
      const { n, unit } = relTimeParts(ts)
      if (unit === 'now') return this.$t('sync.relJustNow')
      return this.$t(unit === 'min' ? 'sync.relMinutes' : unit === 'hour' ? 'sync.relHours' : 'sync.relDays', { n })
    },
    fmt (ts) {
      try { return window.dayjs ? window.dayjs(ts).format('HH:mm') : new Date(ts).toLocaleTimeString() } catch (e) { return '' }
    },
    fmtFull (ts) {
      try { return window.dayjs ? window.dayjs(ts).format('YYYY-MM-DD HH:mm') : new Date(ts).toLocaleString() } catch (e) { return '' }
    },
}
