#!/usr/bin/env node
/**
 * PickDone VS Code extension — manifest, command parity, syntax, and packaging check.
 *
 * Validates:
 *   1. package.json manifest metadata, entry point, scripts, keybindings, loopback default
 *   2. 1:1 command parity between package.json contributes.commands and extension.js
 *   3. README.md command coverage
 *   4. Node syntax check on extension.js and lib.js + lib.js exports verification
 *   5. Runs `vsce package --no-dependencies` if `vsce` is installed locally/globally,
 *      otherwise prints a clean verification report and exits 0.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const extRoot = path.resolve(__dirname, '..')
const require = createRequire(import.meta.url)

const errors = []
const checks = []

function pass (label, detail = '') {
  checks.push({ ok: true, label, detail })
}

function fail (label, detail = '') {
  errors.push({ label, detail })
  checks.push({ ok: false, label, detail })
}

// 1. Load and validate package.json manifest
const pkgPath = path.join(extRoot, 'package.json')
let pkg = null
try {
  pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  pass('manifest-json', 'package.json parsed successfully')
} catch (e) {
  fail('manifest-json', 'failed to parse package.json: ' + e.message)
}

const requiredStrings = ['name', 'displayName', 'description', 'version', 'publisher', 'license', 'main']
if (pkg) {
  const missing = requiredStrings.filter(k => typeof pkg[k] !== 'string' || !pkg[k].trim())
  if (missing.length) {
    fail('manifest-fields', 'missing required fields: ' + missing.join(', '))
  } else if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(pkg.version)) {
    fail('manifest-fields', 'invalid semver version: ' + pkg.version)
  } else if (!pkg.engines || typeof pkg.engines.vscode !== 'string' || !pkg.engines.vscode.trim()) {
    fail('manifest-fields', 'missing engines.vscode')
  } else {
    pass('manifest-fields', `${pkg.name}@${pkg.version} (vscode ${pkg.engines.vscode})`)
  }

  const mainPath = path.resolve(extRoot, pkg.main)
  if (!fs.existsSync(mainPath)) {
    fail('entry-point', 'main entry missing: ' + pkg.main)
  } else {
    pass('entry-point', pkg.main + ' exists')
  }

  if (!pkg.scripts || !pkg.scripts.test || !pkg.scripts.pack) {
    fail('manifest-scripts', 'package.json must define both "test" and "pack" scripts')
  } else {
    pass('manifest-scripts', 'test and pack scripts declared')
  }
}

// 2. Load lib.js and verify pure helpers + loopback default
let lib = null
try {
  lib = require(path.join(extRoot, 'lib.js'))
  const expectedExports = [
    'diagnosticsSummary',
    'buildContextTitle',
    'buildDeepLink',
    'isLoopback',
    'normalizeEndpoint',
    'buildQuickCapturePrefill',
    'buildQuickCapturePayload',
    'formatQuickCaptureResult',
    'isProjectV2',
    'formatProjectItem',
    'formatProjectList',
    'filterTasksForProject',
    'mapDoorHttpError',
    'probeDoorEndpoint',
    'performDoorRequest'
  ]
  const missingExports = expectedExports.filter(fn => typeof lib[fn] !== 'function')
  if (missingExports.length) {
    fail('lib-exports', 'missing exports in lib.js: ' + missingExports.join(', '))
  } else {
    pass('lib-exports', `${expectedExports.length} helper functions verified`)
  }
} catch (e) {
  fail('lib-exports', 'failed to require lib.js: ' + e.message)
}

if (pkg && lib) {
  const defaultEp = pkg.contributes?.configuration?.properties?.['pickdone.endpoint']?.default
  if (!lib.isLoopback(defaultEp)) {
    fail('loopback-default', 'pickdone.endpoint default must be loopback http:// URL, got: ' + String(defaultEp))
  } else {
    pass('loopback-default', defaultEp)
  }
}

// 3. Syntax check on JS files
for (const rel of ['lib.js', 'extension.js']) {
  const full = path.join(extRoot, rel)
  const res = spawnSync(process.execPath, ['--check', full], { encoding: 'utf8' })
  if (res.status !== 0) {
    fail('syntax-' + rel, (res.stderr || res.stdout || 'syntax error').trim())
  } else {
    pass('syntax-' + rel, 'node --check passed')
  }
}

// 4. Command parity between package.json and extension.js
if (pkg) {
  const declaredList = Array.isArray(pkg.contributes?.commands) ? pkg.contributes.commands : []
  const declaredIds = []
  const duplicateDeclared = []
  for (const entry of declaredList) {
    if (!entry || typeof entry.command !== 'string' || !entry.command.trim() || typeof entry.title !== 'string' || !entry.title.trim()) {
      fail('manifest-commands', 'invalid command entry in package.json: ' + JSON.stringify(entry))
      continue
    }
    if (declaredIds.includes(entry.command)) duplicateDeclared.push(entry.command)
    declaredIds.push(entry.command)
  }

  const extSrc = fs.readFileSync(path.join(extRoot, 'extension.js'), 'utf8')
  const registeredIds = []
  const duplicateRegistered = []
  const regRe = /registerCommand\(\s*['"]([^'"]+)['"]/g
  let m
  while ((m = regRe.exec(extSrc)) !== null) {
    if (registeredIds.includes(m[1])) duplicateRegistered.push(m[1])
    registeredIds.push(m[1])
  }

  const declaredSet = new Set(declaredIds)
  const registeredSet = new Set(registeredIds)
  const missingInCode = declaredIds.filter(id => !registeredSet.has(id))
  const missingInManifest = registeredIds.filter(id => !declaredSet.has(id))

  if (duplicateDeclared.length || duplicateRegistered.length || missingInCode.length || missingInManifest.length) {
    const parts = []
    if (duplicateDeclared.length) parts.push('duplicate in package.json: ' + duplicateDeclared.join(', '))
    if (duplicateRegistered.length) parts.push('duplicate in extension.js: ' + duplicateRegistered.join(', '))
    if (missingInCode.length) parts.push('declared in package.json but unregistered: ' + missingInCode.join(', '))
    if (missingInManifest.length) parts.push('registered in extension.js but missing from package.json: ' + missingInManifest.join(', '))
    fail('command-parity', parts.join('; '))
  } else {
    pass('command-parity', `${declaredSet.size}/${registeredSet.size} commands matched (${declaredIds.join(', ')})`)
  }

  // Validate keybindings point only to declared commands
  const keybindings = Array.isArray(pkg.contributes?.keybindings) ? pkg.contributes.keybindings : []
  const badKeys = keybindings.filter(kb => !kb || !declaredSet.has(kb.command))
  if (badKeys.length) {
    fail('keybindings-parity', 'keybinding references unknown command: ' + JSON.stringify(badKeys))
  } else {
    pass('keybindings-parity', `${keybindings.length} keybinding(s) valid`)
  }

  // Validate README.md documents every declared command title
  const readmePath = path.join(extRoot, 'README.md')
  if (!fs.existsSync(readmePath)) {
    fail('readme-coverage', 'README.md is missing')
  } else {
    const readme = fs.readFileSync(readmePath, 'utf8')
    const undocumented = declaredList.filter(c => c.title && !readme.includes(c.title)).map(c => c.title)
    if (undocumented.length) {
      fail('readme-coverage', 'commands missing from README.md: ' + undocumented.join(', '))
    } else {
      pass('readme-coverage', `all ${declaredList.length} commands documented in README.md`)
    }
  }
}

// 5. Print verification summary before attempting packaging
console.log('PickDone VS Code Extension Pack Check')
console.log('=====================================')
for (const c of checks) {
  const status = c.ok ? 'PASS' : 'FAIL'
  console.log(`[${status}] ${c.label}${c.detail ? ': ' + c.detail : ''}`)
}

if (errors.length) {
  console.error(`\nPack check failed with ${errors.length} error(s).`)
  process.exit(1)
}

// 6. Run `vsce package` if available locally or globally (never triggers slow network downloads)
function findVsce () {
  const isWin = process.platform === 'win32'
  const localBin = path.join(extRoot, 'node_modules', '.bin', isWin ? 'vsce.cmd' : 'vsce')
  if (fs.existsSync(localBin)) return { cmd: localBin, shell: isWin }
  const probe = spawnSync(isWin ? 'vsce.cmd' : 'vsce', ['--version'], {
    cwd: extRoot,
    encoding: 'utf8',
    shell: isWin
  })
  if (probe.status === 0) return { cmd: isWin ? 'vsce.cmd' : 'vsce', shell: isWin, version: (probe.stdout || '').trim() }
  return null
}

const vsce = findVsce()
if (vsce) {
  console.log(`\n[INFO] Found vsce (${vsce.version || vsce.cmd}); running package...`)
  const res = spawnSync(vsce.cmd, ['package', '--no-dependencies'], {
    cwd: extRoot,
    encoding: 'utf8',
    shell: vsce.shell
  })
  if (res.stdout) process.stdout.write(res.stdout)
  if (res.stderr) process.stderr.write(res.stderr)
  if (res.status !== 0) {
    console.error('\n[FAIL] vsce package exited with code ' + res.status)
    process.exit(res.status || 1)
  }
  const vsixName = `${pkg.name}-${pkg.version}.vsix`
  console.log(`\n[PASS] Packaged ${vsixName} successfully.`)
} else {
  console.log('\n[INFO] vsce CLI not installed in this environment; skipped .vsix emission.')
  console.log('[INFO] To produce a .vsix locally, run: npx @vscode/vsce package --no-dependencies')
  console.log('[PASS] Verification report complete: all manifest, parity, syntax, and documentation checks passed.')
}
