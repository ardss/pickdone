import { test, expect } from '@playwright/test'
import {
  launchPickDone,
  makeIsolatedDir,
  seedIsolatedProfile,
  removeDirWithRetry,
  gotoView,
  dbCall,
  createTaskViaQuickAdd
} from './fixtures/electron.mjs'

function localMidnight (offsetDays = 0) {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + offsetDays)
  return d
}

test.describe('Core task journeys', () => {
  let ctx

  test.beforeEach(async () => {
    ctx = await launchPickDone({ name: 'core' })
  })

  test.afterEach(async () => {
    if (ctx) {
      expect(ctx.pageErrors, 'zero uncaught renderer pageerrors').toEqual([])
      await ctx.close()
      ctx = null
    }
  })

  test('shell layout, sidebar single-highlight, and calendar direct-create (+)', async () => {
    const { page } = ctx
    await expect(page.locator('.sn-nav-item')).toHaveCount(await page.locator('.sn-nav-item').count())
    expect(await page.locator('.sn-nav-item').count()).toBeGreaterThanOrEqual(4)
    await expect(page.locator('[aria-live="polite"]').first()).toBeAttached()
    await expect(page.locator('.qa-input')).toBeVisible()
    await expect(page.locator('.tomato-bar')).toHaveCount(1)

    // Sidebar single highlight on Todo box (regression: uncategorized highlight leak)
    await gotoView(page, '#/todo-list/todo-box')
    await expect.poll(async () => {
      return await page.locator('.sn-nav-item.active, .sn-cat-item.active').allTextContents()
    }).toEqual(['Todo box'])

    // Calendar "+" direct create: bare cell click does not create; "+" creates & opens EditPanel
    await gotoView(page, '#/todo-list/calendar', '.day-create-btn[data-create-date]')
    const plusBtn = page.locator('.day-create-btn[data-create-date]').first()
    const box = await plusBtn.boundingBox()
    expect(box).not.toBeNull()

    const beforeCount = (await dbCall(page, 'getAll', {})).filter(t => !t.delete).length
    // Bare click on empty cell away from "+" must not create
    await page.mouse.click(box.x + 40, box.y + 20)
    await expect.poll(async () => (await dbCall(page, 'getAll', {})).filter(t => !t.delete).length)
      .toBe(beforeCount)

    // Click "+" to create an unnamed task and open EditPanel
    await plusBtn.click()
    await expect.poll(async () => (await dbCall(page, 'getAll', {})).filter(t => !t.delete).length)
      .toBe(beforeCount + 1)
    await expect(page.locator('.ep-collapse-btn')).toBeVisible()
  })

  test('NL quick-add "meeting tomorrow 3pm" schedules tomorrow 15:00 with clean title', async () => {
    const { page } = ctx
    await gotoView(page, '#/todo-list/today', '.qa-input')

    const today0 = localMidnight(0).getTime()
    const tomorrow = localMidnight(1)
    const tomorrow0 = tomorrow.getTime()
    const tomorrow15 = tomorrow0 + 15 * 3600 * 1000
    const tomorrowDom = String(tomorrow.getDate())

    const qa = page.locator('.qa-input')
    await qa.click()
    await qa.fill('meeting tomorrow 3pm')

    // NL date chip promises tomorrow 15:00 before Enter
    await expect(page.locator('.qa-date-chip')).toContainText(/tomorrow\s*15:00/i)
    await qa.press('Enter')

    // DB truth: exact clean title scheduled on tomorrow 15:00 with reminder
    let row = null
    await expect.poll(async () => {
      const rows = await dbCall(page, 'queryTodos', { deleted: 0 })
      row = rows.find(r => r.taskContent === 'meeting' && r.dayStart === tomorrow0) || null
      return Boolean(row)
    }).toBe(true)

    expect(row.dayStart).toBe(tomorrow0)
    expect(row.dayStart).not.toBe(today0)
    expect(row.todoTime).toBe(tomorrow15)
    expect(row.reminderTime).toBeGreaterThan(0)

    // Slide the day strip forward until tomorrow's button is visible and select it
    const tomorrowBtn = page.locator('.ds-day').filter({ has: page.locator('.ds-num', { hasText: new RegExp(`^${tomorrowDom}$`) }) })
    for (let slide = 0; slide < 4; slide++) {
      if (await tomorrowBtn.count() > 0) break
      await page.locator('.ds-arrow').nth(1).click()
    }
    await tomorrowBtn.first().click()
    await expect(page.locator('.td-item .td-title', { hasText: /^meeting$/ })).toBeVisible()
  })

  test('add -> complete -> uncomplete -> soft-delete -> recycle-bin restore -> edit rename -> search', async () => {
    const { page } = ctx
    const name = 'Core journey task'
    const keyword = 'RenameKeyE2E'
    const renamed = `Renamed ${keyword}`

    await gotoView(page, '#/todo-list/today', '.qa-input')
    await createTaskViaQuickAdd(page, name)

    const taskRow = page.locator('.td-item').filter({ hasText: name })
    await expect(taskRow).toBeVisible()

    // Complete via checkbox
    await taskRow.locator('.td-check').click()
    await expect.poll(async () => {
      const rows = await dbCall(page, 'queryTodos', { deleted: 0 })
      return rows.find(r => r.taskContent === name)?.complete === true
    }).toBe(true)

    // Open folded completed group if needed and verify row lives inside it
    const completedGroup = page.locator('.tg-group').filter({ has: page.locator('.tg-head', { hasText: /completed/i }) })
    await expect(completedGroup).toBeVisible()
    const head = completedGroup.locator('.tg-head')
    if ((await head.getAttribute('aria-expanded')) === 'false') {
      await head.click()
    }
    await expect(completedGroup.locator('.td-item .td-title', { hasText: name })).toBeVisible()

    // Uncomplete via checkbox
    await completedGroup.locator('.td-item').filter({ hasText: name }).locator('.td-check').click()
    await expect.poll(async () => {
      const rows = await dbCall(page, 'queryTodos', { deleted: 0 })
      return rows.find(r => r.taskContent === name)?.complete === false
    }).toBe(true)
    await expect(completedGroup.locator('.td-item .td-title', { hasText: name })).toHaveCount(0)

    // Soft-delete -> verify in recycle bin -> restore via row button
    const createdRow = (await dbCall(page, 'queryTodos', { deleted: 0 })).find(r => r.taskContent === name)
    expect(createdRow).toBeTruthy()
    await page.evaluate(async taskId => {
      const s = window.appUI.$store
      const t = s.state.todo.todoList.find(x => x.taskId === taskId)
      await s.dispatch('todo/deleteTodo', t)
      await s.dispatch('todo/computeViews')
    }, createdRow.taskId)

    await expect.poll(async () => {
      const rows = await dbCall(page, 'queryTodos', { deleted: 1 })
      return rows.some(r => r.taskId === createdRow.taskId && r.delete === true)
    }).toBe(true)

    await gotoView(page, '#/todo-list/recycle-bin', '.recycle-page')
    const binItem = page.locator('.recycle-page .todo-box-list-item').filter({ hasText: name })
    await expect(binItem).toBeVisible()
    await binItem.locator('.btn-group .btn').first().click()

    await expect.poll(async () => {
      const rows = await dbCall(page, 'queryTodos', { deleted: 0 })
      return rows.some(r => r.taskId === createdRow.taskId && r.delete === false)
    }).toBe(true)

    // Back on Today -> open EditPanel -> rename -> close -> verify list + Search view
    await gotoView(page, '#/todo-list/today', '.qa-input')
    await page.locator('.td-item').filter({ hasText: name }).click()
    await expect(page.locator('.edit-panel')).toBeVisible()
    const titleTa = page.locator('.edit-panel .ep-title textarea')
    await titleTa.fill(renamed)
    await page.evaluate(async () => {
      if (typeof window.__editPanelFlushSave === 'function') await window.__editPanelFlushSave()
    })

    await expect.poll(async () => {
      const rows = await dbCall(page, 'queryTodos', { deleted: 0 })
      return rows.some(r => r.taskId === createdRow.taskId && r.taskContent === renamed)
    }).toBe(true)

    await page.keyboard.press('Escape')
    await expect(page.locator('.td-item .td-title', { hasText: renamed })).toBeVisible()

    // Search view finds renamed task by keyword
    await gotoView(page, '#/todo-list/search', '.main-nav-search__input')
    await page.locator('.main-nav-search__input').fill(keyword)
    await expect(page.locator('.result-list .td-item .td-title', { hasText: renamed })).toBeVisible()
  })

  test('tag filtering and view-mode switching (list / quadrant)', async () => {
    const { page } = ctx
    const tagTask = 'Tagged task #e2etag'
    await gotoView(page, '#/todo-list/today', '.qa-input')
    await createTaskViaQuickAdd(page, tagTask)

    await expect.poll(async () => {
      const rows = await dbCall(page, 'queryTodos', { deleted: 0 })
      return rows.some(r => r.taskContent.includes('Tagged task'))
    }).toBe(true)

    await gotoView(page, '#/todo-list/tag/e2etag')
    await expect(page.locator('.td-item .td-title', { hasText: /Tagged task/ })).toBeVisible()

    // Switch Today view mode via the real segmented control: quadrant -> card deck -> list
    await gotoView(page, '#/todo-list/today', '.pd-view-seg')
    await page.locator('.pd-view-seg button').nth(1).click()
    await expect.poll(() => page.evaluate(() => document.querySelector('.today-list')?.innerHTML.includes('matrix'))).toBe(true)
    await page.locator('.pd-view-seg button').nth(2).click()
    await expect(page.locator('.today-list .pd-day-deck, .today-list [class*=day-deck]').first()).toBeVisible()
    await page.locator('.pd-view-seg button').nth(0).click()
    await expect(page.locator('.today-list .td-groups').first()).toBeVisible()
  })
})

test('cross-process restart persistence preserves created and completed tasks', async () => {
  const sharedDir = makeIsolatedDir('restart')
  seedIsolatedProfile(sharedDir, { pinLocale: true })
  const title = 'Survives restart task'
  let app1 = null
  let app2 = null
  try {
    app1 = await launchPickDone({ name: 'restart-1', userDataDir: sharedDir })
    await gotoView(app1.page, '#/todo-list/today', '.qa-input')
    await createTaskViaQuickAdd(app1.page, title)
    await expect(app1.page.locator('.td-item .td-title', { hasText: title })).toBeVisible()

    // Complete it and verify persisted in SQLite before shutdown
    await app1.page.locator('.td-item').filter({ hasText: title }).locator('.td-check').click()
    await expect.poll(async () => {
      const rows = await dbCall(app1.page, 'queryTodos', { deleted: 0 })
      return rows.find(r => r.taskContent === title)?.complete === true
    }).toBe(true)

    await app1.close({ keepDir: true })
    app1 = null

    // Relaunch a brand-new Electron process pointing at the exact same userDataDir
    app2 = await launchPickDone({ name: 'restart-2', userDataDir: sharedDir })
    const rowsAfter = await dbCall(app2.page, 'queryTodos', { deleted: 0 })
    const found = rowsAfter.find(r => r.taskContent === title)
    expect(found).toBeTruthy()
    expect(found.complete).toBe(true)

    await gotoView(app2.page, '#/todo-list/completed')
    await expect(app2.page.locator('.td-item .td-title', { hasText: title })).toBeVisible()
    expect(app2.pageErrors).toEqual([])
  } finally {
    if (app1) await app1.close({ keepDir: true }).catch(() => {})
    if (app2) await app2.close({ keepDir: true }).catch(() => {})
    await removeDirWithRetry(sharedDir)
  }
})
