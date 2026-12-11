/**
 * Runs in every test process before the test file loads.
 *
 * Each test file gets a data directory of its own under the run folder created by
 * global-setup.mjs. The app reads TODO_DB_DIR / TODO_USER_DATA_DIR to decide where its data
 * lives, so setting them here is what keeps a test away from the real database of whoever runs
 * it — whatever those variables hold in the surrounding shell.
 *
 * The same folder is also this process's temp directory: a test that calls os.tmpdir() (and any
 * child it spawns) writes under the run folder, which global-setup.mjs removes when the run is
 * over. Before this the system temp directory collected every leak of every crashed run.
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { installSafePorts } from './safe-ports.mjs'
import { installSlowFsMonitor } from './slow-fs.mjs'
import { afterAll, beforeEach } from 'vitest'

const runRoot = process.env.PICKDONE_TEST_RUN_TMP
process.env.TEMP = runRoot
process.env.TMP = runRoot
const dataDir = fs.mkdtempSync(path.join(runRoot, 'data-'))
process.env.TODO_DB_DIR = dataDir
process.env.TODO_USER_DATA_DIR = dataDir
// the shared parent under os.tmpdir() that fixture helpers build their folders in
// (tests/support/tmp-dir.mjs keeps TESTS_TMP_ROOT equal to it): it exists from the first
// moment of every process, so no test depends on another one having created it
fs.mkdirSync(path.join(runRoot, 'pickdone-tests'), { recursive: true })
// set by some launchers; it turns an Electron binary into a plain Node process
delete process.env.ELECTRON_RUN_AS_NODE
// git exports its plumbing to everything a hook spawns (GIT_DIR, GIT_INDEX_FILE, GIT_PREFIX,
// ...). Inherited by a test that builds its own fixture repository, they point that repository
// back at the host's ("this operation must be run in a work tree") or, worse, at its index.
for (const key of Object.keys(process.env)) {
  if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR|NAMESPACE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|QUARANTINE_PATH|PUSH_OPTION_.+)/.test(key)) delete process.env[key]
}
installSafePorts()
// a sync file op held for seconds is printed with the op and path — the evidence a bare
// "Test timed out" never carries
installSlowFsMonitor()
// The effect guard is installed by the --import preload in vitest.config.mjs (it must wrap
// before anything links a builtin) and reached through a global, because Vite loads this file as
// a different module instance; the unit tier is the one that enforces it
const guard = globalThis[Symbol.for('pickdone.effectGuard')]
if (!guard) throw new Error('effect guard preload missing: vitest.config.mjs must pass --import tests/support/effect-guard-preload.mjs')
guard.setEffectTier(process.env.PICKDONE_TIER)
if (process.env.PICKDONE_TIER === 'unit' || process.env.PICKDONE_EFFECT_MODE === 'record') {
  // the unit tier keeps no log file: electron-log's file transport is an ambient channel, not
  // a subject under test here (a test that reads the log file is an integration test)
  const electronLog = createRequire(import.meta.url)('electron-log')
  if (electronLog?.transports?.file) electronLog.transports.file.level = false
  beforeEach(ctx => { process.env.PICKDONE_EFFECT_FILE = ctx.task.file.filepath })
  afterAll(() => {
    const report = guard.census(process.env.PICKDONE_EFFECT_FILE || 'unknown')
    if (report) guard.writeCensus(process.env.PICKDONE_EFFECT_REPORT_DIR, report)
  })
}
