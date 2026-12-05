/**
 * Regression (2026-11-26 W85-F4, MEDIUM): cli/check-fingerprint.js's 本机绝对路径 rule only
 * accepted tmp|temp|Users as the first directory segment after the drive letter. This repo's
 * real on-disk layout (drive letter + "Project" / "1-Active-Projects") had ZERO hits — the
 * rule was a no-op on the actual machine. Fix: generalize the first real directory segment,
 * with a placeholder whitelist (doc-example segments and the `X:/...` ellipsis form stay
 * allowed).
 * Observable behavior, gate run against a fixture tree (the gate is self-contained:
 * ROOT = __dirname/.., so the script is COPIED into the fixture; its own basename is
 * exempt from scanning by the gate itself):
 *   - `K:\Project\1-Active-Projects\TodoList` in a scanned source file  → exit 1 (本机绝对路径)
 *   - `E:\Photos\family` in a scanned source file                       → exit 1
 *   - placeholder whitelist forms (`C:/tmp`, `K:/...`) in scanned files → exit 0
 * Run: node --test tests/unit/cli/fingerprint-drive-letter-first-segment.test.mjs
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const CLI = path.join(import.meta.dirname, '../../../cli')
const FIX_ROOT = path.join(import.meta.dirname, '../../../.tmp-fingerprint-drive-seg')
const madeDirs = []

function fixture (name, srcFiles) {
  const root = fs.mkdtempSync(FIX_ROOT + '-' + name + '-')
  madeDirs.push(root)
  fs.mkdirSync(path.join(root, 'cli'))
  // the gate is fail-closed on a missing scan dir — every registered dir must exist
  for (const d of ['src', 'renderer', 'cli', 'assets/css', 'browser-dev', 'shared']) {
    fs.mkdirSync(path.join(root, d), { recursive: true })
  }
  fs.copyFileSync(path.join(CLI, 'check-fingerprint.js'), path.join(root, 'cli', 'check-fingerprint.js'))
  // lib-filescan.cjs is required by the gate; copy the lib it needs
  fs.copyFileSync(path.join(CLI, 'lib-filescan.cjs'), path.join(root, 'cli', 'lib-filescan.cjs'))
  for (const [rel, content] of Object.entries(srcFiles)) {
    fs.writeFileSync(path.join(root, rel), content)
  }
  return root
}

const runGate = root => {
  const r = spawnSync(process.execPath, [path.join(root, 'cli', 'check-fingerprint.js')], { cwd: root, encoding: 'utf8' })
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }
}

afterEach(() => {
  for (const d of madeDirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* next run cleans */ } }
})

test('repo-layout drive path in a scanned source file is flagged', () => {
  const root = fixture('repo-layout', {
    'src/example.js': '// docs say install at K:\\Project\\1-Active-Projects\\TodoList\n'
  })
  const r = runGate(root)
  assert.equal(r.code, 1, 'the real repo path layout must be flagged: ' + r.out)
  assert.match(r.out, /本机绝对路径/)
})

test('a generalized non-filesystem personal segment is flagged too', () => {
  const root = fixture('other-seg', {
    'src/example.js': 'const photoDir = "E:\\\\Photos\\\\family"\n'
  })
  const r = runGate(root)
  assert.equal(r.code, 1, 'any real directory segment after the drive must be flagged: ' + r.out)
})

test('placeholder whitelist forms do not trip the rule', () => {
  const root = fixture('placeholders', {
    'src/tmp-form.js': '// example: C:/tmp/cache.png\n',
    'src/ellipsis-form.js': '// example: K:/...\n',
    'src/placeholder-form.js': '// example: E:/placeholder/icon.png\n'
  })
  const r = runGate(root)
  assert.equal(r.code, 0, 'whitelisted placeholder segments must not be flagged: ' + r.out)
})
