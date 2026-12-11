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
// set by some launchers; it turns an Electron binary into a plain Node process
delete process.env.ELECTRON_RUN_AS_NODE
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
if (process.env.PICKDONE_TIER === 'unit') {
  beforeEach(ctx => { process.env.PICKDONE_EFFECT_FILE = ctx.task.file.filepath })
  afterAll(() => {
    const report = guard.census(process.env.PICKDONE_EFFECT_FILE || 'unknown')
    if (report) guard.writeCensus(process.env.PICKDONE_EFFECT_REPORT_DIR, report)
  })
}
