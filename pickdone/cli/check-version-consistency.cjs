#!/usr/bin/env node
/* Version consistency gate — package.json and package-lock.json must report the same version.
 *
 * Why a dedicated gate: it does not depend on any test run. It reads the two files, compares
 * three fields and goes red on a mismatch — millisecond cost, suited to pre-commit and the CI
 * static stage. A version bump that touches only one of the two manifests must be caught here,
 * before anything else decides whether the commit is "test-neutral".
 *
 * Usage:
 *   node cli/check-version-consistency.cjs            # read the worktree files
 *   node cli/check-version-consistency.cjs --staged   # read the index blobs (the truth under partial staging)
 *   node cli/check-version-consistency.cjs --dir=DIR  # read the given directory (self-tests / fixtures)
 *
 * Exit code: 0 consistent (or no lockfile, skipped), 1 inconsistent / unparsable.
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const APP_ROOT = path.resolve(__dirname, '..') // pickdone/
const REPO_ROOT = path.resolve(APP_ROOT, '..')

const args = process.argv.slice(2)
const staged = args.includes('--staged')
const dirArg = (args.find(a => a.startsWith('--dir=')) || '').slice('--dir='.length)
const manifestDir = dirArg ? path.resolve(dirArg) : APP_ROOT

/** Read a manifest's raw text. In --staged mode read the index blob (`:0:` = resolved conflict
 *  state); the path must be repo-root-relative `pickdone/...`: the worktree root holds a
 *  separate workspace package.json, and a bare `:0:package.json` would silently read the wrong
 *  file. */
function readManifest (name) {
  if (staged && !dirArg) {
    // Scrub the hook-injected GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE (same pattern as
    // check-commit-identity.js) — under a pre-commit hook the injected env would point the
    // `git show :0:...` subprocess at the wrong index/repo and silently misread the manifest.
    const env = { ...process.env }
    delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_INDEX_FILE
    const gitOpts = { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env }
    try {
      return execFileSync('git', ['show', `:0:pickdone/${name}`], gitOpts)
    } catch {
      // The fallback when a manifest is not staged must be the HEAD blob, NEVER the worktree
      // file: in --staged mode a staged package.json paired against an UNSTAGED lockfile edit
      // would otherwise be compared with the worktree's lock (a false green for exactly the drift
      // this gate exists to catch), and a dirty worktree would also fool pre-push's full mode.
      // HEAD is the committed truth the push would publish — staged index vs HEAD blob is the
      // only consistent staged-mode pairing.
      try {
        return execFileSync('git', ['show', `HEAD:pickdone/${name}`], gitOpts)
      } catch {
        return null // not in HEAD either (fresh add / detached fixture) → treat as missing
      }
    }
  }
  // Full (worktree) mode: reading the worktree file is CORRECT here — the gate is asked
  // "are the on-disk manifests consistent right now" (CI static stage, pre-push tip check
  // on a clean tree). Only --staged needs blob plumbing.
  try {
    return fs.readFileSync(path.join(manifestDir, name), 'utf8')
  } catch {
    return null
  }
}

function parse (raw, name) {
  if (raw == null) return null
  try {
    return JSON.parse(raw)
  } catch (e) {
    console.error(`✗ 版本一致性: ${name} 不是合法 JSON —— ${e.message}`)
    process.exit(1)
  }
}

const pkgRaw = readManifest('package.json')
const lockRaw = readManifest('package-lock.json')
const pkg = parse(pkgRaw, 'package.json')
const lock = parse(lockRaw, 'package-lock.json')

if (!pkg) {
  // Both manifests missing = this is not the app repo (a hook fixture, or another git repo
  // calling the same hook) → nothing to check. Only package.json missing while the lockfile
  // remains is an abnormal state (manifest deleted, lock left behind) → still fail-closed.
  if (!lockRaw) {
    console.log('✓ 版本一致性: 无清单文件，跳过')
    process.exit(0)
  }
  console.error('✗ 版本一致性: 读不到 package.json，但 package-lock.json 存在 —— 拒绝放行')
  process.exit(1)
}
if (!lock) {
  // Installations without a lockfile (some read-only / offline environments) must not be hit
  // by this gate; but whenever the lockfile exists, it must be consistent.
  console.log('✓ 版本一致性: 无 package-lock.json，跳过')
  process.exit(0)
}

const pkgVersion = pkg.version
const lockRoot = lock.version
const lockPkg = lock.packages && lock.packages[''] ? lock.packages[''].version : undefined

const problems = []
if (!pkgVersion) problems.push('package.json 缺 version 字段')
if (lockRoot !== pkgVersion) problems.push(`package-lock.json version=${lockRoot} ≠ package.json version=${pkgVersion}`)
if (lockPkg !== pkgVersion) problems.push(`package-lock.json packages[""].version=${lockPkg} ≠ package.json version=${pkgVersion}`)

if (problems.length) {
  console.error('✗ 版本一致性: package.json 与 package-lock.json 版本号不一致')
  for (const p of problems) console.error(`    - ${p}`)
  console.error('  修复（二选一）：')
  console.error(`    cd pickdone && npm version ${pkgVersion} --no-git-tag-version --allow-same-version`)
  console.error(`    手动把 package-lock.json 的两处 version 改成 ${pkgVersion}`)
  console.error('  为什么拦：两处版本号漂移时，按清单判断"版本文件"的检查会得出不一致的结论。')
  process.exit(1)
}

console.log(`✓ 版本一致性: ${pkgVersion}（package.json = lock.version = packages[""].version）`)
