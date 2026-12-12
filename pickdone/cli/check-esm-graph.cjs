#!/usr/bin/env node
/* ESM import/export matching gate — SFC + Vite layout:
 * A default import from a module that only has named exports blanks the whole render chain at
 * boot; a broken import edge is a white screen, so every edge is checked statically.
 * Checks:
 *   1. Every import target file exists (including Windows case check)
 *   2. Named imports exist in the target's export set; a default import requires export default
 *   3. Dynamic import() targets exist (targets escaping renderer/js go through the alias list)
 * SFC handling: for .vue the <script> body is taken, type annotations are stripped with
 * typescript.transpileModule, then handed to acorn; 'vue'/'solarlunar' bare names are legal
 * vite.config aliases (resolved at build time, guaranteed at runtime by the Vite output).
 */
const fs = require('fs')
const path = require('path')
const acorn = require('acorn')
const ts = require('typescript')

const ROOT = process.env.GATE_ROOT || path.resolve(__dirname, '..') // GATE_ROOT: golden-fixture self-tests point the gate at a temp tree
const SRC = path.join(ROOT, 'renderer', 'js')
const ENTRY = path.join(SRC, 'main.js')
// Dynamic imports may escape renderer/js only as BARE specifiers (existence escape is
// `!spec.startsWith('.')` — a substring list would let relative paths containing
// "node_modules" dodge the existence check)
const ALIAS_BARE = new Set(['vue', 'solarlunar'])

const errors = []
const visited = new Set()

// shared walker (lib-filescan.cjs): shared directory exclusions and extension set
// (.js/.vue/.cjs/.mjs); withFileTypes skips entries that vanish mid-walk instead of crashing
const { listFiles } = require('./lib-filescan.cjs')

function vueScript (file, src) {
  if (!file.endsWith('.vue')) return src
  // Every <script> block is taken (a two-script SFC — setup + options — is legal under
  // @vitejs/plugin-vue) and joined; the regex must not require a newline after `<script ...>`
  // (a single-line `<script>import ... </script>` is legal too). An empty body means no script
  // -> no edges -> nothing to check.
  const blocks = [...src.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1].trim()).filter(Boolean)
  return blocks.join('\n')
}

/** Resolve an import specifier to an absolute path (tries .js/.vue completion); returns null when missing */
function resolveImport (fromFile, spec) {
  if (ALIAS_BARE.has(spec)) return { external: true }
  if (!spec.startsWith('.')) return { external: true } // bare specifier (should be zero under this architecture; any occurrence is reported)
  const base = path.resolve(path.dirname(fromFile), spec)
  const candidates = [base, base + '.js', base + '.vue', path.join(base, 'index.js')]
  // statSync alone inside try/catch: a throw (including a target vanishing between an
  // existsSync probe and the stat) means a missing target and falls through to the { file: null }
  // red path — it must not crash the gate with a raw stack trace.
  for (const c of candidates) {
    try { if (fs.statSync(c).isFile()) return { file: c } } catch { /* vanished mid-gate → treat as missing */ }
  }
  return { file: null }
}

/** Bare-name resolvability for DYNAMIC imports — extract the package name (scoped @a/b aware)
 *  and require it to exist under node_modules. This is the minimum existence bar: the real
 *  bundler resolution (vite) may still differ, but a name with no node_modules entry can never
 *  resolve. */
function bareResolvable (spec) {
  const m = spec.match(/^(@[^/]+\/[^/]+|[^/.@][^/]*)/)
  if (!m) return false
  return fs.existsSync(path.join(ROOT, 'node_modules', m[1]))
}

/** Windows case check: compare each path segment against the real on-disk directory entry.
 *  Only the segments below ROOT: how the machine spells the folders above the project is not
 *  the project's doing (a runner's temp dir can be an 8.3 short name such as RUNNER~1, which
 *  never equals the real directory entry). */
function caseMatches (file) {
  let cur = ROOT
  const segs = path.relative(ROOT, file).split(path.sep)
  for (const seg of segs) {
    const real = fs.readdirSync(cur).find(s => s === seg)
    if (real !== seg) return false
    cur = path.join(cur, seg)
  }
  return true
}

// collectExports is called per import edge; cache per file so the star-export bookkeeping is
// computed once and stays consistent between the default/named checks below.
const exportCache = new Map()

function collectExports (file) {
  if (exportCache.has(file)) return exportCache.get(file)
  const src = fs.readFileSync(file, 'utf8')
  const names = new Set()
  let hasDefault = false
  let hasStarExport = false // `export * from './x'` — this module's export set is NOT enumerable
  for (const node of parse(file, src)) {
    if (node.type === 'ExportDefaultDeclaration') hasDefault = true
    else if (node.type === 'ExportAllDeclaration') {
      // `export * from` is a legal re-export form — the star surface is unknown here, so
      // named-import existence checks against this module must be skipped (see checkFile). The
      // edge itself still gets existence/case-checked at the re-export target via the module's
      // own ImportDeclaration-equivalent below.
      hasStarExport = true
    } else if (node.type === 'ExportNamedDeclaration') {
      for (const s of node.specifiers) {
        // `export { x as default }` is a legal default export form.
        const exported = s.exported.name || s.exported.value
        if (exported === 'default') hasDefault = true
        else names.add(exported)
      }
      if (node.declaration) {
        const d = node.declaration
        if (d.id) names.add(d.id.name)
        else if (d.declarations) for (const decl of d.declarations) walkNames(decl.id, names)
      }
    }
  }
  // A .vue module gets its component default export implicitly from @vitejs/plugin-vue.
  if (file.endsWith('.vue')) hasDefault = true
  const exp = { names, hasDefault, hasStarExport }
  exportCache.set(file, exp)
  return exp
}

function walkNames (id, set) {
  if (!id) return
  if (id.type === 'Identifier') set.add(id.name)
  else if (id.type === 'ObjectPattern') for (const p of id.properties) walkNames(p.value || p.argument, set)
  else if (id.type === 'ArrayPattern') for (const el of id.elements) walkNames(el, set)
}

// Walk every node reachable from the top-level body and collect ALL ImportExpressions (string-
// literal sources only; non-literal sources cannot be statically resolved). Top-level matching
// alone would miss a dynamic import NESTED inside a function or arrow body
// (defineAsyncComponent(() => import('./X.vue')), .then(m => ...) chains inside handlers).
// A node is visited once per file — the top-level loop does not handle ImportExpression itself,
// so there is no double-count.
function collectImportExpressions (node, out, seen) {
  if (!node || typeof node !== 'object' || seen.has(node)) return
  seen.add(node)
  if (node.type === 'ImportExpression') out.push(node)
  for (const key of Object.keys(node)) {
    const v = node[key]
    if (Array.isArray(v)) {
      for (const c of v) if (c && typeof c === 'object') collectImportExpressions(c, out, seen)
    } else if (v && typeof v === 'object' && key !== 'loc' && key !== 'range') {
      collectImportExpressions(v, out, seen)
    }
  }
}

function parse (file, src) {
  let code = vueScript(file, src)
  if (file.endsWith('.vue')) {
    code = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESLatest } }).outputText
  }
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' })
  return ast.body
}

function checkFile (file) {
  if (visited.has(file)) return
  visited.add(file)
  const src = fs.readFileSync(file, 'utf8')
  let body
  try { body = parse(file, src) } catch (e) {
    errors.push(`${path.relative(ROOT, file)}: 解析失败 ${e.message}`)
    return
  }
  for (const node of body) {
    let spec = null, isReexport = false
    if (node.type === 'ImportDeclaration') spec = node.source.value
    else if (node.type === 'ExportAllDeclaration' && typeof node.source.value === 'string') spec = node.source.value // `export * from './x'` — check the re-export edge too
    else if (node.type === 'ExportNamedDeclaration' && node.source && typeof node.source.value === 'string') {
      // `export { x } from './y'` named re-exports get import-equal treatment: the target's
      // existence/case and the re-exported name's existence in the target are all checked (a
      // broken spec here is the same white-screen shape as a broken import).
      spec = node.source.value
      isReexport = true
    }
    if (!spec) continue
    // Side-effect style imports (`import './ui-system.css'`) are bundler stylesheet assets, not
    // JS modules: they have no export surface and cannot be acorn-parsed. Existence is still
    // checked (a missing stylesheet is a silent style loss), the edge just ends there.
    if (/\.(css|s[ac]ss|less)(\?.*)?$/.test(spec)) {
      if (!resolveImport(file, spec).external && !resolveImport(file, spec).file) {
        errors.push(`${path.relative(ROOT, file)}: 样式表导入目标不存在 "${spec}"`)
      }
      continue
    }
    const r = resolveImport(file, spec)
    if (r.external) {
      // STATIC bare imports still need the alias (no bundler in this architecture).
      if (!ALIAS_BARE.has(spec)) {
        errors.push(`${path.relative(ROOT, file)}: 裸名导入 "${spec}"（本架构无 bundler,禁止 node_modules 裸导入）`)
      }
      continue
    }
    if (!r.file) {
      errors.push(`${path.relative(ROOT, file)}: import 目标不存在 "${spec}"`)
      continue
    }
    if (!caseMatches(r.file)) errors.push(`${path.relative(ROOT, file)}: import 大小写与磁盘不符 "${spec}"`)
    // (dynamic imports are handled below — collected from the whole file, nested bodies included)
    const exp = collectExports(r.file)
    if (isReexport) {
      // named re-export `export { local as exported } from './y'` — the LOCAL name must exist
      // in the target's export set (mirrors the import check; star surfaces stay skipped).
      for (const s of node.specifiers) {
        if (exp.hasStarExport) continue
        const want = s.local && (s.local.name || s.local.value)
        if (want === 'default') {
          if (!exp.hasDefault) errors.push(`${path.relative(ROOT, file)}: 再导出 default 自 "${spec}" 但目标无 export default（白屏级）`)
        } else if (!exp.names.has(want)) {
          errors.push(`${path.relative(ROOT, file)}: 命名再导出 { ${want} } 不在 "${spec}" 的导出中（白屏级）`)
        }
      }
      checkFile(r.file)
      continue
    }
    for (const imp of (node.specifiers || [])) {
      if (imp.type === 'ImportDefaultSpecifier' && !exp.hasDefault) {
        // `export * from` never re-exports a default, so the default check stays strict even
        // for star surfaces.
        errors.push(`${path.relative(ROOT, file)}: 默认导入 "${spec}" 但目标无 export default（白屏级）`)
      } else if (imp.type === 'ImportSpecifier') {
        // A module that `export * from`s has a NON-enumerable export surface here — its
        // names may come from the star target, unknown to this static gate. Skip the
        // named-existence check (existence/case of the re-export chain is still checked);
        // enumerating the full star closure would duplicate the runtime resolution Vite
        // already guarantees, and a wrong "not exported" verdict is a white-screen-class
        // false alarm on legal code.
        if (exp.hasStarExport) continue
        const want = imp.imported.name || imp.imported.value
        if (!exp.names.has(want)) errors.push(`${path.relative(ROOT, file)}: 命名导入 { ${want} } 不在 "${spec}" 的导出中（白屏级）`)
      }
    }
    checkFile(r.file)
  }

  // Dynamic imports are collected from the WHOLE file — nested inside function/arrow bodies
  // (defineAsyncComponent(() => import('./X.vue')), promise chains in handlers, awaited
  // imports in store actions). Existence and Windows-case are checked; export surfaces are not
  // (dynamic imports stay existence-only).
  const dyn = []
  collectImportExpressions({ type: 'Program', body }, dyn, new Set())
  for (const node of dyn) {
    if (typeof node.source.value !== 'string') continue
    const spec = node.source.value
    const r = resolveImport(file, spec)
    if (r.external) {
      // dynamic BARE names are not unconditionally exempt: a bare name must resolve against
      // the vite alias set OR node_modules — anything else is a guaranteed runtime import
      // failure (same white-screen class as a missing relative target).
      if (!ALIAS_BARE.has(spec) && !bareResolvable(spec)) {
        errors.push(`${path.relative(ROOT, file)}: 动态裸名导入 "${spec}" 无法解析（不在别名表且 node_modules 中不存在）`)
      }
      continue
    }
    if (!r.file) {
      // Relative specs are always in-graph and must exist on disk (a relative path containing
      // "node_modules" is NOT an external escape hatch — it is checked like any other relative
      // target).
      errors.push(`${path.relative(ROOT, file)}: import 目标不存在 "${spec}"`)
      continue
    }
    if (!caseMatches(r.file)) errors.push(`${path.relative(ROOT, file)}: import 大小写与磁盘不符 "${spec}"`)
  }
}

checkFile(ENTRY)
// Whole-graph backstop: modules not referenced from the entry also get the export-parse health check
for (const f of listFiles(SRC)) {
  if (!visited.has(f)) {
    try { parse(f, fs.readFileSync(f, 'utf8')) } catch (e) { errors.push(`${path.relative(ROOT, f)}: 解析失败 ${e.message}`) }
  }
}

if (errors.length) {
  console.error('[check-esm-graph] FAIL')
  for (const e of errors) console.error('  ' + e)
  process.exit(1)
}
console.log(`[check-esm-graph] OK (${visited.size} modules from entry, full-tree parse OK)`)
