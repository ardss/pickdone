/**
 * Playwright global setup: gives the desktop end-to-end run a temp folder of its own.
 *
 * Same idea as tests/support/setup.mjs. The spec fixtures (makeIsolatedDir) and the Electron
 * app they launch both call os.tmpdir(), so pointing TEMP/TMP at a per-run folder keeps every
 * throwaway profile and upload out of the system temp directory; the folder is removed when
 * the run is over. PICKDONE_TEST_TMP moves it to another drive, as for the Vitest suites.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export default function () {
  const base = process.env.PICKDONE_TEST_TMP || os.tmpdir()
  const runRoot = fs.mkdtempSync(path.join(path.resolve(base), 'pickdone-e2e-'))
  process.env.TEMP = runRoot
  process.env.TMP = runRoot
  process.env.PICKDONE_E2E_RUN_TMP = runRoot
  return () => {
    for (let attempt = 0; ; attempt++) {
      try {
        fs.rmSync(runRoot, { recursive: true, force: true })
        return
      } catch (e) {
        if (attempt >= 10) {
          // an Electron child can still be exiting; the folder then stays behind rather than
          // failing a green run over scratch
          console.warn(`[e2e] could not remove run folder ${runRoot}: ${e.message}`)
          return
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
      }
    }
  }
}
