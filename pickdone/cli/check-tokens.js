#!/usr/bin/env node
/**
 * Style token discipline check (SOP-03 automation) — prevents "dark-mode white block" regressions:
 * source CSS hardcoding light values while the theme-dark patch misses them (light cards/blocks/
 * toasts stay white in dark mode). Rule: panel-type backgrounds must use tokens.
 *
 * Rule set (add new rules as a line in RULES; exemptions go into WHITELIST as file:line or file:selector fragment):
 *  R1 hardcoded white panel background — background(-color): #fff / #ffffff (source CSS, theme-dark excluded)
 *  R2 near-white light backgrounds hardcoded — #fafbfc/#f5f7f7/#f8f9fa class, becomes a bright block in dark mode
 *  R3 scattered gray text values — #333/#000/#6d6d6d/#606266 etc. should use --text-*
 * Usage: node cli/check-tokens.js [--all]   (full scan by default; cheap enough to keep on)
 */
const fs = require('fs')
const path = require('path')

const ROOT = process.env.GATE_ROOT || path.join(__dirname, '..') // GATE_ROOT: golden-fixture self-tests point the gate at a temp tree
const FILES = ['assets/css/base.css', 'assets/css/theme-dark.css']

// Exemptions: white that is intentional by design (does not flip with the theme).
// Matching is SAME-LINE only — a fragment never exempts violations on other lines (a look-back
// window would let one entry silence a drifting neighbourhood).
const WHITELIST = [
  '纯白定稿', // tomato-float card background: intentionally pure white as marked by a comment (whitelist matches by inline comment)
  'sn-dot.none', // sidebar no-category dot's white center
  'border-radius: 50%; background: #fff', // el-switch knob white circle (standard control shape, contrast against the colored track)
  'xs-printing', // print background
  'ds-today-dot', // white today-dot on brand background
  'td-check-svg', // checkmark stroke
  '--dot:#f2a63b', '--dot:#7ac74f', // Onboarding demo category colors
  '.tomato {', // tomato float card: interior is always pure white by design, never theme-flipped (context match)
  'tf-abandon', // abandon mini-dialog: forced light-token scope, white card by design (context match)
  '玻璃白', // tomato-float glass sub-cards: intentionally NOT var(--panel) (comment says why, inline)
  'sc-list li::before', // white bullet dots on the brand-color narrative panel (surface is var(--brand))
  '.tf-noise {', // float widget noise panel: same glass-white as the card (by design, widget surface)
  'cross-qr-box', // QR code quiet zone must stay pure white for camera scannability in dark mode
]

const RULES = [
  // R1 admits four spellings of "white background": a #f.. hex literal — #f{3} plus 0..5 hex
  // digits and a word boundary, covering 3/4/6/8-digit forms (4 = semi-transparent white such as
  // #fff8, 8 = white with alpha such as #ffffffee; the conservative 5/7-digit lengths cost nothing
  // as false positives, and \b + backtracking keeps longer non-hex words like `#ffffffx` out) —
  // the `white` keyword (word-bounded, so whitesmoke is not caught) — an alpha-less rgb with
  // three 255s — an alpha-less hsl with lightness 100% (comma and space syntax both accepted).
  [/background(?:-color)?:\s*(?:#f{3}[0-9a-f]{0,5}\b|\bwhite\b|rgba?\(\s*255\s*,\s*255\s*,\s*255\s*\)|hsla?\(\s*[\d.]+(?:%|deg)?\s*[, ]\s*[\d.]+%\s*[, ]\s*100%\s*\))/i, 'R1 面板白底硬编码 → var(--panel, #fff)'],
  [/background(?:-color)?:\s*rgba?\(\s*255\s*,\s*255\s*,\s*255\s*,\s*(?:\.[5-9]\d*|1)\s*\)/i, 'R1b 高不透明白面板底(α≥.5)硬编码 → var(--panel)'],
  // R2: 6-digit near-white + an optional 2-digit hex alpha, so the 8-digit form (#f5f7f7ee) is
  // covered too; 4-digit/3-digit expansions (#fafa / #f5f) are not this near-white set and are
  // left out to avoid false hits.
  [/background(?:-color)?:\s*#(fafbfc|f5f7f7|f8f9fa|f5f5f5|f0f2f5)(?:[0-9a-f]{2})?\b/i, 'R2 近白浅底 → var(--gray-bg) 或 var(--panel)'],
  // R3: fixed gray prefix + 0..4 hex digits + \b, covering 3/4/6/8-digit forms such as #3338 and
  // #33333388 (the conservative 5/7-digit lengths cost nothing; \b + backtracking keeps longer
  // non-hex words like `#333333x` out).
  [/color:\s*#(?:333333|333|000000|000|6d6d6d|606266)(?:[0-9a-f]{2}|[0-9a-f])?\b/i, 'R3 文字灰散值 → var(--text-1)/var(--text-2)/var(--text-3)'],
  // R4/R5 tier discipline: the global style-2/3.css files are retired; scattered values moved
  // into component <style> blocks with the components, so they are not intercepted at the global
  // layer (component-level rules are maintained by the component authors).
]

// component <style> blocks are part of the scan via the shared extractor (one .vue style
// extraction implementation shared by all gates).
const { cssSources } = require('./lib/css-sources.cjs')
const hits = []
for (const rel of FILES) {
  const p = path.join(ROOT, rel)
  // Positive assertion: a missing global file would collapse the scan surface to 0 and stay
  // green (fake-green) — red, never a silent skip.
  if (!fs.existsSync(p)) { console.error(`✗ token 扫描目标缺失: ${rel}`); process.exit(1) }
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/)
  lines.forEach((line, i) => {
    for (const [re, msg, scope] of RULES) {
      if (scope && !scope.includes(rel)) continue
      if (re.test(line)) {
        // Whitelist exemption anchors to the SAME LINE only — a look-back window would exempt
        // any violation within a few lines of a registered fragment and let one entry silence a
        // whole drifting neighbourhood.
        if (WHITELIST.some(w => line.includes(w))) continue
        hits.push(`${rel}:${i + 1}  [${msg}]\n    ${line.trim().slice(0, 120)}`)
      }
    }
  })
}
// OUR ROOT (GATE_ROOT-aware) is passed so fixture trees' component <style> blocks enter the
// scan (cssSources() without a root argument always uses the real checkout root).
for (const { rel, css } of cssSources(ROOT).filter(src => src.rel.includes("renderer"))) {
  const lines = css.split(/\r?\n/)
  lines.forEach((line, i) => {
    for (const [re, msg] of RULES) {
      if (re.test(line)) {
        // same-line anchor only (mirror of the note in the FILES loop).
        if (WHITELIST.some(w => line.includes(w))) continue
        hits.push(`${rel}:${i + 1}  [${msg}]`)
      }
    }
  })
}

if (hits.length) {
  console.error(`✗ token 纪律检查失败，${hits.length} 处命中（写死浅色值会在深色模式下破损）：`)
  hits.forEach(h => console.error('  ' + h))
  console.error('\n改法：面板/卡片/弹层背景 → var(--panel, #fff)；页面底 → var(--bg, #fff)；文字 → var(--text-*)；浅灰底 → var(--gray-bg)。')
  console.error('确属功能本意白色的（如滑块圆点），往本文件 WHITELIST 登记并注释原因。')
  process.exit(1)
}

// —— Negative self-check (same shape as check-hover-contrast): inject bad samples into RULES and
// prove "removing the guard must red", guarding against a rotted always-green regex ——
// The trigger is the --selftest CLI flag, not an ambient env var (fail-closed doctrine: an env
// var can leak into unrelated gate invocations and silently change a gate's verdict); the env
// var stays as a legacy alias only because the unit suite invokes the gate through it. The
// self-test runs BEFORE the green pass line — a red self-test must never be preceded by a green
// ✓ in the output.
if (process.argv.includes('--selftest') || process.env.TOKEN_SELFTEST === '1') {
  const samples = [
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: #fff;'],
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: #ffffff;'],
    // 4-digit and 8-digit white hex forms
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: #fff8;'],
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: #ffffffee;'],
    // `white` keyword and alpha-less rgb/hsl white forms
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: white;'],
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: rgb(255,255,255);'],
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: hsl(0, 0%, 100%);'],
    ['R1b 高不透明白面板底(α≥.5)硬编码 → var(--panel)', 'background: rgba(255,255,255,.9);'],
    ['R2 近白浅底 → var(--gray-bg) 或 var(--panel)', 'background: #f5f7f7;'],
    // 8-digit near-white (with alpha)
    ['R2 近白浅底 → var(--gray-bg) 或 var(--panel)', 'background: #f5f7f7ee;'],
    ['R3 文字灰散值 → var(--text-1)/var(--text-2)/var(--text-3)', 'color: #333;'],
    ['R3 文字灰散值 → var(--text-1)/var(--text-2)/var(--text-3)', 'color: #000000;'],
    // 4-digit and 8-digit gray-text forms (with alpha)
    ['R3 文字灰散值 → var(--text-1)/var(--text-2)/var(--text-3)', 'color: #3338;'],
    ['R3 文字灰散值 → var(--text-1)/var(--text-2)/var(--text-3)', 'color: #33333388;'],
    ['R3 文字灰散值 → var(--text-1)/var(--text-2)/var(--text-3)', 'color: #6d6d6dee;'],
  ]
  const broken = []
  for (const [msg, sample] of samples) {
    const rule = RULES.find(([re, m]) => m === msg)
    if (!rule) { broken.push(msg + ' (rule missing)'); continue }
    if (!rule[0].test(sample)) broken.push(msg + ' <- ' + sample)
  }
  if (broken.length) {
    console.error('✗ token 门禁自检失败：坏样本未被对应正则命中（护栏已腐烂恒绿）:')
    broken.forEach(b => console.error('  ' + b))
    process.exit(1)
  }
  console.log('✓ token 门禁自检：坏规则正则全部命中（负向验证通过）')
}
