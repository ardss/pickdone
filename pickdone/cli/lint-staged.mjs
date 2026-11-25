// Run the project's existing ESLint on staged source changes only.
// Shell-free Git and Node calls work when this repository is opened via UNC.
// Full-tree lint remains part of check:all; pre-commit checks only this commit.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
// W28 fix(2026-11-01): git subprocesses strip the hook-injected GIT_DIR/GIT_WORK_TREE/
// GIT_INDEX_FILE (shared lib-git-env.cjs — same W18 fix as check-file-size/check-boot-order),
// otherwise the gate reads the wrong repository under nested/fixture cwd.
import { gitEnv } from './lib-git-env.cjs'

// GATE_ROOT override (gate-must-fail-golden fixture convention): fixture trees exercise the
// gate against a temp checkout; real pre-commit usage never sets it and keeps the script-dir
// anchor.
const root = process.env.GATE_ROOT ? resolve(process.env.GATE_ROOT) : join(dirname(fileURLToPath(import.meta.url)), '..')
// W20 fix (2026-10-30): pin -c core.quotePath=false. Without it git emits non-ASCII paths as
// quoted octal escapes ("\346\226\207..."), so startsWith('pickdone/') and the scope regex
// matched nothing while real staged source existed — the inScopeUnselected fail-closed tripwire
// below caught it, but the gate degenerated to that path for every CJK-named file (same family
// as the W17/W18 quotePath pins in check-i18n.js / check-boot-order.cjs / pre-commit stage 1).
// W23 #6 (2026-10-31): scope widened to the eslint-covered source roots — shared|scripts|server|
// browser-dev now stage real .js/.mjs/.cjs source that eslint applies to, but the old regex
// silently skipped them (gate hole: a broken script under scripts/ committed green).
// NOTE: check-all.js:84 keeps its own eslint argument list — THAT file's list must be widened
// identically, but check-all.js is out of this lane's territory (another agent owns it); tracked
// as a TODO for the main session to sync.
const staged = execFileSync('git', [
  '-c', 'core.quotePath=false',
  'diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'
], { cwd: root, env: gitEnv() }).toString('utf8').split('\0').filter(Boolean)
// W83 F4 (2026-11-25): `test/` added — tests/run-all.mjs already pulls the flat sibling dir
// pickdone/test/ into the unit pool (SIBLING_DIR), but the staged lint scope never covered it,
// so 13 spec files under test/ were permanently invisible to pre-commit ESLint. check-all.js
// keeps its own eslint argument list (see NOTE above) — out of this lane's territory.
const LINT_SCOPE = /^(?:renderer\/js|cli|src|tests|test|shared|scripts|server|browser-dev)\//
const selected = staged
  .filter(name => name.startsWith('pickdone/'))
  .map(name => name.slice('pickdone/'.length))
  .filter(name => LINT_SCOPE.test(name))
  .filter(name => /\.(?:js|cjs|mjs|vue)$/.test(name))
if (selected.length === 0) {
  // [fail-closed 2026-10-26, mirrors pre-commit stage-1 guard in 021f905b]: a staged file
  // that satisfies the scope+extension contract only via the OPTIONAL pickdone/ prefix
  // means real in-scope source is staged but the prefix-strip/scope normalization selected
  // none of it — historically this path exited 0 green for the gate's whole life
  // (same shape as the check-file-size --staged zero-file no-op). Refuse loudly.
  const inScopeUnselected = staged.filter(name =>
    // tripwire scope mirrors LINT_SCOPE exactly (keep the two alternations in sync)
    /^(?:pickdone\/)?(?:renderer\/js|cli|src|tests|test|shared|scripts|server|browser-dev)\//.test(name) &&
    /\.(?:js|cjs|mjs|vue)$/.test(name))
  if (inScopeUnselected.length > 0) {
    console.error(`✗ [pre-commit] ESLint breaker: ${inScopeUnselected.length} staged in-scope source file(s) exist but 0 survived prefix/scope normalization (path normalization failure) — refusing fake green`)
    for (const n of inScopeUnselected.slice(0, 20)) console.error('  ' + n)
    process.exit(1)
  }
  console.log('[pre-commit] ESLint: no staged source changes in lint scope')
} else {
  // W25 fix (2026-11-01): eslint used to lint the WORKTREE file — with `git add -p` partial
  // staging the committed index blob was never linted (bad hunk staged + worktree cleaned up
  // afterwards = broken code lands green). When the staged blob differs from the worktree
  // (probe = bare `git diff`, index vs worktree — NOT --cached, which diffs index vs HEAD and
  // reads "differs" for every staged file),
  // extract `git show :<path>` into a temp dir INSIDE the tree (keeps config resolution
  // walking up to the project root; basename + extension preserved) and lint THAT. Identical
  // content — the overwhelming majority of commits — keeps the zero-overhead original path.
  // Temp dir lives under root and is removed after the run; per-file prefix avoids basename
  // collisions across sibling dirs. Git failures fail closed: a diff probe error is treated as
  // "differs" and the subsequent blob extraction throws (red), never silently lints worktree.
  // eol note: with core.autocrlf=true a same-content LF file can probe as "differs" (eol
  // roundtrip) — harmless, linting the index blob then is still exactly the committed truth.
  // W28 fix (2026-11-01): the tmp dir used to be pid-suffixed (`.tmp-staged-lint-<pid>`),
  // which made the W27 comment's claim about --cache hits FALSE — the mirrored blob paths
  // embedded the pid, so eslint's cache keys never repeated across runs and the cache never
  // hit. Fixed directory name `.tmp-staged-lint` (gitignored via pickdone/.tmp-*) keeps the
  // cache keys stable; the dir is cleared BEFORE the run so a crashed previous run cannot
  // feed stale blobs (concurrent pre-commit runs are accepted-serial: git's index.lock
  // already serializes hooks).
  // W81 F2 (2026-11-24): the mirror dir moved back INSIDE the tree (pickdone/.tmp-staged-lint,
  // gitignored via the `.tmp-*` patterns in the root and pickdone .gitignore) from os.tmpdir().
  // Reason: the project uses a flat .eslintrc.cjs with `root: true` — eslintrc-mode config
  // resolution walks UP from the linted FILE's directory, and a %TEMP% ancestor chain never
  // reaches the project's config, so mirrored blobs (git add -p partial staging) were linted
  // with a different rule set than their real in-tree twins (fake reds / fake greens). An
  // in-tree mirror restores the real ancestor chain (pickdone/.eslintrc.cjs is found exactly
  // as for the original path); W27's directory-level mirror logic and W28's fixed-name cache
  // key are both preserved. The dir is removed after the run, so the tree stays clean.
  // Anchor: the package dir holding .eslintrc.cjs. In real pre-commit usage root IS pickdone/;
  // under the GATE_ROOT fixture convention root is the repo TOP (staged paths carry the
  // pickdone/ prefix), so the anchor is re-derived there — otherwise the mirror would sit
  // above the package and the ancestor chain would miss the fixture's config again.
  // Config copy: eslintrc overrides' `files` patterns (tests/**/*.mjs, cli/**, src/main/** …)
  // match the path RELATIVE TO THE CONFIG's directory, and the mirrored shape
  // `.tmp-staged-lint/tests/...` starts with the mirror-dir segment — without a config copy at
  // the mirror root the node-env overrides would never re-match (fake red on every mirrored
  // tests/cli/main blob). Copying the project's .eslintrc.cjs to the mirror root restores the
  // exact relative shape; plugin/parser resolution still walks up into the project's
  // node_modules because the mirror lives INSIDE the tree.
  const anchor = fs.existsSync(join(root, 'pickdone', '.eslintrc.cjs')) ? join(root, 'pickdone') : root
  const tmpDir = join(anchor, '.tmp-staged-lint')
  try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* first run */ }
  let tmpMade = false
  const ensureMirrorRoot = () => {
    if (tmpMade) return
    fs.mkdirSync(tmpDir, { recursive: true })
    try { fs.copyFileSync(join(anchor, '.eslintrc.cjs'), join(tmpDir, '.eslintrc.cjs')) } catch { /* no config file: resolution falls through as before */ }
    tmpMade = true
  }
  const lintTargets = selected.map((name, i) => {
    const rel = 'pickdone/' + name
    const probe = spawnSync('git', ['diff', '--quiet', '--', ':/' + rel], { cwd: root, env: gitEnv() })
    if (!probe.error && probe.status === 0) return join(root, ...name.split('/'))
    ensureMirrorRoot()
    const blob = execFileSync('git', ['-c', 'core.quotePath=false', 'show', ':0:' + rel], { cwd: root, maxBuffer: 64 * 1024 * 1024, env: gitEnv() })
    // W27 fix (2026-11-01): mirror the file's ORIGINAL relative directory under tmpDir instead
    // of flattening to `i-<basename>` at the root. Flat paths broke two things:
    //   (a) eslint resolved .eslintrc.cjs directory-level overrides from tmpDir's ancestor
    //       chain only — tests/|cli/|src/main files were linted under the browser-env root rule
    //       (fake reds on node/console globals, fake greens the other way);
    //   (b) --cache keys need the blob path stable across runs (W28: fixed dir name, see above).
    // Mirrored `tests/unit/foo.test.mjs` keeps both config resolution and the cache key stable.
    const dest = join(tmpDir, ...name.split('/'))
    fs.mkdirSync(dirname(dest), { recursive: true })
    fs.writeFileSync(dest, blob)
    return dest
  })
  const cli = join(root, 'node_modules/eslint/bin/eslint.js')
  try {
    // --no-ignore is REQUIRED with the in-tree mirror: ESLint's default ignore set skips
    // dot-prefixed directories, and the mirror dir (.tmp-staged-lint) is dot-prefixed —
    // without it every mirrored blob is silently "File ignored by default" (a fake green).
    // Safe: only explicit target file paths are passed (worktree originals or extracted
    // blobs), never directory walks, so node_modules etc. are never swept in.
    const result = spawnSync(process.execPath, [cli, ...lintTargets, '--quiet', '--cache', '--no-ignore'], {
      cwd: root, stdio: 'inherit', shell: false
    })
    if (result.error) throw result.error
    if (result.status !== 0) process.exitCode = result.status || 1
  } finally {
    if (tmpMade) { try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* next run overwrites */ } }
  }
}
