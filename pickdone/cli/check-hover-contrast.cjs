#!/usr/bin/env node
/* Hover contrast gate: a generic button's :hover text-color rule once overrode the white text of solid-background buttons
 * (case: .mini:hover{color:brand blue} × .primary blue bg white text → in batch mode "exit batch" hover showed blue-on-blue invisible text).
 * This check enumerates buttons with multi-class combinations found in templates, simulates the cascade under light/dark themes,
 * takes the winning color and background in the :hover state, and fails when they are the same color (invisible text) or
 * when a solid-background button's white text is rewritten to a non-white color by a hover rule (same class of hazard).
 * Only supports this project's selector vocabulary: .a.b combinations, :hover, html[data-theme="dark"] prefix. */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CSS_FILES = ['base.css', 'theme-dark.css']
  .map(f => path.join(ROOT, 'assets', 'css', f));
// component <style> blocks joined the scan (2026-09-07): the component-absorption refactor moved most CSS
// surface (button hover rules included) into SFCs — scanning only global files would miss them
function collectVueStyleFiles (dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) collectVueStyleFiles(p, out);
    else if (e.name.endsWith('.vue')) out.push(p);
  }
  return out;
}
const CSS_SOURCES = CSS_FILES.map(f => ({ rel: path.relative(ROOT, f), css: fs.readFileSync(f, 'utf8') }))
  .concat(collectVueStyleFiles(path.join(ROOT, 'renderer', 'js')).map(f => {
    const src = fs.readFileSync(f, 'utf8');
    const css = [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n');
    return { rel: path.relative(ROOT, f), css };
  }));

// 1) Collect static multi-class button combinations from templates; dynamically-bound :class combos (white-text solid-bg variants) are added manually
const TPL_DIR = path.join(ROOT, 'renderer', 'js');
const combos = new Set();
function walk(dir) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p);
    else if (f.name.endsWith('.js') || f.name.endsWith('.vue')) {
      const src = fs.readFileSync(p, 'utf8');
      for (const m of src.matchAll(/class="([^"{}]+)"/g)) {
        const cls = m[1].trim().split(/\s+/).filter(Boolean);
        if (cls.length > 1) combos.add(cls.join(' '));
      }
    }
  }
}
walk(TPL_DIR);
// Combos produced by dynamic binding (not visible to template scanning)
combos.add('mini primary');
combos.add('primary mini-lg');
combos.add('mini danger');
combos.add('ep-mini danger');
combos.add('ob-btn ob-btn--primary');
combos.add('sn-foot-btn sn-foot-btn--danger');
combos.add('btn btn--danger rc-danger-btn');

// Only care about combos "containing solid-bg/white-text or danger variants", avoiding full-volume noise
const INTEREST = /(^|\s)(primary|danger|btn--danger|ob-btn--primary|sn-foot-btn--danger|danger-btn)(\s|$)/;
const targets = [...combos].filter(c => INTEREST.test(c));

// 2) Parse CSS: supports only .a.b(:hover)? with an optional html[data-theme="dark"] prefix
const rules = [];
for (const { css } of CSS_SOURCES) {
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    const decls = {};
    for (const d of m[2].split(';')) {
      const i = d.indexOf(':');
      if (i < 0) continue;
      decls[d.slice(0, i).trim()] = d.slice(i + 1).trim();
    }
    if (!decls.color && !decls.background && !decls['background-color']) continue;
    // Parse comma-separated selector groups segment by segment (guard rules commonly use .a, .a:hover form)
    for (const part of m[1].split(',')) {
      const sel = part.trim().replace(/\s+/g, ' ');
      // W28 fix(2026-11-01): dark-theme recognition previously only accepted ONE spelling
      // (html[data-theme="dark"]) — `html[data-theme='dark']` (single quotes) and
      // `:root[data-theme="dark"]` fell through as LIGHT rules, so a dark-mode invisible-text
      // hazard (dark selector rewriting white text to brand blue) escaped the check.
      const DARK_SEL = /^(?:html|:root)\[data-theme=['"]dark['"]\]\s*/;
      const dark = DARK_SEL.test(sel);
      const body = dark ? sel.replace(DARK_SEL, '') : sel;
      if (!body || body.includes('[') || body.includes(' ') || body.includes('>')) continue; // keep pure class combinations only
      const hover = body.includes(':hover');
      const classes = body.replace(':hover', '').split('.').filter(Boolean);
      if (!classes.length) continue;
      rules.push({ dark, hover, classes, decls, spec: classes.length + (hover ? 10 : 0) + (dark ? 100 : 0), order: rules.length });
    }
  }
}

const normColor = c => {
  if (!c) return null;
  c = c.replace(/\s+/g, ' ');
  if (c === '#fff' || c === '#ffffff' || c === 'white' || c === 'rgb(255, 255, 255)') return 'WHITE';
  return c.toLowerCase();
};
// var(--brand…) spellings (with/without fallback) all resolve to the same brand literal at
// runtime — the "same-color invisible" decision must compare the RESOLVED forms, not the raw
// declaration strings. w26 fix: the main loop previously compared bare strings, so
// `var(--brand)` text on `var(--brand, #0f9d8f)` background dodged the equality (the negative
// self-test normalized and thus masked the gap); now both go through this one predicate.
const brandVarNorm = c => c && c.replace(/var\(--brand[^)]*\)/g, 'BRAND');
const sameColorAfterVarNorm = (hc, bc) => brandVarNorm(hc) === brandVarNorm(bc);
const isTransparent = c => !c || c === 'none' || c === 'transparent';

function cascade(clsList, hover, dark) {
  let color = null, bg = null, bestC = -1, bestB = -1;
  for (const r of rules) {
    if (r.dark !== dark || r.hover !== hover) continue;
    if (!r.classes.every(c => clsList.includes(c))) continue;
    if (r.spec >= bestC && r.decls.color) { color = r.decls.color; bestC = r.spec; }
    if (r.spec >= bestB && (r.decls.background || r.decls['background-color'])) { bg = r.decls.background || r.decls['background-color']; bestB = r.spec; }
  }
  return { color, bg };
}

let fail = 0;
for (const combo of targets) {
  const clsList = combo.split(' ');
  for (const dark of [false, true]) {
    const base = cascade(clsList, false, dark);
    const hov = cascade(clsList, true, dark);
    const solid = !isTransparent(base.bg);
    const hc = normColor(hov.color), bc = normColor(hov.bg || base.bg);
    const theme = dark ? 'dark' : 'light';
    if (solid && hc && sameColorAfterVarNorm(hc, bc)) {
      console.error(`✗ [${theme}] .${combo}：悬浮文字色与背景色相同(${hov.color} on ${hov.bg || base.bg})，文字隐形`);
      fail++;
    } else if (solid && normColor(base.color) === 'WHITE' && hov.color && normColor(hov.color) !== 'WHITE') {
      console.error(`✗ [${theme}] .${combo}：白字实心底按钮被 hover 规则改写为 ${hov.color}（同类隐患）`);
      fail++;
    }
  }
}

/* —— Negative self-verification: if the gate's own cascade logic breaks it stays permanently green, so inject a bad rule to prove "removing the guard must error" ——
 * The scenario replicates the real regression (batch mode "exit batch" blue-on-blue):
 *   .primary{background:brand color;color:#fff} + .mini:hover{color:same brand color} → hover text invisible
 * The injection must yield ≥1 failure, otherwise the checker is broken; exit non-zero directly.
 * W85 F4 (2026-11-26): trigger moved from the HOVER_CONTRAST_SELFTEST env switch to the
 * --selftest CLI flag (W21/W33 fail-closed doctrine: an ambient env var can leak into
 * unrelated gate invocations and silently change a gate's verdict) — the env var stays as a
 * legacy alias only because tests/unit/cli/w26-gates-fixes.test.mjs invokes the gate via
 * env. Order also fixed (same defect shape W33 removed in check-tokens): the self-test now
 * runs BEFORE the verdict lines — the old order printed "✓ 通过" first, so a red self-test
 * was preceded by a green ✓ in the output. */
if (process.argv.includes('--selftest') || process.env.HOVER_CONTRAST_SELFTEST === '1') {
  const saved = rules.slice()
  rules.length = 0
  rules.push(
    // Mixed var() spellings (w26): bg carries the fallback form, hover color the bare form —
    // the main-loop decision must resolve both to the same brand color and flag the pair.
    { dark: false, hover: false, classes: ['primary'], decls: { color: '#ffffff', background: 'var(--brand, #0f9d8f)' }, spec: 1, order: 0 },
    { dark: false, hover: false, classes: ['mini'], decls: { color: 'var(--text-2)' }, spec: 1, order: 1 },
    { dark: false, hover: true, classes: ['mini'], decls: { color: 'var(--brand)' }, spec: 11, order: 2 }
  )
  const combo = ['mini', 'primary']
  let caught = 0
  for (const dark of [false, true]) {
    const base = cascade(combo, false, dark)
    const hov = cascade(combo, true, dark)
    const solid = !isTransparent(base.bg)
    const hc = normColor(hov.color), bc = normColor(hov.bg || base.bg)
    // The SAME predicate the main loop judges with (w26): var() spellings resolved before compare
    if (solid && hc && sameColorAfterVarNorm(hc, bc)) caught++
    else if (solid && normColor(base.color) === 'WHITE' && hov.color && normColor(hov.color) !== 'WHITE') caught++
  }
  rules.length = 0
  rules.push(...saved)
  if (!caught) {
    console.error('hover 对比度自测失败：注入"蓝底蓝字"坏规则未被检出，检查器级联逻辑已失效')
    process.exit(1)
  }
  console.log('✓ hover 对比度自测：坏规则被正确检出（负向验证通过）')
}

if (fail) { console.error(`hover 对比度检查：${fail} 处失败`); process.exit(1); }
console.log(`✓ hover 对比度检查通过（${targets.length} 个按钮组合 × 浅/深两主题）`);
