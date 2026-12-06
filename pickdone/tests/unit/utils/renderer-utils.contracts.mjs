/**
 * Static architecture contracts for the renderer/js/utils mirror/onboarding modules.
 *
 * Migrated out of the former `d7-utils-fixes.test.mjs` (Lane 5 wave-test slimdown,
 * 2026-11-22): these are SOURCE-TEXT assertions on business code — the fragile-typography
 * class banned for runtime *.test.mjs files (master plan anti-pattern 2). They live in a
 * .contracts.mjs file so the static anchor scan (cli/check-source-anchors.cjs class) can
 * pick them up; node --test can also run this file directly.
 *
 * Run: node --test tests/unit/utils/renderer-utils.contracts.mjs
 */
import { test } from '#contracts'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

test('contract: dbMirror aux-window gate uses the shared isAuxWindow() helper; stale success keeps the newer blob retry budget', () => {
  const src = read('renderer/js/utils/dbMirror.js')
  assert.ok(src.includes('import { isAuxWindow } from "./auxWindow.js"'), 'isAuxWindow imported')
  assert.ok(!/window\.location\.hash && \/__tomato-float/.test(src), 'hand-copied hash regex removed')
  assert.ok(/\.then\(\(\) => \{ if \(newest\[metaKey\] === blob\) delete attempts\[metaKey\] \}\)/.test(src),
    'success only resets attempts when THIS blob is still the newest for the key')
})

test('contract: onboardingTours journey seed is deduped by sample-task text and polls are capped with a safe exit', () => {
  const src = read('renderer/js/utils/onboardingTours.js')
  assert.ok(/const seedTaskExists = \(\) => \[\.\.\.document\.querySelectorAll\('\.td-item'\)\]\.some\(el => \(el\.textContent \|\| ''\)\.includes\(J_SEED_TEXT\(\)\)\)/.test(src),
    'seed dedup checks the rendered sample-task text')
  assert.ok(/const seedOnce = \(\) => \{\s*\n\s*if \(seedTaskExists\(\)\) return/.test(src),
    'seedOnce is a no-op when the sample task already exists')
  // poll supports a max-duration budget with a timeout exit
  assert.ok(/const poll = \(test, cb, interval = 400, maxMs = 0, onTimeout = null\) => \{/.test(src),
    'poll takes a maxMs budget and an onTimeout exit')
  assert.ok(/Date\.now\(\) - started >= maxMs[\s\S]*?clearInterval\(iv\); if \(onTimeout\) onTimeout\(\)/.test(src),
    'poll self-terminates after the budget and calls onTimeout')
  // every journey watch rides the capped wrapper whose timeout exits through finishAll
  assert.ok(!/watch = poll\(/.test(src), 'no uncapped journey watch polls remain')
  assert.ok(/const pollCapped = \(test, cb\) => poll\(test, cb, 300, JOURNEY_POLL_CAP_MS, \(\) => finishAll\(\)\)/.test(src),
    'capped polls exit through finishAll (driver + banner torn down)')
})
