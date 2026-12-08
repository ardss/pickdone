#!/usr/bin/env node
/**
 * Dual-write inventory gate (data-authority ledger gate) — a structural defense line against "renderer localStorage mirror drifting from the authority source" defects.
 *
 * CLI and UI share src/main/db.js OPS + SQLite + the meta table — a single authoritative source by architecture.
 * Renderer localStorage mirrors whose sync rules go their own way break that authority. This gate requires:
 *   1) Every renderer localStorage write point (setItem/removeItem/safeSet) must be registered in tests/dualwrite-ledger.json
 *      — authority declares the source of truth: 'sqlite' (DB/meta is authoritative, LS is cache only, must document the calibration entry) or 'local-only' (local preference/runtime, no sync obligation)
 *   2) Ledger entries must still correspond to live code (keeps the ledger from rotting into decoration)
 *   3) Negative self-test: injecting a fake write point must turn the gate red (prevents an always-green gate)
 * A new write point = red gate: the developer must answer "who is the authority, when is it calibrated" — if you cannot answer, it is a design problem: fix the design before adding code.
 *
 * Usage: node cli/check-dualwrite.cjs           # gate
 *       DUALWRITE_SELFTEST=1 node cli/check-dualwrite.cjs   # negative self-test
 */
const fs = require('fs')
const path = require('path')

const ROOT = process.env.GATE_ROOT || path.join(__dirname, '..') // GATE_ROOT: unit tests point the gate at a temp fixture tree
const RENDERER = path.join(ROOT, 'renderer', 'js')
const LEDGER = path.join(ROOT, 'tests', 'dualwrite-ledger.json')
const SELFTEST = !!process.env.DUALWRITE_SELFTEST
// Dynamic-key ratchet: template-literal / computed write-point keys bail out to `<expr:...>`
// warning-only entries, so their COUNT is ratcheted to keep the invariant "a NEW write point =
// red". Ratchet baseline = 0 (any dynamic key reds the gate); the `--update-baseline` escape
// mirrors check-file-size.cjs: it only accepts a value <= the old one (down-tightening needs an
// explicit committed diff; up-tightening must never pass silently).
// GATE_DUALWRITE_BASELINE overrides the baseline path for fixture self-tests (same convention as
// GATE_ROOT / GATE_BASELINE).
const DYNAMIC_BASELINE = process.env.GATE_DUALWRITE_BASELINE || path.join(__dirname, 'dualwrite-dynamic-baseline.json')

function loadDynamicBaseline () {
  if (!fs.existsSync(DYNAMIC_BASELINE)) return 0 // no file = zero tolerance (the default)
  try {
    const raw = JSON.parse(fs.readFileSync(DYNAMIC_BASELINE, 'utf8'))
    const v = raw && raw.dynamicCount
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error('dynamicCount must be a non-negative number')
    return v
  } catch (e) {
    // An unreadable baseline must not silently disable the ratchet (same fail-closed posture
    // as check-file-size.cjs's corrupt structure-baseline.json handling).
    console.error('✗ dualwrite dynamic baseline exists but cannot be parsed (' + e.message + ') — the ratchet would silently run at zero exemptions, refusing fake-green')
    process.exit(1)
  }
}

// Shared walker (lib-filescan.cjs): uses the shared skip-list (node_modules/.git) and the
// shared extension set (.js/.vue/.cjs/.mjs).
const { listFiles: walk } = require('./lib-filescan.cjs')

/** Resolve an identifier key to its string literal via same-file `const ID = '...'` */
function resolveConst (src, id) {
  const re = new RegExp("const\\s+" + id + "\\s*=\\s*['\"]([^'\"]+)['\"]")
  const m = src.match(re)
  return m ? m[1] : null
}

/**
 * The scan matches the call head only, then extracts the first argument with a small
 * bracket/string-aware scanner (newlines allowed): a key must NOT be required to sit right
 * after `(` as an identifier or quoted literal — a template-literal key or a multi-line call
 * is still a write point that must enter the ledger.
 * Classification keeps the ledger keys stable: leading identifier (even `id(...)`)
 * -> resolveConst / `#id`; leading '...'/"..." literal -> its content. Anything else (template
 * literals, computed exprs) gets a `<expr:...>` bail-out key — counted and warned, NOT a red
 * "unregistered write point" problem (a key that cannot be named statically goes through as a
 * loud inventory entry); its count is governed by the dynamic-key ratchet.
 */
function extractFirstArg (src, openParenIdx) {
  let i = openParenIdx + 1
  while (i < src.length && /\s/.test(src[i])) i++ // newlines between ( and the key are fine
  const start = i
  let depth = 0
  let inStr = null
  for (; i < src.length; i++) {
    const ch = src[i]
    if (inStr) {
      if (ch === '\\') { i++; continue }
      if (ch === inStr) inStr = null
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') { inStr = ch; continue }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) return { arg: src.slice(start, i).trim() } // top-level closer = arg boundary
      depth--
    }
    if (depth === 0 && ch === ',') return { arg: src.slice(start, i).trim() }
  }
  return null // unterminated call (inside a template string being typed, etc.) — not a real arg
}

function classifyKey (arg, src) {
  let m
  // leading quoted literal — UNANCHORED at the end: `'repeatRule:' + id` is registered by the
  // literal prefix (dynamic prefix keys are registered by prefix)
  if ((m = arg.match(/^'([^']*)'/)) || (m = arg.match(/^"([^"]*)"/))) return { key: m[1] }
  // identifier, or identifier-led expr like id(x) / obj.k — keyed by the leading identifier
  if ((m = arg.match(/^[A-Za-z_$][\w$]*/))) {
    const lit = resolveConst(src, m[0])
    return { key: lit != null ? lit : `#${m[0]}` }
  }
  // static parse failed (template literal / computed first arg): bail out with an <expr:...> key
  // (counted as a warning, never a red problem by itself; see the dynamic-key ratchet)
  return { key: '<expr:' + arg.replace(/\s+/g, ' ').slice(0, 40) + '>', dynamic: true }
}

function scan () {
  const hits = []
  // Two passes over each file:
  //   pass A (primary): `localStorage . ?. setItem/removeItem (` — whitespace around the dot
  //     and the optional-chaining `?.` are both admitted, so `localStorage?.setItem(k,v)` and a
  //     wrapped `localStorage\n  .setItem(...)` are scanned. `safeSet(` keeps its exact no-space
  //     head: `safeSet (` is the DEFINITION, not a call.
  //   pass B (fallback): a bare `setItem(`/`removeItem(` not preceded by `.` or a word char —
  //     catches aliased/destructured write calls the localStorage-prefixed head can never see.
  //     Comment false-positives (prose such as "raw setItem (...)") are killed by blanking
  //     comments to same-length whitespace BEFORE matching, so string indexes and line numbers
  //     stay true. A B-hit overlapping an A span is dropped (no double registration of one call).
  const reA = /(localStorage\s*\??\.\s*(?:setItem|removeItem)|safeSet)\(/g
  const reB = /[^.\w](setItem|removeItem)\s*\(/g
  for (const file of walk(RENDERER)) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/')
    const src = fs.readFileSync(file, 'utf8')
    // blank comments in place (same length → indexes/line numbers unchanged). ONE alternating
    // scan: `/\*...\*/` and `//...` compete left-to-right, so a `/*` that only appears INSIDE a
    // line comment (e.g. "locales/*.js") is consumed by the line-comment arm first instead of
    // opening a phantom block comment that would blank real code up to the next `*/`.
    const stripped = src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, mm => mm.replace(/[^\n]/g, ' '))
    const aSpans = []
    let m
    while ((m = reA.exec(stripped))) {
      aSpans.push([m.index, m.index + m[0].length])
      const res = extractFirstArg(stripped, reA.lastIndex - 1)
      if (!res || !res.arg) continue
      const { key, dynamic } = classifyKey(res.arg, src)
      const line = src.slice(0, m.index).split('\n').length
      hits.push({ file: rel, key, line, dynamic: !!dynamic })
    }
    while ((m = reB.exec(stripped))) {
      const callStart = m.index + m[0].indexOf(m[1])
      if (aSpans.some(([s, e]) => callStart >= s && callStart < e)) continue // already caught by pass A
      const res = extractFirstArg(stripped, m.index + m[0].length - 1)
      if (!res || !res.arg) continue
      const { key, dynamic } = classifyKey(res.arg, src)
      const line = src.slice(0, m.index).split('\n').length
      hits.push({ file: rel, key, line, dynamic: !!dynamic, viaFallback: true })
    }
  }
  if (SELFTEST) hits.push({ file: 'renderer/js/__selftest__.js', key: 'dualwriteSelftestFakeKey', line: 1 })
  return hits
}

function main () {
  if (SELFTEST && !fs.existsSync(LEDGER)) {
    console.error('✗ 台账不存在:', LEDGER)
    process.exit(1)
  }
  const ledger = fs.existsSync(LEDGER) ? JSON.parse(fs.readFileSync(LEDGER, 'utf8')) : {}
  const hits = scan()
  if (process.env.DUALWRITE_INVENTORY) {
    const counts = new Map()
    for (const h of hits) counts.set(`${h.file}::${h.key}`, (counts.get(`${h.file}::${h.key}`) || 0) + 1)
    for (const [k, v] of [...counts].sort()) console.log(String(v).padStart(2), k)
    console.log('TOTAL', counts.size)
    return
  }

  const problems = []
  const seen = new Set()
  let dynamicCount = 0
  for (const h of hits) {
    const id = `${h.file}::${h.key}`
    seen.add(id)
    if (h.dynamic) { dynamicCount++; continue } // <expr:...> bail-out: loud warning below, never a red problem
    const entry = ledger[id]
    if (!entry) {
      problems.push(`未登记写点: ${id}:${h.line} —— 请回答「权威源是谁、何时校准」后登记进 tests/dualwrite-ledger.json`)
      continue
    }
    if (!['sqlite', 'local-only'].includes(entry.authority)) {
      problems.push(`台账条目 authority 非法(只允许 sqlite|local-only): ${id}`)
    }
    if (!entry.note || String(entry.note).trim().length < 4) {
      problems.push(`台账条目 note 缺失或过短(须写明同步规则/校准入口): ${id}`)
    }
  }
  for (const id of Object.keys(ledger)) {
    if (id.includes('<expr:')) continue // expr-summary keys drift with the code — never subject to the rot check
    if (!seen.has(id)) problems.push(`台账条目已无对应代码(腐烂条目,请核实后删除): ${id}`)
  }

  console.log(`[check-dualwrite] 扫描写点 ${hits.length} 处 / 台账 ${Object.keys(ledger).length} 条`)

  // Dynamic-key ratchet — the bail-out keys are inventory-visible warnings, but their
  // COUNT is ratcheted (see DYNAMIC_BASELINE above): dynamicCount above baseline is a
  // red problem, same verdict class as an unregistered write point.
  const dynamicBaseline = loadDynamicBaseline()
  if (process.argv.includes('--update-baseline')) {
    if (dynamicCount > dynamicBaseline) {
      console.error(`✗ [check-dualwrite] --update-baseline 拒绝升档: 当前 dynamicCount=${dynamicCount} > 基线 ${dynamicBaseline}（棘轮只降不升——先改静态键/人工登记，把数量降下来再降档）`)
      process.exit(1)
    }
    // Atomic write (mirror of check-file-size.cjs): a torn baseline JSON would fail-closed-red
    // every later run, so write to a temp file and rename.
    const tmp = `${DYNAMIC_BASELINE}.tmp-${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify({ dynamicCount }, null, 2) + '\n')
    fs.renameSync(tmp, DYNAMIC_BASELINE)
    console.log(`[check-dualwrite] 动态键基线已更新: ${dynamicBaseline} -> ${dynamicCount}（只降不升；0 = 禁止任何动态键写点）`)
    return
  }
  if (dynamicCount > dynamicBaseline) {
    problems.push(`动态键写点 ${dynamicCount} 处超过棘轮基线 ${dynamicBaseline}（0 = 禁止新增动态键）——改为静态键或人工登记台账后用 --update-baseline 降档`)
  }

  if (dynamicCount) {
    // Statically unparseable keys — inventory-visible, warned, NOT red (keeps the gate's
    // red = "unregistered static write point" semantics; these need a human naming pass instead)
    console.warn(`[check-dualwrite] ⚠ ${dynamicCount} 处写点键无法静态解析，已按 <expr:...> 兜底登记（请改为静态键或人工登记台账）:`)
    hits.filter(h => h.dynamic).forEach(h => console.warn(`  ⚠ ${h.file}:${h.line} ${h.key}`))
  }
  if (SELFTEST) {
    const caught = problems.some(p => p.includes('__selftest__'))
    console.log(caught ? '[check-dualwrite] 负向自测: 假写点被正确拦截 ✓' : '[check-dualwrite] 负向自测失败: 假写点未被拦截 ✗')
    process.exit(caught ? 0 : 1)
  }
  if (problems.length) {
    console.error(problems.map(p => '  ✗ ' + p).join('\n'))
    process.exit(1)
  }
  console.log('[check-dualwrite] 全部写点已登记且台账无腐烂 ✓')
}

main()
