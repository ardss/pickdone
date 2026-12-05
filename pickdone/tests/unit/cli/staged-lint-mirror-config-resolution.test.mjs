/**
 * W81 F2 — lint-staged.mjs staged-blob mirror directory must live INSIDE the tree
 * (pickdone/.tmp-staged-lint), not under os.tmpdir().
 *
 * The project lints with a flat .eslintrc.cjs (eslintrc mode, `root: true`): config resolution
 * walks UP from the linted FILE's directory. With the mirror under %TEMP% that ancestor chain
 * never reaches the project config, so a `git add -p` partially-staged blob was linted with a
 * DIFFERENT rule set than its real in-tree twin (W25/W27 false-red / false-green regression).
 * The fix keeps W27's directory-mirror logic and W28's fixed dir name but anchors the dir at
 * <repo-top>/pickdone/.tmp-staged-lint (gitignored via the `.tmp-*` patterns).
 *
 * Behavioral proof, on a fixture git repo mirroring the project shape (browser-env default +
 * tests/** node-env override in pickdone/.eslintrc.cjs, real eslint via a junction into the
 * project's node_modules):
 *   1. a staged blob (index blob != worktree, i.e. the git-add-p partial-staging shape) using
 *      node-only globals at a tests/** path lints GREEN — only possible when the fixture
 *      .eslintrc.cjs node override was actually reached through the mirrored path;
 *   2. a control staged blob using browser-only globals reds — proving the lint really executed
 *      against the mirrored blob under the fixture config (no trivial pass).
 *
 * Run: node --test tests/unit/cli/staged-lint-mirror-config-resolution.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PICKDONE = path.resolve(HERE, '..', '..', '..')
const LINT_STAGED = path.join(PICKDONE, 'cli', 'lint-staged.mjs')
// Junction targets accept forward-slash form reliably on Windows (backslash targets have been
// observed to stat-ENOENT through realpath), so normalize the separator.
const REAL_ESLINT = path.join(PICKDONE, 'node_modules', 'eslint').split(path.sep).join('/')

// git env scrub: the pre-commit hook injects GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE into this
// process; the fixture repo's own git calls must not inherit them (they would redirect the
// fixture git ops at the real repo — same scrub as the w20/w27 fixture convention).
const fxEnv = () => {
  const e = { ...process.env }
  delete e.GIT_DIR; delete e.GIT_WORK_TREE; delete e.GIT_INDEX_FILE
  return e
}
const fxGit = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', env: fxEnv() })

// Fixture = a repo-top whose shape mirrors the project: pickdone/ with a flat .eslintrc.cjs
// (browser default, tests/** node override). `stagedBlob` is what lands in the INDEX (what the
// gate must lint); the worktree copy is overwritten with different content so the W25 probe
// takes the mirror path — exactly the `git add -p` partial-staging shape the fix targets.
function makeFixture (stagedRel, stagedBlob) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'w81-lint-mirror-'))
  const pkg = path.join(top, 'pickdone')
  fs.mkdirSync(path.join(pkg, 'tests', 'unit', 'cli'), { recursive: true })
  fs.mkdirSync(path.join(top, 'node_modules'), { recursive: true })
  fs.writeFileSync(path.join(pkg, '.eslintrc.cjs'), [
    'module.exports = {',
    '  root: true,',
    '  env: { browser: true, es2022: true },',
    "  extends: ['eslint:recommended'],",
    // Same override SHAPE as the project config: node env keyed on tests/**/*.mjs relative
    // to the config dir — the exact pattern class the mirror must re-match.
    '  overrides: [{ files: ["tests/**/*.mjs"], env: { node: true } }]',
    '}\n'
  ].join('\n'))
  const stagedAbs = path.join(pkg, ...stagedRel.split('/'))
  fs.writeFileSync(stagedAbs, stagedBlob)
  fxGit(['init', '-q'], top)
  fxGit(['add', 'pickdone/.eslintrc.cjs', 'pickdone/' + stagedRel], top)
  // Diverge the worktree: index blob (the truth to lint) now differs from the worktree copy
  fs.writeFileSync(stagedAbs, '// worktree drift: must NOT be what gets linted\n')
  // Real eslint reachable at the fixture's expected path (junction works unprivileged on Windows)
  fs.symlinkSync(REAL_ESLINT, path.join(top, 'node_modules', 'eslint'), 'junction')
  return top
}

function runGate (top) {
  return spawnSync(process.execPath, [LINT_STAGED], {
    cwd: top, encoding: 'utf8', timeout: 180000,
    env: { ...fxEnv(), GATE_ROOT: top }
  })
}

test('staged-blob mirror inside the tree reaches the fixture .eslintrc.cjs (node override hits through the mirrored path)', () => {
  // .mjs + node-only globals: only green when the fixture override (tests/**/*.mjs → node env)
  // re-matches on the mirrored path — i.e. the mirror-root config copy is in place.
  const top = makeFixture('tests/unit/cli/probe-node.mjs', 'const args = process.argv\nconsole.log(args)\n')
  try {
    const r = runGate(top)
    assert.equal(r.status, 0,
      `a node-env staged blob must lint green through the mirrored path (red = the %TEMP% ancestor chain ate the config again): exit=${r.status}\n${r.stdout}${r.stderr}`)
  } finally {
    fs.rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

test('control: a rule-breaking staged blob still reds under the fixture config (the lint really ran on the mirrored blob)', () => {
  // no-unused-vars (via eslint:recommended in the fixture config): exit 1 + the rule message
  // proves the config was FOUND and APPLIED — a mirror outside the tree would instead exit 2
  // ("couldn't find a configuration file") or lint with a foreign rule set.
  const top = makeFixture('tests/unit/cli/probe-rule.mjs', 'const neverUsed = 42\n')
  try {
    const r = runGate(top)
    assert.equal(r.status, 1, 'a rule-breaking blob must red (exit 1, not the exit-2 no-config error) — proves the gate linted the blob under the fixture config')
    assert.match(r.stdout + r.stderr, /neverUsed/, 'the failure must be the fixture config\u2019s no-unused-vars on the blob')
  } finally {
    fs.rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})
