#!/usr/bin/env node
/**
 * Style token discipline check (SOP-03 automation) — prevents "dark-mode white block" regressions
 * Background: repeated dark-mode failures in 2026-08 (category-page group white cards / EP select white blocks / white notification toasts),
 * all rooted in source CSS hardcoding light values while the theme-dark patch missed them. Rule: panel-type backgrounds must use tokens.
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
// w29(2026-11-01): matching is SAME-LINE only — a fragment no longer exempts violations that
// merely sit within 8 lines below it (the old look-back let one entry silence a drifting window).
const WHITELIST = [
  '纯白定稿', // tomato-float card background: intentionally pure white as marked by a comment (whitelist matches by inline comment)
  'sn-dot.none', // sidebar no-category dot's white center
  'border-radius: 50%; background: #fff', // el-switch knob white circle (standard control shape, contrast against the colored track)
  'xs-printing', // print background
  'ds-today-dot', // white today-dot on brand background
  'td-check-svg', // checkmark stroke
  '--dot:#f2a63b', '--dot:#7ac74f', // Onboarding demo category colors
  '.tomato {', // tomato float card: user-final 2026-08-31 "interior always pure white, never theme-flipped" (context match)
  'tf-abandon', // abandon mini-dialog: forced light-token scope, white card by design (context match)
  '玻璃白', // tomato-float glass sub-cards: intentionally NOT var(--panel) (comment says why, inline)
  'sc-list li::before', // white bullet dots on the brand-color narrative panel (surface is var(--brand))
  '.tf-noise {', // float widget noise panel: same glass-white as the card (by design, widget surface)
  'cross-qr-box', // QR code quiet zone must stay pure white for camera scannability in dark mode
]

const RULES = [
  // 2026-10-28 W18: 旧 `#fff(?:fff)?\b` 只认 3/6 位,漏 4 位(#fff8 半透明白)与 8 位(#ffffffee
  // 带α白)——深色模式同样破损。扩成 #f{3} + 0..5 个 hex + 词边界:覆盖 3/4/6/8 位(以及保守
  // 的 5/7 位非法长度,误报成本可忽略);\b + 回溯使 `#ffffffx` 这类更长非 hex 词不被吃进。
  // W84 F4(2026-11-25): 旧 R1 只认 #f.. hex 字面量——dark-mode 白块可用 CSS 关键字 `white`
  // 与无 α 的 rgb(255,255,255) / hsl(..,..,100%) 全白形态绕过。扩成同一 R1 的四分支替代:
  // hex(原样) | \bwhite\b 关键字(whitesmoke 因词边界不误伤) | 无 α rgb 三 255 | 无 α hsl
  // 亮度 100%(白 ⟺ L=100%,逗号与空格两种 CSS 语法均容忍)。
  [/background(?:-color)?:\s*(?:#f{3}[0-9a-f]{0,5}\b|\bwhite\b|rgba?\(\s*255\s*,\s*255\s*,\s*255\s*\)|hsla?\(\s*[\d.]+(?:%|deg)?\s*[, ]\s*[\d.]+%\s*[, ]\s*100%\s*\))/i, 'R1 面板白底硬编码 → var(--panel, #fff)'],
  [/background(?:-color)?:\s*rgba?\(\s*255\s*,\s*255\s*,\s*255\s*,\s*(?:\.[5-9]\d*|1)\s*\)/i, 'R1b 高不透明白面板底(α≥.5)硬编码 → var(--panel)'],
  // R2 同理(W18):6 位近白 + 可选 2 位 hex α → 同时覆盖 8 位(#f5f7f7ee);4 位/3 位展开(#fafa
  // /#f5f)不是这批近白色,不纳入以免误伤。
  [/background(?:-color)?:\s*#(fafbfc|f5f7f7|f8f9fa|f5f5f5|f0f2f5)(?:[0-9a-f]{2})?\b/i, 'R2 近白浅底 → var(--gray-bg) 或 var(--panel)'],
  // R3 同理(W83 F4, 2026-11-25): 旧 `(333\b|333333|...)\b` 因 \b 在 "3|a" 之间失配,4 位(#3338)
  // 与 8 位(#33333388 带 α)灰字逃逸(W18 已为 R1/R2 补过同类洞)。仿 R1 扩法:固定灰前缀 +
  // 0..4 个 hex + \b,覆盖 3/4/6/8 位(以及保守的 5/7 位非法长度,误报成本可忽略;\b+回溯使
  // `#333333x` 这类更长非 hex 词不被吃进)。
  [/color:\s*#(?:333333|333|000000|000|6d6d6d|606266)(?:[0-9a-f]{2}|[0-9a-f])?\b/i, 'R3 文字灰散值 → var(--text-1)/var(--text-2)/var(--text-3)'],
  // R4/R5 档位纪律（2026-09-04 归一）：原 scope 的 style-2/3.css 已在组件吸收重构中退役，
  // 存量散值随规则迁入各组件 <style>，全局层不再拦截（component-level 规则由组件作者维护）
]

// component <style> blocks joined the scan via the shared extractor (2026-09-07 convergence:
// previously four gates each hand-rolled .vue style extraction with divergent behavior)
const { cssSources } = require('./lib/css-sources.cjs')
const hits = []
for (const rel of FILES) {
  const p = path.join(ROOT, rel)
  // 正向断言:全局文件缺失=扫描面塌缩成 0 依旧恒绿(假绿)——直接红而非静默跳过
  if (!fs.existsSync(p)) { console.error(`✗ token 扫描目标缺失: ${rel}`); process.exit(1) }
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/)
  lines.forEach((line, i) => {
    for (const [re, msg, scope] of RULES) {
      if (scope && !scope.includes(rel)) continue
      if (re.test(line)) {
        // w29 fix(2026-11-01): the old 8-line look-back context match exempted ANY violation
        // line within 8 lines above a whitelist substring — one registered fragment silenced a
        // whole drifting window (new violations added nearby greened silently). Whitelist now
        // anchors to the SAME LINE only (存量实测：收紧后全量扫描 0 命中，无误伤).
        if (WHITELIST.some(w => line.includes(w))) continue
        hits.push(`${rel}:${i + 1}  [${msg}]\n    ${line.trim().slice(0, 120)}`)
      }
    }
  })
}
// W19: pass OUR ROOT (GATE_ROOT-aware) so golden fixture trees' component <style> blocks enter
// the scan — cssSources() otherwise always used the real checkout root and fixture-injected
// component-level violations could never be seen (the detector half of the gate was untestable)
for (const { rel, css } of cssSources(ROOT).filter(src => src.rel.includes("renderer"))) {
  const lines = css.split(/\r?\n/)
  lines.forEach((line, i) => {
    for (const [re, msg] of RULES) {
      if (re.test(line)) {
        // w29 fix(2026-11-01): same-line anchor only (mirror of the note in the FILES loop).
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

// —— 负向自检(与 check-hover-contrast 同款):对 RULES 本体注入坏样本,证明"拆掉护栏必红",防正则腐烂恒绿 ——
// W33 fix(2026-11-03): trigger moved from the TOKEN_SELFTEST env switch to the --selftest CLI
// flag (W21 fail-closed doctrine: an ambient env var can leak into unrelated gate invocations
// and silently change a gate's verdict) — the env var stays as a legacy alias only because
// tests/unit/cli/gate-must-fail-golden.test.mjs invokes the gate via env (file is outside this
// fix's territory). Order also fixed: the self-test now runs BEFORE the green pass line — the
// old order printed "✓ 通过" first, so a red self-test was preceded by a green ✓ in the output.
if (process.argv.includes('--selftest') || process.env.TOKEN_SELFTEST === '1') {
  const samples = [
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: #fff;'],
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: #ffffff;'],
    // W18: 4 位与 8 位白 hex 形态(护栏腐烂恒绿的防回归样本)
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: #fff8;'],
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: #ffffffee;'],
    // W84 F4: 关键字 white 与无 α rgb/hsl 全白形态(dark-mode 白块的字面量旁路封堵)
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: white;'],
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: rgb(255,255,255);'],
    ['R1 面板白底硬编码 → var(--panel, #fff)', 'background: hsl(0, 0%, 100%);'],
    ['R1b 高不透明白面板底(α≥.5)硬编码 → var(--panel)', 'background: rgba(255,255,255,.9);'],
    ['R2 近白浅底 → var(--gray-bg) 或 var(--panel)', 'background: #f5f7f7;'],
    // W18: 8 位近白(带 α)
    ['R2 近白浅底 → var(--gray-bg) 或 var(--panel)', 'background: #f5f7f7ee;'],
    ['R3 文字灰散值 → var(--text-1)/var(--text-2)/var(--text-3)', 'color: #333;'],
    ['R3 文字灰散值 → var(--text-1)/var(--text-2)/var(--text-3)', 'color: #000000;'],
    // W83 F4: 4 位与 8 位带 α 灰字形态(护栏腐烂恒绿的防回归样本)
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
