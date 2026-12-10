// Consolidated unit suite (main, 25 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Worker as __u5_Worker } from "node:worker_threads"
import { readFileSync as __u9_readFileSync } from "node:fs"
import { join as __u9_join, dirname as __u9_dirname } from "node:path"
import { createRequire as __u13_createRequire } from "module"
import { createRequire as __u15_createRequire } from "module"
import { createRequire as __u16_createRequire } from "module"
import { createRequire as __u17_createRequire } from "module"
import { isDistFresh as __u19_isDistFresh } from "../../../scripts/dist-freshness.mjs"

describe("config-store-shortcut-settings-deep-merge", () => {
  const require_ = createRequire(import.meta.url)
  const cfg = require_('../../../src/main/config-store.js')

  test('a partial shortcutKeySettings patch keeps sibling custom shortcuts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w26-cfg-'))
    cfg.__setConfigDir(dir)
    try {
      // First write establishes a CUSTOM shortcut table (non-default values for siblings).
      cfg.writeConfig({ shortcutKeySettings: { ...cfg.DEFAULT_SHORTCUTS, sync: 'ctrl+shift+s', addEvent: 'ctrl+alt+e' } })
      // Partial patch: change ONE key only. Red before the fix: the shallow merge replaced the
      // whole object and the omitted custom keys fell back to DEFAULT_SHORTCUTS on the next read.
      const merged = cfg.writeConfig({ shortcutKeySettings: { quickAddGlobal: 'ctrl+alt+q' } })
      assert.equal(merged.shortcutKeySettings.quickAddGlobal, 'ctrl+alt+q')
      assert.equal(merged.shortcutKeySettings.sync, 'ctrl+shift+s', 'red before the fix: sibling custom shortcut reset to default')
      assert.equal(merged.shortcutKeySettings.addEvent, 'ctrl+alt+e', 'red before the fix: sibling custom shortcut reset to default')
      // Persisted state agrees with the in-memory merge.
      const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))
      assert.equal(onDisk.shortcutKeySettings.sync, 'ctrl+shift+s')
      assert.equal(onDisk.shortcutKeySettings.quickAddGlobal, 'ctrl+alt+q')
      assert.equal(cfg.readConfig().shortcutKeySettings.addEvent, 'ctrl+alt+e')
    } finally {
      cfg.__setConfigDir(null)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('defaults still back-fill for keys absent from BOTH disk and patch; non-object patches keep replace semantics', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w26-cfg2-'))
    cfg.__setConfigDir(dir)
    try {
      // A config on disk with a sparse shortcut table: readConfig back-fills defaults, so a partial
      // patch must merge over the back-filled table, not just the sparse disk keys.
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shortcutKeySettings: { sync: 'ctrl+shift+s' }, locale: 'zh' }), 'utf8')
      const merged = cfg.writeConfig({ shortcutKeySettings: { pinEvent: 'ctrl+p' } })
      assert.equal(merged.shortcutKeySettings.sync, 'ctrl+shift+s', 'disk custom key survives')
      assert.equal(merged.shortcutKeySettings.pinEvent, 'ctrl+p', 'patched key lands')
      assert.equal(merged.shortcutKeySettings.quickAddGlobal, cfg.DEFAULT_SHORTCUTS.quickAddGlobal, 'untouched keys keep their back-filled default')
      // Non-object shortcutKeySettings patch (garbage via a hostile channel): replace semantics,
      // no crash — the returned merged object carries the patch as-is and the next readConfig
      // back-fills the defaults again.
      cfg.writeConfig({ shortcutKeySettings: null })
      assert.equal(cfg.readConfig().shortcutKeySettings.sync, cfg.DEFAULT_SHORTCUTS.sync, 'a null patch resets to the back-filled defaults (old replace behavior preserved)')
      // Flat keys stay flat (winBounds etc. must keep exact replace semantics).
      const flat = cfg.writeConfig({ locale: 'en' })
      assert.equal(flat.locale, 'en')
    } finally {
      cfg.__setConfigDir(null)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("config-store-transient-read-retry", () => {
  const require = createRequire(import.meta.url)
  const cfg = require('../../../src/main/config-store.js')

  function withDir () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd10-cfg-'))
    cfg.__setConfigDir(dir)
    return dir
  }

  test('EBUSY on a healthy config retries and succeeds — NO .bad quarantine, config intact', () => {
    const dir = withDir()
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ locale: 'en', winBounds: { width: 900 } }), 'utf8')
    let attempts = 0
    const origRead = fs.readFileSync
    fs.readFileSync = (p, enc) => {
      if (String(p).endsWith('config.json') && ++attempts <= 2) {
        const e = new Error('EBUSY: resource busy'); e.code = 'EBUSY'
        throw e
      }
      return origRead(p, enc)
    }
    try {
      const c = cfg.readConfig()
      assert.equal(c.locale, 'en', 'third attempt reads the healthy config (red before the fix: quarantined on first EBUSY)')
      assert.equal(cfg.isReadFailed(), false)
      assert.ok(!fs.existsSync(path.join(dir, 'config.json.bad')), 'a perfectly good config.json was never renamed aside')
    } finally { fs.readFileSync = origRead }
  })

  test('a JSON parse error still quarantines immediately (definitive corruption)', () => {
    const dir = withDir()
    fs.writeFileSync(path.join(dir, 'config.json'), '{ this is not json', 'utf8')
    const c = cfg.readConfig()
    assert.deepEqual(Object.keys(c), ['shortcutKeySettings'], 'defaults returned')
    assert.ok(fs.existsSync(path.join(dir, 'config.json.bad')), 'corrupt content is still preserved in .bad')
  })
})

describe("config-write-rechecks-read-failed-gate", () => {
  const require = createRequire(import.meta.url)
  const cfg = require('../../../src/main/config-store.js')

  function withDir () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c3-cfg-'))
    cfg.__setConfigDir(dir)
    return dir
  }

  function ebusyAllConfigReads () {
    const origRead = fs.readFileSync
    fs.readFileSync = (p, enc) => {
      if (String(p).endsWith('config.json')) {
        const e = new Error('EBUSY: resource busy'); e.code = 'EBUSY'
        throw e
      }
      return origRead(p, enc)
    }
    return () => { fs.readFileSync = origRead }
  }

  test('an inner readConfig failure during writeConfig bails — on-disk state is NOT clobbered', () => {
    const dir = withDir()
    const file = path.join(dir, 'config.json')
    // Real prior state on disk (the asset the gate exists to protect).
    fs.writeFileSync(file, JSON.stringify({ locale: 'en', winBounds: { width: 900 } }), 'utf8')
    assert.equal(cfg.isReadFailed(), false, 'entry gate clear at start')
    const restore = ebusyAllConfigReads()
    try {
      // Entry gate passes (_readFailed false), but the INNER readConfig exhausts the transient
      // budget → _readFailed set mid-write. The write must bail, not persist defaults+patch.
      const r = cfg.writeConfig({ locale: 'fr' })
      assert.equal(r, null, 'red before the fix: defaults+patch were persisted over the unreadable file')
      assert.equal(cfg.isReadFailed(), true)
    } finally { restore() }
    // Nothing was clobbered: the prior on-disk config survived untouched.
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(onDisk.locale, 'en', 'the prior on-disk config survived untouched')
    assert.equal(onDisk.winBounds.width, 900)
    assert.ok(!('shortcutKeySettings' in onDisk), 'no amputated defaults object was merged in')
    // Recovery: a successful read clears the gate and writes resume normally.
    assert.equal(cfg.readConfig().locale, 'en')
    assert.equal(cfg.isReadFailed(), false)
    const after = cfg.writeConfig({ locale: 'fr' })
    assert.equal(after.locale, 'fr', 'normal writes resume after a successful read')
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).winBounds.width, 900, 'merge still preserves prior keys')
  })
})

describe("conflict-backup-restore-meta-requires-string", () => {
  const require = createRequire(import.meta.url)
  const scb = require('../../../src/main/sync-conflict-backups.js')

  function fixture (extraEntries = []) {
    const meta = new Map(extraEntries)
    const calls = []
    const dbCall = () => (op, p) => {
      calls.push({ op, p })
      if (op === 'listMetaKeys') return [...meta.keys()]
      if (op === 'getMeta') return meta.has(String(p)) ? meta.get(String(p)) : null
      if (op === 'setMeta') { meta.set(String(p[0]), p[1]); return true }
      if (op === 'deleteMeta') { meta.delete(String(p)); return true }
      throw new Error('unexpected op ' + op)
    }
    return { ops: scb.ops(dbCall), meta, calls }
  }

  test('an object-valued META backup refuses to restore and KEEPS the backup key', () => {
    const bk = 'metaConflictBackup.someBlob.abc'
    const payload = JSON.stringify({ key: 'someBlob', value: { nested: 'object-not-a-string' }, lostAt: 1700000000000 })
    const { ops, meta, calls } = fixture([[bk, payload]])
    assert.throws(() => ops.syncConflictBackupRestore({ key: bk }), /not a string/)
    // Fail-closed: nothing was written, the backup key was not consumed.
    assert.equal(meta.has(bk), true, 'backup key preserved for a later/again attempt')
    assert.equal(meta.get(bk), payload, 'backup payload untouched')
    assert.equal(meta.has('someBlob'), false, 'no [object Object] written to the original key')
    const writes = calls.filter(c => c.op === 'setMeta' && String(c.p[0]) === 'someBlob')
    assert.equal(writes.length, 0, 'no setMeta against the original key at all')
    assert.equal(calls.filter(c => c.op === 'deleteMeta' && c.p === bk).length, 0, 'backup key never deleted')
  })

  test('a string-valued META backup still restores (regression guard on the happy path)', () => {
    const bk = 'metaConflictBackup.tomatoEstimateState.def'
    const { ops, meta } = fixture([
      [bk, JSON.stringify({ key: 'tomatoEstimateState', value: '{"t9":12}', lostAt: 1 })],
      ['tomatoEstimateState', '{"t9":99}']
    ])
    const r = ops.syncConflictBackupRestore({ key: bk })
    assert.deepEqual(r, { ok: true, key: 'tomatoEstimateState' })
    assert.equal(meta.get('tomatoEstimateState'), '{"t9":12}', 'lost string value restored verbatim')
    assert.equal(meta.has(bk), false, 'backup consumed')
  })

  test('an entity-colon META key with a string value routes to the entity branch and fails closed (meta untouched)', () => {
    // The file-head CONVENTION says meta keys must never be named `<syncable-entity>:` — the
    // prefix IS the routing decision. If a colliding meta key ever appears, the string value
    // enters the entity branch, which throws on the non-row payload without touching meta:
    // the backup is unrecoverable but NOT corrupted (fail-closed backstop).
    const bk = 'metaConflictBackup.plan:1.xyz'
    const payload = JSON.stringify({ key: 'plan:1', value: 'plain-meta-string', lostAt: 1 })
    const { ops, meta } = fixture([[bk, payload], ['plan:1', 'plain-meta-string']])
    assert.throws(() => ops.syncConflictBackupRestore({ key: bk }), /not a row object/)
    assert.equal(meta.get(bk), payload, 'backup preserved')
    assert.equal(meta.get('plan:1'), 'plain-meta-string', 'original meta untouched')
  })
})

describe("corrupt-reminders-warn-dedupe", () => {
  const require_ = createRequire(import.meta.url)
  const rows = require_('../../../src/main/db/rows.js')
  const electronLog = require_('electron-log')

  test('repeated materialization of a corrupt row warns once in full, repeats are counted', () => {
    const origWarn = electronLog.warn
    const calls = []
    electronLog.warn = (...a) => calls.push(a.map(String).join(' '))
    try {
      rows.resetCorruptReminderWarnsForTest()
      const raw = JSON.stringify({ garbage: true })
      for (let i = 0; i < 250; i++) rows.rowToTodo({ id: 'w89corrupt1', reminders: raw })
      const full = calls.filter(c => c.includes('kept verbatim'))
      const summaries = calls.filter(c => c.includes('repeats'))
      assert.equal(full.length, 1, 'red pre-fix: the full warn fired on every scan; now exactly once per row id')
      assert.ok(full[0].includes('w89corrupt1'), 'the full warn keeps the row id and value preview')
      assert.equal(summaries.length, 2, 'repeats are summarized at the stride boundaries only (100, 200), not per scan')
      assert.ok(summaries.every(c => c.includes('w89corrupt1')), 'the one-line count names the row')
      // A DIFFERENT corrupt row id gets its own first full warn (dedupe is per id).
      rows.rowToTodo({ id: 'w89corrupt2', reminders: raw })
      const full2 = calls.filter(c => c.includes('kept verbatim'))
      assert.equal(full2.length, 2, 'each row id warns in full exactly once')
    } finally {
      electronLog.warn = origWarn
      rows.resetCorruptReminderWarnsForTest()
    }
  })
})

describe("csv-import-worker", () => {
  const Worker = __u5_Worker
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const workerPath = path.join(root, 'src', 'main', 'import-worker.js')

  function runWorker (text, format = 'auto') {
    return new Promise((resolve, reject) => {
      const w = new Worker(workerPath, { workerData: { text, format } })
      w.on('message', m => { w.terminate(); m && m.ok ? resolve(m) : reject(new Error((m && m.error) || 'worker failed')) })
      w.on('error', reject)
      w.on('exit', code => { if (code !== 0) reject(new Error('worker exited ' + code)) })
    })
  }

  const TICKTICK_CSV = [
    'Date: 2024-01-01 12:00:00',
    'Version: 3.0',
    '"List Name","Title","Start Date","Due Date","Completed Time","Content","Priority","Tags"',
    '"Inbox","Buy milk",,,,"2 cartons",0,life',
    '"Inbox","Pay rent",,"2024-03-02","2024-03-02 10:00:00","",High,bills'
  ].join('\r\n')

  test('import-worker: parses CSV off-thread with results identical to in-process rowsToItems', async () => {
    const importer = await import(pathToFileURL(path.join(root, 'cli', 'import.js')).href)
    const text = TICKTICK_CSV
    const expectedFormat = importer.detectFormat(text)
    const expected = importer.rowsToItems(text, expectedFormat)
    const res = await runWorker(text)
    assert.equal(res.ok, true)
    assert.equal(res.format, expectedFormat)
    assert.equal(res.format, 'ticktick')
    assert.equal(res.items.length, expected.length)
    assert.deepStrictEqual(res.items, expected)
  })

  test('import-worker: unknown format is reported (no silent hang), matching importFile validation', async () => {
    await assert.rejects(
      () => runWorker('this,is,not,a,real,format\r\n1,2,3,4,5,6\r\n'),
      /cannot recognize the CSV format/i
    )
  })

  test('import-worker: worker errors are surfaced as rejections (error propagation contract)', async () => {
    // null workerData text would throw inside detectFormat/rowsToItems — worker must report, not hang
    await assert.rejects(
      () => new Promise((resolve, reject) => {
        const w = new Worker(workerPath, { workerData: {} })
        w.on('message', m => { w.terminate(); m && m.ok ? resolve(m) : reject(new Error(m.error)) })
        w.on('error', reject)
      }),
      /err|Cannot/i
    )
  })
})

describe("csv-parse-worker-cap", () => {
  const require = createRequire(import.meta.url)
  const csv = require('../../../src/main/handlers/csv-import.js')
  const runImportParse = csv.runImportParse

  // Todoist template shape (detectable header + parseable rows)
  const VALID_CSV = 'Type,Content,Priority,Indent\ntask,alpha,1,1\ntask,beta,1,1\n'

  test('concurrent parses are capped — a third in-flight parse is refused with a coded BUSY error', async () => {
    csv.__resetWorkerRegistry()
    // Two Workers are minted synchronously → the third call sees a full outstanding set.
    const p1 = runImportParse(VALID_CSV)
    const p2 = runImportParse(VALID_CSV)
    await assert.rejects(() => runImportParse(VALID_CSV), e => {
      assert.equal(e.code, 'BUSY')
      assert.match(e.message, /\[BUSY\]/)
      return true
    }, 'red before the fix: unbounded Worker creation, every call minted a new thread')
    const [r1, r2] = await Promise.all([p1, p2])
    assert.ok(r1.ok && r2.ok, 'the two allowed parses complete normally')
    assert.equal(csv.__workerRegistry().outstanding, 0, 'settled workers leave the outstanding set')
  })

  test('after the cap frees up, new parses are accepted again (no permanent lockout)', async () => {
    csv.__resetWorkerRegistry()
    const r = await runImportParse(VALID_CSV)
    assert.equal(r.ok, true)
    assert.equal(csv.__workerRegistry().outstanding, 0)
  })
})

describe("csv-parse-worker-success-natural-exit", () => {
  const require = createRequire(import.meta.url)
  const csv = require('../../../src/main/handlers/csv-import.js')
  const VALID_CSV = 'Type,Content,Priority,Indent\ntask,alpha,1,1\n'

  test('a successful parse exits naturally (code 0, no terminate)', async () => {
    csv.__resetWorkerRegistry()
    const r = await csv.runImportParse(VALID_CSV)
    assert.equal(r.ok, true)
    // the worker's natural exit must land code 0 with no timeout-terminate in between
    for (let i = 0; i < 50 && !csv.__lastRunStats(); i++) await new Promise(res => setTimeout(res, 20))
    const st = csv.__lastRunStats()
    assert.ok(st, 'the worker exited and reported its stats')
    assert.equal(st.exitCode, 0, 'red before the fix: terminate() on success made the worker exit with code 1')
    assert.equal(st.timedOut, false)
    assert.equal(csv.__workerRegistry().outstanding, 0, 'the registry still releases the finished worker')
  })

  test('the timeout path still terminates the worker (exit code 1, timedOut true)', async () => {
    csv.__resetWorkerRegistry()
    csv.__setParseTimeoutMs(20)
    try {
      await assert.rejects(() => csv.runImportParse(VALID_CSV), /timed out/)
      for (let i = 0; i < 50 && (!csv.__lastRunStats() || csv.__lastRunStats().exitCode === 0); i++) {
        await new Promise(res => setTimeout(res, 20))
      }
      const st = csv.__lastRunStats()
      assert.equal(st.timedOut, true, 'the parse hit the injected timeout and was terminated')
      // NOTE: the exit code is intentionally not asserted — a worker that finishes naturally in the
      // terminate() race exits 0; only a clone-stuck thread never exits at all (the D17 case).
    } finally {
      csv.__setParseTimeoutMs(30000)
      csv.__resetWorkerRegistry()
    }
  })
})

describe("csv-timed-out-worker-leaves-leak-registry", () => {
  const require = createRequire(import.meta.url)
  const csv = require('../../../src/main/handlers/csv-import.js')
  const runImportParse = csv.runImportParse

  const VALID_CSV = 'Type,Content,Priority,Indent\ntask,alpha,1,1\ntask,beta,1,1\n'

  test('a timed-out-but-exited parse worker leaves the leak registry (breaker is not tripped)', async () => {
    csv.__resetWorkerRegistry()
    csv.__setParseTimeoutMs(20) // force a fast timeout; restored in finally
    try {
      await assert.rejects(() => runImportParse(VALID_CSV), /timed out/, 'the parse times out on the tiny budget')
      // Give the terminate()'d worker a moment to fire its 'exit' event.
      for (let i = 0; i < 50 && csv.__workerRegistry().leaked > 0; i++) {
        await new Promise((r) => setTimeout(r, 20))
      }
      assert.equal(csv.__workerRegistry().leaked, 0,
        'red before the fix: the exited worker stayed in leakedWorkers forever')
      // The breaker is not tripped: subsequent parses are accepted (no [BUSY]). Restore the normal
      // budget first — the tiny 20ms budget is smaller than a worker-thread cold start.
      csv.__setParseTimeoutMs(30000)
      const r = await runImportParse(VALID_CSV)
      assert.equal(r.ok, true, 'CSV import is not bricked after timeout+exit cycles')
    } finally {
      csv.__setParseTimeoutMs(30000)
      csv.__resetWorkerRegistry()
    }
  })
})

describe("db-api-proxy-contract", () => {
  const readFileSync = __u9_readFileSync
  const join = __u9_join
  const dirname = __u9_dirname
  // Evaluate only the plain-JS proxy adapter from the actual Electron main
  // source against an isolated fake dbm; never instantiate a real user database.
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../src/main/index.js'), 'utf8')
  const begin = src.indexOf('function proxyDb ()')
  const end = src.indexOf('let quitting =', begin)
  assert(begin > 0 && end > begin, 'main-process DB adapter boundary missing')

  function fixture() {
    const calls = []
    const dbm = {call(op, ...args) {
      calls.push([op, ...args])
      if (op === 'getMeta') return 'persisted-watermark'
      if (op === 'queryTodos') return []
      return {ok:true}
    }}
    // Narrow source slice contains only proxyDb() and dbApi(); no Electron
    // startup nor user data paths are evaluated.
    const api = new Function('dbm', src.slice(begin, end) + '\nreturn dbApi()')(dbm)
    return {api, calls}
  }

  test('real main dbApi exposes call for reminder watermark restoration', () => {
    const {api,calls} = fixture()
    assert.equal(typeof api.call, 'function', 'scheduler reload needs db.call(op,key)')
    assert.equal(api.call('getMeta', 'firedReminders:'), 'persisted-watermark')
    assert.deepEqual(calls, [['getMeta','firedReminders:']])
  })

  test('real main dbApi retains queryTodos and dynamic setMeta/getMeta operations', () => {
    const {api,calls} = fixture()
    assert.deepEqual(Array.from(api.queryTodos({complete:0})), [])
    api.setMeta(['reminderLastSeenAt','123'])
    assert.equal(api.getMeta('firedReminders:'), 'persisted-watermark')
    assert.deepEqual(calls, [
      ['queryTodos',{complete:0}],
      ['setMeta',['reminderLastSeenAt','123']],
      ['getMeta','firedReminders:']
    ])
  })

  test('main DB facade is not accidentally a Promise-like thenable', () => {
    const {api} = fixture()
    assert.equal(api.then, undefined)
  })
})

describe("db-key-read-retry", () => {
  const require = createRequire(import.meta.url)
  const { readDbKeyWithRetry, sleepSync, DB_KEY_TRANSIENT_UNREADABLE } = require('../../../src/main/db/key-read.js')

  test('sleepSync returns after roughly the requested delay (Atomics.wait path)', () => {
    const t0 = Date.now()
    sleepSync(20)
    const elapsed = Date.now() - t0
    assert.ok(elapsed >= 15, `the delay is real (elapsed ${elapsed}ms)`)
    assert.ok(elapsed < 1000, 'the delay is bounded')
  })

  test('a missing key file reads as null without touching the reader', () => {
    let reads = 0
    const v = readDbKeyWithRetry('K:/no-such-dir/db.key', {
      exists: () => false,
      read: () => { reads++; return 'x' },
      sleep: () => {}
    })
    assert.equal(v, null, 'fresh install / plaintext db')
    assert.equal(reads, 0)
  })

  test('the key value is trimmed; the first attempt sleeps nothing', () => {
    const sleeps = []
    const v = readDbKeyWithRetry('k', {
      exists: () => true,
      read: () => '  hex-key \n',
      sleep: ms => sleeps.push(ms)
    })
    assert.equal(v, 'hex-key')
    assert.deepEqual(sleeps, [], 'a clean read never sleeps')
  })

  test('a transient failure recovers on a later attempt, with backoff between attempts', () => {
    const sleeps = []
    let attempt = 0
    const v = readDbKeyWithRetry('k', {
      exists: () => true,
      read: () => { attempt++; if (attempt < 3) throw new Error('EBUSY: resource temporarily unavailable'); return ' key\n' },
      attempts: 3,
      backoffMs: 25,
      sleep: ms => sleeps.push(ms)
    })
    assert.equal(v, 'key')
    assert.equal(attempt, 3, 'the third attempt succeeded')
    assert.deepEqual(sleeps, [25, 25], 'backoff before attempts 2 and 3 only')
  })

  test('exhaustion throws the coded DB_KEY_TRANSIENT_UNREADABLE error carrying the cause', () => {
    const sleeps = []
    let reads = 0
    try {
      readDbKeyWithRetry('k', {
        exists: () => true,
        read: () => { reads++; throw new Error('EPERM: operation not permitted') },
        attempts: 3,
        backoffMs: 1,
        sleep: ms => sleeps.push(ms)
      })
      assert.fail('must throw')
    } catch (e) {
      assert.equal(e.code, DB_KEY_TRANSIENT_UNREADABLE)
      assert.equal(reads, 3, 'every attempt was spent')
      assert.deepEqual(sleeps, [1, 1], 'backoff between, never after the last')
      assert.ok(e.message.includes('stayed unreadable for 3 attempts'), 'the message names the budget')
      assert.ok(e.message.includes('EPERM'), 'the original error text rides the message')
      assert.ok(e.cause && /EPERM/.test(e.cause.message), 'the cause is carried structurally')
    }
  })

  test('a zero-attempt budget still fails closed with the coded error (no sleeps at all)', () => {
    const sleeps = []
    try {
      readDbKeyWithRetry('k', { exists: () => true, read: () => { throw new Error('locked') }, attempts: 0, sleep: ms => sleeps.push(ms) })
      assert.fail('must throw')
    } catch (e) {
      assert.equal(e.code, DB_KEY_TRANSIENT_UNREADABLE)
      assert.deepEqual(sleeps, [])
    }
  })
})

describe("db-migrations-episode-tables", () => {
  const require_ = createRequire(import.meta.url)
  const buildMigrations = require_('../../../src/main/db-migrations.js')
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const { SCHEMA } = require_('../../../src/main/db-schema.js')

  const TABLES = ['work_episodes', 'source_refs', 'task_source_links']

  const migrations = buildMigrations(null, null) // null override → the real BUILT_IN list
  const v11 = migrations.find(m => m.v === 11)
  const colsOf = (d, t) => d.prepare(`PRAGMA table_info(${t})`).all().map(c => `${c.name}:${c.type}:${c.notnull}:${String(c.dflt_value)}`)

  test('migration chain carries a v11 step that creates the three episode tables', () => {
    assert.ok(v11, 'BUILT_IN must carry a v:11 migration (red before the slice: no v11 entry)')
    // Legacy fixture: a schemaVersion=10 library. v11 touches only its own three tables, so
    // running the chain tail (v > 10) against the fixture mirrors the migrator loop's effect
    // for this slice without rebuilding every legacy todos column.
    const d = new Database(':memory:')
    d.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
    d.prepare("INSERT INTO meta (key, value) VALUES ('schemaVersion', '10')").run()
    for (const m of migrations.filter(m => m.v > 10)) {
      if (m.fn(d) === false) throw new Error('migration v' + m.v + ' aborted')
    }
    for (const t of TABLES) {
      const name = d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t)
      assert.ok(name, `legacy v10 fixture: table ${t} exists after the v11 migration`)
    }
    d.close()
  })

  test('v11 is idempotent: a second run keeps schemaVersion semantics and identical columns', () => {
    const d = new Database(':memory:')
    d.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
    v11.fn(d)
    const before = Object.fromEntries(TABLES.map(t => [t, colsOf(d, t)]))
    const idxBefore = d.prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name").all()
    const r2 = v11.fn(d)
    assert.notEqual(r2, false, 'second run must NOT abort the migrator loop (retried boots)')
    const after = Object.fromEntries(TABLES.map(t => [t, colsOf(d, t)]))
    assert.deepEqual(after, before, 're-running v11 leaves every column identical (IF NOT EXISTS)')
    const idxAfter = d.prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name").all()
    assert.deepEqual(idxAfter, idxBefore, 're-running v11 leaves the indexes identical')
    d.close()
  })

  test('fresh empty database: v11 alone creates the three tables with the expected core columns', () => {
    const d = new Database(':memory:')
    v11.fn(d)
    const ep = Object.fromEntries(colsOf(d, 'work_episodes').map(s => s.split(':')[0] ? [s.split(':')[0], true] : []))
    for (const c of ['id', 'taskId', 'startedAt', 'endedAt', 'deleted', 'deletedAt', 'updatedAt']) {
      assert.ok(ep[c], `work_episodes has column ${c}`)
    }
    const src = new Set(colsOf(d, 'source_refs').map(s => s.split(':')[0]))
    for (const c of ['id', 'providerId', 'externalId', 'updatedAt']) assert.ok(src.has(c), `source_refs has column ${c}`)
    // the (providerId, externalId) uniqueness the domain service relies on
    d.prepare("INSERT INTO source_refs (id, providerId, externalId, updatedAt) VALUES ('a', 'p1', 'e1', 1)").run()
    assert.throws(() => d.prepare("INSERT INTO source_refs (id, providerId, externalId, updatedAt) VALUES ('b', 'p1', 'e1', 2)").run(),
      /UNIQUE/, 'second row with the same (providerId, externalId) must hit the unique index')
    const lnk = new Set(colsOf(d, 'task_source_links').map(s => s.split(':')[0]))
    for (const c of ['id', 'taskId', 'sourceRefId', 'updatedAt']) assert.ok(lnk.has(c), `task_source_links has column ${c}`)
    d.close()
  })

  test('dual manifest parity: the static SCHEMA creates the same three tables as migrations v11+v12+v13', () => {
    const viaSchema = new Database(':memory:')
    viaSchema.exec(SCHEMA)
    const viaMigration = new Database(':memory:')
    for (const v of [11, 12, 13]) migrations.find(m => m.v === v).fn(viaMigration)
    // Order-INDEPENDENT comparison on purpose: ALTER TABLE appends v12/v13's columns at the end while
    // the SCHEMA declares them mid-table. Every consumer reads columns BY NAME (db-enc-copy
    // doctrine: positional SELECT * is what broke legacy DBs), so name:type:default parity is
    // the real contract, not physical order.
    for (const t of TABLES) {
      assert.deepEqual([...colsOf(viaSchema, t)].sort(), [...colsOf(viaMigration, t)].sort(),
        `${t}: SCHEMA (fresh install) and migrations v11+v12+v13 (upgrade) must define identical columns (by name/type/default)`)
    }
    viaSchema.close(); viaMigration.close()
  })

  // G2 zone-2/zone-3 contract (2026-11-10): migration v13 probe-adds the handoff targeting
  // columns on todos and the actor provenance columns on work_episodes. Idempotent, and the
  // SCHEMA fresh-install shape must converge with the migrated shape.
  const V13 = migrations.find(m => m.v === 13)

  test('v13 exists and probe-adds handoff columns on todos and actor columns on work_episodes', () => {
    assert.ok(V13, 'BUILT_IN must carry a v:13 migration')
    const d = new Database(':memory:')
    // Minimal pre-v13 fixture: legacy todos WITHOUT the handoff columns (v12-era shape).
    d.exec(`CREATE TABLE todos (id TEXT PRIMARY KEY, content TEXT, updatedAt INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0, deletedAt INTEGER NOT NULL DEFAULT 0)`)
    d.exec(`CREATE TABLE work_episodes (id TEXT PRIMARY KEY, taskId TEXT NOT NULL, startedAt INTEGER NOT NULL DEFAULT 0, endedAt INTEGER NOT NULL DEFAULT 0, note TEXT, deleted INTEGER NOT NULL DEFAULT 0, deletedAt INTEGER NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL DEFAULT 0)`)
    assert.notEqual(V13.fn(d), false, 'v13 must not abort the migrator loop')
    const todoCols = new Set(d.prepare('PRAGMA table_info(todos)').all().map(c => c.name))
    for (const c of ['handoffTo', 'handoffFrom', 'handoffNote', 'handoffAckedAt']) assert.ok(todoCols.has(c), `todos has column ${c}`)
    const epCols = new Set(d.prepare('PRAGMA table_info(work_episodes)').all().map(c => c.name))
    for (const c of ['actorType', 'role']) assert.ok(epCols.has(c), `work_episodes has column ${c}`)
    // Legacy rows keep the NULL/0 = not-a-handoff / human-episode semantics.
    d.prepare("INSERT INTO todos (id, content, updatedAt) VALUES ('t1', 'legacy', 1)").run()
    const row = d.prepare("SELECT handoffTo, handoffFrom, handoffAckedAt FROM todos WHERE id='t1'").get()
    assert.equal(row.handoffTo, null); assert.equal(row.handoffAckedAt, 0)
    d.close()
  })

  test('v13 is idempotent: re-running leaves identical columns', () => {
    const d = new Database(':memory:')
    d.exec(`CREATE TABLE todos (id TEXT PRIMARY KEY)`)
    d.exec(`CREATE TABLE work_episodes (id TEXT PRIMARY KEY, taskId TEXT NOT NULL)`)
    V13.fn(d)
    const before = { todos: d.prepare('PRAGMA table_info(todos)').all(), ep: d.prepare('PRAGMA table_info(work_episodes)').all() }
    assert.notEqual(V13.fn(d), false)
    const after = { todos: d.prepare('PRAGMA table_info(todos)').all(), ep: d.prepare('PRAGMA table_info(work_episodes)').all() }
    assert.deepEqual(after, before)
    d.close()
  })

  test('v13 parity: SCHEMA todos/work_episodes match the migrated shape (by name/type/default)', () => {
    const viaSchema = new Database(':memory:')
    viaSchema.exec(SCHEMA)
    const viaMigration = new Database(':memory:')
    viaMigration.exec(`CREATE TABLE todos (id TEXT PRIMARY KEY)`)
    viaMigration.exec(`CREATE TABLE work_episodes (id TEXT PRIMARY KEY, taskId TEXT NOT NULL)`)
    V13.fn(viaMigration)
    const colsOf = (d, t) => d.prepare(`PRAGMA table_info(${t})`).all().map(c => `${c.name}:${c.type}:${c.notnull}:${String(c.dflt_value)}`)
    for (const t of ['todos', 'work_episodes']) {
      const schemaCols = new Set(colsOf(viaSchema, t))
      for (const col of colsOf(viaMigration, t)) {
        assert.ok(schemaCols.has(col), `${t}: migrated column ${col} exists in the SCHEMA shape`)
      }
    }
    viaSchema.close(); viaMigration.close()
  })
})

describe("db-plan-ops-mint-prepare", () => {
  const require_ = createRequire(import.meta.url)
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const planOps = require_('../../../src/main/db-plan-ops.js')

  function freshDb () {
    const d = new Database(':memory:')
    d.exec(`CREATE TABLE plan_chips (
      id TEXT PRIMARY KEY, taskId TEXT, day TEXT, mm TEXT, sort INTEGER DEFAULT 0,
      deleted INTEGER DEFAULT 0, deletedAt INTEGER DEFAULT 0, updatedAt INTEGER DEFAULT 0)`)
    return d
  }

  test('planAddMany prepares the collision-lookup SELECT exactly once per call', () => {
    const d = freshDb()
    const origPrepare = d.prepare.bind(d)
    let selectPrepares = 0
    d.prepare = sql => {
      if (String(sql).includes('SELECT 1 FROM plan_chips WHERE id = ?')) selectPrepares++
      return origPrepare(sql)
    }
    const chips = []
    for (let i = 0; i < 25; i++) chips.push({ taskId: 't' + i, day: '2026-10-18', mm: '09:00', sort: i })
    const accepted = planOps.planAddMany(d, chips)
    assert.equal(accepted.length, 25)
    assert.equal(new Set(accepted).size, 25, 'minted ids are unique')
    assert.equal(selectPrepares, 1, `the collision SELECT is prepared once, not per mint (was 25+ before the fix; got ${selectPrepares})`)
  })

  test('planAddMany collision path: pre-existing id is re-minted and the explicit id upserts idempotently', () => {
    const d = freshDb()
    planOps.planAddMany(d, [{ id: 'pl_existing', taskId: 't0', day: '2026-10-18', mm: '09:00' }])
    const accepted = planOps.planAddMany(d, [
      { id: 'pl_existing', taskId: 't0', day: '2026-10-18', mm: '09:00' }, // explicit id → idempotent upsert
      { taskId: 't1', day: '2026-10-18', mm: '10:30' }, // minted fresh
      { taskId: 't2', day: 'bad-day', mm: '99:99' }, // invalid → rejected
    ])
    assert.equal(accepted.length, 2)
    assert.ok(accepted.includes('pl_existing'))
    assert.equal(d.prepare('SELECT count(*) AS n FROM plan_chips').get().n, 2, 'no phantom third row for the rejected chip')
  })

  test('planAddMany rejected payload rides the accepted array (unchanged contract)', () => {
    const d = freshDb()
    const accepted = planOps.planAddMany(d, [{ taskId: '', day: '2026-10-18', mm: '09:00' }])
    assert.equal(accepted.length, 0)
    assert.equal(accepted.rejected.length, 1)
    assert.match(accepted.rejected[0].reason, /invalid chip/)
  })
})

describe("dbrecovery-encrypted-header-guard", () => {
  const createRequire = __u13_createRequire
  const ROOT = path.resolve(import.meta.dirname, '../../..')
  const require_ = createRequire(import.meta.url)
  const dbRecovery = require_(path.join(ROOT, 'src/main/dbRecovery.cjs'))
  const Database = require_(path.join(ROOT, 'vendor/better-sqlite3-multiple-ciphers'))

  function tmpUd () {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'dw5-dbrec-'))
  }

  /** Build a real encrypted todos.db exactly like db.js does: 64-hex key file + PRAGMA key + a table. */
  function makeEncryptedDb (ud, keyHex) {
    fs.writeFileSync(path.join(ud, 'db.key'), keyHex + '\n', 'utf8')
    const db = new Database(path.join(ud, 'todos.db'))
    db.pragma(`key='${keyHex}'`)
    db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
    db.prepare("INSERT INTO meta VALUES ('k', 'v')").run()
    db.close()
  }

  const KEY = 'a'.repeat(64)

  test('transient init failure on a HEALTHY ENCRYPTED db must NOT rename or roll back', () => {
    const ud = tmpUd()
    try {
      makeEncryptedDb(ud, KEY)
      // stale backup sitting next to it — the old bug rolled back to exactly this
      fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), JSON.stringify({ backup: { todoState: { todoList: [], recycleList: [], schemaV: 1 } } }), 'utf8')
      const r = dbRecovery.attemptDbRecovery(ud, () => { throw new Error('SQLITE_BUSY: lock held (simulated transient failure)') })
      assert.ok(r, 'a structured result is returned')
      assert.ok(r.source === 'transient' || r.source === 'retry-ok', `encrypted-but-decryptable db must be treated as transient (got source=${r.source}, label=${r.label})`)
      assert.ok(fs.existsSync(path.join(ud, 'todos.db')), 'the healthy encrypted db is still in place')
      assert.equal(fs.readdirSync(ud).filter(f => f.includes('.corrupt-')).length, 0, 'no .corrupt- quarantine was created')
      assert.ok(fs.existsSync(path.join(ud, 'db.key')), 'db.key was not quarantined')
      // decrypt probe still works → the data really did survive untouched
      const db = new Database(path.join(ud, 'todos.db'))
      db.pragma(`key='${KEY}'`)
      assert.equal(db.prepare("SELECT value FROM meta WHERE key='k'").get().value, 'v')
      db.close()
    } finally { fs.rmSync(ud, { recursive: true, force: true }) }
  })

  test('a GENUINELY corrupt encrypted db (undecryptable with its key) still recovers', () => {
    const ud = tmpUd()
    try {
      fs.writeFileSync(path.join(ud, 'db.key'), KEY, 'utf8')
      // real garbage: neither plaintext magic nor decryptable ciphertext
      fs.writeFileSync(path.join(ud, 'todos.db'), Buffer.alloc(4096, 0x5a))
      fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), JSON.stringify({ backup: { todoState: { todoList: [{ taskId: 't1' }], recycleList: [], schemaV: 1 } } }), 'utf8')
      const r = dbRecovery.attemptDbRecovery(ud, () => { throw new Error('boom') })
      assert.ok(r && (r.source === 'json' || r.source === 'error'), `undecryptable db proceeds down the recovery path (got source=${r && r.source})`)
      assert.ok(fs.readdirSync(ud).filter(f => f.startsWith('todos.db.corrupt-')).length > 0, 'the corrupt file was quarantined')
    } finally { fs.rmSync(ud, { recursive: true, force: true }) }
  })

  test('healthy PLAINTEXT header is still protected (pre-existing guard, regression)', () => {
    const ud = tmpUd()
    try {
      fs.writeFileSync(path.join(ud, 'todos.db'), Buffer.concat([Buffer.from('SQLite format 3\x00', 'binary'), Buffer.alloc(100)]))
      const r = dbRecovery.attemptDbRecovery(ud, () => { throw new Error('transient') })
      assert.equal(r.source, 'transient')
      assert.ok(fs.existsSync(path.join(ud, 'todos.db')))
      assert.equal(fs.readdirSync(ud).filter(f => f.includes('.corrupt-')).length, 0)
    } finally { fs.rmSync(ud, { recursive: true, force: true }) }
  })

  test('encrypted db + transient failure + NO backup sources → transient, nothing touched', () => {
    const ud = tmpUd()
    try {
      makeEncryptedDb(ud, KEY)
      const r = dbRecovery.attemptDbRecovery(ud, () => { throw new Error('lock') })
      assert.equal(r.source, 'transient')
      assert.ok(fs.existsSync(path.join(ud, 'todos.db')))
      assert.ok(fs.existsSync(path.join(ud, 'db.key')))
    } finally { fs.rmSync(ud, { recursive: true, force: true }) }
  })

  // --- preflightMigrateResidue / sweepPendingDeletes (sunk from index.js whenReady) ---

  test('preflight: 无库+有bak+无key = 迁移两步 rename 崩溃现场 → plain-bak 放回,孤儿 WAL 清除', () => {
    const ud = tmpUd()
    try {
      fs.writeFileSync(path.join(ud, 'todos.db.plain-bak'), Buffer.from('SQLite format 3\x00plaintext-bak', 'binary'))
      fs.writeFileSync(path.join(ud, 'todos.db-wal'), 'orphan')
      const changed = dbRecovery.preflightMigrateResidue(ud)
      assert.equal(changed, true)
      assert.ok(fs.existsSync(path.join(ud, 'todos.db')), 'the plaintext bak was restored as todos.db')
      assert.ok(!fs.existsSync(path.join(ud, 'todos.db-wal')), 'the orphan WAL was cleared')
      assert.ok(!fs.existsSync(path.join(ud, 'db.key')))
    } finally { fs.rmSync(ud, { recursive: true, force: true }) }
  })

  test('preflight: 无库+有bak+有key(用户手删库)→ key 移为 superseded,bak 放回', () => {
    const ud = tmpUd()
    try {
      fs.writeFileSync(path.join(ud, 'todos.db.plain-bak'), Buffer.from('SQLite format 3\0' + '.'.repeat(32), 'binary')) // M8B: preflight gates on the SQLite header
      fs.writeFileSync(path.join(ud, 'db.key'), KEY)
      dbRecovery.preflightMigrateResidue(ud)
      assert.ok(fs.existsSync(path.join(ud, 'todos.db')))
      assert.ok(!fs.existsSync(path.join(ud, 'db.key')), 'the stale key is out of the way')
      assert.equal(fs.readdirSync(ud).filter(f => f.startsWith('db.key.superseded-')).length, 1)
    } finally { fs.rmSync(ud, { recursive: true, force: true }) }
  })

  test('preflight: 库存在或 bak 不存在 → no-op', () => {
    const ud = tmpUd()
    try {
      assert.equal(dbRecovery.preflightMigrateResidue(ud), false, 'no bak → no-op')
      fs.writeFileSync(path.join(ud, 'todos.db'), 'x')
      fs.writeFileSync(path.join(ud, 'todos.db.plain-bak'), 'y')
      assert.equal(dbRecovery.preflightMigrateResidue(ud), false, 'db exists → no-op (post-migration bak cleanup happens later, not here)')
      assert.equal(fs.readFileSync(path.join(ud, 'todos.db'), 'utf8'), 'x', 'the live db was not overwritten')
    } finally { fs.rmSync(ud, { recursive: true, force: true }) }
  })

  test('sweep: pending-delete-<ts>-* 文件被清除,其他文件保留', () => {
    const ud = tmpUd()
    try {
      fs.writeFileSync(path.join(ud, 'pending-delete-123-todos.db'), 'junk')
      fs.mkdirSync(path.join(ud, 'pending-delete-456-dir'))
      fs.writeFileSync(path.join(ud, 'pending-delete-456-dir', 'inner'), 'junk')
      fs.writeFileSync(path.join(ud, 'todos.db'), 'keep')
      const swept = dbRecovery.sweepPendingDeletes(ud)
      assert.equal(swept, 2)
      assert.equal(fs.readdirSync(ud).filter(f => f.startsWith('pending-delete-')).length, 0)
      assert.ok(fs.existsSync(path.join(ud, 'todos.db')))
    } finally { fs.rmSync(ud, { recursive: true, force: true }) }
  })
})

describe("dbrecovery-preflight-key-abort", () => {
  const require = createRequire(import.meta.url)
  const dbRecovery = require('../../../src/main/dbRecovery.cjs')

  const SQLITE_HEADER = Buffer.from('SQLite format 3\x00' + '.'.repeat(32), 'binary')

  function tmpUd () {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-key-abort-'))
    const ud = path.join(parent, 'ud')
    fs.mkdirSync(ud)
    return ud
  }

  /** Patch fs.renameSync to throw only for db.key (the AV/lock-held scene), restore afterwards.
   *  dbRecovery.cjs captures the fs module object at require time, so patching the shared module
   *  object reaches the code under test. */
  function withKeyRenameFailure (ud, fn) {
    const realRename = fs.renameSync
    fs.renameSync = (src, dest) => {
      if (typeof src === 'string' && src === path.join(ud, 'db.key')) {
        throw new Error('EPERM: injected key-rename failure (simulated lock/AV hold)')
      }
      return realRename(src, dest)
    }
    try { return fn() } finally { fs.renameSync = realRename }
  }

  test('key-rename failure: preflight returns false and leaves todos.db absent, plain-bak + db.key untouched', () => {
    const ud = tmpUd()
    fs.writeFileSync(path.join(ud, 'todos.db.plain-bak'), SQLITE_HEADER) // valid plaintext backup
    fs.writeFileSync(path.join(ud, 'db.key'), 'a'.repeat(64))
    const r = withKeyRenameFailure(ud, () => dbRecovery.preflightMigrateResidue(ud))
    assert.equal(r, false, 'red before the fix: the swallowed rename failure let the flow continue and returned true')
    assert.equal(fs.existsSync(path.join(ud, 'todos.db')), false, 'todos.db stays ABSENT — the plaintext bak was never copied over a fresh shell')
    assert.equal(fs.existsSync(path.join(ud, 'todos.db.plain-bak')), true, 'the last backup is untouched')
    assert.equal(fs.readFileSync(path.join(ud, 'db.key'), 'utf8'), 'a'.repeat(64), 'the stale key is untouched (no .superseded-* rename happened)')
    assert.equal(fs.readdirSync(ud).filter(f => f.includes('.superseded-') || f.startsWith('todos.db-wal') || f.startsWith('todos.db-shm')).length, 0,
      'no sidecar sweep and no key rename residue: the scene is exactly as before for the next boot retry')
  })

  test('key-rename success: preflight restores from plain-bak and moves the key aside (companion green)', () => {
    const ud = tmpUd()
    fs.writeFileSync(path.join(ud, 'todos.db.plain-bak'), SQLITE_HEADER)
    fs.writeFileSync(path.join(ud, 'db.key'), 'b'.repeat(64))
    const r = dbRecovery.preflightMigrateResidue(ud)
    assert.equal(r, true, 'the healthy path is unchanged')
    assert.equal(fs.existsSync(path.join(ud, 'todos.db')), true, 'todos.db restored from plain-bak')
    assert.equal(fs.existsSync(path.join(ud, 'db.key')), false, 'the old key was moved aside')
    assert.equal(fs.readdirSync(ud).filter(f => f.startsWith('db.key.superseded-')).length, 1, 'the key landed at db.key.superseded-*')
    assert.equal(fs.existsSync(path.join(ud, 'todos.db.plain-bak')), true, 'plain-bak survives (cleanup is not this function\'s job)')
  })

  test('no-residue scene: no todos.db, no plain-bak → preflight is a no-op false', () => {
    const ud = tmpUd()
    assert.equal(dbRecovery.preflightMigrateResidue(ud), false)
  })
})

describe("dbrecovery-probe-conservative", () => {
  const createRequire = __u15_createRequire
  const ROOT = path.resolve(import.meta.dirname, '../../..')
  const require_ = createRequire(import.meta.url)
  const dbRecovery = require_(path.join(ROOT, 'src/main/dbRecovery.cjs'))
  const Database = require_(path.join(ROOT, 'vendor/better-sqlite3-multiple-ciphers'))

  const KEY = 'b'.repeat(64)

  function makeEncryptedDb (ud, keyHex) {
    fs.writeFileSync(path.join(ud, 'db.key'), keyHex + '\n', 'utf8')
    const db = new Database(path.join(ud, 'todos.db'))
    db.pragma(`key='${keyHex}'`)
    db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
    db.close()
  }

  test('unreadable db.key (EISDIR failure injection) probes unknown, never no', () => {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'dw6-probe-'))
    try {
      makeEncryptedDb(ud, KEY)
      // failure injection: replace the key FILE with a DIRECTORY — existsSync true, readFileSync throws
      fs.rmSync(path.join(ud, 'db.key'))
      fs.mkdirSync(path.join(ud, 'db.key'))
      const probe = dbRecovery.encryptedProbe(path.join(ud, 'todos.db'), path.join(ud, 'db.key'))
      assert.equal(probe, 'unknown', 'an unreadable key must stay inconclusive (conservative)')
      assert.notEqual(probe, 'no', 'an unreadable key must NEVER read as "genuinely corrupt"')
    } finally { fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3 }) }
  })

  test('unreadable key keeps the HEALTHY db alive end-to-end (no rename, no rollback)', () => {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'dw6-probe-'))
    try {
      makeEncryptedDb(ud, KEY)
      fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), JSON.stringify({ backup: { todoState: { schemaV: 1, todoList: [{ taskId: 'stale' }], recycleList: [] } } }), 'utf8')
      // same failure injection at the attemptDbRecovery level
      fs.rmSync(path.join(ud, 'db.key'))
      fs.mkdirSync(path.join(ud, 'db.key'))
      const r = dbRecovery.attemptDbRecovery(ud, () => { throw new Error('SQLITE_BUSY: transient') })
      assert.equal(r && r.source, 'transient', 'inconclusive probe declines recovery')
      assert.match(r.label, /inconclusive/i, 'the dialog copy says the probe was inconclusive')
      assert.ok(fs.existsSync(path.join(ud, 'todos.db')), 'the healthy db stays in place')
      assert.equal(fs.readdirSync(ud).filter(f => f.includes('.corrupt-')).length, 0, 'no quarantine happened')
      // the db is still the REAL one: decrypts with its key
      const db = new Database(path.join(ud, 'todos.db'))
      db.pragma(`key='${KEY}'`)
      assert.ok(db.prepare('SELECT count(*) AS n FROM meta').get().n >= 0)
      db.close()
    } finally { fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3 }) }
  })

  test('a READABLE non-64-hex key probes unknown (M2a conservative parity with db.js keyless rule)', () => {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'dw6-probe-'))
    try {
      makeEncryptedDb(ud, KEY)
      fs.writeFileSync(path.join(ud, 'db.key'), 'not-hex-at-all', 'utf8')
      const probe = dbRecovery.encryptedProbe(path.join(ud, 'todos.db'), path.join(ud, 'db.key'))
      // M2a (P2): db.js treats a non-64-hex key as NO-KEY — the db is healthy PLAINTEXT, so an
      // encrypted-open failure cannot classify it. The old 'no' ("genuinely corrupt") let recovery
      // rename a healthy db aside and roll back to a stale backup — the wave5 hole reopened through
      // this side door. Conservative 'unknown' (no rename, no rollback) is the corrected contract.
      assert.equal(probe, 'unknown', 'readable non-hex key = cannot classify = stay conservative')
    } finally { fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3 }) }
  })
})

describe("dbrecovery-probe-transient-read", () => {
  const createRequire = __u16_createRequire
  const ROOT = path.resolve(import.meta.dirname, '../../..')
  const require_ = createRequire(import.meta.url)
  const dbRecovery = require_(path.join(ROOT, 'src/main/dbRecovery.cjs'))
  const vendorId = require_.resolve(path.join(ROOT, 'vendor/better-sqlite3-multiple-ciphers'))
  const realExports = require_(vendorId)

  const KEY = 'c'.repeat(64)

  // Swap the driver the probe loads: constructor + pragma succeed (open phase passed, key
  // accepted), the FIRST PAGE READ throws the injected message.
  let readError = null
  let opened = 0
  function installDriverStub () {
    readError = null; opened = 0
    require_.cache[vendorId].exports = class FakeDb {
      constructor () { opened++ }
      pragma () { /* key accepted at pragma time, like a real open */ }
      prepare () { throw readError }
      close () {}
    }
  }
  function restoreDriver () { require_.cache[vendorId].exports = realExports }

  function makeEncryptedDb (ud, keyHex) {
    fs.writeFileSync(path.join(ud, 'db.key'), keyHex + '\n', 'utf8')
    const db = new realExports(path.join(ud, 'todos.db'))
    db.pragma(`key='${keyHex}'`)
    db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
    db.close()
  }

  test('read-phase transient page-read error (disk i/o) probes unknown, never no', () => {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'w95-probe-read-'))
    installDriverStub()
    try {
      makeEncryptedDb(ud, KEY)
      readError = new Error('SQLITE_IOERR: disk I/O error on first page read (simulated transient hold)')
      const probe = dbRecovery.encryptedProbe(path.join(ud, 'todos.db'), path.join(ud, 'db.key'))
      assert.equal(opened, 1, 'the open phase succeeded (probe reached the read phase)')
      assert.equal(probe, 'unknown', 'a transient read failure is inconclusive — red before the fix: it answered no')
      assert.notEqual(probe, 'no', 'a transient read failure must NEVER authorize quarantine')
    } finally { restoreDriver(); fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3 }) }
  })

  test('read-phase transient lock/EBUSY evidence also probes unknown (regex parity with the open phase)', () => {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'w95-probe-lock-'))
    installDriverStub()
    try {
      makeEncryptedDb(ud, KEY)
      for (const msg of ['database is locked', 'SQLITE_BUSY: file held (EBUSY)', 'operation failed (EPERM)']) {
        readError = new Error(msg)
        assert.equal(dbRecovery.encryptedProbe(path.join(ud, 'todos.db'), path.join(ud, 'db.key')), 'unknown',
          'lock-held evidence must stay inconclusive: ' + msg)
      }
    } finally { restoreDriver(); fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3 }) }
  })

  test('a GENUINE read-phase decrypt failure still answers no (quarantine path stays reachable)', () => {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'w95-probe-genuine-'))
    installDriverStub()
    try {
      makeEncryptedDb(ud, KEY)
      readError = new Error('file is not a database (wrong key material)')
      assert.equal(dbRecovery.encryptedProbe(path.join(ud, 'todos.db'), path.join(ud, 'db.key')), 'no',
        'non-transient decrypt failure must keep the recovery path available')
    } finally { restoreDriver(); fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3 }) }
  })

  test('end-to-end: a transient read failure declines recovery — the healthy db stays in place', () => {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'w95-probe-e2e-'))
    installDriverStub()
    try {
      makeEncryptedDb(ud, KEY)
      fs.writeFileSync(path.join(ud, 'critical-state-backup.json'), JSON.stringify({ backup: { todoState: { schemaV: 1, todoList: [{ taskId: 'stale' }], recycleList: [] } } }), 'utf8')
      readError = new Error('SQLITE_IOERR: disk I/O error (simulated transient page-read hold)')
      const r = dbRecovery.attemptDbRecovery(ud, () => { throw new Error('init still failing') })
      assert.equal(r && r.source, 'transient', 'an inconclusive probe must decline the rename+rollback')
      assert.ok(fs.existsSync(path.join(ud, 'todos.db')), 'the healthy encrypted db stays in place')
      assert.equal(fs.readdirSync(ud).filter(f => f.includes('.corrupt-')).length, 0, 'no quarantine happened')
    } finally { restoreDriver(); fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3 }) }
  })
})

describe("describe-sanitize-on-write", () => {
  const createRequire = __u17_createRequire
  const require_ = createRequire(import.meta.url)
  const { todoToRow } = require_('../../../src/main/db-rows.js')

  test('taskDescribe: control chars and RTL overrides are stripped', () => {
    const row = todoToRow({ taskId: 't', taskDescribe: 'a\u202Eevil\u001B[31m\u200Fb' })
    assert.equal(row.description, 'aevil[31mb')
  })

  test('taskDescribe: collapsed whitespace and 5000-char truncation', () => {
    const row = todoToRow({ taskId: 't', taskDescribe: 'a\n\n\t b' })
    assert.equal(row.description, 'a b')
    const long = todoToRow({ taskId: 't', taskDescribe: 'x'.repeat(6000) })
    assert.equal(long.description.length, 5000)
  })

  test('taskDescribe: null stays null; plain text round-trips unchanged', () => {
    assert.equal(todoToRow({ taskId: 't', taskDescribe: null }).description, null)
    assert.equal(todoToRow({ taskId: 't' }).description, null)
    assert.equal(todoToRow({ taskId: 't', taskDescribe: 'plain text' }).description, 'plain text')
  })
})

describe("discovery-stale-pin-keeps-host-and-port-together", () => {
  const require_ = createRequire(import.meta.url)
  const { createDiscovery } = require_('../../../src/main/lan-sync/discovery.js')

  test('stale-pin tie keeps the incumbent host AND its port — no fabricated (old host, new port) pair', () => {
    const d = createDiscovery()
    try {
      // Incumbent: a private-LAN IPv4 announcing port A.
      const first = d._upsertPeer({ deviceId: 'dev-tie', port: 11111, host: '192.168.100.50' })
      assert.ok(first, 'first announcement is accepted')
      assert.equal(first.host, '192.168.100.50')
      assert.equal(first.port, 11111)
      // Challenger: same device, an equal-scoring private-LAN IPv4 with a DIFFERENT port.
      // Equal score ⇒ tie ⇒ incumbent wins; the challenger is only tracked as pending.
      const second = d._upsertPeer({ deviceId: 'dev-tie', port: 22222, host: '192.168.100.51' })
      assert.ok(second, 'tie announcement is still accepted (tracked as challenger)')
      assert.equal(second.host, '192.168.100.50', 'incumbent host must survive the tie')
      assert.equal(second.port, 11111, 'incumbent port must be pinned with the host (fix: challenger port leaked)')
      assert.ok(second._challenger && second._challenger.host === '192.168.100.51',
        'the different host is still tracked as a pending challenger (stale-pin escape intact)')
      // A later adoption of the challenger (escape path) must still switch host AND port together.
      // Force the escape by faking challenger persistence past STALE_PIN_ESCAPE_MS.
      second._challenger.since = Date.now() - 24 * 60 * 60 * 1000
      const third = d._upsertPeer({ deviceId: 'dev-tie', port: 22222, host: '192.168.100.51' })
      assert.equal(third.host, '192.168.100.51', 'persistent challenger is adopted (stale-pin escape)')
      assert.equal(third.port, 22222, 'adoption carries the challenger port atomically')
      assert.equal(third._challenger, null)
    } finally {
      d.stop()
    }
  })

  test('incumbent re-announcement with a new port updates the port (same host, port may change)', () => {
    const d = createDiscovery()
    try {
      d._upsertPeer({ deviceId: 'dev-port', port: 11111, host: '192.168.100.50' })
      // Same host re-announced with a different port: no tie on host, port update is legitimate.
      const p = d._upsertPeer({ deviceId: 'dev-port', port: 33333, host: '192.168.100.50' })
      assert.equal(p.host, '192.168.100.50')
      assert.equal(p.port, 33333, 'a genuine re-announce on the same host may move the port')
    } finally {
      d.stop()
    }
  })

  test('LRU eviction runs once — the full table admits a new peer by expelling the oldest, exactly once', () => {
    const d = createDiscovery()
    try {
      // Fill the table to its cap with staggered recency (announcement order = recency order).
      const ids = []
      for (let i = 0; i < 64; i++) {
        const id = 'fill-' + i
        ids.push(id)
        d._upsertPeer({ deviceId: id, port: 40000 + i, host: '192.168.100.50' })
        ids[i] = id
      }
      const cap = d.getPeers().length
      assert.ok(cap >= 60, 'table holds a large population for the eviction scenario')
      // One more peer: the oldest must be expelled exactly once and the newcomer admitted.
      const survivorsBefore = new Set(d.getPeers().map(p => p.deviceId))
      d._upsertPeer({ deviceId: 'newcomer', port: 50000, host: '192.168.100.50' })
      const after = d.getPeers()
      assert.ok(after.some(p => p.deviceId === 'newcomer'), 'newcomer is admitted past the cap')
      assert.ok(after.length <= cap, 'table size stays at the cap (no duplicate eviction growth)')
      const oldest = [...survivorsBefore][0]
      assert.ok(!after.some(p => p.deviceId === oldest), 'the least-recently-seen peer was expelled')
    } finally {
      d.stop()
    }
  })
})

describe("dist-freshness", () => {
  const isDistFresh = __u19_isDistFresh
  function fixtureAppRoot () {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dist-fresh-'))
    for (const f of [
      ['renderer', 'js', 'app.js'],
      ['renderer', 'index.html'],
      ['vite.config.mjs'],
      ['shared', 'sort-core.mjs'],
      ['assets', 'img', 'logo.png'],
    ]) {
      const p = path.join(root, ...f)
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, 'x')
      const old = new Date(Date.now() - 60_000)
      fs.utimesSync(p, old, old) // all sources 60s old
    }
    const distIdx = path.join(root, 'renderer-dist', 'index.html')
    fs.mkdirSync(path.dirname(distIdx), { recursive: true })
    fs.writeFileSync(distIdx, 'x')
    return root
  }

  const touch = (root, segs) => fs.utimesSync(path.join(root, ...segs), new Date(), new Date())
  const build = (root) => touch(root, ['renderer-dist', 'index.html']) // dist newer than everything

  test('dist newer than ALL sources (incl. shared/assets) → fresh, rebuild skipped', () => {
    const root = fixtureAppRoot()
    build(root)
    assert.equal(isDistFresh(root), true)
  })

  test('a shared/** change newer than dist → NOT fresh', () => {
    const root = fixtureAppRoot()
    build(root)
    touch(root, ['shared', 'sort-core.mjs'])
    assert.equal(isDistFresh(root), false, 'editing shared/** must invalidate the dist')
  })

  test('an assets/** change newer than dist → NOT fresh', () => {
    const root = fixtureAppRoot()
    build(root)
    touch(root, ['assets', 'img', 'logo.png'])
    assert.equal(isDistFresh(root), false, 'editing assets/** must invalidate the dist')
  })

  test('renderer/js change newer than dist → NOT fresh (existing behavior preserved)', () => {
    const root = fixtureAppRoot()
    build(root)
    touch(root, ['renderer', 'js', 'app.js'])
    assert.equal(isDistFresh(root), false)
  })

  test('missing dist → NOT fresh (first run must build)', () => {
    const root = fixtureAppRoot()
    fs.rmSync(path.join(root, 'renderer-dist'), { recursive: true, force: true })
    assert.equal(isDistFresh(root), false)
  })

  test('stat failure inside recursive walk → NOT fresh, no throw (no raw EPERM/ENOENT stack)', () => {
    const root = fixtureAppRoot()
    build(root)
    const realStatSync = fs.statSync
    let thrown = false
    try {
      // Simulate TOCTOU/EPERM: stat of one shared/** entry fails mid-walk
      fs.statSync = (p, ...rest) => {
        if (String(p).includes(path.join('shared', 'sort-core.mjs'))) {
          thrown = true
          throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
        }
        return realStatSync(p, ...rest)
      }
      // must not throw; unknown subtree mtime → Infinity → fail toward rebuild
      assert.equal(isDistFresh(root), false, 'unreadable source must force a rebuild, not crash or read as fresh')
    } finally {
      fs.statSync = realStatSync
    }
    assert.equal(thrown, true, 'fixture must have actually triggered the failing stat')
  })
})

describe("episode-category-rollup", () => {
  const require_ = createRequire(import.meta.url)
  const buildMigrations = require_('../../../src/main/db-migrations.js')
  const episodeOps = require_('../../../src/main/db-episode-ops.cjs')
  const { SCHEMA } = require_('../../../src/main/db-schema.js')
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')

  const migrations = buildMigrations(null, null)
  const v11 = migrations.find(m => m.v === 11)
  const v12 = migrations.find(m => m.v === 12) // pd20 source verification columns

  /** Real SQLite db with the static todos schema + the three v11 tables (+v12 verification
   *  columns). Episodes/links land through the same domain ops the bus routes to. */
  function wired () {
    const d = new Database(':memory:')
    d.exec(SCHEMA)
    v11.fn(d)
    v12.fn(d)
    return d
  }

  const putTodo = (d, id, categoryId, content) => d.prepare(
    'INSERT INTO todos (id, content, categoryId, deleted, complete, createdAt) VALUES (?, ?, ?, 0, 0, 1)'
  ).run(id, content, categoryId)

  test('rollup correctness across multiple tasks: counts, latest-note fields, newest-first ordering', () => {
    const d = wired()
    putTodo(d, 'tA', 7, 'Task A')
    putTodo(d, 'tB', 7, 'Task B')
    putTodo(d, 'tOther', 8, 'Other project task')
    // tA: two episodes, the newer one carries the serialized fields (order matters)
    episodeOps.episodePut(d, { id: 'a1', taskId: 'tA', startedAt: 100, note: 'goal: set up renderer\noutcome: builds green\nnextAction: run gates' })
    episodeOps.episodePut(d, { id: 'a2', taskId: 'tA', startedAt: 300, note: 'goal: fix rollup\noutcome: tests pass\nnextAction: ship P1-01' })
    // tB: one PLAIN note (no field lines) → the whole note IS the goal (EditPanelWork doctrine)
    episodeOps.episodePut(d, { id: 'b1', taskId: 'tB', startedAt: 200, note: '白天写了渲染层' })
    // another category's episode must not leak into tOther's rollup of category 7
    episodeOps.episodePut(d, { id: 'x1', taskId: 'tOther', startedAt: 50, note: 'unrelated' })

    const res = episodeOps.queryEpisodesByCategory(d, 7)
    assert.ok(Array.isArray(res.tasks) && Array.isArray(res.recent), 'returns the { tasks, recent } envelope')
    const byId = Object.fromEntries(res.tasks.map(r => [r.taskId, r]))
    assert.deepEqual(res.tasks.map(r => r.taskId), ['tA', 'tB'], 'newest lastEpisodeAt first; other category excluded')
    assert.equal(byId.tA.episodeCount, 2)
    assert.equal(byId.tA.lastEpisodeAt, 300)
    assert.equal(byId.tA.lastGoal, 'fix rollup')
    assert.equal(byId.tA.lastOutcome, 'tests pass')
    assert.equal(byId.tA.lastNextAction, 'ship P1-01', 'fields come from the LATEST episode, not the first')
    assert.equal(byId.tB.episodeCount, 1)
    assert.equal(byId.tB.lastNextAction, '', 'plain note has no nextAction line → empty, never fabricated')
    assert.equal(byId.tB.lastGoal, '白天写了渲染层', 'plain note round-trips as the goal')
    assert.deepEqual(res.recent.map(e => e.episodeId), ['a2', 'b1', 'a1'], 'project-recent is live episodes startedAt desc')
    assert.equal(res.recent[0].goal, 'fix rollup')
    assert.deepEqual(res.timeline.map(e => e.episodeId), ['a2', 'b1', 'a1'], 'timeline carries ALL live episodes (same order), not capped at 8')
    d.close()
  })

  test('tasks without episodes are INCLUDED (episodeCount 0) — filtering is the renderer toggle', () => {
    const d = wired()
    putTodo(d, 'tWork', 3, 'Has episodes')
    putTodo(d, 'tIdle', 3, 'No episodes')
    episodeOps.episodePut(d, { id: 'w1', taskId: 'tWork', startedAt: 10, note: 'goal: g\nnextAction: n' })
    const res = episodeOps.queryEpisodesByCategory(d, 3)
    assert.equal(res.tasks.length, 2, 'the op returns ALL live todos of the category')
    const idle = res.tasks.find(r => r.taskId === 'tIdle')
    assert.deepEqual(
      { taskId: idle.taskId, taskContent: idle.taskContent, episodeCount: idle.episodeCount, lastEpisodeAt: idle.lastEpisodeAt, lastGoal: idle.lastGoal, lastOutcome: idle.lastOutcome, lastNextAction: idle.lastNextAction },
      { taskId: 'tIdle', taskContent: 'No episodes', episodeCount: 0, lastEpisodeAt: 0, lastGoal: '', lastOutcome: '', lastNextAction: '' },
      'episode-less task shape: 0 count, 0 timestamp, empty fields (renderer shows the no-record placeholder)'
    )
    assert.equal(res.recent.length, 1, 'recent carries only real episodes')
    // deleted todos are invisible entirely
    d.prepare('UPDATE todos SET deleted = 1 WHERE id = ?').run('tIdle')
    assert.deepEqual(episodeOps.queryEpisodesByCategory(d, 3).tasks.map(r => r.taskId), ['tWork'], 'tombstoned todos excluded')
    assert.deepEqual(episodeOps.queryEpisodesByCategory(d, 999), { tasks: [], recent: [], timeline: [] }, 'unknown category reads back the empty envelope')
    d.close()
  })

  test('tombstoned episodes and links are invisible to counts, latest fields and recent', () => {
    const d = wired()
    putTodo(d, 't1', 5, 'Task 1')
    episodeOps.episodePut(d, { id: 'keep', taskId: 't1', startedAt: 400, note: 'goal: keep goal\nnextAction: keep next' })
    episodeOps.episodePut(d, { id: 'gone', taskId: 't1', startedAt: 900, note: 'goal: deleted goal\nnextAction: deleted next' })
    episodeOps.episodeRemoveIds(d, ['gone'])
    const res = episodeOps.queryEpisodesByCategory(d, 5)
    const row = res.tasks[0]
    assert.equal(row.episodeCount, 1, 'tombstoned episode not counted')
    assert.equal(row.lastEpisodeAt, 400, 'lastEpisodeAt ignores the tombstoned newer episode')
    assert.equal(row.lastNextAction, 'keep next', 'latest fields come from live episodes only')
    assert.deepEqual(res.recent.map(e => e.episodeId), ['keep'], 'recent never lists a tombstoned episode')
    // a tombstoned source link must not resurrect anything either (link/refs ride their own tables)
    const srcId = episodeOps.sourcePut(d, { providerId: 'github', externalId: '1', title: 'spec.md' })
    const linkId = episodeOps.taskSourcePut(d, { taskId: 't1', sourceRefId: srcId })
    episodeOps.taskSourceRemove(d, [linkId])
    const res2 = episodeOps.queryEpisodesByCategory(d, 5)
    assert.equal(res2.tasks[0].episodeCount, 1, 'link tombstones do not affect the episode rollup')
    assert.deepEqual(res2.recent.map(e => e.episodeId), ['keep'])
    d.close()
  })

  test('recent caps at 8 live episodes across tasks, startedAt desc; guard rails for bad input', () => {
    const d = wired()
    putTodo(d, 't1', 9, 'T1')
    putTodo(d, 't2', 9, 'T2')
    for (let i = 1; i <= 10; i++) episodeOps.episodePut(d, { id: 'e' + i, taskId: i % 2 ? 't1' : 't2', startedAt: i * 10, note: 'goal: g' + i })
    const res = episodeOps.queryEpisodesByCategory(d, 9)
    assert.equal(res.recent.length, 8, 'recent is capped at 8')
    assert.deepEqual(res.recent.map(e => e.episodeId), ['e10', 'e9', 'e8', 'e7', 'e6', 'e5', 'e4', 'e3'], 'newest first across tasks')
    assert.equal(res.tasks.length, 2, 'task rows are not capped by the recent cap')
    assert.deepEqual(episodeOps.queryEpisodesByCategory(d, ''), { tasks: [], recent: [], timeline: [] }, 'empty categoryId reads back the empty envelope')
    d.close()
  })
})

describe("episode-ops", () => {
  const require_ = createRequire(import.meta.url)
  const buildMigrations = require_('../../../src/main/db-migrations.js')
  const episodeOps = require_('../../../src/main/db-episode-ops.cjs')
  const { createBus, USAGE } = require_('../../../src/main/command-bus.js')
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')

  const migrations = buildMigrations(null, null)
  const v11 = migrations.find(m => m.v === 11)
  const v12 = migrations.find(m => m.v === 12) // pd20 source verification columns (level/lastVerifiedAt)
  const v13 = migrations.find(m => m.v === 13) // union: pd20 episode attribution (role) + handoff targeting (todos) + actor provenance (G2)

  /** A real SQLite db with the three v11 tables (+v12 verification +v13 role columns), behind the real
   * command bus — the dbCall seam routes manifest ops to the domain service exactly like db.js. */
  function wired () {
    const d = new Database(':memory:')
    v11.fn(d)
    v12.fn(d)
    v13.fn(d)
    const routes = {
      episodePut: p => episodeOps.episodePut(d, p),
      episodeRemoveIds: p => episodeOps.episodeRemoveIds(d, p),
      sourcePut: p => episodeOps.sourcePut(d, p),
      sourceRemoveByIds: p => episodeOps.sourceRemoveByIds(d, p),
      taskSourcePut: p => episodeOps.taskSourcePut(d, p),
      taskSourceRemove: p => episodeOps.taskSourceRemove(d, p)
    }
    const bus = createBus((op, params) => {
      const fn = routes[op]
      if (!fn) throw new Error('[wired-fixture] unknown op: ' + op)
      return fn(params)
    })
    return { d, bus, USAGE }
  }

  test('episode.put lands a row and the BUS stamps updatedAt; unknown commands still throw USAGE', () => {
    const { d, bus } = wired()
    // the door stays closed for unregistered commands (the red case pre-slice for episode.put)
    assert.throws(() => bus.commit('episode', 'nonexistentVerb', {}), e => e.code === USAGE)
    const before = Date.now()
    const id = bus.commit('episode', 'put', { id: 'ep1', taskId: 't1', startedAt: before, endedAt: 0 })
    assert.equal(id, 'ep1')
    const row = d.prepare('SELECT * FROM work_episodes WHERE id = ?').get('ep1')
    assert.ok(row, 'episode.put lands a row')
    assert.equal(row.taskId, 't1')
    assert.ok(row.updatedAt >= before, 'bus stamped updatedAt (caller sent none)')
    // second put with the same id overwrites
    bus.commit('episode', 'put', { id: 'ep1', taskId: 't1', startedAt: before, endedAt: before + 5 })
    const row2 = d.prepare('SELECT * FROM work_episodes WHERE id = ?').get('ep1')
    assert.equal(row2.endedAt, before + 5, 'second put with the same id overwrites the row')
    assert.equal(d.prepare('SELECT COUNT(*) n FROM work_episodes').get().n, 1, 'no duplicate row minted')
    d.close()
  })

  test('episode.removeIds tombstones (deleted=1) and a repeat remove is a no-op', () => {
    const { d, bus } = wired()
    bus.commit('episode', 'put', { id: 'ep2', taskId: 't1', startedAt: 1, endedAt: 2 })
    const changed = bus.commit('episode', 'removeIds', ['ep2'])
    assert.deepEqual(changed, ['ep2'])
    const row = d.prepare('SELECT * FROM work_episodes WHERE id = ?').get('ep2')
    assert.equal(row.deleted, 1, 'removed episode reads back deleted=1')
    const again = bus.commit('episode', 'removeIds', ['ep2', 'ghost'])
    assert.deepEqual(again, [], 'repeat/ghost removes change nothing and report no ids')
    d.close()
  })

  test('source.put dedupes: a repeated (providerId, externalId) reuses the SAME id (pair-unique upsert), one row only', () => {
    const { d, bus } = wired()
    bus.commit('source', 'put', { id: 's1', providerId: 'github', externalId: '42', title: 'x' })
    const again = bus.commit('source', 'put', { providerId: 'github', externalId: '42', title: 'y' })
    assert.equal(again, 's1', 'the duplicate pair reuses the existing ref id (true dedupe, not an error)')
    assert.equal(d.prepare('SELECT COUNT(*) n FROM source_refs').get().n, 1, 'still exactly one row')
    assert.equal(d.prepare('SELECT title FROM source_refs WHERE id = ?').get('s1').title, 'y', 'the upsert refreshed the title')
    const changed = bus.commit('source', 'removeByIds', ['s1'])
    assert.deepEqual(changed, ['s1'])
    assert.equal(d.prepare('SELECT deleted FROM source_refs WHERE id = ?').get('s1').deleted, 1)
    d.close()
  })

  test('tasksource.put/remove round-trip through the bus', () => {
    const { d, bus } = wired()
    const id = bus.commit('tasksource', 'put', { taskId: 't9', sourceRefId: 's9' })
    assert.ok(id, 'taskSource.put returns the link id')
    const row = d.prepare('SELECT * FROM task_source_links WHERE taskId = ?').get('t9')
    assert.ok(row && row.sourceRefId === 's9')
    assert.ok(row.updatedAt > 0, 'bus stamped the link age')
    const changed = bus.commit('tasksource', 'remove', [row.id])
    assert.deepEqual(changed, [row.id])
    assert.equal(d.prepare('SELECT deleted FROM task_source_links WHERE id = ?').get(row.id).deleted, 1)
    d.close()
  })

  // [pd20 live-journey regression, j-pd20-episode T4] Any existing pair — live or tombstoned —
  // is REUSED by a fresh put (the normal UI unlink → re-link round-trip): same id, deleted=0.
  test('pairs revive/reuse: source.put and tasksource.put after remove (or on a live pair) reuse the same id (deleted=0)', () => {
    const { d, bus } = wired()
    // source ref: put → remove (tombstone) → put the same pair again → same id, alive again
    const s1 = bus.commit('source', 'put', { providerId: 'github', externalId: 'a/1', title: 'v1' })
    bus.commit('source', 'removeByIds', [s1])
    const s1b = bus.commit('source', 'put', { providerId: 'github', externalId: 'a/1', title: 'v2' })
    assert.equal(s1b, s1, 're-putting a tombstoned pair must REUSE the existing ref id (no duplicate minting)')
    assert.equal(d.prepare('SELECT deleted FROM source_refs WHERE id = ?').get(s1).deleted, 0, 'the revived ref is live again')
    assert.equal(d.prepare('SELECT COUNT(*) n FROM source_refs').get().n, 1, 'no second row was minted')
    // link: put → remove (tombstone) → put the same pair again → same id, alive again
    const l1 = bus.commit('tasksource', 'put', { taskId: 't1', sourceRefId: s1 })
    bus.commit('tasksource', 'remove', [l1])
    const l1b = bus.commit('tasksource', 'put', { taskId: 't1', sourceRefId: s1 })
    assert.equal(l1b, l1, 're-linking a tombstoned pair must REUSE the existing link id')
    assert.equal(d.prepare('SELECT deleted FROM task_source_links WHERE id = ?').get(l1).deleted, 0, 'the revived link is live again')
    assert.equal(d.prepare('SELECT COUNT(*) n FROM task_source_links').get().n, 1, 'no second link row was minted')
    // a LIVE pair is reused too (the renderer Link form has no prior id to address)
    const s2 = bus.commit('source', 'put', { providerId: 'github', externalId: 'a/1', title: 'v3' })
    assert.equal(s2, s1, 'a live duplicate pair reuses the id as well (put = upsert by pair)')
    const l2 = bus.commit('tasksource', 'put', { taskId: 't1', sourceRefId: s1 })
    assert.equal(l2, l1, 'a live duplicate link reuses the id as well')
    d.close()
  })

  // [pd20 S3 follow-up fix] The EditPanel 'continue work' section reads a task's episodes via
  // dbCall('queryEpisodesByTask', taskId) — the renderer's user-visible contract (editpanel-work
  // pins): rows shaped {episodeId, summary, resources}, ordered oldest-first, tombstoned episodes
  // and tombstoned links/refs invisible. Before this fix the op did not exist on the db layer at
  // all (the whitelist gate flagged it: the feature was silently dead in the real app).
  test('queryEpisodesByTask: renderer-shaped read (summary/resources), oldest first, tombstones invisible', () => {
    const { d, bus } = wired()
    bus.commit('episode', 'put', { id: 'ep1', taskId: 't1', startedAt: 200, endedAt: 300, note: '晚上补了回归' })
    bus.commit('episode', 'put', { id: 'ep2', taskId: 't1', startedAt: 100, endedAt: 150, note: '白天写了渲染层' })
    const ghost = bus.commit('episode', 'put', { id: 'ep3', taskId: 't1', startedAt: 50, note: '稍后删除' })
    bus.commit('episode', 'removeIds', [ghost])
    const srcId = bus.commit('source', 'put', { providerId: 'github', externalId: '42', title: 'spec.md' })
    bus.commit('source', 'put', { providerId: 'web', externalId: 'p1', title: 'notes.md' })
    bus.commit('tasksource', 'put', { taskId: 't1', sourceRefId: srcId })
    bus.commit('episode', 'put', { id: 'epX', taskId: 't2', note: '别的任务' })

    assert.equal(typeof episodeOps.queryEpisodesByTask, 'function', 'the read op exists on the domain service')
    const rows = episodeOps.queryEpisodesByTask(d, 't1')
    assert.deepEqual(rows.map(r => r.episodeId), ['ep2', 'ep1'], 'oldest startedAt first, tombstoned episode invisible')
    assert.equal(rows[0].summary, '白天写了渲染层', 'note is exposed as the renderer summary field')
    assert.deepEqual(rows[0].resources, ['spec.md'], 'the task-linked (live) source titles ride the episode rows — the schema links refs to the TASK, so the task-level resource set is what each row carries')
    assert.deepEqual(rows[1].resources, ['spec.md'], 'same task-level resource set on every episode of the task')
    assert.deepEqual(episodeOps.queryEpisodesByTask(d, 't2').map(r => r.episodeId), ['epX'], 'other tasks unaffected')
    assert.deepEqual(episodeOps.queryEpisodesByTask(d, 'missing'), [], 'unknown task reads back empty')
    assert.deepEqual(episodeOps.queryEpisodesByTask(d, ''), [], 'empty taskId reads back empty')
    d.close()
  })
})

describe("episode-role-storage", () => {
  const require_ = createRequire(import.meta.url)
  const buildMigrations = require_('../../../src/main/db-migrations.js')
  const episodeOps = require_('../../../src/main/db-episode-ops.cjs')

  const migrations = buildMigrations(null, null)
  const v11 = migrations.find(m => m.v === 11)
  const v12 = migrations.find(m => m.v === 12)
  const v13 = migrations.find(m => m.v === 13)

  /** A legacy-shaped library (v11 tables + v12 verification columns, NO role column yet). */
  function legacyDb () {
    const d = new (require_('../../../vendor/better-sqlite3-multiple-ciphers'))(':memory:')
    v11.fn(d)
    v12.fn(d)
    return d
  }

  const roleCols = d => d.prepare('PRAGMA table_info(work_episodes)').all().map(c => c.name)

  test('migration v13 adds the role column to an existing v11+v12 library; legacy rows keep NULL', () => {
    assert.ok(v13, 'migration v13 exists in the chain')
    const d = legacyDb()
    assert.ok(!roleCols(d).includes('role'), 'precondition: legacy shape has no role column')
    d.prepare('INSERT INTO work_episodes (id, taskId, startedAt, endedAt, note, deleted, deletedAt, updatedAt) VALUES (?, ?, ?, ?, ?, 0, 0, ?)')
      .run('ep-legacy', 't1', 1000, 0, 'goal: legacy round', 1000)
    v13.fn(d)
    assert.ok(roleCols(d).includes('role'), 'v13 adds the role column in place')
    assert.equal(d.prepare('SELECT role FROM work_episodes WHERE id = ?').get('ep-legacy').role, null, 'legacy row keeps role NULL')
    // additive probe: re-running v13 on the upgraded shape must not throw (converged shape)
    assert.doesNotThrow(() => v13.fn(d), 'v13 is idempotent on the already-upgraded shape')
  })

  test('episode.put stores a known role; an out-of-family role stores NULL (never fabricate)', () => {
    const d = legacyDb()
    v13.fn(d)
    const idA = episodeOps.episodePut(d, { taskId: 't1', startedAt: 1, note: 'goal: research options', role: 'agent' })
    const idB = episodeOps.episodePut(d, { taskId: 't1', startedAt: 2, note: 'goal: QA re-check', role: 'qa' })
    const idH = episodeOps.episodePut(d, { taskId: 't1', startedAt: 3, note: 'goal: plain note' }) // no role = legacy/human caller
    assert.equal(d.prepare('SELECT role FROM work_episodes WHERE id = ?').get(idA).role, 'agent')
    assert.equal(d.prepare('SELECT role FROM work_episodes WHERE id = ?').get(idB).role, 'qa')
    assert.equal(d.prepare('SELECT role FROM work_episodes WHERE id = ?').get(idH).role, null, 'omitted role stays NULL (legacy caller)')
    const idX = episodeOps.episodePut(d, { taskId: 't1', startedAt: 4, note: 'x', role: 'robot' })
    assert.equal(d.prepare('SELECT role FROM work_episodes WHERE id = ?').get(idX).role, null, "out-of-family role ('robot') is not fabricated")
  })

  test('queryEpisodesByTask surfaces the real role; legacy NULL reads human', () => {
    const d = legacyDb()
    v13.fn(d)
    episodeOps.episodePut(d, { id: 'ep-a', taskId: 't1', startedAt: 1, note: 'goal: survey', role: 'agent' })
    episodeOps.episodePut(d, { id: 'ep-q', taskId: 't1', startedAt: 2, note: 'goal: verify', role: 'qa' })
    episodeOps.episodePut(d, { id: 'ep-l', taskId: 't1', startedAt: 3, note: 'goal: legacy' }) // pre-v13 row shape
    const rows = episodeOps.queryEpisodesByTask(d, 't1')
    const byId = Object.fromEntries(rows.map(r => [r.episodeId, r.role]))
    assert.equal(byId['ep-a'], 'agent')
    assert.equal(byId['ep-q'], 'qa')
    assert.equal(byId['ep-l'], 'human', 'NULL legacy role reads as human (display fallback, storage stays NULL)')
  })

  test('same-id put can correct a role without losing the row', () => {
    const d = legacyDb()
    v13.fn(d)
    const id = episodeOps.episodePut(d, { taskId: 't1', startedAt: 5, note: 'goal: review', role: 'agent' })
    episodeOps.episodePut(d, { id, taskId: 't1', startedAt: 5, note: 'goal: review', role: 'qa' })
    const row = d.prepare('SELECT role, note, deleted FROM work_episodes WHERE id = ?').get(id)
    assert.equal(row.role, 'qa', 'role is corrected in place')
    assert.equal(row.deleted, 0, 'the row survives the edit')
  })
})

describe("episode-timeline-cap-and-actor-family", () => {
  const require_ = createRequire(import.meta.url)
  const Database = require_('../../../vendor/better-sqlite3-multiple-ciphers')
  const { SCHEMA } = require_('../../../src/main/db-schema.js')
  const migrations = require_('../../../src/main/db-migrations.js')
  const ops = require_('../../../src/main/db-episode-ops.cjs')

  function freshDb () {
    const db = new Database(':memory:')
    db.exec(SCHEMA)
    migrations(null, null).filter(m => m.v === 11 || m.v === 12 || m.v === 13).forEach(m => m.fn(db))
    return db
  }

  /* ---------- [1] timeline wire cap ---------- */

  test('project timeline caps at the most recent 1000 episodes and keeps the newest first', () => {
    const db = freshDb()
    try {
      db.prepare('INSERT INTO todos (id, content, categoryId, deleted, complete, createdAt) VALUES (?, ?, ?, 0, 0, 1)')
        .run('cap-task', 'Capped stream', 22)
      for (let i = 1; i <= 1005; i++) {
        ops.episodePut(db, { id: 'ep-' + i, taskId: 'cap-task', startedAt: i * 1000, note: 'goal: work ' + i })
      }
      const result = ops.queryEpisodesByCategory(db, 22)
      assert.equal(result.timeline.length, 1000, 'timeline is bounded at the 1000-entry wire cap')
      assert.equal(result.recent.length, 8, 'recent keeps its 8-entry contract')
      assert.equal(result.timeline[0].episodeId, 'ep-1005', 'the cap keeps the NEWEST entries (rows arrive newest-first)')
      assert.equal(result.timeline.at(-1).episodeId, 'ep-6', 'the oldest entries beyond the cap are dropped')
    } finally {
      db.close()
    }
  })

  test('a project within the cap returns its full timeline (ordinary projects unaffected)', () => {
    const db = freshDb()
    try {
      db.prepare('INSERT INTO todos (id, content, categoryId, deleted, complete, createdAt) VALUES (?, ?, ?, 0, 0, 1)')
        .run('small-task', 'Small stream', 22)
      for (let i = 1; i <= 305; i++) {
        ops.episodePut(db, { id: 'ep-' + i, taskId: 'small-task', startedAt: i * 1000, note: 'goal: work ' + i })
      }
      const result = ops.queryEpisodesByCategory(db, 22)
      assert.equal(result.timeline.length, 305)
      assert.equal(result.timeline[0].episodeId, 'ep-305')
    } finally {
      db.close()
    }
  })

  /* ---------- [2] actorType closed family ---------- */

  test('episodePut stores a known actorType verbatim and NULLs an out-of-family one', () => {
    const db = freshDb()
    try {
      ops.episodePut(db, { id: 'ep-ag', taskId: 't1', startedAt: 1, actorType: 'agent', role: 'agent' })
      const ag = db.prepare('SELECT actorType, role FROM work_episodes WHERE id = ?').get('ep-ag')
      assert.equal(ag.actorType, 'agent', "the known provenance value stores verbatim")
      // an out-of-family actorType is a caller bug, never a role: NULL, matching the role pattern
      ops.episodePut(db, { id: 'ep-bad', taskId: 't1', startedAt: 2, actorType: 'robot' })
      const bad = db.prepare('SELECT actorType FROM work_episodes WHERE id = ?').get('ep-bad')
      assert.equal(bad.actorType, null, 'an out-of-family actorType stores NULL (never fabricated)')
      // omitted keeps the legacy NULL = human-episode semantics
      ops.episodePut(db, { id: 'ep-none', taskId: 't1', startedAt: 3 })
      const none = db.prepare('SELECT actorType FROM work_episodes WHERE id = ?').get('ep-none')
      assert.equal(none.actorType, null, 'an omitted actorType keeps the legacy NULL semantics')
      // same-id put can CORRECT an actorType (upsert), and a bogus value clears a stale one
      ops.episodePut(db, { id: 'ep-ag', taskId: 't1', startedAt: 1, actorType: 'ghost-writer' })
      const corrected = db.prepare('SELECT actorType FROM work_episodes WHERE id = ?').get('ep-ag')
      assert.equal(corrected.actorType, null, 'an out-of-family value on a same-id put CORRECTS the stale value to NULL')
    } finally {
      db.close()
    }
  })
})

describe("episode-timeline-no-record-cap", () => {
  const require = createRequire(import.meta.url)
  const Database = require('../../../vendor/better-sqlite3-multiple-ciphers')
  const { SCHEMA } = require('../../../src/main/db-schema.js')
  const migrations = require('../../../src/main/db-migrations.js')
  const ops = require('../../../src/main/db-episode-ops.cjs')

  test('project timeline returns 305 real episodes without a hidden 300-record cap', () => {
    const db = new Database(':memory:')
    try {
      db.exec(SCHEMA)
      migrations(null, null).filter(m => m.v === 11 || m.v === 12).forEach(m => m.fn(db))
      db.prepare('INSERT INTO todos (id, content, categoryId, deleted, complete, createdAt) VALUES (?, ?, ?, 0, 0, 1)')
        .run('history-task', 'Real history', 22)
      for (let i = 1; i <= 305; i++) {
        ops.episodePut(db, { id: 'episode-' + i, taskId: 'history-task', startedAt: i * 1000, note: 'goal: work ' + i })
      }
      const result = ops.queryEpisodesByCategory(db, 22)
      assert.equal(result.timeline.length, 305)
      assert.equal(result.recent.length, 8)
      assert.equal(result.timeline[0].episodeId, 'episode-305')
      assert.equal(result.timeline.at(-1).episodeId, 'episode-1')
      assert.equal(result.tasks[0].taskContent, 'Real history')
    } finally {
      db.close()
    }
  })
})
