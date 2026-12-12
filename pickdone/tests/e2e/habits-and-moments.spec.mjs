import { test, expect } from '@playwright/test'
import { launchPickDone, gotoView, dbCall, dispatchStore } from './fixtures/electron.mjs'

function formatDayKey (ts) {
  const d = new Date(ts)
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

test.describe('Habits and countdown moments', () => {
  let ctx

  test.beforeEach(async () => {
    ctx = await launchPickDone({ name: 'habits' })
    await dispatchStore(ctx.page, 'settings/update', { showHabitModule: true })
  })

  test.afterEach(async () => {
    if (ctx) {
      expect(ctx.pageErrors).toEqual([])
      await ctx.close()
      ctx = null
    }
  })

  test('habit lifecycle: create -> check in today -> delete -> Undo restores habit AND check-in record', async () => {
    const { page } = ctx
    const name = 'Morning stretch E2E'
    await gotoView(page, '#/todo-list/habit', '.habit-add:not(.moment-add) .habit-add-input')

    const todayKey = await page.evaluate(() => {
      const ts = window.appUI.$store.state.todo.todayTimestamp
      const d = new Date(ts)
      const p = n => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
    })

    // Create habit via UI form
    await page.locator('.habit-add:not(.moment-add) .habit-add-input').first().fill(name)
    await page.locator('.habit-add:not(.moment-add) button.mini.primary').click()

    const card = page.locator('.habit-card').filter({ has: page.locator('.habit-name', { hasText: name }) })
    await expect(card).toBeVisible()

    // Check in today
    const checkBtn = card.locator('.habit-check')
    await checkBtn.click()
    await expect(checkBtn).toHaveClass(/\bon\b/)
    await expect(checkBtn).toHaveAttribute('aria-checked', 'true')
    await expect(card.locator('.habit-grid__cell').nth(29)).toHaveClass(/\bon\b/)
    await expect(card.locator('.habit-streak')).toContainText('1-day streak')
    await expect(page.locator('.habit-cal-day.today')).toHaveClass(/\bchecked\b/)

    // Durable DB meta row holds today's check-in
    await expect.poll(async () => {
      const raw = await dbCall(page, 'getMeta', 'db.habitsState')
      const blob = raw ? JSON.parse(raw) : null
      const h = (blob?.habits || []).find(x => x.name === name)
      return h?.records?.[todayKey] === true
    }).toBe(true)

    // Dismiss check-in toast so we don't click the wrong Undo link
    await page.evaluate(() => document.querySelectorAll('.el-message__closeBtn').forEach(b => b.click()))

    // Delete via UI -> confirm dialog
    await card.locator('.habit-del').click()
    const confirmBox = page.locator('.el-message-box')
    await expect(confirmBox).toBeVisible()
    await expect(confirmBox.locator('.el-message-box__message')).toContainText(name)
    await confirmBox.locator('.el-message-box__btns .el-button--primary').click()

    await expect(card).toHaveCount(0)
    await expect.poll(async () => {
      const raw = await dbCall(page, 'getMeta', 'db.habitsState')
      const blob = raw ? JSON.parse(raw) : null
      return !(blob?.habits || []).some(x => x.name === name)
    }).toBe(true)

    // Click Undo link inside delete toast (regression: sticky tombstone used to drop restored habit)
    const deleteToast = page.locator('.el-message').filter({ hasText: name }).filter({ hasText: /deleted/i })
    await deleteToast.locator('a', { hasText: /^Undo$/ }).click()

    await expect(card).toBeVisible()
    await expect(card.locator('.habit-check')).toHaveClass(/\bon\b/)
    await expect(card.locator('.habit-streak')).toContainText('1-day streak')
    await expect.poll(async () => {
      const raw = await dbCall(page, 'getMeta', 'db.habitsState')
      const blob = raw ? JSON.parse(raw) : null
      const h = (blob?.habits || []).find(x => x.name === name)
      return h?.records?.[todayKey] === true
    }).toBe(true)
  })

  test('countdown moment: create with future date -> delete -> Undo restores card and DB row', async () => {
    const { page } = ctx
    const name = 'Launch countdown E2E'
    await gotoView(page, '#/todo-list/habit', '.moment-add')

    const targetDate = await page.evaluate(() => {
      const ts = window.appUI.$store.state.todo.todayTimestamp
      const d = new Date(ts)
      d.setDate(d.getDate() + 10)
      const p = n => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
    })

    const sec = page.locator('.moment-add')
    await sec.locator('input.habit-add-input:not([type=date])').fill(name)
    await sec.locator('input[type=date]').fill(targetDate)
    await sec.locator('button.mini.primary').click()

    const item = page.locator('.moment-item').filter({ has: page.locator('.moment-name', { hasText: name }) })
    await expect(item).toBeVisible()
    await expect(item.locator('.moment-date')).toHaveText(targetDate)
    await expect(item.locator('.moment-days')).toHaveText('10 days left')

    // Delete + confirm
    await item.locator('button.mini.danger').click()
    await page.locator('.el-message-box__btns .el-button--primary').click()
    await expect(item).toHaveCount(0)

    // Undo restores card + remaining days + durable DB entry
    const deleteToast = page.locator('.el-message').filter({ hasText: name }).filter({ hasText: /deleted/i })
    await deleteToast.locator('a', { hasText: /^Undo$/ }).click()

    await expect(item).toBeVisible()
    await expect(item.locator('.moment-days')).toHaveText('10 days left')
    await expect.poll(async () => {
      const raw = await dbCall(page, 'getMeta', 'db.habitsState')
      const blob = raw ? JSON.parse(raw) : null
      return (blob?.moments || []).some(m => m.name === name && m.date === targetDate)
    }).toBe(true)
  })

  test('multi-day state: yesterday-only check-in keeps today open and streak at 1', async () => {
    const { page } = ctx
    const name = 'Yesterday only E2E'

    const yKey = await page.evaluate(habitName => {
      const st = window.appUI.$store
      st.commit('habits/addHabit', { name: habitName, frequency: { type: 'daily' } })
      const h = st.state.habits.habits.find(x => x.name === habitName)
      const d = new Date(st.state.todo.todayTimestamp)
      d.setDate(d.getDate() - 1)
      const p = n => String(n).padStart(2, '0')
      const key = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
      st.commit('habits/toggleCheck', { id: h.id, day: key })
      return key
    }, name)
    expect(yKey).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    await gotoView(page, '#/todo-list/habit', '.habit-card')
    const card = page.locator('.habit-card').filter({ has: page.locator('.habit-name', { hasText: name }) })
    await expect(card).toBeVisible()
    await expect(card.locator('.habit-check')).toHaveAttribute('aria-checked', 'false')
    await expect(card.locator('.habit-check')).not.toHaveClass(/\bon\b/)
    await expect(card.locator('.habit-streak')).toContainText('1-day streak')
    // 30-day grid: index 28 = yesterday (.on), index 29 = today (not .on)
    await expect(card.locator('.habit-grid__cell').nth(28)).toHaveClass(/\bon\b/)
    await expect(card.locator('.habit-grid__cell').nth(29)).not.toHaveClass(/\bon\b/)
    expect(formatDayKey(Date.now())).not.toBe(yKey)
  })
})
