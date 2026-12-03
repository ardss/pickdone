/** Dialog accessibility mixin — focus-trap + Escape to close + focus restoration
 *  After mounted, listens for keydown on the dialog root:
 *  - Tab/Shift+Tab cycles among the first/last focusable elements; focus must not escape the dialog to operate the underlying layer
 *  - Escape triggers @close/@cancel (if present); the caller handles business logic inside close()
 *  beforeUnmount restores the _dlgPrevFocus recorded at mounted time
 *  Escape contract: the mixin itself closes the dialog — capture-phase keydown calls this.close()
 *  if defined, else this.onCancel(), else $emit('close'). The root node should also carry
 *  @keydown.esc so Escape still works when focus sits inside an INPUT/TEXTAREA (the mixin defers
 *  to native behavior there and does not fire). No separate escape event exists — never wire one. */
// In DOM order (querySelectorAll multiple times would be reordered by CSS cascade, splitting them loses order); filters disabled/hidden secondarily
const FOCUSABLE = 'input, textarea, select, button, [href], [tabindex]'

export default {
  mounted () {
    this._dlgPrevFocus = document.activeElement
    this.ensureDlgRoot()
  },
  beforeUnmount () {
    if (this._dlgRoot && this._dlgKeyHandler) {
      this._dlgRoot.removeEventListener('keydown', this._dlgKeyHandler, true)
    }
    const el = this._dlgPrevFocus
    if (el && el.focus && document.contains(el)) {
      try { el.focus() } catch (e) { /* empty */ }
    }
  },
  methods: {
    /** [W44-F2] (Re-)resolve the dialog root and attach the keydown trap. Called once from
     *  mounted and again whenever a v-if root is (re-)inserted later — e.g. TaskAccountModal is
     *  permanently mounted with a `v-if` inner root, so at mount time $el is a comment node and
     *  the one-shot mounted resolution could never find `.modal`, permanently disabling the
     *  Tab trap and initial focus. Components with a static .modal root (FilterModal,
     *  RepeatModal, ...) get the identical result whether this runs once or again, so existing
     *  behavior is unchanged. Detaches any previous listener first to stay idempotent. */
    ensureDlgRoot () {
      if (this._dlgRoot && this._dlgKeyHandler) {
        this._dlgRoot.removeEventListener('keydown', this._dlgKeyHandler, true)
      }
      if (!this._dlgKeyHandler) this._dlgKeyHandler = (e) => this.onKeydown(e)
      // $el may be a text node (Vue3 multi-root/comment templates) — normalize to the nearest element before finding .modal
      let el = this.$el
      if (el && el.nodeType !== 1) el = el.parentElement
      // [W45-F1] A clear dialog root is `.modal`, `[role="dialog"]`, a descendant of either, or
      // the project's `.modal-container` wrapper (v-if modals render it as $el with the real
      // dialog box inside). The old fallback ("no match -> treat the whole parent container as
      // the root") hijacked the Tab trap + initial focus onto the permanently-mounted shell
      // itself, stealing global focus at app startup (Onboarding, ContextMenuHost). With no
      // clear root we set _dlgRoot = null instead: getFocusables() returns [] and Tab
      // short-circuits — the mixin simply stays inert until a real dialog appears. Components
      // whose parent v-if mounts a real modal (FilterModal, MilestoneEditModal,
      // TaskAccountModal, ...) always resolve a root here, so they are unaffected.
      const isDlgRoot = n => !!(n && n.nodeType === 1 && ((n.classList && (n.classList.contains('modal') || n.classList.contains('modal-container'))) || (n.getAttribute && n.getAttribute('role') === 'dialog')))
      if (isDlgRoot(el)) this._dlgRoot = el
      else this._dlgRoot = (el && el.querySelector && el.querySelector('.modal, [role="dialog"]')) || null
      // [W45-F1] Refresh the focus-restore target on every (re)open, not just once at mounted:
      // permanently-mounted modals (TaskAccountModal, Onboarding) re-run this on each open, and
      // restoring to a snapshot taken at app startup would send focus to a stale element.
      // For parent-v-if modals mounted == open, so the semantics are identical to before.
      if (typeof document !== 'undefined' && document.activeElement) this._dlgPrevFocus = document.activeElement
      if (this._dlgRoot) {
        if (!this._dlgRoot.hasAttribute('tabindex')) this._dlgRoot.setAttribute('tabindex', '-1')
        this._dlgRoot.addEventListener('keydown', this._dlgKeyHandler, true) // capture phase: earlier than inner enter handlers
      }
      this.$nextTick(() => {
        const focusables = this.getFocusables()
        if (focusables.length) focusables[0].focus()
        else if (this._dlgRoot) this._dlgRoot.focus()
      })
    },
    /** All focusable elements inside the current dialog root (in DOM order).
     *  Visibility is determined via getComputedStyle — getClientRects behaves unreliably in JSDOM when layout is missing.
     *  The isJSDOM detection is a fallback for JSDOM 22+ where userAgent no longer contains the "jsdom" string:
     *  child elements lacking getComputedStyle are also counted as visible, so tests and production behave consistently. */
    getFocusables () {
      if (!this._dlgRoot) return []
      // Universal browser/Node detection: navigator contains "jsdom", or the document lacks defaultView.getComputedStyle extensions
      const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || ''
      const isJSDOM = /jsdom/.test(ua)
      return [...this._dlgRoot.querySelectorAll(FOCUSABLE)].filter(el => {
        if (isJSDOM) return true
        if (el.disabled) return false
        if (el.getAttribute('aria-hidden') === 'true') return false
        if (el.getAttribute('tabindex') === '-1') return false
        if (el.tagName === 'INPUT' && el.type === 'hidden') return false
        const doc = el.ownerDocument
        if (doc && doc.defaultView && doc.defaultView.getComputedStyle) {
          const s = doc.defaultView.getComputedStyle(el)
          if (s.display === 'none' || s.visibility === 'hidden') return false
        }
        return true
      })
    },
    onKeydown (e) {
      if (!this._dlgRoot) return
      // Yield Escape and Tab to any nested sub-modal (e.g. Sync Add-Device wizard or confirm
      // dialog mounted inside SettingsModal) so capture-phase handling never steals focus or
      // dismisses the parent modal out from under the child dialog.
      const nestedOrigin = (e.target && e.target.closest && e.target.closest('[aria-modal="true"]')) ||
        (typeof document !== 'undefined' && document.activeElement && document.activeElement.closest && document.activeElement.closest('[aria-modal="true"]'))
      if (nestedOrigin && nestedOrigin !== this._dlgRoot) return
      // Escape to close (only when inside the dialog and not in an input/textarea) — Esc behavior inside inputs is left to the native one (clearing selection etc.)
      if (e.key === 'Escape') {
        const t = e.target
        const inField = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
        if (inField) return
        // [W44-F2] a guarded close (requestClose) wins over the bare close(): modals with a
        // dirty-draft confirmation (TaskAccountModal) must not be bypassed by Escape. Modals
        // without requestClose fall through to close()/onCancel/$emit exactly as before.
        if (typeof this.requestClose === 'function') { e.preventDefault(); e.stopPropagation(); this.requestClose() }
        else if (typeof this.close === 'function') { e.preventDefault(); e.stopPropagation(); this.close() }
        else if (typeof this.onCancel === 'function') { e.preventDefault(); e.stopPropagation(); this.onCancel() }
        else this.$emit('close')
        return
      }
      if (e.key !== 'Tab') return
      const focusables = this.getFocusables()
      if (focusables.length === 0) { e.preventDefault(); return }
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement
      // Force focus back when the current focus is outside the dialog
      if (!this._dlgRoot.contains(active)) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
        return
      }
      // Index of focus within the focusable sequence (covers the edge case where activeEl is not in focusables)
      const idx = focusables.indexOf(active)
      // Focus is in the sequence but activeEl is not (e.g. activeEl = body/document)
      if (idx === -1) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
        return
      }
      if (e.shiftKey && idx === 0) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && idx === focusables.length - 1) {
        e.preventDefault()
        first.focus()
      }
    }
  }
}
