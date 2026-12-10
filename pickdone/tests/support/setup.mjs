/**
 * Runs in every test process before the test file loads.
 *
 * Each test file gets a data directory of its own under the run folder created by
 * global-setup.mjs. The app reads TODO_DB_DIR / TODO_USER_DATA_DIR to decide where its data
 * lives, so setting them here is what keeps a test away from the real database of whoever runs
 * it — whatever those variables hold in the surrounding shell.
 */
import fs from 'node:fs'
import path from 'node:path'
import { installSafePorts } from './safe-ports.mjs'

const runRoot = process.env.PICKDONE_TEST_RUN_TMP
const dataDir = fs.mkdtempSync(path.join(runRoot, 'data-'))
process.env.TODO_DB_DIR = dataDir
process.env.TODO_USER_DATA_DIR = dataDir
// set by some launchers; it turns an Electron binary into a plain Node process
delete process.env.ELECTRON_RUN_AS_NODE
installSafePorts()
