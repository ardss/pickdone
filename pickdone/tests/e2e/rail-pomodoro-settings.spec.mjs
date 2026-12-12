import { test, expect } from '@playwright/test'
import {
  launchPickDone,
  gotoView,
  dbCall,
  dispatchStore,
  waitForSettingsInDb
} from './fixtures/electron.mjs'

function localMidnightMs (offsetDays = 0) {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + offsetDays)
  return d.getTime()
}

function localDayKey (ts = Date.now()) {
  const d = new Date(ts)
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

test.describe('DayRail, Focus Statistics, and Settings', () => {
  let ctx

  test.beforeEach(async () => {
    ctx = await launchPickDone({ name: 'rail-stats', viewport: { width: 1280, height: 800 } })
  })

  test.afterEach(async () => {
    if (ctx) {
      expect(ctx.pageErrors).toEqual([])
      await ctx.close()
      ctx = null
    }
  })

  test('DayRail overload badge excludes overdue tasks and activates once today planned load exceeds threshold', async () => {
    const { page } = ctx
    const t0 = localMidnightMs(0)
    const oldDay = localMidnightMs(-10)
    const now = Date.now()

    // Seed 30 overdue incomplete tasks + 2 today tasks with estimates 2 and 3 (planned = 5 <= 10)
    const initialRows = [
      { taskId: 'jr8_a1', taskContent: 'jr8_a1', todoTime: t0, dayStart: t0, createTime: now, updateTime: now, complete: false, delete: false },
      { taskId: 'jr8_a2', taskContent: 'jr8_a2', todoTime: t0, dayStart: t0, createTime: now, updateTime: now, complete: false, delete: false },
      ...Array.from({ length: 30 }, (_, i) => ({
        taskId: `jr8_od_${i}`, taskContent: `jr8_od_${i}`, todoTime: oldDay, dayStart: oldDay,
        createTime: oldDay, updateTime: oldDay, complete: false, delete: false
      }))
    ]
    await dbCall(page, 'upsertMany', initialRows)
    await dbCall(page, 'setMeta', ['tomatoEstimateState:jr8_a1', '2'])
    await dbCall(page, 'setMeta', ['tomatoEstimateState:jr8_a2', '3'])
    await page.evaluate(ts => {
      localStorage.setItem('tomatoEstimateState', JSON.stringify({ jr8_a1: 2, jr8_a2: 3 }))
      localStorage.setItem('tomatoEstimateStateAt', String(ts))
    }, now)
    await dispatchStore(page, 'todo/init')

    await gotoView(page, '#/todo-list/today', '.day-rail')
    await expect.poll(() => page.evaluate(() => {
      const v = window.appUI.$store.getters['todo/views'] || {}
      return (v.todayTodoList || []).length
    })).toBe(2)

    // 5 planned <= 10 threshold -> overload badge must NOT appear despite 30 overdue tasks
    await expect(page.locator('.day-rail .dr-load-warn')).toHaveCount(0)

    // Add 6 more today tasks estimated at 1 each -> planned = 11 > 10 -> badge appears as 11/10
    const extraRows = Array.from({ length: 6 }, (_, i) => ({
      taskId: `jr8_b${i}`, taskContent: `jr8_b${i}`, todoTime: t0, dayStart: t0,
      createTime: now, updateTime: now, complete: false, delete: false
    }))
    await dbCall(page, 'upsertMany', extraRows)
    for (let i = 0; i < 6; i++) {
      await dbCall(page, 'setMeta', [`tomatoEstimateState:jr8_b${i}`, '1'])
    }
    await page.evaluate(ts => {
      const cur = JSON.parse(localStorage.getItem('tomatoEstimateState') || '{}')
      for (let i = 0; i < 6; i++) cur[`jr8_b${i}`] = 1
      localStorage.setItem('tomatoEstimateState', JSON.stringify(cur))
      localStorage.setItem('tomatoEstimateStateAt', String(ts))
    }, Date.now())
    await dispatchStore(page, 'todo/init')

    await expect(page.locator('.day-rail .dr-load-warn')).toContainText(/11\s*\/\s*10/)
  })

  test('timeline plan chip: drag task onto 09:00 slot -> remove via X -> Undo restores DOM and DB', async () => {
    const { page } = ctx
    const taskId = 'jr9_chip'
    const t0 = localMidnightMs(0)
    const now = Date.now()

    await dbCall(page, 'upsertMany', [{
      taskId, taskContent: taskId, todoTime: t0, dayStart: t0,
      createTime: now, updateTime: now, complete: false, delete: false
    }])
    await dispatchStore(page, 'todo/init')
    await gotoView(page, '#/todo-list/today', '.day-rail .dr-slot[data-vrange="540:60"]')

    // Deliver drag-drop carrying taskId onto the 09:00 slot (540 min)
    await page.evaluate(id => {
      const dt = new DataTransfer()
      dt.setData('text/plain', id)
      const slot = document.querySelector('.day-rail .dr-slot[data-vrange="540:60"]')
      slot.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
      slot.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
    }, taskId)

    const slot = page.locator('.day-rail .dr-slot[data-vrange="540:60"]')
    const chip = slot.locator('.dr-plan')
    await expect(chip.locator('.dr-plan-name')).toContainText(taskId)

    // Verify durable plan_chips row
    const todayKey = localDayKey()
    await expect.poll(async () => {
      const rows = await dbCall(page, 'planAll', [])
      const hit = rows.find(r => r.taskId === taskId)
      return hit ? `${hit.day}/${hit.mm}` : null
    }).toBe(`${todayKey}/09:00`)

    // Remove via chip X -> leaves DOM -> click Undo link inside toast
    await chip.locator('.dr-plan-x').click()
    await expect(chip).toHaveCount(0)

    const undoLink = page.locator('.el-message a[role="button"]').first()
    await expect(undoLink).toBeVisible()
    await undoLink.click()

    await expect(chip.locator('.dr-plan-name')).toContainText(taskId)
    await expect.poll(async () => {
      const rows = await dbCall(page, 'planAll', [])
      return rows.some(r => r.taskId === taskId)
    }).toBe(true)
  })

  test('statistics page reflects seeded 90m focus ledger, renders 182 heatmap cells + charts, and supports dark mode', async () => {
    const { page } = ctx
    const end = Date.now() - 10 * 60_000
    const dk = localDayKey(end)
    await dbCall(page, 'tomatoAppendMany', [
      { tomatoId: 'tmt_jr10_a', endTime: end, focus: '', focusTaskId: null, focusDuration: 30, rest: 0, restDuration: 0, succeed: 1, manual: 1, status: 'local', dateKey: dk },
      { tomatoId: 'tmt_jr10_b', endTime: end, focus: '', focusTaskId: null, focusDuration: 60, rest: 0, restDuration: 0, succeed: 1, manual: 1, status: 'local', dateKey: dk }
    ])
    await dispatchStore(page, 'tomato/recordsReload')

    await gotoView(page, '#/todo-list/statistics', '.stat-page')
    await expect(page.locator('.stat-page .stat-view-tab')).toHaveCount(2)
    await expect(page.locator('.stat-page [role="tablist"]')).toBeVisible()
    expect(await page.locator('.stat-page button.mini').count()).toBeGreaterThanOrEqual(2)
    await expect(page.locator('.qa-input')).toHaveCount(0)
    await expect(page.locator('.tomato-bar')).toHaveCount(1)

    // Focus-time KPI shows >= 90 min
    await expect.poll(async () => {
      const values = await page.locator('.stat-page .kpi-tile__value').allTextContents()
      const minVal = values.find(v => /min$/i.test(v.trim()))
      return minVal ? parseInt(minVal.trim(), 10) : 0
    }).toBeGreaterThanOrEqual(90)

    // 182 heatmap cells (26 weeks * 7 days) + non-empty Chart.js canvases
    await expect(page.locator('.hm-grid .hm-cell')).toHaveCount(182)
    await expect.poll(() => page.evaluate(() => {
      const canvases = [...document.querySelectorAll('.stat-page canvas')]
      return canvases.length > 0 && canvases.every(c => c.width > 0)
    })).toBe(true)

    // Dark theme applies a genuinely dark background to the statistics surface
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    await expect.poll(() => page.evaluate(() => {
      const bg = getComputedStyle(document.querySelector('.stat-page')).backgroundColor || ''
      const nums = (bg.match(/\d+/g) || []).map(Number)
      return nums.length >= 3 ? nums[0] + nums[1] + nums[2] : 999
    })).toBeLessThan(200)
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  })

  test('settings modal tabs highlight cleanly and developer-mode toggle persists across reload', async () => {
    const { page } = ctx
    const origDev = await page.evaluate(() => Boolean(window.appUI.$store.state.settings.developerMode))

    // Open settings modal via sidebar gear
    await page.locator('.sn-account-gear:not(.sn-account-trash)').click()
    const modal = page.locator('.modal--settings')
    await expect(modal).toBeVisible()

    // Tab switching marks exactly one active tab
    const tabs = modal.locator('.settings-nav__item[role="tab"]')
    const tabCount = await tabs.count()
    expect(tabCount).toBeGreaterThanOrEqual(4)
    await tabs.nth(1).click()
    await expect(modal.locator('.settings-nav__item[role="tab"].active, .settings-nav__item[role="tab"][aria-selected="true"]')).toHaveCount(1)
    await tabs.nth(0).click()

    // Flip developer-mode switch by its i18n-resolved label
    const devLabel = await page.evaluate(() => document.querySelector('#app').__vue_app__.config.globalProperties.$t('statsE.SettingsModal.sDev'))
    const devRow = modal.locator('.form-item').filter({ has: page.locator('.form-item__label', { hasText: devLabel }) })
    await devRow.locator('.el-switch').click()

    await expect.poll(() => page.evaluate(() => window.appUI.$store.state.settings.developerMode))
      .toBe(!origDev)
    await waitForSettingsInDb(page, s => s.developerMode === !origDev)

    // Close modal
    await modal.locator('.modal__close, .settings-header__close').first().click()
    await expect(modal).toHaveCount(0)

    // Reload page and confirm persistence in both store and rendered switch
    await page.reload()
    await page.waitForFunction(() => Boolean(window.appUI?.$store && document.querySelectorAll('.sn-nav-item').length >= 4))
    await expect.poll(() => page.evaluate(() => window.appUI.$store.state.settings.developerMode))
      .toBe(!origDev)

    await page.locator('.sn-account-gear:not(.sn-account-trash)').click()
    await expect(modal).toBeVisible()
    const devSwitchAfter = modal.locator('.form-item')
      .filter({ has: page.locator('.form-item__label', { hasText: devLabel }) })
      .locator('.el-switch')
    if (!origDev) {
      await expect(devSwitchAfter).toHaveClass(/\bis-checked\b/)
    } else {
      await expect(devSwitchAfter).not.toHaveClass(/\bis-checked\b/)
    }
  })
})
