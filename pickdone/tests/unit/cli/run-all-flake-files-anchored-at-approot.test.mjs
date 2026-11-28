/* W92 F3: tests/run-all.mjs extracts TAP `location:` values from the runner child (cwd = appRoot,
   so the values are appRoot-RELATIVE) but its consumers did path.relative(appRoot, f) with f
   resolved against process.cwd() — running run-all from anywhere but pickdone/ produced
   pickdone/pickdone/... retry arguments and flake-ledger strings, and the targeted flake-retry
   pass failed with "could not be found". failedFileList/blockFile now anchor every extracted file
   at appRoot (path.resolve), so the retry argv, the ledger strings and the composed-corpus
   membership check are all cwd-independent.
   Behavior test: the real functions are extracted from run-all.mjs and executed against a
   synthetic TAP with a NON-cwd appRoot (same extraction pattern as run-all-argv-limit.test.mjs).
   Run: node --test tests/unit/cli/run-all-flake-files-anchored-at-approot.test.mjs */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const testsDir = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url)))) // pickdone/tests
const RUN_ALL = fs.readFileSync(path.join(testsDir, 'run-all.mjs'), 'utf8')

// Extract the two functions by brace matching (no eval of unrelated code) and rebuild them
// with injected deps, mirroring the run-all-argv-limit extraction pattern.
function extractFn (name, param) {
  const anchor = RUN_ALL.indexOf(`const ${name} = ${param} =>`)
  assert.ok(anchor >= 0, `${name} must exist in run-all.mjs`)
  const arrowStart = anchor + `const ${name} = `.length // return the ARROW expression, not the const statement
  const bodyStart = RUN_ALL.indexOf('{', arrowStart)
  let depth = 0
  for (let i = bodyStart; i < RUN_ALL.length; i++) {
    if (RUN_ALL[i] === '{') depth++
    else if (RUN_ALL[i] === '}') { depth--; if (depth === 0) return RUN_ALL.slice(arrowStart, i + 1) }
  }
  throw new Error('unbalanced braces extracting ' + name)
}

function makeFn (name, param, sandbox) {
  const src = extractFn(name, param)
  const names = Object.keys(sandbox)
  return new Function(...names, `"use strict"; return (${src})`)(...names.map(n => sandbox[n]))
}

const TAP = [
  'TAP output',
  'not ok 1 - some test point failed',
  '  ---',
  "    location: 'tests/unit/cli/some-file.test.mjs:12:5'",
  '    ...',
  'not ok 2 - another failure',
  '  ---',
  "    location: 'tests\\\\unit\\\\cli\\\\win-seps.test.cjs:3:1'",
  '  ...',
  'not ok 3 - unattributable (no location line)'
].join('\n')

// A sandbox appRoot that is deliberately NOT process.cwd()-relative: a temp dir three levels
// away from pickdone/. With the old cwd-resolved relative paths, path.relative(appRoot, f)
// produced pickdown-style ../.. garbage and the retry spawn could not find the files.
const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-runall-anchor-'))
const TEST_EXTS = ['.test.mjs', '.test.js', '.test.cjs']

test('failedFileList resolves location files against appRoot, not process.cwd()', () => {
  const failedFileList = makeFn('failedFileList', 'tap', { tap: '', appRoot: sandboxRoot, TEST_EXTS, path, Set })
  const files = failedFileList(TAP)
  assert.equal(files.length, 2, 'only located files with a tracked extension are retried')
  for (const f of files) {
    assert.ok(path.isAbsolute(f), 'every failed file must be anchored absolute')
    assert.ok(f.startsWith(sandboxRoot), 'the anchor must be the runner appRoot (got ' + f + ')')
    const rel = path.relative(sandboxRoot, f)
    assert.ok(!rel.split(path.sep).includes('pickdone'), 'no doubled pickdone/ segments may leak into the relative path')
    assert.match(rel, /^tests[\\/]/)
  }
  assert.ok(files.some(f => f.endsWith('some-file.test.mjs')))
  assert.ok(files.some(f => f.endsWith('win-seps.test.cjs')), 'double backslash locations must normalize')
})

test('blockFile shares the same appRoot basis, so retriedSet membership matches', () => {
  const failedFileList = makeFn('failedFileList', 'tap', { tap: '', appRoot: sandboxRoot, TEST_EXTS, path, Set })
  const blockFile = makeFn('blockFile', 'block', { appRoot: sandboxRoot, path })
  const files = failedFileList(TAP)
  const retriedSet = new Set(files)
  const block = ['not ok 1 - some test point failed', '  ---', "    location: 'tests/unit/cli/some-file.test.mjs:12:5'"]
  const file = blockFile(block)
  assert.ok(retriedSet.has(file), 'a pass1 block of a failed file must be recognized for replacement')
  assert.equal(blockFile(['not ok 9 - no location']), null, 'unlocated blocks stay unattributable')
})

test('an absolute location passes through resolve unchanged (no double anchoring)', () => {
  const failedFileList = makeFn('failedFileList', 'tap', { tap: '', appRoot: sandboxRoot, TEST_EXTS, path, Set })
  const abs = path.join(sandboxRoot, 'tests', 'unit', 'abs.test.mjs')
  const tap = `not ok 1 - x\n  ---\n    location: '${abs.replace(/\\/g, '\\\\')}:1:1'\n  ...`
  const files = failedFileList(tap)
  assert.deepEqual(files, [abs])
})

test('run-all maps retry arguments through path.relative(appRoot, f) so the anchored set spawns correctly', () => {
  // The consumers keep mapping through path.relative(appRoot, f); with failedFileList now
  // absolute-anchored this yields clean repo-relative retry argv regardless of the outer cwd.
  assert.ok(RUN_ALL.includes('path.relative(appRoot, f)'), 'consumer contract must stay anchored at appRoot')
})
