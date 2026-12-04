/**
 * Settings search: pure core of the cross-tab settings filter (VS Code/TickTick convention).
 * Extracted from SettingsModal.vue (W5 wave 1). The DOM-level filter walks the expanded
 * .tab-panel nodes and matches rows on "owning section title + ancestor group aliases + own text
 * + own data-search-alias"; clearing restores the current tab view without clobbering Vue's
 * v-show style.display on .tab-panel (uses .is-search-hidden class instead). Pure deterministic
 * logic (no document/window).
 *
 * Matchable row units: .form-item, .ai-target-row, .ai-audit-row, and any standalone leaf
 * element carrying a data-search-alias attribute.
 *
 * @param {NodeList|Array<Element>} panels - the .tab-panel elements inside .settings-modal-body
 * @param {string} q - raw query string (trimmed/lowercased here)
 * @returns {number} totalHits - number of matching units across all panels
 */
const LEAF_UNIT_SEL = '.form-item, .ai-target-row, .ai-audit-row'

function readAliasText (el, stopAt) {
  let out = el.getAttribute ? (el.getAttribute('data-search-alias') || '') : ''
  if (el.querySelectorAll) {
    el.querySelectorAll('[data-search-alias]').forEach(n => {
      const v = n.getAttribute('data-search-alias')
      if (v) out += ' ' + v
    })
  }
  // Inherit group-wrapper aliases (e.g. .ai-targets[data-search-alias]) up to the card shell
  let anc = el.parentElement
  while (anc && anc !== stopAt) {
    if (anc.getAttribute) {
      const v = anc.getAttribute('data-search-alias')
      if (v) out += ' ' + v
    }
    if (anc.classList && anc.classList.contains('form')) break
    anc = anc.parentElement
  }
  return out
}

function isRowUnit (el) {
  const cl = el.classList
  if (!cl) return false
  if (cl.contains('form-item') || cl.contains('ai-target-row') || cl.contains('ai-audit-row')) return true
  if (el.hasAttribute && el.hasAttribute('data-search-alias')) {
    if (cl.contains('form') || cl.contains('form-label') || cl.contains('tab-panel') || cl.contains('hr')) return false
    // Container wrappers carrying a group alias (e.g. .ai-targets) contribute their alias to
    // descendant row units rather than acting as a single monolithic hideable row.
    if (el.querySelector && el.querySelector(LEAF_UNIT_SEL)) return false
    return true
  }
  return false
}

export function filterSettingsPanels (panels, q) {
  q = String(q || '').trim().toLowerCase()
  const RESTORE_SEL = '.form, .form-label, .form-item, .ai-target-row, .ai-audit-row, [data-search-alias], .hr, .sync-device-card'
  // Empty query = restore: clear only search-owned state. Never overwrite p.style.display on
  // .tab-panel because Vue's v-show="searching || tab===..." owns inline display on panels.
  if (!q) {
    panels.forEach(p => {
      p.classList.remove('is-search-hidden')
      p.querySelectorAll(RESTORE_SEL).forEach(el => { el.style.display = '' })
    })
    return 0
  }
  let totalHits = 0
  const WALK_SEL = '.form-item, .ai-target-row, .ai-audit-row, [data-search-alias], .form-label, .hr'
  panels.forEach(p => {
    const rawKids = [...p.querySelectorAll(WALK_SEL)]
    const unitSet = new Set()
    const kids = rawKids.filter(el => {
      const cl = el.classList
      if (cl.contains('form-label') || cl.contains('hr')) return true
      if (!isRowUnit(el)) return false
      let anc = el.parentElement
      while (anc && anc !== p) {
        if (unitSet.has(anc)) return false
        anc = anc.parentElement
      }
      unitSet.add(el)
      return true
    })

    // First pass: a unit hits if "owning section title + own text + own/group aliases" matches
    let sectionText = ''
    const kind = kids.map(function (el) {
      if (el.classList.contains('form-label')) {
        sectionText = (el.textContent + ' ' + readAliasText(el, p)).trim()
        return 'label'
      }
      if (el.classList.contains('hr')) return 'hr'
      const hay = (sectionText + ' ' + el.textContent + ' ' + readAliasText(el, p)).toLowerCase()
      return hay.indexOf(q) >= 0 ? 'hit' : 'miss'
    })

    // Second pass: a section title is visible if a hit exists between it and the next title
    kids.forEach(function (el, idx) {
      if (kind[idx] === 'label') {
        let has = false
        for (let j = idx + 1; j < kids.length && kind[j] !== 'label'; j++) if (kind[j] === 'hit') { has = true; break }
        el.style.display = has ? '' : 'none'
      } else if (kind[idx] === 'hr') {
        el.style.display = 'none'
      } else {
        el.style.display = kind[idx] === 'hit' ? '' : 'none'
        if (kind[idx] === 'hit') totalHits++
      }
    })

    // Third pass: collapse form shells with no visible matches; preserve .form-label headers
    // inside .sync-searchable shells (e.g. Connected Devices card whose header carries the primary
    // "+ Add device" button) whenever the shell self-matches or has any visible match.
    let panelVisible = false
    p.querySelectorAll(':scope > .form').forEach(function (shell) {
      const isSyncSearchable = shell.classList.contains('sync-searchable')
      const shellHay = (shell.textContent + ' ' + readAliasText(shell, p)).toLowerCase()
      const selfMatched = isSyncSearchable ? shellHay.indexOf(q) >= 0 : false

      // Filter individual device cards inside a matched .sync-searchable shell.
      // When the shell title/section matched (e.g. "devices") and no specific card matched, keep
      // all cards inside that matched shell visible instead of showing an empty devices card.
      let cardHits = 0
      const cards = isSyncSearchable ? [...shell.querySelectorAll('.sync-device-card')] : []
      cards.forEach(function (card) {
        const cardHay = (card.textContent + ' ' + readAliasText(card, p)).toLowerCase()
        const hit = cardHay.indexOf(q) >= 0
        card.style.display = hit ? '' : 'none'
        if (hit) cardHits++
      })
      if (selfMatched && cardHits === 0 && cards.length > 0) {
        cards.forEach(card => { card.style.display = '' })
      }

      const rowMatches = [...shell.querySelectorAll(WALK_SEL)]
        .some(el => unitSet.has(el) && el.style.display !== 'none')
      const any = selfMatched || rowMatches || cardHits > 0
      shell.style.display = any ? '' : 'none'

      if (any) {
        panelVisible = true
        shell.querySelectorAll(':scope > .form-label').forEach(lbl => { lbl.style.display = '' })
        if (!rowMatches) totalHits += cardHits > 0 ? cardHits : 1
      }
    })

    // Collapse empty .tab-panel wrappers via class (never inline display, which Vue v-show owns).
    p.classList.toggle('is-search-hidden', !panelVisible)
  })
  return totalHits
}
