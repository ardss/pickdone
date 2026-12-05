/**
 * W86 F4 regression — cli/check-version-consistency.cjs --staged mode must scrub the
 * hook-injected GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE environment variables before spawning
 * `git show :0:pickdone/<manifest>` (same pattern as check-commit-identity.js). Without the
 * scrub, a pre-commit hook's injected env points the git subprocess at a foreign repo/index and
 * the gate silently validates the WRONG manifests.
 *
 * Discriminator: GIT_DIR pointing at a fixture repo whose staged pickdone manifests are
 * version-inconsistent. A scrubbed gate reads the REAL repo index (consistent → exit 0); an
 * unscrubbed gate reads the fixture's staged blobs (inconsistent → exit 1).
 *
 * Run: node --test tests/unit/cli/version-consistency-staged-env-scrub.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SCRIPT = path.join(ROOT, 'cli', 'check-version-consistency.cjs')

const runGate = env => new Promise(resolve => {
  execFile(process.execPath, [SCRIPT, '--staged'], { encoding: 'utf8', env: { ...process.env, ...env } },
    (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr }))
})

/** A fixture git repo whose STAGED pickdone/package.json + package-lock.json disagree (9.9.9 vs
 *  9.9.8) — exactly what the gate must flag if it ever reads this repo instead of the real one. */
function fixtureRepoWithInconsistentStagedVersions () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-scrub-fixture-'))
  fs.mkdirSync(path.join(dir, 'pickdone'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'pickdone', 'package.json'), JSON.stringify({ name: 'fixture', version: '9.9.9' }))
  fs.writeFileSync(path.join(dir, 'pickdone', 'package-lock.json'),
    JSON.stringify({ name: 'fixture', version: '9.9.8', lockfileVersion: 3, packages: { '': { name: 'fixture', version: '9.9.8' } } }))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['add', 'pickdone/package.json', 'pickdone/package-lock.json'], { cwd: dir })
  return dir
}

test('the real repo staged manifests are consistent (precondition)', async () => {
  const r = await runGate({})
  assert.equal(r.code, 0, r.stderr || r.stdout)
})

test('--staged ignores a hook-injected GIT_DIR pointing at an inconsistent fixture repo', async () => {
  const fixture = fixtureRepoWithInconsistentStagedVersions()
  try {
    const r = await runGate({ GIT_DIR: path.join(fixture, '.git') })
    assert.equal(r.code, 0, 'with the scrub the gate reads the REAL repo index and passes; unscrubbed it would read the fixture staged 9.9.9≠9.9.8 and fail. stderr=' + r.stderr)
  } finally {
    try { fs.rmSync(fixture, { recursive: true, force: true }) } catch {}
  }
})

test('--staged ignores a hook-injected GIT_INDEX_FILE (still reads the real index)', async () => {
  const junk = path.join(os.tmpdir(), 'vc-scrub-junk-index-' + Date.now())
  const r = await runGate({ GIT_INDEX_FILE: junk })
  assert.equal(r.code, 0, 'a junk GIT_INDEX_FILE must not break the staged read; stderr=' + r.stderr)
  assert.ok(!fs.existsSync(junk), 'the gate must not have written through the injected index path')
})
