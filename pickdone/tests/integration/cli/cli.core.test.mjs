// Consolidated unit suite (cli, 17 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { createRequire as __u0_createRequire } from "module"
import { createRequire as __u1_createRequire } from "module"
import { parseChineseNaturalDate as __u1_parseChineseNaturalDate } from "../../../shared/nl-date-core.mjs"
import { createRequire as __u2_createRequire } from "module"
import { findLeaks as __u6_findLeaks } from "../../../cli/check-environment-boundary.mjs"
import { checkPrTitle as __u7_checkPrTitle, findLeaks as __u7_findLeaks, isScannedPath as __u7_isScannedPath } from "../../../cli/check-environment-boundary.mjs"
import { createRequire as __u14_createRequire } from "module"
import __u14_dayjs from "dayjs"
import { createRequire as __u15_createRequire } from "module"
import { REPO_ROOT as __u16_REPO_ROOT, readAnchorSet as __u16_readAnchorSet } from "../../support/source-anchors.mjs"

describe("check-ipc-op-coverage", () => {
  const createRequire = __u0_createRequire
  const require_ = createRequire(import.meta.url)
  const { PATTERNS } = require_('../../../cli/check-ipc-op-coverage.cjs')

  const extract = (src, re) => [...src.matchAll(re)].map(m => m[1])

  test('all three patterns capture underscore/digit ops (export_v2 class)', () => {
    assert.deepEqual(
      extract(`window.todoAPI.dbCall('export_v2', {})`, PATTERNS.call),
      ['export_v2']
    )
    assert.deepEqual(
      extract(`ledgerWrite('ledger_append_v2')`, PATTERNS.call),
      ['ledger_append_v2']
    )
    assert.deepEqual(
      extract(`{ op: 'bulk_restore_v2' }`, PATTERNS.opLiteral),
      ['bulk_restore_v2']
    )
    assert.deepEqual(
      extract(`ALLOWED_RENDERER_OPS = new Set(['export_v2', 'plain'])`, PATTERNS.whitelist),
      ['export_v2', 'plain']
    )
  })

  test('plain alnum ops still match (no regression on the historical shape)', () => {
    assert.deepEqual(
      extract(`dbCall('upsert', x); dbCall?.('filterList', f); ledgerWrite('tomatoAdd', t)`, PATTERNS.call),
      ['upsert', 'filterList', 'tomatoAdd']
    )
  })

  test('dynamic dispatch detection (x.op form) is unchanged by the widening', () => {
    // The dynamic-dispatch regex itself is not exported (it matches a variable, not a literal),
    // so pin its documented behavior here via the same source shape the gate tests for.
    const src = `const r = window.todoAPI.dbCall(entry.op, payload)`
    assert.ok(/dbCall(?:\?\.)?\(\s*[A-Za-z_$][\w$]*\.op\b/.test(src))
    assert.ok(!/dbCall(?:\?\.)?\(\s*[A-Za-z_$][\w$]*\.op\b/.test(`dbCall('entry.op', x)`))
  })
})

describe("chinese-date-plus-time-compose", () => {
  const createRequire = __u1_createRequire
  const parseChineseNaturalDate = __u1_parseChineseNaturalDate
  const require_ = createRequire(import.meta.url)
  const dayjs = require_('dayjs')
  try { dayjs.extend(require_('../../assets/vendor-lib/dayjs-plugin-isoWeek.js')) } catch { /* same degrade as the CLI shell */ }

  // Fixed base so expectations are stable: Saturday 2026-09-12, 10:00 local
  const base = dayjs('2026-09-12T10:00:00')
  const fmt = r => (r.date ? r.date.format('YYYY-MM-DD HH:mm') : null)

  test('M月D日 + clock time keeps the date (8月30日15:00)', () => {
    const r = parseChineseNaturalDate('8月30日15:00', base)
    assert.equal(fmt(r), '2027-08-30 15:00', 'date parsed and rolled to next year, time applied — used to be today 15:00')
  })

  test('M月D日 + 早上 period composes (9月20日早上8点)', () => {
    const r = parseChineseNaturalDate('9月20日早上8点', base)
    assert.equal(fmt(r), '2026-09-20 08:00', 'morning hour stays 08:00 on the parsed date')
  })

  test('M月D日 + bare 晚 period counts as evening (12月1日晚10点)', () => {
    const r = parseChineseNaturalDate('12月1日晚10点', base)
    assert.equal(fmt(r), '2026-12-01 22:00', '晚10点 = 22:00 (was 10:00 — bare 晚 was not a period word)')
  })

  test('date-only M月D日 unchanged by the fix', () => {
    const r = parseChineseNaturalDate('8月30日', base)
    assert.equal(fmt(r), '2027-08-30 00:00')
    assert.equal(r.restText, '')
  })

  test('relative date + time composes as before (guard)', () => {
    const r = parseChineseNaturalDate('明天下午3点', base)
    assert.equal(fmt(r), '2026-09-13 15:00')
  })

  test('calendar-invalid M月D日 still rejected (no carry-over March date)', () => {
    const r = parseChineseNaturalDate('2月30日', base)
    assert.equal(r.date, null, 'Feb 30 must not parse into a carry-over March date')
    assert.equal(r.label, '')
  })

  // ===== [J2 journey-audit 2026-10-22] M月D日 + content: the date must survive trailing content =====
  // Was: the $-anchored branch missed "10月30日 交房租" entirely — date silently dropped, task
  // created today with the date text left inside the title (quick-add audit evidence j2-0*.png).
  test('M月D日 + content keeps the date and strips it from the content', () => {
    const r = parseChineseNaturalDate('10月30日 交房租', base)
    assert.equal(fmt(r), '2026-10-30 00:00', 'date parsed (rolls past Sep 12 base into October, same year)')
    assert.equal(r.restText, '交房租', 'content is what remains after the date phrase')
  })

  test('M月D日 + content without a space (no-space CJK writing)', () => {
    const r = parseChineseNaturalDate('10月30日交房租', base)
    assert.equal(fmt(r), '2026-10-30 00:00')
    assert.equal(r.restText, '交房租')
  })

  test('M月D日 + time + content composes all three', () => {
    const r = parseChineseNaturalDate('10月30日15:00 交房租', base)
    assert.equal(fmt(r), '2026-10-30 15:00')
    assert.equal(r.restText, '交房租')
  })

  test('mid-token digit continuation stays unmatched (guard)', () => {
    const r = parseChineseNaturalDate('10月30日100元', base)
    assert.equal(r.date, null, 'digit continuation must not silently split into a date')
    assert.equal(r.restText, '10月30日100元')
  })

  test('date-only input still yields empty restText (guard)', () => {
    const r = parseChineseNaturalDate('10月30日', base)
    assert.equal(fmt(r), '2026-10-30 00:00')
    assert.equal(r.restText, '')
  })
})

describe("cli-overview-schedday-caliber", () => {
  const createRequire = __u2_createRequire
  const require_ = createRequire(import.meta.url)
  const dayjs = require_('dayjs')

  test('CLI overview: pure-todoTime (dayStart=0) rows count into overdue/upcoming7days by schedDay and stay OUT of noDate', () => {
    const d = dayjs
    const mkRow = (id, over = {}) => ({ taskId: id, complete: false, dayStart: 0, todoTime: 0, delete: false, ...over })
    const rows = [
      // pure todoTime yesterday -> overdue (was invisible: dayStart>0 required)
      mkRow('ovr', { todoTime: +d().subtract(1, 'day').hour(10) }),
      // pure todoTime in 3 days -> upcoming7days (was invisible)
      mkRow('up', { todoTime: +d().add(3, 'day').hour(9) }),
      // pure todoTime today -> counted in today, NOT in noDate (was miscounted into noDate)
      mkRow('td', { todoTime: +d().hour(8) }),
      // genuinely no date
      mkRow('nd')
    ]
    const lib = require_('../../../cli/lib-tasks.cjs')({
      dayjs: d,
      CliError: class CliError extends Error {},
      parseDate: x => x,
      normKey: x => x,
      open: () => ({ call: (name) => name === 'queryTodos' ? rows : [] })
    })
    const ov = lib.overview()
    assert.equal(ov.overdue, 1, 'pure-todoTime yesterday counts as overdue')
    assert.equal(ov.upcoming7days, 1, 'pure-todoTime +3d counts as upcoming7days')
    assert.equal(ov.noDate, 1, 'only the genuinely undated row stays in noDate (today pure-todoTime excluded)')
    assert.equal(ov.today.total, 1, 'today caliber unchanged')
    // regression against the old reading: dayStart-only caliber would report overdue=0, upcoming=0, noDate=3
    assert.ok(ov.overdue === 1 && ov.upcoming7days === 1 && ov.noDate === 1, 'full schedDay caliber on all three buckets')
  })
})

describe("dev-data-staleness-guard", () => {
  const require_ = createRequire(import.meta.url)
  const { collectTargets } = require_('../../../cli/env-clean.js')

  const OLD = Date.now() - 13 * 60 * 60 * 1000 // past the 12h STALE_MS guard
  const touchOld = p => { const d = new Date(OLD); fs.utimesSync(p, d, d) }

  test('a freshly modified .dev-data (live dev App) is NEVER a cleanup target', () => {
    const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'env-clean-devdata-fresh-'))
    const devData = path.join(appRoot, '.dev-data')
    fs.mkdirSync(devData)
    fs.writeFileSync(path.join(devData, 'db.sqlite'), 'live data')
    try {
      const targets = collectTargets({ appRoot })
      assert.equal(targets.some(t => t.p === devData), false, 'in-use .dev-data is skipped')
    } finally { fs.rmSync(appRoot, { recursive: true, force: true }) }
  })

  test('a stale .dev-data (quiet > 12h) is still collected', () => {
    const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'env-clean-devdata-stale-'))
    const devData = path.join(appRoot, '.dev-data')
    fs.mkdirSync(devData)
    fs.writeFileSync(path.join(devData, 'db.sqlite'), 'abandoned')
    touchOld(devData)
    try {
      const targets = collectTargets({ appRoot })
      assert.equal(targets.some(t => t.p === devData), true, 'stale .dev-data is a legit cleanup target')
    } finally { fs.rmSync(appRoot, { recursive: true, force: true }) }
  })

  test('a missing .dev-data contributes no target (no crash, no phantom entry)', () => {
    const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'env-clean-devdata-none-'))
    try {
      const targets = collectTargets({ appRoot })
      assert.equal(targets.some(t => t.p === path.join(appRoot, '.dev-data')), false)
    } finally { fs.rmSync(appRoot, { recursive: true, force: true }) }
  })
})

describe("env-clean-artifacts-protection", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

  const OLD = Date.now() - 13 * 60 * 60 * 1000 // past the 12h STALE_MS guard
  const touchOld = p => { const d = new Date(OLD); try { fs.utimesSync(p, d, d) } catch {} }

  /** Build a fake world: a fake os.tmpdir() (patched before the module loads so TESTS_TMP_ROOT
   *  lands inside it) and a fake appRoot carrying tests/.artifacts. */
  function buildWorld () {
    const fakeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'env-clean-world-'))
    const realTmpdir = os.tmpdir
    os.tmpdir = () => fakeTmp
    const require_ = createRequire(import.meta.url)
    const envClean = require_(path.join(ROOT, 'cli', 'env-clean.js'))
    const appRoot = fs.mkdtempSync(path.join(fakeTmp, 'app-root-'))
    const artifacts = path.join(appRoot, 'tests', '.artifacts')
    fs.mkdirSync(path.join(artifacts, 'visual-web'), { recursive: true })
    fs.mkdirSync(path.join(artifacts, 'stale-logs'), { recursive: true })
    fs.writeFileSync(path.join(artifacts, 'visual-web', 'baseline.png'), 'png')
    fs.writeFileSync(path.join(artifacts, 'stale-logs', 'run.log'), 'log')
    fs.writeFileSync(path.join(artifacts, 'fresh-artifact.json'), '{}')
    fs.mkdirSync(path.join(fakeTmp, 'pickdone-stale-family'), { recursive: true })
    fs.mkdirSync(path.join(fakeTmp, 'pickdone-fresh-family'), { recursive: true })
    touchOld(path.join(artifacts, 'visual-web'))
    touchOld(path.join(artifacts, 'stale-logs'))
    touchOld(path.join(fakeTmp, 'pickdone-stale-family'))
    return { envClean, fakeTmp, appRoot, artifacts, restore: () => { os.tmpdir = realTmpdir } }
  }

  test('tests/.artifacts sweep protects visual-web and keeps the stale guard', () => {
    const w = buildWorld()
    try {
      const targets = w.envClean.collectTargets({ appRoot: w.appRoot }).map(t => t.p)
      assert.ok(!targets.includes(path.join(w.artifacts, 'visual-web')), 'visual-web baselines are never collected')
      assert.ok(!targets.includes(path.join(w.artifacts, 'fresh-artifact.json')), 'a fresh artifact survives the STALE_MS guard')
      assert.ok(targets.includes(path.join(w.artifacts, 'stale-logs')), 'stale artifact entries are still collected')
      assert.ok(targets.includes(path.join(w.fakeTmp, 'pickdone-stale-family')), 'the legacy tmp-family sweep still works')
      assert.ok(!targets.includes(path.join(w.fakeTmp, 'pickdone-fresh-family')), 'fresh tmp-family dirs keep the stale guard')
    } finally { w.restore() }
  })

  test('a real cleanEnv run deletes stale residue but leaves the baselines on disk', () => {
    const w = buildWorld()
    try {
      const r = w.envClean.cleanEnv({ appRoot: w.appRoot })
      assert.equal(r.failedCount, 0, 'nothing fails to delete')
      assert.ok(fs.existsSync(path.join(w.artifacts, 'visual-web', 'baseline.png')), 'visual baseline survives the clean')
      assert.ok(fs.existsSync(path.join(w.artifacts, 'fresh-artifact.json')), 'fresh artifact survives the clean')
      assert.ok(!fs.existsSync(path.join(w.artifacts, 'stale-logs')), 'stale artifact entry is removed')
      assert.ok(!fs.existsSync(path.join(w.fakeTmp, 'pickdone-stale-family')), 'stale tmp-family dir is removed')
      assert.ok(fs.existsSync(path.join(w.fakeTmp, 'pickdone-fresh-family')), 'fresh tmp-family dir survives')
    } finally { w.restore() }
  })
})

describe("env-clean-root-sweep-files-skipped", () => {
  const OLD = Date.now() - 13 * 60 * 60 * 1000 // past the 12h STALE_MS guard
  const touchOld = p => { const d = new Date(OLD); fs.utimesSync(p, d, d) }

  function buildWorld () {
    const fakeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'env-clean-root-'))
    const realTmpdir = os.tmpdir
    os.tmpdir = () => fakeTmp
    const require_ = createRequire(import.meta.url)
    const envClean = require_('../../../cli/env-clean.js')
    const appRoot = fs.mkdtempSync(path.join(fakeTmp, 'app-root-'))
    // stale family-matching FILE in the %TEMP% root (old code collected and deleted this)
    const staleFile = path.join(fakeTmp, 'pickdone-stale-file.txt')
    fs.writeFileSync(staleFile, 'data')
    touchOld(staleFile)
    // fresh family-matching file: must survive both before and after the fix
    const freshFile = path.join(fakeTmp, 'pickdone-fresh-file.txt')
    fs.writeFileSync(freshFile, 'data')
    // stale family-matching DIRECTORY: still a legit cleanup target
    const staleDir = path.join(fakeTmp, 'pickdone-stale-family')
    fs.mkdirSync(staleDir)
    touchOld(staleDir)
    return { envClean, fakeTmp, appRoot, staleFile, freshFile, staleDir, restore: () => { os.tmpdir = realTmpdir } }
  }

  test('a stale family-matching FILE in the tmpdir root is never collected as a cleanup target', () => {
    const w = buildWorld()
    try {
      const targets = w.envClean.collectTargets({ appRoot: w.appRoot }).map(t => t.p)
      assert.ok(!targets.includes(w.staleFile), 'stale root FILE must not be collected')
      assert.ok(targets.includes(w.staleDir), 'stale root DIRECTORY is still collected')
      assert.ok(!targets.includes(w.freshFile), 'fresh file keeps the stale guard')
    } finally { w.restore() }
  })

  test('a real cleanEnv run deletes the stale directory but leaves root files on disk', () => {
    const w = buildWorld()
    try {
      const r = w.envClean.cleanEnv({ appRoot: w.appRoot })
      assert.equal(r.failedCount, 0)
      assert.ok(fs.existsSync(w.staleFile), 'stale root FILE survives the clean')
      assert.ok(fs.existsSync(w.freshFile), 'fresh root FILE survives the clean')
      assert.ok(!fs.existsSync(w.staleDir), 'stale root DIRECTORY is removed')
    } finally { w.restore() }
  })
})

describe("environment-boundary-repo-path-segments", () => {
  const findLeaks = __u6_findLeaks
  test('repo-layout drive paths are now flagged', () => {
    assert.ok(findLeaks('docs/notes.md', 'repo lives at K:\\Project\\1-Active-Projects\\TodoList\\pickdone').length)
    assert.ok(findLeaks('docs/notes.md', 'worktree: X:/Project/todo/main.js').length)
    assert.ok(findLeaks('docs/notes.md', 'file:///k:/project/1-active-projects/todolist/pickdone').length)
  })

  test('pre-existing rule coverage is unchanged', () => {
    assert.ok(findLeaks('docs/notes.md', 'C:\\Users\\dev\\AppData\\Roaming\\app').length)
    assert.ok(findLeaks('docs/notes.md', 'D:\\PickDone\\PickDone.exe').length)
    assert.equal(findLeaks('docs/notes.md', 'const path = process.env.APPDATA').length, 0)
  })

  test('registered evidence docs are waived for the machine-path rule only', () => {
    const evidence = 'docs/AI-CONVERGENCE-MASTER-PLAN.md'
    assert.equal(findLeaks(evidence, 'repo table: K:/Project/1-Active-Projects/TodoList').length, 0)
    // the waiver is narrow: same content under any other name is still flagged
    assert.ok(findLeaks('docs/other.md', 'repo table: K:/Project/1-Active-Projects/TodoList').length)
    // the waiver covers only the machine-path rule — other rules still inspect the file
    assert.ok(findLeaks(evidence, 'contact ops@192.168.8.7 echo ok').length)
  })
})

describe("environment-boundary", () => {
  const checkPrTitle = __u7_checkPrTitle
  const findLeaks = __u7_findLeaks
  const isScannedPath = __u7_isScannedPath
  test('deployment host information is not allowed in portable source', () => {
    assert.ok(findLeaks('product/AGENTS.md', 'Example C:\\Users\\dev\\AppData\\Roaming\\app').length)
    assert.ok(findLeaks('product/install.ps1', 'ssh ops@192.168.8.7 echo ok').length)
    assert.ok(findLeaks('product/config.mjs', "const root = '/home/example-user/deploy'").length)
    assert.ok(findLeaks('product/install.ps1', 'Target DESKTOP-EXAMPLE123').length)
    // machine-name rule keeps its digit requirement: ordinary compound module names
    // (the mobile lane's desktop-contract module) must not trip it (integration 2026-11-10)
    assert.equal(findLeaks('product/mobile/desktop-client.js', "import x from './desktop-contract.js'").length, 0)
    assert.ok(findLeaks('product/notes.md', 'user DESKTOP-AB12CD3 reported').length)
    assert.ok(findLeaks('product/config.mjs', 'D:\\PickDone\\PickDone.exe').length)
    assert.equal(findLeaks('product/config.mjs', 'const path = process.env.APPDATA').length, 0)
    assert.equal(findLeaks('product/config.mjs', 'const url = "http://127.0.0.1:3000"').length, 0)
  })

  test('translation sample IP exception does not hide actual local machine addresses', () => {
    const locale = 'pickdone/renderer/js/i18n/en-US.js'
    assert.equal(findLeaks(locale, 'e.g. 192.168.1.64:58471').length, 0)
    assert.ok(findLeaks(locale, 'my internal relay 192.168.31.68:58471').length)
  })

  test('source guard covers agent rules, workflows and ops, but not test fixtures', () => {
    assert.equal(isScannedPath('pickdone/AGENTS.md'), true)
    assert.equal(isScannedPath('.github/workflows/ci.yml'), true)
    assert.equal(isScannedPath('pickdone/scripts/deploy.ps1'), true)
    assert.equal(isScannedPath('pickdone/tests/unit/cli/fixtures.js'), false)
    assert.equal(isScannedPath('pickdone/vendor/something.js'), false)
  })

  test('PR gate rejects free-form titles and accepts repository commit convention', () => {
    assert.equal(checkPrTitle('Add minimal Windows A/B installed-app check'), false)
    assert.equal(checkPrTitle('fix(ops): enforce portable deployment boundaries'), true)
    assert.equal(checkPrTitle('docs: explain public installation'), true)
    assert.equal(checkPrTitle('chore(deps): update dependencies'), true)
  })
})

describe("filescan-honors-skipdirs-and-semver-uppercase-v", () => {
  const require_ = createRequire(import.meta.url)
  const { listFiles } = require_('../../../cli/lib-filescan.cjs')
  const compareVersions = require_('../../../cli/lib-semver.cjs')

  function fixtureTree () {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'w89-f2-filescan-'))
    fs.mkdirSync(path.join(root, 'src'))
    fs.mkdirSync(path.join(root, 'skipped'), { recursive: true })
    fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true })
    fs.writeFileSync(path.join(root, 'src', 'a.js'), 'x')
    fs.writeFileSync(path.join(root, 'skipped', 'b.js'), 'x')
    fs.writeFileSync(path.join(root, 'node_modules', 'c.js'), 'x')
    return root
  }

  test('listFiles honors opts.skipDirs (extra dir pruned) without re-admitting defaults', () => {
    const root = fixtureTree()
    try {
      // baseline: skipped/ present, node_modules pruned by default
      const baseline = listFiles(root).map(f => path.relative(root, f)).sort()
      assert.deepEqual(baseline, ['skipped' + path.sep + 'b.js', 'src' + path.sep + 'a.js'].sort(), 'baseline: only defaults pruned')
      // with skipDirs: skipped/ also pruned
      const pruned = listFiles(root, { skipDirs: new Set(['skipped']) }).map(f => path.relative(root, f))
      assert.deepEqual(pruned, ['src' + path.sep + 'a.js'], 'skipDirs entry must be pruned')
      // defaults still enforced: a custom skipDirs list must not re-admit node_modules
      const partial = listFiles(root, { skipDirs: ['skipped'] })
      assert.ok(!partial.some(f => f.includes('node_modules')), 'custom skipDirs must merge with, not replace, the defaults')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('listFiles default path is unchanged (skipDirs default still applies)', () => {
    const root = fixtureTree()
    try {
      const files = listFiles(root)
      assert.ok(!files.some(f => f.includes('node_modules')), 'default pruning unchanged')
      assert.ok(files.some(f => f.endsWith('a.js')))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('semver parses an uppercase V prefix (V1.3.0 is NOT 0.0.0)', () => {
    assert.equal(compareVersions('V1.3.0', '1.2.0'), 1, 'V1.3.0 must be newer than 1.2.0 (was 0.0.0 before the fix)')
    assert.equal(compareVersions('V1.3.0', '1.3.0'), 0, 'V1.3.0 equals 1.3.0 (up-to-date check parity)')
    assert.equal(compareVersions('V1.3.0', '2.0.0'), -1)
    // lowercase behavior unchanged
    assert.equal(compareVersions('v1.3.0', '1.3.0'), 0)
    assert.equal(compareVersions('v0.4.0-beta.15', '0.4.0'), -1)
  })
})

describe("jrelay-cli-output-contract", () => {
  const source = fs.readFileSync(new URL('../../../cli/journey-relay.cjs', import.meta.url), 'utf8')
  const parseMatch = source.match(/function lastJson \(out\) \{[\s\S]*?\n\}/)
  const busMatch = source.match(/const busUp = j =>[^\r\n]*/)
  assert.ok(parseMatch, 'CLI output parser must exist')
  assert.ok(busMatch, 'command bus readiness predicate must exist')
  const parse = new Function(parseMatch[0] + ';return lastJson')()
  const busUp = new Function(busMatch[0] + ';return busUp')()

  test('CLI parser accepts pretty-printed JSON and preceding diagnostics', () => {
    const payload = { ok: true, command: 'sync', data: { deviceId: 'device-a' } }
    assert.deepEqual(parse(JSON.stringify(payload, null, 2)), payload)
    assert.deepEqual(parse('notice: starting\n' + JSON.stringify(payload, null, 2)), payload)
  })

  test('command bus readiness accepts actual CLI data.deviceId and legacy data.status.deviceId', () => {
    assert.equal(busUp({ ok: true, data: { deviceId: 'device-a' } }), true)
    assert.equal(busUp({ ok: true, data: { status: { deviceId: 'device-a' } } }), true)
    assert.equal(busUp({ ok: true, data: {} }), false)
    assert.equal(busUp({ ok: false, data: { deviceId: 'device-a' } }), false)
  })
})

describe("locale-and-sweeper-hygiene", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

  test('previewSuffix key is absent from both D locale shards', () => {
    for (const shard of ['en-US-D.js', 'zh-CN-D.js']) {
      const src = read(`renderer/js/i18n/locales/${shard}`)
      assert.ok(!src.includes('previewSuffix'), `${shard} must not carry the dead previewSuffix key`)
      assert.ok(src.includes('previewPrefix'), `${shard} must keep the load-bearing previewPrefix`)
    }
  })

  test('RepeatModal.vue no longer interpolates the dead previewSuffix slot', () => {
    const src = read('renderer/js/components/RepeatModal.vue')
    assert.ok(!src.includes('previewSuffix'), 'RepeatModal.vue must not reference previewSuffix')
    assert.ok(src.includes('previewPrefix'), 'RepeatModal.vue must keep the previewPrefix interpolation')
  })

  test('boot-contract.test.mjs no longer contains the tautological firstRead assert', () => {
    const src = read('tests/unit/renderer/boot-contract.test.mjs')
    assert.ok(!src.includes("firstRead === -1 || firstRead === iso || firstRead === fallback || firstRead > -1"),
      'the always-true sanity assert must stay deleted')
    // The real ordering pins must still be present.
    assert.ok(src.includes('iso < consumer'), 'isoWeek-before-consumer pin retained')
    assert.ok(src.includes('fallback < consumer'), 'fallback-before-consumer pin retained')
  })

  test('dw2-taskmenu-copy-guard header names taskMenu.js as the sole copy site (no TodoItem twin claim)', () => {
    const src = read('tests/unit/renderer/taskmenu-copy-clipboard-guard.test.mjs')
    const header = src.slice(0, src.indexOf('*/'))
    assert.ok(header.includes('taskMenu.js'), 'header must cite taskMenu.js as the sole copy site')
    assert.ok(!/TodoItem\.vue's twin/i.test(header), 'header must not resurrect the deleted TodoItem.vue twin claim')
  })

  test('misc-ipc-domain-fixes header lists only the three actually-covered sites', () => {
    const src = read('tests/unit/renderer/cli-tomato-expired-receipt-today-count-depview-drop.test.mjs')
    const header = src.slice(0, src.indexOf('*/'))
    for (const site of ['cli/lib-tomato.cjs', 'store/tomato.js', 'DepView.vue']) {
      assert.ok(header.includes(site), `header must cite covered site ${site}`)
    }
    assert.ok(!header.includes('main.js'), 'header must not claim main.js coverage')
    assert.ok(!header.includes('core.js'), 'header must not claim core.js coverage')
    assert.ok(!header.includes('db-sync-ops'), 'header must not claim db-sync-ops coverage')
  })

  test('both sweeper manifests cover the .tmp- fixture orphan family (synced pair)', () => {
    const esm = read('tests/support/tmp-dir.mjs')
    const cjs = read('cli/env-clean.js')
    assert.ok(esm.includes('|\\.tmp-|'), 'tmp-dir.mjs FAMILY_FALLBACK must include the .tmp- alternation')
    assert.ok(cjs.includes('|\\.tmp-|'), 'env-clean.js TEST_TMP_FAMILY must include the .tmp- alternation')
    // Behavioral check: both regexes actually match the observed fossil shapes and both forms
    // behave identically (the w29 hand-sync contract).
    const esmSrc = esm.match(/FAMILY_FALLBACK = (.+)$/m)[1]
    const cjsSrc = cjs.match(/TEST_TMP_FAMILY = (.+)$/m)[1]
    const esmRe = eval(esmSrc) // eslint-disable-line no-eval -- pinned literals in our own repo
    const cjsRe = eval(cjsSrc) // eslint-disable-line no-eval
    const fossilNames = [
      '.tmp-gate-golden-i18n-nonascii-GyIac4',
      '.tmp-w36-i18n-mixed-JI9vzH',
      '.tmp-gate-golden-foot-'
    ]
    for (const n of fossilNames) {
      assert.ok(esmRe.test(n) && cjsRe.test(n), `both manifests must match fossil ${n}`)
    }
    // Safety: the family must NOT claim real source-shaped names. (todo-src is NOT listed —
    // the pre-existing `todo-` alternation intentionally owns it; the w29 narrowing precedent
    // only guards the d/r enumerated families.)
    for (const safe of ['d1-tools', 'r42-notes', 'README.md']) {
      assert.ok(!esmRe.test(safe) && !cjsRe.test(safe), `family must not match non-fixture name ${safe}`)
    }
  })

  test('env-clean.js collects stale repo-tree .tmp-* fixture dirs', () => {
    const src = read('cli/env-clean.js')
    assert.ok(src.includes(".startsWith('.tmp-')"), 'collectTargets must sweep repo-tree .tmp-* dirs')
  })
})

describe("parse-args-boolean-space-form", () => {
  const require_ = createRequire(import.meta.url)
  const { parseArgs } = require_('../../../cli/cli-entry-helpers.cjs')

  test('widened boolean flags coerce the space form to a real boolean (no stray positional)', () => {
    for (const [argv, key] of [
      [['--replace', 'false'], 'replace'],
      [['--folder', 'false'], 'folder'],
      [['--all', 'false'], 'all'],
      [['--yes', 'no'], 'yes'],
      [['--force', '0'], 'force'],
    ]) {
      const opts = parseArgs(argv)
      assert.equal(opts[key], false, `${argv.join(' ')} must coerce to boolean false`)
      assert.deepEqual(opts._, [], `${argv.join(' ')} must not leak a stray positional`)
    }
  })

  test('widened boolean flags coerce truthy vocabulary in the space form', () => {
    assert.equal(parseArgs(['--replace', 'true']).replace, true)
    assert.equal(parseArgs(['--all', 'yes']).all, true)
    assert.equal(parseArgs(['--force', '1']).force, true)
  })

  test('a bare boolean flag keeps its default and never eats a real positional', () => {
    const opts = parseArgs(['--all', 'somepath'])
    assert.equal(opts.all, true, 'bare --all stays true')
    assert.deepEqual(opts._, ['somepath'], 'a non-vocabulary next token stays a positional')
    const opts2 = parseArgs(['--yes'])
    assert.equal(opts2.yes, true)
  })

  test('the original four flags keep parity with the eq form (rename map + coercion)', () => {
    assert.equal(parseArgs(['--done', 'false']).done, false)
    assert.equal(parseArgs(['--done=false']).done, false)
    assert.equal(parseArgs(['--undone']).done, false, 'bare --undone means done=false')
    assert.equal(parseArgs(['--done']).done, true)
    assert.equal(parseArgs(['--no-date=false']).noDate, false, 'eq form applies the rename map')
    assert.equal(parseArgs(['--yes-i-know=true']).yesIKnow, true)
  })

  test('VALUE_KEYS are never interpreted and unknown keys keep the generic eq coercion', () => {
    assert.equal(parseArgs(['--estimate=0']).estimate, '0', '--estimate=0 stays the string "0"')
    assert.equal(parseArgs(['--limit=0']).limit, '0', 'non-manifest numeric keys keep their literal')
    assert.equal(parseArgs(['--novel-flag=false'])['novel-flag'], false, 'generic eq coercion still applies')
  })
})

describe("relay-round-evidence-fail-closed", () => {
  const require = createRequire(import.meta.url)
  const assert = require('node:assert/strict')
  const { createRoundEvidence, assertDistinctDeviceIds } = require('../../../cli/relay-round-evidence.cjs')

  test('same sync response is evidence; no fresh status CLI can erase a quarantined frame', () => {
    const e = createRoundEvidence()
    e.record('a', { ok: true, data: { ok: true, quarantined: 0, cursor: 3 } })
    assert.throws(() => e.record('b', { ok: true, data: { ok: true, quarantined: 1, cursor: 4 } }), /quarantined=1/)
    assert.throws(() => e.assertClean(), /quarantined=1/)
  })
  test('missing/non-numeric quarantine field fails closed', () => {
    const e = createRoundEvidence()
    assert.throws(() => e.record('a', { ok: true, data: { ok: true, cursor: 2 } }), /missing.*quarantined/)
    assert.throws(() => e.record('a', { ok: true, data: { ok: true, quarantined: '0' } }), /missing.*quarantined/)
  })
  test('both sides need actual successful rounds', () => {
    const e = createRoundEvidence()
    e.record('a', { ok: true, data: { ok: true, quarantined: 0 } })
    assert.throws(() => e.assertClean(), /device b.*no.*round/i)
    e.record('b', { ok: true, data: { ok: true, quarantined: 0 } })
    assert.deepEqual(e.assertClean(), { a: 1, b: 1 })
  })
  test('A and B cannot share a device identity', () => {
    assert.throws(() => assertDistinctDeviceIds({ nodeId: 'same' }, { nodeId: 'same' }), /distinct/)
    assert.throws(() => assertDistinctDeviceIds({}, { nodeId: 'b' }), /missing/)
    assert.doesNotThrow(() => assertDistinctDeviceIds({ nodeId: 'a' }, { nodeId: 'b' }))
  })
})

describe("relay-sync-fail-loud", () => {
  const require = createRequire(import.meta.url)
  const runSync = require('../../../cli/lib-sync.cjs')

  class CliError extends Error {
    constructor(message, code) { super(message); this.code = code }
  }
  async function invoke(ack, json = true) {
    return runSync({
      opts: { _: ['relay', 'sync'], json },
      lib: {
        CliError,
        writeSyncCmd: () => 1,
        waitForSyncAck: async () => ack,
      },
      emit: value => ({ emitted: value }),
    })
  }

  test('relay sync must fail loudly when command bus rejects the command', async () => {
    await assert.rejects(invoke({ ok: false, error: 'relay rejected', result: { ok: true } }), e =>
      e.code === 'SYNC_ERROR' && /relay rejected/.test(e.message))
  })

  test('relay sync must fail loudly when transport round failed despite successful bus ack', async () => {
    await assert.rejects(invoke({ ok: true, result: { ok: false, error: 'no-server-identity' } }), e =>
      e.code === 'SYNC_ERROR' && /no-server-identity/.test(e.message))
  })

  test('relay sync returns successful result through JSON mode', async () => {
    const result = { ok: true, pushed: 3, pulled: 2, businessApplied: 2, cursor: 8 }
    assert.deepEqual(await invoke({ ok: true, result }), { emitted: result })
  })
})

describe("repeat-batch-same-day-sort-chain", () => {
  const createRequire = __u14_createRequire
  const dayjs = __u14_dayjs
  const require_ = createRequire(import.meta.url)
  const core = require_('../../../src/main/core/todo-core.js')
  const buildRepeatModule = require_('../../../cli/lib-repeat.cjs')

  const dayStartOf = ts => +dayjs(ts).startOf('day')

  /** Minimal facade with the exact deps repeatOn consumes; minted todo rows are captured. */
  function makeDeps (template) {
    const minted = []
    const rows = [template]
    const deps = {
      open: () => ({ call: (op, args) => { if (op === 'queryTodos') return rows.filter(r => !r.delete); return null } }),
      commit: (op, cmd, args) => { if (op === 'todo' && cmd === 'put') { const row = Array.isArray(args) ? args[0] : args; rows.push(row); minted.push(row) } },
      audit: { record () { /* no-op */ } },
      CliError: class CliError extends Error { constructor (msg, code) { super(msg); this.code = code } },
      dayjs,
      core,
      resolveTask: (input, list) => list.find(t => t.taskId === input) || list[0],
      liveTasks: () => rows,
      normKey: s => String(s || '').toLowerCase(),
      settingsDoc: () => ({}),
      chipsSnapshotForDelete: () => {},
      dayStartOf,
      clampEstimate: v => v,
      getEstimateOf: () => 0,
      estimateKey: () => 'estimate:0',
      _minted: minted
    }
    return deps
  }

  function makeTemplate (todoTime, taskSort) {
    const now = Date.now()
    return {
      complete: false, createTime: now, delete: false,
      reminderTime: 0, reminderOffsets: [], reminderExtra: [], estimate: 0,
      difficulty: 0, priority: 0, deadlineTs: 0, important: 0, urgent: 0,
      repeatId: null, subtasks: null, image: null, files: null,
      categoryId: 0, updateTime: now, syncTime: 0,
      taskContent: 'repeat sort chain probe', taskDescribe: '',
      taskSort, todoTime, userId: 1, status: 'add', version: 0,
      taskId: core.genTaskId(1, now)
    }
  }

  test('repeatOn batch expansion gives two same-day instances distinct descending taskSorts (1024 then 512)', () => {
    // A mid-morning template: with repeatInterval 0.5 the engine expands base, base+12h,
    // base+24h, base+36h, ...; the >base filter drops base, and base+24h/base+36h (09:00/21:00
    // the next day) are the same-day pair under test. Cap 3 stops the batch there.
    const base = +dayjs().add(1, 'day').startOf('day').hour(9)
    const tpl = makeTemplate(base, 1024)
    const deps = makeDeps(tpl)
    const r = buildRepeatModule(deps).repeatOn(tpl.taskId, { repeatType: 'day', repeatInterval: 0.5, repeatDayCount: 4 }, 3)
    assert.equal(r.made, 3, 'the expansion produced three future instances')
    const minted = deps._minted.slice().sort((a, b) => a.todoTime - b.todoTime)
    const day = dayStartOf(minted[1].todoTime)
    const sameDay = minted.filter(x => dayStartOf(x.todoTime) === day)
    assert.equal(sameDay.length, 2, 'scenario precondition: exactly two instances land on the same day')
    assert.ok(sameDay[0].taskSort !== sameDay[1].taskSort,
      `red before the fix: same-day instances shared the stale-snapshot taskSort (${sameDay[0].taskSort} === ${sameDay[1].taskSort})`)
    assert.ok(sameDay[0].taskSort > sameDay[1].taskSort,
      `the min-512 chain must descend within the day (${sameDay[0].taskSort} → ${sameDay[1].taskSort})`)
    assert.deepEqual(sameDay.map(x => x.taskSort), [1024, 512], 'empty-day baseline 1024, then one min-512 step')
  })

  test('repeatOn distinct-day expansion keeps the untouched behavior (each fresh day starts at 1024)', () => {
    const base = +dayjs().add(10, 'day').startOf('day')
    const tpl = makeTemplate(base, 1024)
    const deps = makeDeps(tpl)
    const r = buildRepeatModule(deps).repeatOn(tpl.taskId, { repeatType: 'day', repeatInterval: 1, repeatDayCount: 4 }, 3)
    const minted = deps._minted.slice().sort((a, b) => a.todoTime - b.todoTime)
    assert.equal(r.made, 3)
    assert.deepEqual(minted.map(x => x.taskSort), [1024, 1024, 1024, 1024],
      'distinct-day instances each take the empty-day 1024 baseline (unchanged legacy behavior)')
  })
})

describe("repeat-renewal-decision-shared-core", () => {
  const createRequire = __u15_createRequire
  const require_ = createRequire(import.meta.url)
  const dayjs = require_('dayjs')
  const core = require_('../../../src/main/core/todo-core.js')
  const { isLastRepeatInstance, renewalCarryFields } = require_('../../../shared/repeat-core.mjs')

  test('isLastRepeatInstance — future instance present → no renewal; last instance → renew', () => {
    const group = [
      { taskId: 'a', dayStart: 100 },
      { taskId: 'b', dayStart: 200 },
      { taskId: 'c', dayStart: 300 }
    ]
    assert.equal(core.isLastRepeatInstance(group[1], group), false, 'middle instance must not renew')
    assert.equal(core.isLastRepeatInstance(group[2], group), true, 'last instance renews')
    assert.equal(core.isLastRepeatInstance({ dayStart: 0 }, group), false, 'no-date instance never renews (1970 guard)')
    assert.equal(core.isLastRepeatInstance(group[2], []), false, 'empty group → no renewal')
  })

  test('shared core and todo-core re-export are the same functions (single source, no copy)', () => {
    assert.equal(core.isLastRepeatInstance, isLastRepeatInstance)
    assert.equal(core.renewalCarryFields, renewalCarryFields)
  })

  test('renewalCarryFields — D5 parity set with `t.x || 0` fallbacks', () => {
    // [2026-10-09] timestamps updated from synthetic micro-values to a real LOCAL MIDNIGHT: the
    // reminderExtra drift fix (P1, timed-renewal propagation) computes dayDiff from the local
    // start-of-day of next.todoTime, which is only meaningful for day-aligned dayStart/todoTime
    // data (dayStart is local midnight by contract, db.js derives it that way).
    const D = +dayjs('2020-06-01').startOf('day') // a real local midnight (timezone-correct via dayjs)
    const t = {
      dayStart: D, reminderOffsets: [5], reminderExtra: [D + 1500], difficulty: 2, priority: 3,
      deadlineTs: 12345, important: 1, urgent: 0, repeatId: 'r1',
      estimate: 7 // NOT carried here (CLI resolves the live meta estimate separately)
    }
    // D20-DOMB3: extras shift by the renewal day-diff (one day here)
    const out = renewalCarryFields(t, { todoTime: D + 86400000, reminderTime: 999 })
    // D18-DOM2 (B6 convergence): attachments joined the carry set — image/files default to null
    // (`t.x || null`) alongside the quadrant/extra `t.x || 0` fallbacks.
    assert.deepEqual(out, {
      reminderTime: 999,
      reminderOffsets: [5], reminderExtra: [D + 1500 + 86400000],
      // [2026-10-15] deadlineTs shifts by the renewal day-diff too (F1 fix), same as reminderExtra
      difficulty: 2, priority: 3, deadlineTs: 12345 + 86400000, important: 1, urgent: 0,
      image: null, files: null,
      repeatId: 'r1'
    })
    const zeros = renewalCarryFields({ repeatId: 'r2' }, { reminderTime: 0 })
    assert.equal(zeros.difficulty, 0)
    assert.equal(zeros.priority, 0)
    assert.equal(zeros.deadlineTs, 0)
    assert.equal(zeros.important, 0)
    assert.equal(zeros.urgent, 0)
    assert.equal(zeros.image, null)
    assert.equal(zeros.files, null)
    assert.deepEqual(zeros.reminderOffsets, [])
    assert.deepEqual(zeros.reminderExtra, [])
  })
})

describe("settings-manifest-defaults-key-parity", () => {
  const REPO_ROOT = __u16_REPO_ROOT
  const readAnchorSet = __u16_readAnchorSet
  const read = p => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8')

  function manifestKeys () {
    // dw wave 3 (F-B9): SETTINGS_MANIFEST moved verbatim to shared/settings-manifest.mjs
    // (cli/lib.js re-imports it) — the anchor follows the module.
    const src = read('shared/settings-manifest.mjs')
    const m = src.match(/export const SETTINGS_MANIFEST = \{[\s\S]*?\n\}/)
    assert.ok(m, 'SETTINGS_MANIFEST 必须存在于 shared/settings-manifest.mjs')
    const keys = new Set()
    for (const arr of m[0].matchAll(/\b(?:boolean|number|string): \[([^\]]*)\]/g)) {
      for (const k of arr[1].matchAll(/'([^']+)'/g)) keys.add(k[1])
    }
    for (const line of m[0].matchAll(/^ {4}(\w+): \[/gm)) keys.add(line[1]) // enum 的 key
    return keys
  }

  function defaultKeys () {
    // settings-schema split (2026-10-24): DEFAULT_SETTINGS lives in settings-schema.js now —
    // scan store + schema concatenated so the parity check follows the content wherever it sits.
    const src = readAnchorSet('settingsStoreFamily')
    const m = src.match(/export const DEFAULT_SETTINGS = \{[\s\S]*?\n\}/)
    assert.ok(m, 'DEFAULT_SETTINGS 必须存在于 renderer/js/store/settings.js(-schema.js)')
    const keys = new Set()
    for (const line of m[0].split('\n')) {
      const k = line.match(/^ {2}(\w+):/)
      if (k) keys.add(k[1])
    }
    return keys
  }

  test('CLI settings manifest keys 全部存在于渲染端 DEFAULT_SETTINGS', () => {
    const manifest = manifestKeys()
    const defaults = defaultKeys()
    const missing = [...manifest].filter(k => !defaults.has(k))
    assert.deepEqual(missing, [], '清单里有而 DEFAULT_SETTINGS 没有(漂移)的键')
  })

  test('DEFAULT_SETTINGS 的可写设置键(非派生/非受保护)都进了 CLI 清单', () => {
    const manifest = manifestKeys()
    const defaults = defaultKeys()
    // 豁免:foldedTodoList=分组折叠态(存储结构);securityLockPassword=受保护键(SETTINGS_DENIED);
    // _lsAt=内部时间戳。三者刻意不可经 CLI 设置
    // 豁免追加(2026-09-20 sync-coverage-2,Y 组):以下为渲染端同步载体字段——由 renderer 经
    // settings_rows 桥字段级同步/热应用,不属于 CLI `settings set` 语义,刻意不进清单:
    // shortcutKeySettings(经 config.json+applyShortcuts)/
    // repeatDefaultSettings(repeatSettings store 载体)/onboardingToursSeen(merge-max 账本);
    // showTagPanel 为纯 UI 折叠态。
    // 豁免追加(2026-09-22 maint-d7):tomatoTimeDefault/restTimeDefault 是渲染端 load() 迁移用的
    // LEGACY 键(真实键 tomatoTime/restTime 已进 CLI 清单)——旧键名刻意不再暴露给 `settings set`。
    // (appLocale/sidebarCollapsed/catFold 原在此豁免,2026-09-22 起进入清单,移出豁免表。)
    const EXEMPT = new Set(['foldedTodoList', 'securityLockPassword', '_lsAt', 'shortcutKeySettings', 'repeatDefaultSettings', 'onboardingToursSeen', 'showTagPanel', 'tomatoTimeDefault', 'restTimeDefault'])
    // pd20 (2026-11-05 → 2026-12-03 graduation): workEpisode LEFT this exemption — the key collapsed
    // from the {enabled:boolean} object to a plain boolean and lives in the manifest's boolean family
    // (developer-section switch; CLI `settings set workEpisode true|false` must keep working).
    const missing = [...defaults].filter(k => !manifest.has(k) && !EXEMPT.has(k))
    assert.deepEqual(missing, [], 'DEFAULT_SETTINGS 里有而 CLI 清单漏登记的键(用户将无法 settings set)')
  })
})
