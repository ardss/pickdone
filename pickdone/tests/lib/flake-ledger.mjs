/**
 * Flake-ledger inspection for tests/run-all.mjs (extracted 2026-12 W94 F4 along the
 * responsibility boundary "read tests/.artifacts/flake-files.json and answer one boolean").
 * Extracted so the retry-settle condition is unit-testable by direct import — run-all
 * itself is an executable script.
 *
 * The settle-before-retry is CONDITIONAL on flake suspicion (2026-10-31 P2): only a failed
 * file with prior ledger history (absorbed / re-ran green before) pays the 30s settle.
 * W94 F4 contract fix: a CORRUPT or non-array ledger previously answered `[]` — a TRUTHY
 * value — so corrupt ledgers paid the 30s settle on every gate run. Every non-healthy
 * answer (missing file, unparsable JSON, non-array root, no basename match) is now the
 * boolean false; only a genuine ledger hit answers true.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

export const hasFlakeLedgerHistory = (ledgerPath, failedFiles = []) => {
  try {
    const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'))
    if (!Array.isArray(ledger)) return false // corrupt ledger: no history, no settle
    const names = new Set(failedFiles.map(f => path.basename(f)))
    return ledger.some(e => Array.isArray(e?.files) &&
      e.files.some(x => names.has(path.basename(String(x)))))
  } catch { return false } // no ledger yet -> no history -> no settle
}
