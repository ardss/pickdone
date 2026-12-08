/**
 * cli/check-environment-boundary.mjs: the machine-specific Windows path rule matches ANY real
 * first directory segment after the drive letter (not just an enumerated few), so repo-layout
 * paths like K:\Project\1-Active-Projects\... are flagged. A narrow registered waiver keeps the
 * committed evidence docs green for that rule only; the pre-existing rules are unchanged.
 * Pure exported findLeaks calls; no fixture tree.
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
