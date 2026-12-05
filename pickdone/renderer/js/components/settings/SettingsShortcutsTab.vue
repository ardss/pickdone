<template>
  <div class="tab-panel">
    <!-- The root must stay a single element (no comment before the root div): a comment sibling
         before the root makes the component root a Fragment and Vue cannot apply the parent's
         v-show directive in dev builds (dev compiler keeps comments; prod strips them). -->
    <!-- Shortcuts: key capture controls (extracted from SettingsModal.vue, W5 wave 1; zero behavior change) -->
    <div class="form">
      <div class="form-label">{{ $t('statsE.SettingsModal.shortcutsSection') }}</div>
      <template v-for="sc in shortcutDefs" :key="sc.key">
        <div class="form-item">
          <span class="form-item__label">{{ sc.label }}</span>
          <div class="form-item__control form-item__control--inline">
            <button type="button" class="sc-capture" :class="{listening: capturing===sc.key, conflict: hasConflict(sc.key), 'is-unset': !shortcutForm[sc.key]}"
                    tabindex="0"
                    @click="startCapture(sc.key, $event)" @blur="onCaptureBlur">
              <span class="sc-kbd">{{ capturing===sc.key ? $t('statsE.SettingsModal.scPressKey') : (shortcutsLoaded ? formatShortcut(shortcutForm[sc.key]) : $t('statsE.SettingsModal.loadingPlaceholder')) }}</span>
            </button>
            <span v-if="capturing!==sc.key" class="tip">{{ $t('statsE.SettingsModal.scClickToEdit') }}</span>
          </div>
        </div>
      </template>
      <div class="form-item form-item--bare" v-if="capturing"><span class="tip">{{ $t('statsE.SettingsModal.scCaptureHint') }} {{ $t('statsE.w7.scClearHint') }}</span></div>
      <div class="form-item form-item--bare">
        <div class="form-item__control form-item__control--inline form-item__control--actions">
          <button type="button" class="mini" @click="resetShortcuts">{{ $t('statsE.SettingsModal.resetDefaultBtn') }}</button>
          <button type="button" class="primary mini-lg" :disabled="!shortcutsLoaded" @click="saveShortcuts">{{ $t('statsE.SettingsModal.saveShortcutBtn') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
/** [component-fixes] pure-start — shortcut-capture pure helpers (unit-tested in tests/unit/components/d4-shortcuts-tab.test.mjs) */

/** Build the stored combo string from a captured keydown. Meta (Cmd) used to be dropped —
 *  Cmd+X was recorded as plain "x". Modifier order: ctrl, alt, shift, cmd. */
function captureCombo (e, k) {
  const parts = []
  if (e.ctrlKey) parts.push('ctrl')
  if (e.altKey) parts.push('alt')
  if (e.shiftKey) parts.push('shift')
  if (e.metaKey) parts.push('cmd')
  const map = { ' ': 'space', delete: 'delete' }
  return parts.concat(map[k] || k).join('+')
}

/** Blur-race guard for startCapture: a blur-triggered stopCapture followed by a click in the
 *  same tick (BLUR_GUARD_MS) must not re-arm a stray capture — unless the click lands on a
 *  focusable control (activeElement is the button itself), which is the legit re-click path. */
const BLUR_GUARD_MS = 150
function shouldBlockCaptureStart ({ now, lastBlurAt, hasFocus }) {
  if (!lastBlurAt) return false
  if (hasFocus) return false
  return (now - lastBlurAt) < BLUR_GUARD_MS
}

/** D10 domain-B (#3): a commitable capture needs at least one modifier OR a non-typing key
 *  (F-keys, space, delete). A bare letter/digit captured here and saved for a GLOBAL action
 *  (toggleMainWindow/quickAddGlobal) used to become a system-wide hotkey hijacking that key
 *  in every application. */
function isCommittableCapture (e, k) {
  if (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return true
  return /^f\d{1,2}$/.test(k) || k === ' ' || k === 'space' || k === 'delete'
}

/** Display form: stored lowercase tokens render as Title Case keycaps — ctrl+n -> Ctrl+N,
 *  alt+shift+t -> Alt+Shift+T, f5 -> F5 — and cmd -> ⌘ (meta was previously invisible).
 *  Lowercase keycaps read as a raw config dump; the UI is a keyboard legend. */
function titleCaseKeycap (t) {
  if (/^f\d{1,2}$/.test(t)) return t.toUpperCase()
  return t.charAt(0).toUpperCase() + t.slice(1)
}
function formatShortcutText (v) {
  if (!v) return ''
  return String(v).split('+').map(t => (t === 'cmd' ? '⌘' : titleCaseKeycap(t))).join('+')
}
// [component-fixes] pure-end

/** Shortcuts tab of the settings center: the full key-capture suite
 *  (startCapture/handleCaptureKey/conflict detection/dirty/save) plus the fc970da
 *  loading-placeholder logic (kbd slots show a placeholder until getSettings resolves).
 *  Extracted verbatim from SettingsModal.vue (W5 wave 1) — no prop contract, talks to the
 *  settings store directly, exactly like the parent did. Generic form-control styles
 *  (.form-item/.sc-capture) stay in the parent's global stylesheet. */
import { DEFAULT_SHORTCUTS } from '../../../../shared/shortcut-defaults.mjs'

export default {
  name: 'SettingsShortcutsTab',
  data () {
    return {
      // Empty skeleton before the async response arrives: the template renders before created's getSettings resolves; null would blow up with "reading 'toggleMainWindow'"
      shortcutForm: { sync: '', toggleMainWindow: '', quickAddGlobal: '', addEvent: '', deleteEvent: '' },
      // [component-r5] false until created's getSettings resolves: kbd slots show the loading placeholder instead of a blank skeleton
      shortcutsLoaded: false,
      capturing: null as any
    }
  },
  computed: {
    shortcutDefs () {
      const st = (this.$store && this.$store.state && this.$store.state.settings) || {}
      const defs = [
        { key: 'toggleMainWindow', label: this.$t('statsE.SettingsModal.scToggleWin') },
        { key: 'quickAddGlobal', label: this.$t('statsE.SettingsModal.scQuickAddGlobal') },
        { key: 'addEvent', label: this.$t('statsE.SettingsModal.scAddEvent') },
        { key: 'deleteEvent', label: this.$t('statsE.SettingsModal.scDeleteEvent') },
        { key: 'pinEvent', label: this.$t('statsE.SettingsModal.scPin') },
        { key: 'unpinEvent', label: this.$t('statsE.SettingsModal.scUnpin') },
        { key: 'toggleAllSubtasks', label: this.$t('statsE.SettingsModal.scSubtasks') },
        { key: 'startPomodoro', label: this.$t('statsE.SettingsModal.scPomodoro') },
        { key: 'sync', label: this.$t('statsE.SettingsModal.scSync') },
        { key: 'switchToDaytodo', label: this.$t('statsE.SettingsModal.scNavToday') },
        { key: 'switchToSchedule', label: this.$t('statsE.SettingsModal.scNavCalendar') },
        { key: 'switchToInbox', label: this.$t('statsE.SettingsModal.scNavInbox') }
      ]
      if (st.developerMode && st.showTodayXModule) {
        defs.splice(10, 0, { key: 'switchToRecentTodos', label: this.$t('statsE.SettingsModal.scNavRecent') })
      }
      return defs
    },
    shortcutDirty () {
      // Snapshot not yet resolved (getSettings pending/failed): there is no discardable state,
      // so isDirty must be false — otherwise confirm-discard JSON.parses undefined and throws,
      // leaving the settings modal impossible to close
      if (this._shortcutSnapshot === undefined) return false
      return !!this.shortcutForm && this._shortcutSnapshot !== JSON.stringify(this.shortcutForm)
    }
  },
  created () {
    window.todoAPI.getSettings().then(c => {
      this.shortcutForm = Object.assign({ sync: '', toggleMainWindow: '', quickAddGlobal: '', addEvent: '', deleteEvent: '' }, c.shortcutKeySettings)
      this._shortcutSnapshot = JSON.stringify(this.shortcutForm)
      this.shortcutsLoaded = true
    }).catch(e => { console.error('[SettingsModal] getSettings', e) }) // keep shortcutsLoaded=false: flipping it true here used to render the empty skeleton as real bindings, and Save then wiped them
  },
  beforeUnmount () {
    this.stopCapture()
  },
  methods: {
    // -- Shortcut capture (control-ized: click to enter listening state, document capture phase takes over the keyboard) --
    startCapture (key, ev) {
      if (this.capturing === key) { this.stopCapture(); return } // clicking again cancels
      // Blur-race guard: a blur-triggered stopCapture followed by a stray click in the same tick
      // used to re-arm a capture nobody asked for. If a blur stop just happened and the click did
      // NOT land on this capture button itself (no focus moved to it), do not re-arm.
      const focused = !!(ev && ev.currentTarget && document.activeElement === ev.currentTarget)
      if (shouldBlockCaptureStart({ now: Date.now(), lastBlurAt: this._lastBlurStopAt || 0, hasFocus: focused })) {
        this._lastBlurStopAt = 0
        return
      }
      this.stopCapture()
      this.capturing = key
      // F-D3: tell the main process to stand down while recording — before-input-event fires
      // before this document capture listener, so a bound combo used to be swallowed AND its
      // action executed mid-record (recording ctrl+d deleted the selected task)
      if (window.todoAPI && typeof window.todoAPI.setShortcutCapturing === 'function') window.todoAPI.setShortcutCapturing(true)
      this._docKeyHandler = e => this.handleCaptureKey(e, key)
      document.addEventListener('keydown', this._docKeyHandler, true) // capture: true
    },
    stopCapture () {
      if (this._docKeyHandler) { document.removeEventListener('keydown', this._docKeyHandler, true); this._docKeyHandler = null }
      if (this.capturing != null && window.todoAPI && typeof window.todoAPI.setShortcutCapturing === 'function') window.todoAPI.setShortcutCapturing(false)
      this.capturing = null
    },
    cancelCapture () { this.stopCapture() },
    handleCaptureKey (e, key) {
      if (this.capturing !== key) return
      e.preventDefault()
      e.stopPropagation()
      const k = (e.key || '').toLowerCase()
      if (k === 'escape') { this.stopCapture(); return } // Esc = cancel capture
      // [w7] Delete/Backspace during capture CLEAR the binding ('' = unset). The empty value is
      // a first-class state the whole chain already accepts (formatShortcut renders scEmpty,
      // hasConflict ignores it, the factory table ships empty bindings, settings/update persists it).
      if (k === 'delete' || k === 'backspace') {
        this.shortcutForm[key] = ''
        this.stopCapture()
        return
      }
      if (!k || k === 'control' || k === 'alt' || k === 'shift' || k === 'meta') return // do not commit when only modifier keys are pressed
      const combo = captureCombo(e, k)
      // D10 domain-B (#3): reject modifier-less typing keys (bare letters/digits) — a saved bare
      // key would be registered system-wide. [D19] distinct message: this is a policy rejection,
      // not a conflict with another shortcut (the old copy claimed a conflict that did not exist).
      if (!isCommittableCapture(e, k)) {
        this.$message.warning(this.$t('statsE.SettingsModal.shortcutBareKeyMsg', { combo }))
        this.stopCapture()
        return
      }
      // Conflict detection: if it duplicates another shortcut, warn and do not write
      if (this.shortcutDefs.some(d => d.key !== key && this.shortcutForm[d.key] === combo)) {
        // The colon lives inside the i18n value: each locale punctuates with its own glyph
        this.$message.warning(this.$t('statsE.SettingsModal.shortcutConflictMsg', { combo }))
        this.stopCapture()
        return
      }
      this.shortcutForm[key] = combo
      this.stopCapture()
    },
    onCaptureBlur () { this._lastBlurStopAt = Date.now(); this.stopCapture() },
    hasConflict (key) {
      if (!this.shortcutForm) return false // the template renders before created's async response arrives
      const val = this.shortcutForm[key]
      if (!val) return false
      return this.shortcutDefs.some(d => d.key !== key && this.shortcutForm[d.key] === val)
    },
    formatShortcut (v) { return formatShortcutText(v) || this.$t('statsE.SettingsModal.scEmpty') },
    resetShortcuts () {
      this.shortcutForm = { ...DEFAULT_SHORTCUTS }
      if (this.$message && this.$t) this.$message.info(this.$t('statsE.SettingsModal.shortcutResetPendingMsg'))
    },
    async saveShortcuts () {
      // Same ledger as the parent's set(): go through the settings/update action in one hop so
      // the store's shortcutKeySettings is committed AND config.json is written. A bare
      // todoAPI.updateSettings left the store stale and the dbMirror debounce then wrote the
      // old value back over it (old shortcuts resurfaced on the next launch).
      // P2-2 (maint/dw 2026-09-23): the dispatch is now awaited and its result honored — on IPC
      // failure the user gets an honest error toast and the dirty snapshot does NOT advance
      // (previously "saved" was faked and the close-discard guard silently disarmed while
      // config.json never received the write; everything rolled back on next launch).
      const snap = JSON.parse(JSON.stringify(this.shortcutForm))
      const r = await this.$store.dispatch('settings/update', { shortcutKeySettings: snap })
      if (r && r.ok === false) {
        this.$message.error(this.$t('statsJ.EditPanel.saveFailed'))
        return
      }
      this._shortcutSnapshot = JSON.stringify(this.shortcutForm)
      this.$message.success(this.$t('statsE.SettingsModal.shortcutSavedMsg'))
      if (this.$announce) this.$announce(this.$t('statsE.SettingsModal.shortcutSavedMsg'))
    },
    /* Parent-facing dirty contract: the modal's close() warns about unsaved shortcut edits
       and discards them on confirm (behavior preserved from the pre-split monolith). */
    isDirty () { return this.shortcutDirty },
    discard () {
      if (this._shortcutSnapshot === undefined) return // snapshot never loaded: nothing to discard
      this.shortcutForm = JSON.parse(this._shortcutSnapshot)
    }
  }
}
</script>

<style>
/* Local fallback (settings-ux lane B 2026-12-04): the generic .sc-capture base styles stay in
   settings/settingsModal.css — only the keycap alignment + unset-state fallback live here.
   Uniform 132px x 28px footprint so the right-hand "click to change" tip column aligns across
   every row, and an unset binding renders clearly distinct (dashed, muted, italic) from the
   solid bound keycap. `:not(.listening)` keeps the armed-capture highlight readable. */
.sc-capture { min-width: 132px; height: 28px; }
.sc-capture.is-unset:not(.listening) {
  border-style: dashed;
  background: transparent;
  color: var(--text-4, #c0c4cc);
  font-style: italic;
}
</style>
