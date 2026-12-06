import { createRequire } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
const scheduler = require('../../../src/main/scheduler.js')

test('scheduler: duplicate reminder offsets and reminderExtra timestamps clear prior timer before overwriting', async () => {
  scheduler._clearStateForTest()
  const fired = []
  scheduler.setFireForTest((t, o) => {
    fired.push(`${t.taskId}:${o || 0}`)
    return true
  })

  const soon = Date.now() + 45
  const extraTs = Date.now() + 50
  const todo = {
    taskId: 'dup-timer-task',
    title: 'Duplicate key test',
    reminderTime: soon,
    reminderOffsets: [0, 0],
    reminderExtra: [extraTs, extraTs],
    complete: false,
    delete: false
  }

  scheduler.scheduleOne(todo)
  // Marking complete/deleted invokes cancel(todo.taskId) inside scheduleOne
  scheduler.scheduleOne({ ...todo, complete: true })

  await new Promise(resolve => setTimeout(resolve, 110))
  assert.deepEqual(fired, [], 'cancelling task must leave no orphaned phantom timers')
  scheduler._clearStateForTest()
})
