/**
 * DayRail V1 today-page stylesheet (components/day-rail/v1Css.js): the module is a plain CSS
 * string injected once as <style id="today-v1-style">. There is no logic to drive, so the
 * contract pinned here is the stylesheet's integrity: balanced braces, a stable top-level rule
 * count (via the comment/string-aware counter in tests/support/css-top-level-rules.mjs — the
 * disk-side twin of the browser CSSOM baseline), and the load-bearing selectors other modules
 * and tests depend on (collapsed mini rail, entry card, load-warn pill, armed drop state,
 * cross-highlight accent, current-hour slot).
 *
 * Run: node --test tests/unit/renderer/dayrail-v1css-style-contract.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { countTopLevel } from '../../../tests/support/css-top-level-rules.mjs'

const { V1_CSS } = await import('../../../renderer/js/components/day-rail/v1Css.js')

test('V1_CSS is a non-empty stylesheet string with balanced braces', () => {
  assert.equal(typeof V1_CSS, 'string')
  assert.ok(V1_CSS.length > 1000, 'the extracted stylesheet is not truncated')
  assert.ok(!V1_CSS.includes('<style'), 'raw CSS only: no wrapper tag (DayRail.vue owns the element)')
  const open = (V1_CSS.match(/\{/g) || []).length
  const close = (V1_CSS.match(/\}/g) || []).length
  assert.equal(open, close, 'every rule body is closed')
  assert.ok(open > 60, 'rule bodies exist at all')
})

test('top-level rule count is stable (CSSOM baseline caliber)', () => {
  // 85 top-level rules today; a new rule must be a deliberate addition, not a stray brace
  assert.equal(countTopLevel(V1_CSS), 85)
})

test('the collapsed full-day miniature bar is styled (hidden track, visible mini rail, now line)', () => {
  for (const sel of [
    '.today-v1 .today-body .day-rail.collapsed .dr-track { display: none; }',
    '.day-rail.collapsed .dr-mini { display: block; cursor: pointer; }',
    '.dr-mini-rail {',
    '.dr-mini .dr-seg { min-height: 2px; }',
    '.dr-mini-now {',
    '.dr-mini-t {'
  ]) {
    assert.ok(V1_CSS.includes(sel), `missing collapsed-miniature rule: ${sel}`)
  }
})

test('the entry card, load-warn pill and armed drop state are styled', () => {
  for (const sel of [
    '.day-rail .dr-card {',
    '.day-rail .dr-card-save {',
    '.day-rail .dr-card-del {',
    '.day-rail .dr-load-warn {',
    '.day-rail.armed {',
    '.day-rail .dr-drop-ghost {',
    '.day-rail .dr-slot.now {'
  ]) {
    assert.ok(V1_CSS.includes(sel), `missing rule: ${sel}`)
  }
})

test('the cross-highlight accent and bare-rail hint rules stay present', () => {
  assert.ok(V1_CSS.includes('.today-v1 .td-item.pd-hoverlink {'),
    'the hoverLink cross-highlight class has a visual (utils/hoverLink.js flips it)')
  assert.ok(V1_CSS.includes('.day-rail.bare .dr-head__text > span:not(.dr-load-warn) { display: none; }'),
    'bare rail keeps only the day label + load badge')
})

test('custom properties carry literal fallbacks (only guaranteed theme tokens may go bare)', () => {
  const varUses = V1_CSS.match(/var\(--[a-z0-9-]+/g) || []
  assert.ok(varUses.length > 20, 'the sheet is token-driven')
  // --brand / --brand-text are always defined by the theme, so they are used bare; every other
  // token (--gray-bg, --hover-bg, --panel, --warn, ...) needs a literal fallback
  const bare = V1_CSS.match(/var\(--([a-z0-9-]+)\s*\)/g) || []
  const bareTokens = [...new Set(bare.map(v => v.slice(4, -1)))]
  assert.deepEqual(bareTokens, ['--brand', '--brand-text'],
    `only --brand/--brand-text may omit a fallback; offending: ${bareTokens.join(', ')}`)
})
