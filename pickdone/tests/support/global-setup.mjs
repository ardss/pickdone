/**
 * Runs once in the main process: reserves the folder every test process will write to and
 * removes it when the run is over and all workers have exited (a Windows process cannot delete
 * a directory while it still holds a database handle open, so the sweep has to happen here).
 *
 * PICKDONE_TEST_TMP points the folder at another drive when the system drive is short of space.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const base = process.env.PICKDONE_TEST_TMP || os.tmpdir()
const runRoot = fs.mkdtempSync(path.join(path.resolve(base), 'pickdone-tests-'))
process.env.PICKDONE_TEST_RUN_TMP = runRoot

export default function () {
  return () => {
    for (let attempt = 0; ; attempt++) {
      try {
        fs.rmSync(runRoot, { recursive: true, force: true })
        return
      } catch (e) {
        if (attempt >= 10) throw e
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
      }
    }
  }
}
