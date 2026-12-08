#!/usr/bin/env node
/* eslint-env node */
/**
 * Boot-order gate — deterministic static scan of pickdone/src/main top-level
 * scope only (function bodies skipped).
 *
 * Catches the two top-level TDZ crash shapes that break main-process boot:
 *   (1) use-before-declaration of a top-level let/const: identifier read or
 *       assigned on a line ABOVE its own declaration line in the same module
 *       (assignment counts — `x = foo()` above `let x` is the classic shape).
 *   (2) require(...) destructuring placed BELOW the first top-level use of any
 *       name it binds (the "require below first use" shape).
 *
 * Pure static text/AST scan (acorn, already in node_modules). No electron, no
 * execution, no fixtures from the live app. Function bodies and class bodies are
 * skipped: a forward reference inside a function defined before the declaration
 * is legal and must not flag.
 *
 * Usage:
 *   node cli/check-boot-order.cjs           # full scan of src/main (check:all tier)
 *   node cli/check-boot-order.cjs --staged  # only git-staged src/main files (pre-commit tier)
 */
const fs = require('fs')
const path = require('path')
const acorn = require('acorn')

const ROOT = process.env.GATE_ROOT || path.join(__dirname, '..') // GATE_ROOT: golden-fixture self-tests point the gate at a temp tree
const TARGET = path.join(ROOT, 'src', 'main')

// Shared walker (lib-filescan.cjs) with the same skip-list as the other gates (it includes
// renderer-dist; a no-op under src/main). Extensions are .js/.cjs/.mjs only — no .vue: acorn
// parses raw script and vue SFCs are not part of the main boot graph.
const { listFiles } = require('./lib-filescan.cjs')

function parse (code) {
  for (const sourceType of ['module', 'script']) {
    try {
      return acorn.parse(code, { ecmaVersion: 'latest', sourceType, locations: true })
    } catch { /* try next mode */ }
  }
  return null
}

// Nodes whose entire subtree is an inner scope: identifier references inside
// them resolve at call time, not at boot, so they are invisible to this gate.
const SCOPE_STOP = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ClassDeclaration', 'ClassExpression'])

// Identifiers that are property keys / member accesses, not variable references.
function isNonReference (node, parent) {
  if (!parent) return false
  if (parent.type === 'MemberExpression' && parent.property === node && !parent.computed) return true
  if (parent.type === 'Property' && parent.key === node && !parent.computed) return true
  if ((parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && parent.key === node && !parent.computed) return true
  if (parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') return true
  return false
}

// Collect Identifier references in a subtree, skipping inner scopes and
// non-references. `skipIds` is a Set of AST nodes to ignore (declaration ids).
function collectUses (node, parent, skipIds, out) {
  if (!node || typeof node.type !== 'string') return
  if (SCOPE_STOP.has(node.type)) return
  if (node.type === 'Identifier') {
    if (!skipIds.has(node) && !isNonReference(node, parent)) out.push(node)
    return
  }
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue
    const child = node[key]
    if (Array.isArray(child)) {
      for (const c of child) if (c && typeof c.type === 'string') collectUses(c, node, skipIds, out)
    } else if (child && typeof child.type === 'string') {
      collectUses(child, node, skipIds, out)
    }
  }
}

function declaratorIds (decl) {
  const ids = []
  // Bind ONLY pattern bindings. A generic walk of every child key of a destructuring
  // Property would also register the KEY of `{ a: b }` as a phantom binding and raise a
  // require-below-first-use false red for a name that is not bound at all.
  const walk = n => {
    if (!n || typeof n.type !== 'string') return
    if (n.type === 'Identifier') { ids.push(n); return }
    if (n.type === 'ObjectPattern') { for (const p of n.properties) walk(p.value || p.argument); return }
    if (n.type === 'ArrayPattern') { for (const el of n.elements) walk(el); return }
    if (n.type === 'AssignmentPattern') { walk(n.left); return }
    if (n.type === 'RestElement') { walk(n.argument); return }
  }
  for (const d of decl.declarations) walk(d.id)
  return ids
}

function checkFile (file, rel) {
  const code = fs.readFileSync(file, 'utf8')
  const ast = parse(code)
  if (!ast) return { parseError: true, findings: [] }
  const findings = []

  // Unwrap export wrappers so exported declarations count as top-level.
  const stmts = ast.body.map(s => {
    if (s.type === 'ExportNamedDeclaration' && s.declaration) return s.declaration
    if (s.type === 'ExportDefaultDeclaration' && s.declaration) return s.declaration
    return s
  })

  // Pass 0: top-level declaration registry (all kinds — used to disambiguate
  // require-binding names that are also locally declared).
  const declaredAnywhere = new Map() // name -> line
  const letConst = new Map() // name -> { line, kind, stmtIdx }
  stmts.forEach((stmt, idx) => {
    if (stmt.type !== 'VariableDeclaration') return
    for (const id of declaratorIds(stmt)) {
      if (!declaredAnywhere.has(id.name)) declaredAnywhere.set(id.name, stmt.loc.start.line)
      if (stmt.kind === 'let' || stmt.kind === 'const') {
        if (!letConst.has(id.name)) letConst.set(id.name, { line: stmt.loc.start.line, kind: stmt.kind, stmtIdx: idx })
      }
    }
  })

  // Pass 1: top-level identifier uses (declaration ids excluded, function and
  // class bodies skipped), per statement, in source order.
  const uses = [] // { name, line, stmtIdx }
  stmts.forEach((stmt, idx) => {
    const skipIds = new Set()
    if (stmt.type === 'VariableDeclaration') for (const id of declaratorIds(stmt)) skipIds.add(id)
    const found = []
    collectUses(stmt, null, skipIds, found)
    for (const u of found) uses.push({ name: u.name, line: u.loc.start.line, stmtIdx: idx })
  })

  // Check (1): let/const used (read OR assigned) textually above its declaration line.
  const firstUseLine = new Map() // name -> min use line
  for (const u of uses) {
    const prev = firstUseLine.get(u.name)
    if (prev === undefined || u.line < prev) firstUseLine.set(u.name, u.line)
  }
  for (const [name, decl] of letConst) {
    const useLine = firstUseLine.get(name)
    if (useLine !== undefined && useLine < decl.line) {
      findings.push(`[${rel}:${useLine}] '${name}' used before its '${decl.kind}' declaration at line ${decl.line} (top-level TDZ: boot-order crash)`)
    }
  }

  // Check (2): require destructuring below the first top-level use of a bound name.
  stmts.forEach((stmt, idx) => {
    if (stmt.type !== 'VariableDeclaration') return
    for (const d of stmt.declarations) {
      if (!d.init || d.init.type !== 'CallExpression') continue
      const callee = d.init.callee
      if (callee.type !== 'Identifier' || callee.name !== 'require') continue
      if (!d.init.arguments.length || d.init.arguments[0].type !== 'Literal') continue
      if (d.id.type !== 'ObjectPattern') continue
      // Set: shorthand pattern properties yield key+value twins — dedupe.
      const names = [...new Set(declaratorIds({ declarations: [d] }).map(n => n.name))]
      for (const name of names) {
        // If the name is also declared by another top-level declaration, the
        // earlier use may refer to that binding — ambiguous, do not flag.
        const otherDecls = [...declaredAnywhere.entries()].filter(([n, l]) => n === name && l !== stmt.loc.start.line)
        if (otherDecls.length) continue
        const useLine = firstUseLine.get(name)
        if (useLine !== undefined && useLine < stmt.loc.start.line) {
          findings.push(`[${rel}:${stmt.loc.start.line}] require destructuring binds '${name}', first top-level use is at line ${useLine} (require below first use)`)
        }
      }
    }
  })

  return { parseError: false, findings }
}

function main () {
  const args = process.argv.slice(2)
  let files
  if (args.includes('--staged')) {
    const { execFileSync } = require('child_process')
    // Git runs hooks with GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE injected; with GIT_DIR set,
    // `rev-parse` resolves against the hook's cwd instead of the real worktree root. The
    // injected git env must be stripped for BOTH calls (same rule as check-file-size.cjs).
    const gitEnv = () => {
      const e = { ...process.env }
      delete e.GIT_DIR; delete e.GIT_WORK_TREE; delete e.GIT_INDEX_FILE
      return e
    }
    const gitOpts = { cwd: ROOT, encoding: 'utf8', env: gitEnv() }
    // ACMR: `git mv` yields only an R entry, so ACM would skip renamed files (aligned with
    // lint-staged.mjs). quotePath=false: non-ASCII file names are otherwise printed as quoted
    // octal escapes, silently dropped by the extension regex, and the gate scans 0 files green.
    // `-c` applies to this call only and is not inherited by the child process.
    const out = execFileSync('git', ['-c', 'core.quotePath=false', 'diff', '--cached', '--name-only', '--diff-filter=ACMR'], gitOpts)
    // Git prints paths relative to the REPO toplevel, which is NOT this dir (pickdone/ nests
    // inside the repo root), so the raw toplevel-relative paths never match the src/main regex.
    // Strip the textual prefix git reports for ROOT (`--show-prefix`); a path that does not
    // carry the prefix is dropped rather than matched loosely.
    // Deliberately NOT path.relative(top, ...): on a mapped network drive --show-toplevel comes
    // back as a UNC path (//host/share/...) that is not byte-comparable with the drive-letter
    // ROOT, and the relative() round-trip yields an absolute UNC string that drops every staged
    // src/main file from the scan surface.
    const prefix = execFileSync('git', ['rev-parse', '--show-prefix'], gitOpts).trim().replace(/\\/g, '/')
    const toRootRel = f => {
      const s = String(f).replace(/\\/g, '/')
      if (!prefix) return s
      return s.startsWith(prefix) ? s.slice(prefix.length) : null
    }
    const names = out.split('\n').filter(Boolean)
    const stagedMain = names
      .filter(f => /\.(?:js|cjs|mjs)$/.test(f))
      .map(toRootRel)
      .filter(rel => rel && /^src[\\/]main[\\/]/.test(rel))
    // diff-filter=ACM only yields added/copied/modified paths, so every listed file MUST exist on
    // disk; silently dropping a missing one would shrink the scan surface to a fake-green.
    const missing = stagedMain.filter(f => !fs.existsSync(path.join(ROOT, f)))
    if (missing.length) {
      console.error('✗ boot-order --staged: staged src/main file(s) not found on disk — scan surface would silently shrink, refusing to fake-green:\n  ' + missing.join('\n  '))
      process.exit(1)
    }
    if (!stagedMain.length) {
      // Fake-green tripwire (same policy as check-file-size.cjs): src/main js files ARE staged
      // in the toplevel but none matched after mapping to ROOT (path normalization or prefix
      // stripping failed) — the scan surface collapsed, so refuse to pass silently. The
      // breaker regex accepts a LEADING separator OR a string start, because the filter above
      // anchors on ROOT-relative paths (`^src[\\/]main[\\/]`); anchoring it only on a leading
      // separator would make it unreachable under a repo-top root.
      const anyMainStaged = names.some(f => /\.(?:js|cjs|mjs)$/.test(f) && /(?:^|[\\/])src[\\/]main[\\/]/.test(f))
      if (anyMainStaged) {
        console.error('✗ boot-order --staged: 存在 staged 的 src/main js 文件但扫描清单为空（路径归一化失效），拒绝假绿')
        process.exit(1)
      }
    }
    files = stagedMain.map(f => path.join(ROOT, f))
  } else {
    // Default mode must not ignore the shared walker's readdir errors — a vanished/unreadable
    // src/main would collapse the scan to a green "scanned 0 files" pass (lib-filescan reports
    // the readdir failures instead of throwing). Fail closed like the --staged missing-file
    // breaker above: readdirErrors > 0, or a missing TARGET dir with zero files, is a broken
    // scan surface and never passes. A readable but genuinely EMPTY dir stays green (GATE_ROOT
    // fixture trees legitimately scan nothing).
    const readdirErrors = []
    files = listFiles(TARGET, { errors: readdirErrors })
    const surfaceBroken = readdirErrors.length > 0 || !fs.existsSync(TARGET)
    if (files.length === 0 && surfaceBroken) {
      console.error(`✗ boot-order: src/main 扫描面塌缩为 0 且目录缺失/读取失败（改名/权限错误），拒绝假绿: ${TARGET}`)
      if (readdirErrors.length) console.error('  ' + readdirErrors.join('\n  '))
      process.exit(1)
    }
    if (readdirErrors.length) {
      console.error('  ⚠ boot-order: src/main 部分子目录读取失败（扫描面缩小，大声告警）:\n  ' + readdirErrors.join('\n  '))
    }
  }

  const errors = []
  let scanned = 0
  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/')
    const { parseError, findings } = checkFile(file, rel)
    if (parseError) { errors.push(`[${rel}] could not parse file (neither module nor script mode)`) ; continue }
    scanned++
    errors.push(...findings)
  }

  if (errors.length) {
    console.error('✗ 启动顺序门禁失败（top-level TDZ / require 位置）：')
    for (const e of errors) console.error('  ' + e)
    console.error('  修复：把 let/const 声明与 require 移到其首次顶层使用之前（函数体内前向引用不受限）。')
    process.exit(1)
  }
  console.log(`✓ 启动顺序门禁通过（扫描 src/main ${scanned} 个文件，use-before-declaration 0，require-below-first-use 0）`)
}

main()
