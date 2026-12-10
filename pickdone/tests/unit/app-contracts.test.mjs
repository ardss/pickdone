// Consolidated unit suite ((root), 5 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { ANCHORS as __u0_ANCHORS, REPO_ROOT as __u0_REPO_ROOT, readAnchor as __u0_readAnchor } from "../support/source-anchors.mjs"
import { ANCHORS as __u3_ANCHORS, ANCHOR_SETS as __u3_ANCHOR_SETS, REPO_ROOT as __u3_REPO_ROOT, anchorPath as __u3_anchorPath } from "../support/source-anchors.mjs"
import { sweepStaleTmpDirs as __u4_sweepStaleTmpDirs, isolatedTmpDir as __u4_isolatedTmpDir } from "../support/tmp-dir.mjs"

describe("contract-mirrors", () => {
  const ANCHORS = __u0_ANCHORS
  const REPO_ROOT = __u0_REPO_ROOT
  const readAnchor = __u0_readAnchor
  test('SETTINGS_MANIFEST: a key must not appear in two type lists (categoryId string/number double-entry regression)', async () => {
    // dw wave 3 (F-B9): SETTINGS_MANIFEST moved verbatim to shared/settings-manifest.mjs — anchor follows the module
    const src = fs.readFileSync(path.join(REPO_ROOT, 'shared/settings-manifest.mjs'), 'utf8')
    // Pull the manifest object literal out without executing anything
    const m = src.match(/export const SETTINGS_MANIFEST = \{[\s\S]*?\n\}/)
    assert.ok(m, 'SETTINGS_MANIFEST found in shared/settings-manifest.mjs')
    const seen = new Map()
    const TYPE_LISTS = ['boolean', 'number', 'string']
    for (const list of m[0].matchAll(/(\w+): \[([^\]]*)\]/g)) {
      const type = list[1]
      if (!TYPE_LISTS.includes(type)) continue // other arrays hold enum values, not setting names
      for (const key of list[2].matchAll(/'([A-Za-z0-9_]+)'/g)) {
        const k = key[1]
        assert.ok(!seen.has(k), `settings key "${k}" declared in both ${seen.get(k)} and ${type}`)
        seen.set(k, type)
      }
    }
    assert.ok(seen.has('todoBoxCategoryId'), 'sanity: manifest parsed non-empty')
  })

  /** Recursive source walk shared by the mirror guards (same pattern as cli/check-ipc-op-coverage.cjs). */
  function walkSources (dir, acc = []) {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f)
      if (fs.statSync(p).isDirectory()) walkSources(p, acc)
      else if (p.endsWith('.js') || p.endsWith('.vue')) acc.push(p)
    }
    return acc
  }

  test('browser-dev shim covers every dbCall op literal the renderer invokes', () => {
    const rendererFiles = walkSources(path.join(REPO_ROOT, 'renderer/js'))
    const shim = readAnchor('browserShim')
    let checked = 0
    for (const file of rendererFiles) {
      const src = fs.readFileSync(file, 'utf8')
      for (const m of src.matchAll(/dbCall(?:\?\.)?\(\s*['"]([\w]+)['"]/g)) {
        const op = m[1]
        checked++
        assert.ok(new RegExp(`case\\s+'${op}'`).test(shim), `shim is missing case '${op}' (invoked by ${path.relative(REPO_ROOT, file)}) — web demo would break`)
      }
    }
    // Guard the sweep itself: a full renderer walk must see far more surface than the
    // single anchor file this test used to scan (one file let 25 others drift silently).
    assert.ok(rendererFiles.length >= 20, `sanity: walked ${rendererFiles.length} renderer files, expected the full renderer/js sweep`)
    assert.ok(checked > 0, 'sanity: at least one op literal checked')
  })

  test('preload exposes no bridge without a main-process sender/handler counterpart (dead-channel)', () => {
    const preload = readAnchor('preloadIndex')
    // Senders live in subdirectories too (lan-sync/apply-broadcast.js etc. after the 2026-09-27
    // splits), so walk recursively — same as the invoke-handler guard below.
    let main = ''
    for (const file of walkSources(path.join(REPO_ROOT, ANCHORS.mainDir))) main += fs.readFileSync(file, 'utf8')
    for (const m of preload.matchAll(/ipcRenderer\.on\(\s*['"]([\w-]+)['"]/g)) {
      const channel = m[1]
      assert.ok(
        main.includes(`'${channel}'`) || main.includes(`"${channel}"`),
        `preload bridges '${channel}' but src/main never references it — dead three-segment contract`
      )
    }
  })

  test('every preload invoke() channel literal has a main-process handler counterpart (dead-channel)', () => {
    const preload = readAnchor('preloadIndex')
    // Handlers live in subdirectories too (src/main/handlers/*, lan-sync/*, core/*), so walk recursively —
    // the .on guard above only needs top-level files, invoke handlers do not.
    let main = ''
    for (const file of walkSources(path.join(REPO_ROOT, ANCHORS.mainDir))) main += fs.readFileSync(file, 'utf8')
    let checked = 0
    for (const m of preload.matchAll(/(?:^|[^.\w])invoke\(\s*['"]([\w:-]+)['"]/g)) {
      const channel = m[1]
      checked++
      assert.ok(
        main.includes(`'${channel}'`) || main.includes(`"${channel}"`),
        `preload invokes '${channel}' but no src/main source registers it — renamed/removed handler, renderer call would reject forever`
      )
    }
    // Guard the sweep itself: preload currently exposes ~59 distinct invoke channels.
    assert.ok(checked >= 40, `sanity: parsed ${checked} invoke channels from preload, expected the full surface`)
  })
})

describe("release-identity-audit", () => {
  'use strict'
  const { auditIdentity, parseLatestYml, versionFromUa, normVersion } = createRequire(import.meta.url)('../../scripts/release-identity-audit-lib.cjs')
  const GREEN = {
    packageVersion: '0.4.0-beta.29-ui2',
    exeVersions: [{ source: 'win-unpacked/PickDone.exe', fileVersion: '0.4.0-beta.29-ui2', productVersion: '0.4.0.0' }],
    registryEntries: [{ source: 'HKCU', key: 'Uninstall/{guid}', displayName: 'PickDone 0.4.0-beta.29-ui2', displayVersion: '0.4.0-beta.29-ui2', installLocation: 'F:\\PickDone' }],
    expectedInstallLocation: 'F:\\PickDone',
    uaReports: [{ source: 'capture-door:build-info', version: '0.4.0-beta.29-ui2' }],
    latestYml: {
      version: '0.4.0-beta.29-ui2',
      path: 'PickDone-Setup-0.4.0-beta.29-ui2.exe',
      files: [
        { url: 'PickDone-Setup-0.4.0-beta.29-ui2.exe' },
        { url: 'PickDone-Portable-0.4.0-beta.29-ui2.exe' }
      ]
    }
  }
  function fails (inputs, surfaceNeedle, needle) {
    const res = auditIdentity(inputs)
    const hit = res.checks.find((c) => !c.ok && c.surface.includes(surfaceNeedle) && (!needle || c.detail.includes(needle)))
    assert.ok(hit, `expected a red on surface '${surfaceNeedle}' ${needle || ''}, got: ${JSON.stringify(res.checks)}`)
    assert.equal(res.ok, false)
    return res
  }
  test('all-consistent fixture is green across all five surfaces', () => {
    const res = auditIdentity(GREEN)
    assert.equal(res.ok, true, JSON.stringify(res.checks))
    assert.equal(res.expectedVersion, '0.4.0-beta.29-ui2')
    assert.equal(res.checks.filter((c) => !c.ok).length, 0)
  })
  test('RED: registry DisplayVersion lags package version', () => {
    fails({ ...GREEN, registryEntries: [{ ...GREEN.registryEntries[0], displayName: 'PickDone 0.4.0-beta.24', displayVersion: '0.4.0-beta.24' }] }, 'registry:')
  })
  test('RED: registry entry with no version anywhere', () => {
    fails({ ...GREEN, registryEntries: [{ key: 'Uninstall/{guid}', displayName: 'PickDone', displayVersion: null }] }, 'registry:')
  })
  test('registry DisplayName carrying the correct version compensates a stale-winf32 DisplayVersion', () => {
    // DisplayVersion normalized differently but DisplayName shows right version -> ok
    const res = auditIdentity({ ...GREEN, registryEntries: [{ key: 'k', displayName: 'PickDone 0.4.0-beta.29-ui2', displayVersion: '0.4.0-beta.24' }] })
    assert.equal(res.ok, true, JSON.stringify(res.checks))
  })
  test('RED: registry InstallLocation points elsewhere (two-roots ambiguity)', () => {
    fails({ ...GREEN, registryEntries: [{ ...GREEN.registryEntries[0], installLocation: 'D:\\pickdone' }] }, 'installLocation')
  })
  test('RED: exe FileVersion stale', () => {
    fails({ ...GREEN, exeVersions: [{ source: 'installed/PickDone.exe', fileVersion: '0.4.0-beta.27', productVersion: '0.4.0.0' }] }, 'exe:')
  })
  test('RED: UA self-reports an old build', () => {
    fails({ ...GREEN, uaReports: [{ source: 'ua', version: '0.4.0-beta.24' }] }, 'ua:')
  })
  test('RED: latest.yml version lags package.json', () => {
    fails({ ...GREEN, latestYml: { ...GREEN.latestYml, version: '0.4.0-beta.27' } }, 'latest.yml:version')
  })
  test('RED: latest.yml artifact names do not match version', () => {
    fails({ ...GREEN, latestYml: { ...GREEN.latestYml, path: 'PickDone-Setup-0.4.0-beta.27.exe' } }, 'latest.yml:path')
    fails({ ...GREEN, latestYml: { ...GREEN.latestYml, files: [{ url: 'PickDone-Setup-0.4.0-beta.27.exe' }] } }, 'latest.yml:files')
  })
  test('RED: unrecognized artifact in latest.yml files[]', () => {
    fails({ ...GREEN, latestYml: { ...GREEN.latestYml, files: [{ url: 'SomethingElse-1.0.0.exe' }] } }, 'latest.yml:files')
  })
  test('missing latest.yml is only red when required (release-candidate mode)', () => {
    assert.equal(auditIdentity({ ...GREEN, latestYml: null }).ok, true)
    const res = auditIdentity({ ...GREEN, latestYml: null, latestYmlRequired: true })
    assert.equal(res.ok, false)
    assert.ok(res.checks.some((c) => !c.ok && c.surface === 'latest.yml'))
  })
  test('missing registry entry is only red when required (installed mode)', () => {
    assert.equal(auditIdentity({ ...GREEN, registryEntries: [] }).ok, true)
    assert.equal(auditIdentity({ ...GREEN, registryEntries: [], registriesRequired: true }).ok, false)
  })
  test('normVersion handles v-prefix and display prefixes', () => {
    assert.equal(normVersion(' v1.2.3 '), '1.2.3')
    assert.equal(normVersion('PickDone 0.4.0-beta.25'), '0.4.0-beta.25')
    assert.equal(normVersion('0.4.0-beta.29-ui2'), '0.4.0-beta.29-ui2')
  })
  test('parseLatestYml reads the electron-builder flat subset (real-feed shape)', () => {
    const yml = parseLatestYml([
      'version: 0.4.0-beta.27',
      'files:',
      '  - url: PickDone-Setup-0.4.0-beta.27.exe',
      '    sha512: abc==',
      '    size: 104768366',
      'path: PickDone-Setup-0.4.0-beta.27.exe',
      "releaseDate: '2026-11-04T12:27:06.936Z'"
    ].join('\n'))
    assert.equal(yml.version, '0.4.0-beta.27')
    assert.equal(yml.path, 'PickDone-Setup-0.4.0-beta.27.exe')
    assert.deepEqual(yml.files, [{ url: 'PickDone-Setup-0.4.0-beta.27.exe' }])
  })
  test('versionFromUa extracts pickdone/<v> token', () => {
    assert.equal(versionFromUa('pickdone/0.4.0-beta.24 Electron/39.8.10'), '0.4.0-beta.24')
    assert.equal(versionFromUa('Mozilla/5.0'), null)
  })
})

describe("release-version-gate", () => {
  const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')

  // ---------- P1-1: prerelease version acceptance ----------
  test('release version gate: isReleaseVersion accepts X.Y.Z and X.Y.Z-prerelease', async () => {
    const { isReleaseVersion, RELEASE_VERSION_RE } = await import('../../scripts/release-version.mjs')
    for (const good of ['0.4.0', '0.4.0-beta.15', '1.2.3-rc.1', '10.20.30-alpha-beta.0']) {
      assert.ok(isReleaseVersion(good), `should accept ${good}`)
      assert.match(good, RELEASE_VERSION_RE)
    }
    for (const bad of ['', '0.4', '0.4.0-', 'v0.4.0', '0.4.0-beta.15+build.7', '0.4.0-beta.15 ', null, undefined, 0.4]) {
      assert.ok(!isReleaseVersion(bad), `should reject ${String(bad)}`)
    }
  })

  test('release version gate: both release scripts route argv through the shared validator', async () => {
    for (const f of ['scripts/release.mjs', 'scripts/release-finalize.mjs']) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
      assert.match(src, /release-version\.mjs/, `${f} imports the shared validator`)
      assert.doesNotMatch(src, /\^\\d\+\\\./, `${f} no longer inlines the strict X.Y.Z-only regex`)
      assert.match(src, /isReleaseVersion\(version\)/, `${f} validates argv with isReleaseVersion`)
    }
  })

  test('release branch governance: candidate cannot push main/tag; tagging requires reviewed main', () => {
    const prepare = fs.readFileSync(path.join(ROOT, 'scripts/release.mjs'), 'utf8')
    const tagger = fs.readFileSync(path.join(ROOT, 'scripts/release-tag.mjs'), 'utf8')
    assert.match(prepare, /RELEASE_BRANCH\s*=\s*'release\/'/, 'candidate is isolated to a release branch')
    assert.match(prepare, /'gh', 'pr', 'create'/, 'candidate uses GitHub PR flow')
    assert.doesNotMatch(prepare, /\['git', 'push', 'origin', 'main'\]/, 'no protected-main push')
    assert.doesNotMatch(prepare, /\['git', 'push', 'origin', TAG\]/, 'candidate does not tag')
    assert.match(tagger, /'branch', '--show-current'/, 'tag must run from main')
    assert.match(tagger, /'rev-parse', 'origin\/main'/, 'tag points to the merged reviewed HEAD')
    assert.match(tagger, /package-lock\.json/, 'tag verifies lock version')
    assert.match(tagger, /'git', 'push', 'origin', tag/, 'tag push is isolated to the tagger')
    assert.doesNotMatch(tagger, /gh.*release.*publish/, 'draft tagging does not Publish')
  })
})

describe("source-anchor-registry", () => {
  const ANCHORS = __u3_ANCHORS
  const ANCHOR_SETS = __u3_ANCHOR_SETS
  const REPO_ROOT = __u3_REPO_ROOT
  const anchorPath = __u3_anchorPath
  /** 枚举清单(2026-09-13 收紧:原 `keys.length >= 10` 是恒真型弱断言——注册表被清空到 10 个
   *  也照绿。现与 ANCHORS 实际 keys 集合精确比对;增删 anchor 必须同步改这份清单,防注册表静默漂移。 */
  const EXPECTED_ANCHOR_KEYS = [
    'mainIndex', 'mainDir', 'handlersTodo', 'handlersBackup', 'externalDbWatch', 'preloadIndex', 'installerNsh',
    'rendererMain', 'rendererJsDir', 'browserShim',
    'recycleBinView', 'i18nZhC', 'i18nEnC'
  ].sort()

  test('ANCHORS registry matches the enumerated key set exactly (no silent drift, no depopulation)', () => {
    const keys = Object.keys(ANCHORS).sort()
    assert.deepEqual(keys, EXPECTED_ANCHOR_KEYS,
      'ANCHORS registry drifted from the enumerated set — add/remove the key here deliberately, never silently')
    for (const [key, rel] of Object.entries(ANCHORS)) {
      assert.equal(typeof rel, 'string', `${key} must map to a string`)
      assert.ok(!path.isAbsolute(rel), `${key} must be repo-root relative`)
      assert.ok(!rel.includes('..'), `${key} must not climb out of the repo root`)
      assert.ok(!rel.includes('\\'), `${key} must use posix separators`)
    }
  })

  test('every ANCHORS entry exists on disk (file or directory anchors)', () => {
    for (const [key, rel] of Object.entries(ANCHORS)) {
      assert.ok(fs.existsSync(anchorPath(key)), `anchor ${key} -> ${rel} does not exist`)
    }
    assert.ok(fs.existsSync(path.join(REPO_ROOT, 'package.json')), 'REPO_ROOT must resolve to the pickdone/ package root')
  })

  /** ANCHOR_SETS (2026-10-24, GPT P1): same enumerated-set discipline for the split-aware
   * file-set registry — add/remove a set deliberately, never silently. */
  const EXPECTED_ANCHOR_SET_KEYS = [
    'settingsStoreFamily', 'tomatoStoreFamily', 'dbRecoveryFamily', 'dbSchemaFamily',
    'cliChipsFamily', 'statisticsViewFamily', 'i18nLocaleE'
  ].sort()

  test('ANCHOR_SETS registry matches the enumerated key set exactly (no silent drift)', () => {
    const keys = Object.keys(ANCHOR_SETS).sort()
    assert.deepEqual(keys, EXPECTED_ANCHOR_SET_KEYS,
      'ANCHOR_SETS registry drifted from the enumerated set — add/remove the key here deliberately, never silently')
    for (const [key, set] of Object.entries(ANCHOR_SETS)) {
      assert.ok(Array.isArray(set) && set.length >= 2, `${key} must list at least two files (a set of one belongs in ANCHORS)`)
      for (const rel of set) {
        assert.equal(typeof rel, 'string', `${key} entries must be strings`)
        assert.ok(!path.isAbsolute(rel) && !rel.includes('..') && !rel.includes('\\'), `${key} entry ${rel} must be posix repo-relative`)
      }
    }
  })
})

describe("tmp-dir-sweeper", () => {
  const sweepStaleTmpDirs = __u4_sweepStaleTmpDirs
  const isolatedTmpDir = __u4_isolatedTmpDir
  const STALE = new Date(Date.now() - 13 * 60 * 60 * 1000) // 13h ago: past the 12h guard
  const DEAD_PID = 999999983 // bogus: no real process carries this pid
  const PREFIX = 'todo-sweeper-fix-' // inside the sweeper's family regex
  // Private root prefix deliberately OUTSIDE the family: a concurrent lane sweeping the
  // shared os.tmpdir() must never consider this root deletable.
  const ROOT_PREFIX = 'zzebra-sweeper-fixture-root-'

  /** Per-run private fixture root: family-prefixed fixtures live INSIDE it, the sweep
   *  is pointed at it via sweepStaleTmpDirs(rootDir), and it is removed in finally. */
  function mkRoot () {
    return fs.mkdtempSync(path.join(os.tmpdir(), ROOT_PREFIX + 'pid' + process.pid + '-'))
  }

  function mk (root, name) {
    const dir = path.join(root, name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'x.txt'), 'x')
    return dir
  }

  test('sweeper deletes only stale + dead-pid family dirs; fresh or live-pid dirs survive', () => {
    const root = mkRoot()
    const staleDead = mk(root, `${PREFIX}stale-pid${DEAD_PID}-${Date.now()}`)
    const freshDead = mk(root, `${PREFIX}fresh-pid${DEAD_PID}-${Date.now()}`)
    const staleLive = mk(root, `${PREFIX}live-pid${process.pid}-${Date.now()}`)
    // Backdate the two "stale" fixtures; utimes is best-effort (always works on win32/CI).
    fs.utimesSync(staleDead, STALE, STALE)
    fs.utimesSync(staleLive, STALE, STALE)
    try {
      const before = fs.existsSync(staleDead) && fs.existsSync(freshDead) && fs.existsSync(staleLive)
      assert.ok(before, 'setup: all three fixtures exist')
      sweepStaleTmpDirs(root)
      assert.equal(fs.existsSync(staleDead), false, 'stale + dead pid → deleted')
      assert.equal(fs.existsSync(freshDead), true, 'fresh mtime + dead pid → kept (guard 1)')
      assert.equal(fs.existsSync(staleLive), true, 'stale mtime + live pid → kept (guard 2)')
    } finally {
      try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* best effort */ }
    }
  })

  test('sweeper never touches dirs outside the test prefix family', () => {
    const root = mkRoot()
    const foreign = mk(root, `zzebra-foreign-pid${DEAD_PID}-${Date.now()}`)
    fs.utimesSync(foreign, STALE, STALE)
    try {
      sweepStaleTmpDirs(root)
      assert.equal(fs.existsSync(foreign), true, 'non-family dir untouched even when stale + dead-pid')
    } finally {
      try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* best effort */ }
    }
  })

  test('default sweep scope stays the shared os.tmpdir() (rootDir param is optional)', () => {
    // Contract pin for the W22 change: calling with no args must still sweep the shared
    // tmpdir without throwing, and must not delete a family dir whose pid is alive.
    // os.tmpdir() is pointed at a private root for the call: the default-argument path is what
    // is pinned, and a run must not spend its budget sweeping whatever the real shared tmpdir
    // accumulated from other sessions.
    const root = mkRoot()
    const live = mk(root, `${PREFIX}default-scope-live-pid${process.pid}-${Date.now()}`)
    const realTmpdir = os.tmpdir
    os.tmpdir = () => root
    try {
      const res = sweepStaleTmpDirs() // no args → os.tmpdir() scope, full shared sweep
      assert.ok(Number.isInteger(res.scanned) && Number.isInteger(res.removed), 'returns best-effort counts')
      assert.equal(fs.existsSync(live), true, 'live-pid family dir survives the default sweep')
    } finally {
      os.tmpdir = realTmpdir
      try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* best effort */ }
    }
  })

  test('isolatedTmpDir encodes the owning pid for the sweeper and registers exit cleanup', () => {
    const dir = isolatedTmpDir(PREFIX)
    try {
      assert.match(path.basename(dir), new RegExp(`^${PREFIX.replace(/-/g, '\\-')}pid${process.pid}-`), 'name carries <prefix>pid<pid>- encoding')
      assert.ok(fs.existsSync(dir))
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* exit hook is the backstop */ }
    }
  })

  test('sweep family covers todo-cov- dirs (stale swept, fresh kept, foreign untouched)', () => {
    const root = mkRoot()
    const stale = mk(root, 'todo-cov-abcd1234')
    const fresh = mk(root, 'todo-cov-fresh')
    const foreign = mk(root, 'unrelated-prefix-dir')
    fs.utimesSync(stale, STALE, STALE)
    fs.utimesSync(foreign, STALE, STALE)
    try {
      const res = sweepStaleTmpDirs(root)
      assert.equal(fs.existsSync(stale), false, 'stale todo-cov- dir must be swept')
      assert.equal(fs.existsSync(fresh), true, 'fresh todo-cov- dir must never be swept')
      assert.equal(fs.existsSync(foreign), true, 'non-family dirs must be untouched')
      assert.ok(res.scanned >= 2)
    } finally {
      try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* best effort */ }
    }
  })
})
