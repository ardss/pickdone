/**
 * Regression (2026-11-26 W85-F4, MEDIUM): cli/check-environment-boundary.mjs's
 * machine-specific Windows path rule enumerated Users|AIControl|ZPROJECT|pickdone-drill|PickDone
 * — this repo's real on-disk layout (drive letter + "Project" / "1-Active-Projects" segments)
 * never matched, so the rule was a no-op on the actual machine. The segments are added; a
 * narrow registered waiver (same shape as the i18n example-IP exception) keeps the committed
 * historical evidence docs green.
 * Run: node --test tests/unit/cli/environment-boundary-repo-path-segments.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { findLeaks } from '../../../cli/check-environment-boundary.mjs'

test('repo-layout drive paths are now flagged', () => {
  assert.ok(findLeaks('docs/notes.md', 'repo lives at K:\\Project\\1-Active-Projects\\TodoList\\pickdone').length)
  assert.ok(findLeaks('docs/notes.md', 'worktree: X:/Project/todo/main.js').length)
  assert.ok(findLeaks('docs/notes.md', 'file:///k:/project/1-active-projects/todolist/pickdone').length)
})

test('pre-existing rule coverage is unchanged', () => {
  assert.ok(findLeaks('docs/notes.md', 'C:\\Users\\dev\\AppData\\Roaming\\app').length)
  assert.ok(findLeaks('docs/notes.md', 'D:\\PickDone\\PickDone.exe').length)
  assert.equal(findLeaks('docs/notes.md', 'const path = process.env.APPDATA').length, 0)
})

test('registered evidence docs are waived for the machine-path rule only', () => {
  const evidence = 'docs/AI-CONVERGENCE-MASTER-PLAN.md'
  assert.equal(findLeaks(evidence, 'repo table: K:/Project/1-Active-Projects/TodoList').length, 0)
  // the waiver is narrow: same content under any other name is still flagged
  assert.ok(findLeaks('docs/other.md', 'repo table: K:/Project/1-Active-Projects/TodoList').length)
  // the waiver covers only the machine-path rule — other rules still inspect the file
  assert.ok(findLeaks(evidence, 'contact ops@192.168.8.7 echo ok').length)
})
