#!/usr/bin/env node
/* ESM import/export matching gate — SFC+Vite 形态(2026-09-05 重写适配):
 * 历史锚点:noisePlayer.js 只有命名导出而 main.js 默认导入 → 整链白屏(4fddf5f 修复后立此门禁)。
 * 检查:
 *   1. 每条 import 目标文件存在(含 Windows 大小写核对)
 *   2. 命名导入存在于目标导出集;默认导入要求目标有 export default
 *   3. 动态 import() 目标存在(逃逸 renderer/js 的目标按白名单)
 * SFC 适配:.vue 取 <script> 体,经 typescript.transpileModule 剥掉类型注解再交 acorn;
 * 'vue'/'solarlunar' 裸名是 vite.config 的合法别名(编译期解析,运行时由 Vite 产物保证)。
 */
const fs = require('fs')
const path = require('path')
const acorn = require('acorn')
const ts = require('typescript')

const ROOT = process.env.GATE_ROOT || path.resolve(__dirname, '..') // GATE_ROOT: golden-fixture self-tests point the gate at a temp tree
const SRC = path.join(ROOT, 'renderer', 'js')
const ENTRY = path.join(SRC, 'main.js')
// Dynamic imports may escape renderer/js only as BARE specifiers (W28: existence escape is
// `!spec.startsWith('.')` — the old EXTERNAL_PREFIXES substring list made relative paths
// containing "node_modules" dodge the existence check)
const ALIAS_BARE = new Set(['vue', 'solarlunar'])

const errors = []
const visited = new Set()

// shared walker (lib-filescan.cjs): the old hand-rolled copy had NO directory exclusions and
// missed .cjs/.mjs, and its bare statSync crashed when a file vanished mid-walk (withFileTypes
// in the shared walker skips vanished entries instead)
const { listFiles } = require('./lib-filescan.cjs')

function vueScript (file, src) {
  if (!file.endsWith('.vue')) return src
  // W18 fix: the old regex required a newline right after `<script ...>`, so a
  // single-line script SFC (`<script>import ... </script>` on one line) matched
  // nothing and the WHOLE file silently fell out of the graph (0 edges checked).
  // Relax to any-body capture; an empty body after trim keeps the old behavior
  // (no script → no edges → nothing to check).
  // W85 F4 (2026-11-26): only the FIRST <script> block was taken — a legal two-script SFC
  // (setup block + options block, both valid under @vitejs/plugin-vue) had its SECOND block
  // escape the import/export graph entirely (bad imports / missing exports unchecked).
  // matchAll every script block and join them, same shape lib/css-sources.cjs uses for
  // multiple <style> blocks; the transpile+parse step then sees all edges.
  const blocks = [...src.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1].trim()).filter(Boolean)
  return blocks.join('\n')
}

/** Resolve an import specifier to an absolute path (tries .js/.vue completion); returns null when missing */
function resolveImport (fromFile, spec) {
  if (ALIAS_BARE.has(spec)) return { external: true }
  if (!spec.startsWith('.')) return { external: true } // bare specifier (should be zero under this architecture; any occurrence is reported)
  const base = path.resolve(path.dirname(fromFile), spec)
  const candidates = [base, base + '.js', base + '.vue', path.join(base, 'index.js')]
  // W85 F4 (2026-11-26): existsSync→statSync is a TOCTOU window — a target vanishing
  // between the two calls made statSync throw raw and crashed the whole gate with a stack
  // trace instead of the intended red verdict. statSync alone in try/catch: throw = missing
  // target → falls through to the existing { file: null } red path.
  for (const c of candidates) {
    try { if (fs.statSync(c).isFile()) return { file: c } } catch { /* vanished mid-gate → treat as missing */ }
  }
  return { file: null }
}

/** W33 (#3): bare-name resolvability for DYNAMIC imports — extract the package name (scoped
 *  @a/b aware) and require it to exist under node_modules. This is the minimum existence bar:
 *  the real bundler resolution (vite) may still differ, but a name with no node_modules entry
 *  can never resolve. */
function bareResolvable (spec) {
  const m = spec.match(/^(@[^/]+\/[^/]+|[^/.@][^/]*)/)
  if (!m) return false
  return fs.existsSync(path.join(ROOT, 'node_modules', m[1]))
}

/** Windows case check: compare each path segment against the real on-disk directory entry */
function caseMatches (file) {
  let cur = path.parse(file).root
  const segs = file.slice(cur.length).split(path.sep)
  for (const seg of segs) {
    const real = fs.readdirSync(cur).find(s => s === seg)
    if (real !== seg) return false
    cur = path.join(cur, seg)
  }
  return true
}

// W17 fix: collectExports is called per import edge; cache per file so the new star-export
// bookkeeping is computed once and stays consistent between the default/named checks below.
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
      // W17 fix (false-red): `export * from` is a legal re-export form — the star surface is
      // unknown here, so named-import existence checks against this module must be skipped
      // (see checkFile). The edge itself still gets existence/case-checked at the re-export
      // target via the module's own ImportDeclaration-equivalent below.
      hasStarExport = true
    } else if (node.type === 'ExportNamedDeclaration') {
      for (const s of node.specifiers) {
        // W17 fix (false-red): `export { x as default }` is a legal default export form.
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
  // .vue 模块由 @vitejs/plugin-vue 隐式提供组件默认导出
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

// W33 fix: the old dynamic-import collection only matched top-level body nodes (and, after W28,
// one hand-unwrapped ExpressionStatement shape) — a dynamic import NESTED inside a function or
// arrow body (defineAsyncComponent(() => import('./X.vue')), .then(m => ...) chains inside
// handlers) never produced a graph edge at all. Walk every node reachable from the top-level
// body and collect ALL ImportExpressions (string-literal sources only; non-literal sources
// cannot be statically resolved). A node is visited once per file — the top-level loop no
// longer handles ImportExpression itself, so there is no double-count.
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
      // W18 fix: `export { x } from './y'` named re-exports previously created NO
      // graph edge at all — the target's existence/case and the re-exported name's
      // existence in the target were all unchecked (a broken spec here is the same
      // white-screen shape as a broken import). Give the edge import-equal treatment.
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
      // W18 fix: named re-export `export { local as exported } from './y'` — the
      // LOCAL name must exist in the target's export set (mirrors the import check;
      // star surfaces stay skipped per the false-red rule below).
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
        // W17 fix (false-red): a module that `export * from`s has a NON-enumerable export
        // surface here — its names may come from the star target, unknown to this static
        // gate. Skip the named-existence check (existence/case of the re-export chain is
        // still checked); enumerating the full star closure would duplicate the runtime
        // resolution Vite already guarantees, and a wrong "not exported" verdict is exactly
        // the white-screen-class false alarm this gate must not raise on legal code.
        if (exp.hasStarExport) continue
        const want = imp.imported.name || imp.imported.value
        if (!exp.names.has(want)) errors.push(`${path.relative(ROOT, file)}: 命名导入 { ${want} } 不在 "${spec}" 的导出中（白屏级）`)
      }
    }
    checkFile(r.file)
  }

  // W33 fix (#2): dynamic imports collected from the WHOLE file — nested inside function/arrow
  // bodies (defineAsyncComponent(() => import('./X.vue')), promise chains in handlers, awaited
  // imports in store actions) all used to escape the old top-level-only scan. Existence and
  // Windows-case are checked; export surfaces are not (dynamic imports stay existence-only).
  const dyn = []
  collectImportExpressions({ type: 'Program', body }, dyn, new Set())
  for (const node of dyn) {
    if (typeof node.source.value !== 'string') continue
    const spec = node.source.value
    const r = resolveImport(file, spec)
    if (r.external) {
      // W33 fix (#3): dynamic BARE names are no longer unconditionally exempt. The old
      // `!spec.startsWith('.')` escape never verified existence; a bare name must now resolve
      // against the vite alias set OR node_modules — anything else is a guaranteed runtime
      // import failure (same white-screen class as a missing relative target).
      if (!ALIAS_BARE.has(spec) && !bareResolvable(spec)) {
        errors.push(`${path.relative(ROOT, file)}: 动态裸名导入 "${spec}" 无法解析（不在别名表且 node_modules 中不存在）`)
      }
      continue
    }
    if (!r.file) {
      // Relative specs are always in-graph and must exist on disk (W28 fix stays in force:
      // a relative path containing "node_modules" is NOT an external escape hatch — it is
      // checked like any other relative target).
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
