/**
 * W21 split (2026-10-30): mounted-time panel setup mechanics pulled out of EditPanel.vue
 * (spellcheck suppression + spotlight tour). The Esc handler, flush hook and all save wiring
 * stay in the host. Pure `vm`-taking functions (same convention as edit-panel/repeat.js).
 */

// Disable the browser's native spell check (English correction squiggles interfere with typing over Chinese content)
export function disableSpellcheck (vm) {
  vm.$nextTick(() => {
    vm.$el.querySelectorAll('textarea, input').forEach(el => el.setAttribute('spellcheck', 'false'))
  })
}

// Dynamically created inputs (subtasks etc.) also get spell check disabled; named handler removed
// in beforeUnmount (listener accumulation when nodes are replaced after hydrate).
export function dynamicSpellcheckGuard () {
  return e => {
    const t = e.target
    // [w28 P2 fix 2026-11-01] the old guard `t.hasAttribute('spellcheck')` was inverted dead code:
    // it only re-set the attribute on elements that ALREADY had it, while dynamically created
    // inputs (subtask rows etc.) never carry one — exactly the targets this guard exists for.
    // Set unconditionally (idempotent, cheap).
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) t.setAttribute('spellcheck', 'false')
  }
}

// First open of the edit panel: spotlight tour for the attachment toolbar (in-context teaching)
export function runEditpanelTour () {
  import('../../utils/onboardingTours.js').then(mod => mod.maybeRunTour('editpanel', 600)).catch(() => {})
}

/* Panel-level Esc routing (moved verbatim from EditPanel.vue mounted _onKeydown, structure-size
 * ratchet): closest overlay wins — category pop → reminder/dep block → lightbox → open context
 * menu / other modals → pickers → finally close the edit panel with cleanup + row refocus. */
export function escKeydownGuard (ctx) {
  return (e) => {
    if (e.key !== 'Escape') return
    if (ctx.catOpen) { ctx.catOpen = false; return }
    const rem = ctx.$refs.remindBlock
    if (rem && rem.remindOpen) { rem.remindOpen = false; return }
    const dep = ctx.$refs.depBlock
    if (dep && dep.depOpen) { dep.depOpen = false; return }
    if (ctx.previewImg) { ctx.previewImg = null; return }
    const ui = ctx.$store.state.ui
    if (ui.contextMenu && ui.contextMenu.visible) return // [editpanel-esc-ignores-context-menu] an open context menu owns Esc
    if (ui.showSettingsModal || ui.showRepeatModalFor || ui.showFeedbackModal || ui.showFilterModal || ui.showRepeatDeleteConfirm || ui.accountTaskId || ui.tomatoAbandonVisible || ui.tomatoFocusRecordVisible || ui.tomatoRecordAddVisible) return
    if (document.querySelector('.el-picker-panel, .ds-cal-pop')) return
    if (document.querySelector('.el-overlay:not([style*="display: none"]), .el-message-box, .modal-container:not([style*="display: none"])')) return
    const st = ctx.$store.state.ui.rightSidebarTodoEdit
    if (st && st.visible) {
      ctx.$store.dispatch('ui/closeEditCleanup') // D6-F1: empty inline-created task is cleaned up
      ctx.refocusRow(st.taskId) // [maint-0924 A7] Esc close must not drop focus to <body> (same rule as collapse())
    }
  }
}
