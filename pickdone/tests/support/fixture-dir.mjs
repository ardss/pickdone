// A path for a directory that is never created.
//
// Tests in the unit tier may not touch the disk (tests/support/effect-guard.mjs), and a test of
// pure logic does not need a real directory: the product code is handed a path and, when the
// code is not the part that writes, nothing is ever created there. What such a test needs from
// os.tmpdir() is only "some path that looks like a directory and is mine" — this returns one,
// under the run folder (so it is clearly test-owned if it ever does appear on disk), unique per
// call. A test whose code DOES create the directory or write inside it fails with
// EffectViolation and belongs in tests/integration.
import os from 'node:os'
import path from 'node:path'

let n = 0

export function fixtureDir (prefix = 'fixture') {
  const root = process.env.PICKDONE_TEST_RUN_TMP || os.tmpdir()
  return path.join(root, `.fixture-${prefix}-${process.pid}-${++n}`)
}
