/**
 * `settings set <key> clear|none` stores the empty string, so string settings (backupDir,
 * weatherCity, searchDateRange ...) can be emptied from the CLI. A non-clearing value lands
 * verbatim, a multi-word value containing the token is not interpreted as clear, and a missing
 * value is still USAGE.
 * Isolated temp DB via TODO_DB_DIR; never touches real data.
 * Run: node --test tests/integration/cli/settings-set-clear-token.test.mjs
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { isolatedTmpDir } from '../../support/tmp-dir.mjs'

process.env.TODO_DB_DIR = isolatedTmpDir('todo-cli-settings-clear-')
const require_ = createRequire(import.meta.url)
const db = require_('../../../src/main/db.js')
const lib = require_('../../../cli/lib.js')
const { runSettings } = require_('../../../cli/lib-schedule.cjs')

db.init(process.env.TODO_DB_DIR)

const valueOf = key => lib.settingsList().find(r => r.key === key).value

test('settings set <key> clear stores the empty string', () => {
  const noop = () => {}
  runSettings({ opts: { _: ['set', 'backupDir', 'clear'] }, lib, emit: noop, okMsg: noop })
  assert.equal(valueOf('backupDir'), '')
})

test('settings set <key> none is the same clear token', () => {
  const noop = () => {}
  runSettings({ opts: { _: ['set', 'weatherCity', 'none'] }, lib, emit: noop, okMsg: noop })
  assert.equal(valueOf('weatherCity'), '')
})

test('a non-clearing value still lands verbatim', () => {
  const noop = () => {}
  runSettings({ opts: { _: ['set', 'searchDateRange', 'month'] }, lib, emit: noop, okMsg: noop })
  assert.equal(valueOf('searchDateRange'), 'month')
})

test('a multi-word value containing the token is not interpreted as clear', () => {
  const noop = () => {}
  runSettings({ opts: { _: ['set', 'whiteNoiseAudio', 'clear cache dir'] }, lib, emit: noop, okMsg: noop })
  assert.equal(valueOf('whiteNoiseAudio'), 'clear cache dir')
})

test('settings set without any value is still a USAGE error', () => {
  const noop = () => {}
  assert.throws(() => runSettings({ opts: { _: ['set', 'backupDir'] }, lib, emit: noop, okMsg: noop }),
    e => e.code === 'USAGE')
})
