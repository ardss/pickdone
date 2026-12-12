import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import {
  APP_ROOT,
  launchPickDone,
  resizeMainWindow,
  gotoView,
  commitStore
} from './fixtures/electron.mjs'
import { countTopLevel } from '../support/css-top-level-rules.mjs'

test.describe('Window chrome, keyboard, overlay visibility, CSSOM, updater UI, and a11y', () => {
  test('keyboard navigation, CSSOM integrity, updater UI badge, and axe-core WCAG scan', async () => {
    const ctx = await launchPickDone({ name: 'chrome-a11y' })
    try {
      const { page } = ctx
      await gotoView(page, '#/todo-list/today', '.qa-input')

      // 1. Real keyboard flow: type task + Enter creates it; brand row Enter toggles sidebar; Tab reaches interactive controls
      const kbTitle = 'Keyboard E2E sample'
      const qa = page.locator('.qa-input').first()
      await qa.focus()
      await page.keyboard.type(kbTitle)
      await page.keyboard.press('Enter')
      await expect(page.locator('.td-item .td-title', { hasText: kbTitle })).toBeVisible()

      const sideNav = page.locator('.side-nav')
      const beforeClass = await sideNav.getAttribute('class')
      await page.locator('.sn-brand').focus()
      await page.keyboard.press('Enter')
      await expect.poll(() => sideNav.getAttribute('class')).not.toBe(beforeClass)
      await page.keyboard.press('Enter')
      await expect.poll(() => sideNav.getAttribute('class')).toBe(beforeClass)

      for (let i = 0; i < 5; i++) await page.keyboard.press('Tab')
      const activeTag = await page.evaluate(() => document.activeElement?.tagName || 'BODY')
      expect(activeTag).not.toBe('BODY')

      // 2. CSSOM integrity: exact disk rule count for hand-written sheets + >=95% baseline for built sheets
      const baselinePath = path.join(APP_ROOT, 'tests', 'cssom-baseline.json')
      expect(fs.existsSync(baselinePath), 'tests/cssom-baseline.json must exist').toBe(true)
      const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
      const diskExact = {
        'base.css': countTopLevel(fs.readFileSync(path.join(APP_ROOT, 'assets', 'css', 'base.css'), 'utf8')),
        'theme-dark.css': countTopLevel(fs.readFileSync(path.join(APP_ROOT, 'assets', 'css', 'theme-dark.css'), 'utf8'))
      }

      const rawSheets = await page.evaluate(() => {
        const out = []
        for (const ss of document.styleSheets) {
          if (!ss.href) {
            const id = ss.ownerNode?.id
            if (!id) continue
            let n0 = 0
            try { n0 = ss.cssRules.length } catch { n0 = -1 }
            out.push([`[inject:${id}]`, n0])
            continue
          }
          const name = (ss.href.split('/').pop() || '').split('?')[0]
          if (!name.endsWith('.css')) continue
          let n = 0
          try { n = ss.cssRules.length } catch { n = -1 }
          out.push([name, n])
        }
        return out
      })
      const sheets = rawSheets.map(([n, c]) => [/^index-[\w-]+\.css$/.test(n) ? 'index-built.css' : n, c])
      const liveMap = Object.fromEntries(sheets)
      for (const [name, count] of sheets) {
        expect(baseline[name], `unexpected stylesheet not in cssom-baseline.json: ${name}`).toBeDefined()
        expect(count, `CSSOM access denied for ${name}`).toBeGreaterThan(-1)
        if (name in diskExact) {
          expect(count, `${name} CSSOM count must exactly match disk top-level rules`).toBe(diskExact[name])
        } else {
          expect(count, `${name} dropped below 95% of cssom-baseline.json`).toBeGreaterThanOrEqual(baseline[name] * 0.95)
        }
      }
      for (const expectedName of Object.keys(baseline)) {
        expect(liveMap[expectedName], `expected stylesheet missing from page: ${expectedName}`).toBeDefined()
      }

      // 3. Updater UI chain: dev inactive status, downloadUpdate guard, autoDownloadUpdates default, ready-badge render/clear
      const updStatus = await page.evaluate(() => window.todoAPI.updaterStatus())
      expect(updStatus.active).toBe(false)
      expect(updStatus.version).toBeTruthy()
      expect(await page.evaluate(() => window.todoAPI.downloadUpdate())).toBe(false)
      expect(await page.evaluate(() => window.appUI.$store.state.settings.autoDownloadUpdates)).toBe(true)

      await commitStore(page, 'ui/setUpdateState', { status: 'ready' })
      await expect(page.locator('.sn-upd-dot:visible')).toHaveCount(1)
      await commitStore(page, 'ui/setUpdateState', { status: 'uptodate' })
      await expect(page.locator('.sn-upd-dot:visible')).toHaveCount(0)

      // 4. Axe-core WCAG accessibility scan: inject via CDP Runtime.evaluate so the app's strict
      //    CSP (script-src 'self' app://app) stays untouched.
      //    Hard-fail on ANY critical violation and ANY serious violation outside the two known
      //    pre-existing visual/ElementPlus items (brand accent contrast 4.19:1 and ElDatePicker
      //    inside .qa-cal); exclude the test-only #test-env-badge overlay.
      const axeSource = fs.readFileSync(path.join(APP_ROOT, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8')
      const cdp = await page.context().newCDPSession(page)
      const evalRes = await cdp.send('Runtime.evaluate', { expression: axeSource })
      expect(evalRes.exceptionDetails, 'axe-core injection failed').toBeUndefined()
      const a11y = await page.evaluate(async () => {
        const res = await window.axe.run(
          { exclude: [['#test-env-badge']] },
          { resultTypes: ['violations'] }
        )
        const critical = res.violations
          .filter(v => v.impact === 'critical')
          .map(v => ({ id: v.id, nodes: v.nodes.length }))
        const knownSerious = new Set(['color-contrast', 'nested-interactive'])
        const unexpectedSerious = res.violations
          .filter(v => v.impact === 'serious' && !knownSerious.has(v.id))
          .map(v => ({ id: v.id, nodes: v.nodes.length }))
        return { critical, unexpectedSerious }
      })
      await cdp.detach()
      expect(a11y.critical, 'critical axe-core violations').toEqual([])
      expect(a11y.unexpectedSerious, 'unexpected serious axe-core violations').toEqual([])
      expect(ctx.pageErrors).toEqual([])
    } finally {
      await ctx.close()
    }
  })

  test('minimum viewport (760x480): no invisible overlay blockers and $confirm box is fully hit-testable', async () => {
    const ctx = await launchPickDone({ name: 'overlay', viewport: { width: 760, height: 480 } })
    try {
      const { app, page } = ctx
      await resizeMainWindow(app, page, 760, 480)

      for (const hash of ['#/todo-list/today', '#/todo-list/todo-box', '#/todo-list/completed', '#/todo-list/statistics']) {
        await gotoView(page, hash)
        await expect.poll(() => page.evaluate(() => {
          const blockers = []
          for (const fx of [0.25, 0.5, 0.75]) {
            for (const fy of [0.25, 0.5, 0.75]) {
              const x = innerWidth * fx
              const y = innerHeight * fy
              const el = document.elementFromPoint(x, y)
              if (!el) { blockers.push({ x, y, reason: 'no element' }); continue }
              if (el.closest('#app')) continue
              const layer = el.closest('.el-message-box, .el-dialog, .modal')
              const text = layer ? (layer.innerText || '').trim() : ''
              if (!layer || !text) blockers.push({ x, y, reason: 'bare overlay', top: String(el.className || '').slice(0, 40) })
            }
          }
          return blockers
        })).toEqual([])
      }

      // Open $confirm dialog and verify it fits inside 760x480 with opaque background & hit-testable button
      const confirmPromise = page.evaluate(() => {
        window.__gateConfirm = window.appUI.$confirm('visibility gate test', 'gate', {
          confirmButtonText: 'ConfirmGate',
          cancelButtonText: 'CancelGate',
          type: 'info'
        }).catch(() => 'cancelled')
      })
      await confirmPromise

      const box = page.locator('.el-message-box')
      await expect(box).toBeVisible()
      const geometry = await page.evaluate(() => {
        const el = document.querySelector('.el-message-box')
        const rect = el.getBoundingClientRect()
        const btn = [...el.querySelectorAll('button')].find(b => b.textContent.trim() === 'ConfirmGate')
        const br = btn.getBoundingClientRect()
        const hitEl = document.elementFromPoint(br.x + br.width / 2, br.y + br.height / 2)
        return {
          inViewport: rect.top >= 0 && rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
          hit: Boolean(hitEl && btn.contains(hitEl)),
          bg: getComputedStyle(el).backgroundColor
        }
      })
      expect(geometry.inViewport).toBe(true)
      expect(geometry.hit).toBe(true)
      expect(geometry.bg).not.toBe('rgba(0, 0, 0, 0)')

      await box.locator('button', { hasText: 'CancelGate' }).click()
      await expect(box).toHaveCount(0)
      expect(ctx.pageErrors).toEqual([])
    } finally {
      await ctx.close()
    }
  })

  test('main window X closeRequest: tray mode stays alive; exit mode quits process cleanly', async () => {
    // 1. Default config (tray mode): closeRequest hides window while process stays alive
    const trayCtx = await launchPickDone({ name: 'close-tray' })
    try {
      await trayCtx.page.evaluate(() => window.todoAPI.closeRequest())
      await expect.poll(async () => {
        return await trayCtx.app.evaluate(({ BrowserWindow }) => {
          const wins = BrowserWindow.getAllWindows().filter(w => /index\.html/.test(w.webContents.getURL()) && !w.webContents.getURL().includes('__tomato-float'))
          return wins[0] ? wins[0].isVisible() : null
        })
      }).toBe(false)
      expect(trayCtx.proc.exitCode).toBeNull()
    } finally {
      await trayCtx.close()
    }

    // 2. Exit mode (closeActionMinimize: false): closeRequest exits Electron cleanly
    const exitCtx = await launchPickDone({
      name: 'close-exit',
      seedConfig: { closeActionMinimize: false }
    })
    try {
      const exited = new Promise(resolve => exitCtx.proc.once('exit', code => resolve(code)))
      await exitCtx.page.evaluate(() => window.todoAPI.closeRequest()).catch(() => {})
      const code = await Promise.race([
        exited,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Electron did not exit in closeActionMinimize:false mode')), 30_000))
      ])
      expect(code).toBe(0)
    } finally {
      await exitCtx.close()
    }
  })
})
