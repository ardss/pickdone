import { test, expect } from '@playwright/test'
import {
  launchPickDone,
  makeIsolatedDir,
  seedIsolatedProfile,
  removeDirWithRetry,
  gotoView,
  dbCall
} from './fixtures/electron.mjs'

// Valid 1x1 red PNG
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'

async function seedTodayTask (page, content) {
  return await page.evaluate(async text => {
    const s = window.appUI.$store
    const t = await s.dispatch('todo/addTodo', {
      todoContent: text,
      todoDescription: '',
      todoDate: new Date().setHours(0, 0, 0, 0),
      todoReminderTime: 0,
      todoDifficultyLevel: 0
    })
    await s.dispatch('todo/computeViews')
    return t
  }, content)
}

async function openEditPanelFor (page, name) {
  await gotoView(page, '#/todo-list/today', '.qa-input')
  const row = page.locator('.td-item').filter({ hasText: name }).first()
  await expect(row).toBeVisible()
  await row.click()
  await expect(page.locator('.edit-panel')).toBeVisible()
}

test.describe('Attachment images (paste, non-ASCII decode, broken fallback)', () => {
  test('paste PNG into EditPanel persists local:/// URL, decodes cleanly, and survives restart', async () => {
    const sharedDir = makeIsolatedDir('att-paste')
    seedIsolatedProfile(sharedDir, { pinLocale: true })
    const taskName = 'Paste PNG E2E task'
    let app1 = null
    let app2 = null
    try {
      app1 = await launchPickDone({ name: 'att-1', userDataDir: sharedDir })
      const seeded = await seedTodayTask(app1.page, taskName)
      expect(seeded?.taskId).toBeTruthy()
      await openEditPanelFor(app1.page, taskName)

      // Dispatch a real ClipboardEvent with a PNG File onto the description textarea
      const pasted = await app1.page.evaluate(b64 => {
        const ta = document.querySelector('.edit-panel .ep-desc textarea') || document.querySelector('.edit-panel .ep-desc')
        if (!ta) return false
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
        const file = new File([bytes], 'paste-journey.png', { type: 'image/png' })
        const dt = new DataTransfer()
        dt.items.add(file)
        ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
        return true
      }, PNG_B64)
      expect(pasted).toBe(true)

      // Durable DB row must carry path-form local:/// entry
      let persistedRow = null
      await expect.poll(async () => {
        const rows = await dbCall(app1.page, 'queryTodos', { deleted: 0 })
        const r = rows.find(x => x.taskId === seeded.taskId)
        if (r && r.image && r.image.includes('local:///') && r.image.includes('paste-journey')) {
          persistedRow = r
          return true
        }
        return false
      }).toBe(true)

      const entries = JSON.parse(persistedRow.image)
      expect(entries.some(e => typeof e?.url === 'string' && e.url.startsWith('local:///'))).toBe(true)

      // Rendered <img> decodes cleanly
      await expect.poll(() => app1.page.evaluate(() => {
        const img = document.querySelector('.edit-panel .ep-imgs img')
        return img ? { complete: img.complete, w: img.naturalWidth, broken: img.classList.contains('ep-img-broken') } : null
      })).toEqual({ complete: true, w: 1, broken: false })

      // Survives full process restart
      await app1.close({ keepDir: true })
      app1 = null

      app2 = await launchPickDone({ name: 'att-2', userDataDir: sharedDir })
      await openEditPanelFor(app2.page, taskName)
      await expect.poll(() => app2.page.evaluate(() => {
        const img = document.querySelector('.edit-panel .ep-imgs img')
        return img ? { complete: img.complete, w: img.naturalWidth, broken: img.classList.contains('ep-img-broken') } : null
      })).toEqual({ complete: true, w: 1, broken: false })
      expect(app2.pageErrors).toEqual([])
    } finally {
      if (app1) await app1.close({ keepDir: true }).catch(() => {})
      if (app2) await app2.close({ keepDir: true }).catch(() => {})
      await removeDirWithRetry(sharedDir)
    }
  })

  test('Chinese filename IPC upload decodes and broken local:/// renders .ep-img-broken', async () => {
    const ctx = await launchPickDone({ name: 'att-cjk' })
    try {
      const { page } = ctx
      const cjkTask = 'CJK attachment task'
      const cjkFile = '中文截图 测试.png'
      const seeded = await seedTodayTask(page, cjkTask)
      expect(seeded?.taskId).toBeTruthy()

      const res = await page.evaluate(async ({ taskId, name, b64 }) => {
        const up = await window.todoAPI.uploadAttachment({ taskId, name, dataBase64: b64, type: 'image/png' })
        const s = window.appUI.$store
        await s.dispatch('todo/updateTodoFields', {
          taskId,
          patch: { image: JSON.stringify([{ url: up.url, name, size: up.size }]) }
        })
        await s.dispatch('todo/computeViews')
        return up
      }, { taskId: seeded.taskId, name: cjkFile, b64: PNG_B64 })

      expect(res.url.startsWith('local:///')).toBe(true)
      expect(res.url).toContain(encodeURIComponent(cjkFile))

      await openEditPanelFor(page, cjkTask)
      await expect.poll(() => page.evaluate(() => {
        const img = document.querySelector('.edit-panel .ep-imgs img')
        return img ? { complete: img.complete, w: img.naturalWidth, broken: img.classList.contains('ep-img-broken') } : null
      })).toEqual({ complete: true, w: 1, broken: false })

      // Close edit panel cleanly, seed broken local:/// url on a second task, verify visible .ep-img-broken placeholder
      await page.evaluate(() => window.appUI.$store.commit('ui/closeEdit'))
      const brokenTask = 'Broken attachment task'
      const ghost = await seedTodayTask(page, brokenTask)
      await page.evaluate(async taskId => {
        const s = window.appUI.$store
        await s.dispatch('todo/updateTodoFields', {
          taskId,
          patch: { image: JSON.stringify([{ url: 'local:///ghost-missing-file.png', name: 'ghost-missing-file.png', size: 1 }]) }
        })
        await s.dispatch('todo/computeViews')
      }, ghost.taskId)

      await openEditPanelFor(page, brokenTask)
      await expect.poll(() => page.evaluate(() => {
        const img = document.querySelector('.edit-panel .ep-imgs img')
        return img ? img.classList.contains('ep-img-broken') : false
      })).toBe(true)

      expect(ctx.pageErrors).toEqual([])
    } finally {
      await ctx.close()
    }
  })
})
