import crypto from 'node:crypto'
import http from 'node:http'
import { test, expect } from '@playwright/test'
import {
  launchPickDone,
  makeIsolatedDir,
  seedIsolatedProfile,
  removeDirWithRetry,
  gotoView,
  dbCall,
  dispatchStore,
  createTaskViaQuickAdd
} from './fixtures/electron.mjs'

async function openEditFor (page, name) {
  await gotoView(page, '#/todo-list/today', '.qa-input')
  await page.evaluate(async () => {
    await window.appUI.$store.dispatch('ui/closeEditCleanup')
  })
  await expect(page.locator('.edit-panel')).toHaveCount(0)
  await page.locator('.td-item').filter({ hasText: name }).first().click()
  await expect(page.locator('.edit-panel')).toBeVisible()
}

async function expandWorkSection (page, { advanced = false } = {}) {
  const sec = page.locator('.edit-panel .ep-work-section')
  await expect(sec).toBeVisible()
  if (await sec.locator('.ep-work-body').count() === 0) {
    await sec.locator('.ep-work-head').click()
    await expect(sec.locator('.ep-work-body')).toBeVisible()
  }
  if (advanced) {
    const details = sec.locator('.ep-work-advanced')
    const isOpen = await details.evaluate(el => Boolean(el.open))
    if (!isOpen) {
      await sec.locator('.ep-work-advanced__summary').click()
      await expect.poll(() => details.evaluate(el => Boolean(el.open))).toBe(true)
    }
    await expect(sec.locator('[data-block="source-form"]')).toBeVisible()
  }
  return sec
}

function postJson (port, pathName, headers, bodyObj) {
  const body = JSON.stringify(bodyObj)
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathName,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...headers
      }
    }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: data }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

test.describe('Work Episodes, SourceRefs, Copy Handoff, and Capture Door', () => {
  test('episode gate, CRUD, source link/unlink/relink-reuse/delete, Copy Handoff, and restart persistence', async () => {
    const sharedDir = makeIsolatedDir('pd20-ep')
    seedIsolatedProfile(sharedDir, { pinLocale: true })
    let app1 = null
    let app2 = null
    try {
      app1 = await launchPickDone({ name: 'ep-1', userDataDir: sharedDir })
      const { page } = app1

      // 1. Default promoted gate: workEpisode is ON by default; explicit false hides it
      const gateTask = 'Work episode gate task'
      await gotoView(page, '#/todo-list/today', '.qa-input')
      await createTaskViaQuickAdd(page, gateTask)
      await openEditFor(page, gateTask)

      expect(await page.evaluate(() => window.appUI.$store.state.settings.workEpisode)).toBe(true)
      await expect(page.locator('.edit-panel .ep-work-section')).toBeVisible()

      await dispatchStore(page, 'settings/update', { workEpisode: false })
      await expect(page.locator('.edit-panel .ep-work-section')).toHaveCount(0)

      await dispatchStore(page, 'settings/update', { workEpisode: true })
      await expect(page.locator('.edit-panel .ep-work-section')).toBeVisible()

      // 2. Episode CRUD: create -> edit preserves id & startedAt -> create 2nd -> delete 2nd
      const epTask = 'Work episode CRUD task'
      await createTaskViaQuickAdd(page, epTask)
      let epTaskId = null
      await expect.poll(async () => {
        const rows = await dbCall(page, 'queryTodos', { deleted: 0 })
        epTaskId = rows.find(r => r.taskContent === epTask)?.taskId || null
        return Boolean(epTaskId)
      }).toBe(true)

      await openEditFor(page, epTask)
      const sec = await expandWorkSection(page, { advanced: true })

      const goal1 = 'Ship the vertical slice'
      const outcome1 = 'Slice merged and gated'
      const next1 = 'Run the live journey suite'
      const goal1b = 'Ship the vertical slice (revised)'

      await sec.locator('[data-input="new-goal"]').fill(goal1)
      await sec.locator('[data-input="outcome"]').fill(outcome1)
      await sec.locator('[data-input="next-action"]').fill(next1)
      await sec.locator('.ep-work-save-episode').click()
      await expect(sec.locator('[data-state="episode"]')).toHaveText('Saved')

      let eps1 = null
      await expect.poll(async () => {
        eps1 = await dbCall(page, 'queryEpisodesByTask', epTaskId)
        return eps1?.length || 0
      }).toBe(1)
      expect(eps1[0].summary).toContain(`goal: ${goal1}`)
      expect(eps1[0].summary).toContain(`outcome: ${outcome1}`)
      expect(eps1[0].summary).toContain(`nextAction: ${next1}`)
      await expect(sec.locator('[data-block="history"] .ep-work-row').first()).toContainText(goal1)
      await expect(sec.locator('[data-block="current"] .ep-work-text')).toContainText(goal1)

      const id1 = eps1[0].episodeId
      const started1 = eps1[0].startedAt

      // Edit preserves episodeId & startedAt
      await sec.locator(`[data-episode-id="${id1}"] .ep-work-edit`).click()
      await expect(sec.locator('[data-input="edit-goal"]')).toHaveValue(goal1)
      await sec.locator('[data-input="edit-goal"]').fill(goal1b)
      await sec.locator('.ep-work-save-episode').click()

      await expect.poll(async () => {
        const eps = await dbCall(page, 'queryEpisodesByTask', epTaskId)
        return eps.length === 1 && eps[0].episodeId === id1 && eps[0].startedAt === started1 && eps[0].summary.includes(`goal: ${goal1b}`)
      }).toBe(true)

      // Add a 2nd episode and delete it
      await sec.locator('[data-input="new-goal"]').fill('Temporary round')
      await sec.locator('.ep-work-save-episode').click()
      let id2 = null
      await expect.poll(async () => {
        const eps = await dbCall(page, 'queryEpisodesByTask', epTaskId)
        id2 = eps.find(e => e.episodeId !== id1)?.episodeId || null
        return eps.length === 2 && Boolean(id2)
      }).toBe(true)

      await sec.locator(`[data-episode-id="${id2}"] .ep-work-del`).click()
      await expect.poll(async () => (await dbCall(page, 'queryEpisodesByTask', epTaskId)).length).toBe(1)

      // 3. SourceRef link -> L0 read-back -> unlink -> relink reuses sourceRefId -> Copy Handoff
      const extId = 'docs/e2e-source-notes.md'
      const srcTitle = 'Journey design notes'
      await sec.locator('[data-input="provider"]').selectOption('github')
      await sec.locator('[data-input="external-id"]').fill(extId)
      await sec.locator('[data-input="source-title"]').fill(srcTitle)
      await sec.locator('.ep-work-save-source').click()
      await expect(sec.locator('[data-state="source"]')).toHaveText('Saved')

      let srcs1 = null
      await expect.poll(async () => {
        srcs1 = await dbCall(page, 'querySourcesByTask', epTaskId)
        return srcs1?.length || 0
      }).toBe(1)
      expect(srcs1[0].canonicalUri).toBe(`github://${extId}`)
      expect(srcs1[0].level).toBe('L0')
      expect(srcs1[0].title).toBe(srcTitle)
      const originalRefId = srcs1[0].sourceRefId

      // Unlink then re-link same (provider, externalId) -> must reuse sourceRefId
      await sec.locator('.ep-work-unbind').first().click()
      await expect.poll(async () => (await dbCall(page, 'querySourcesByTask', epTaskId)).length).toBe(0)

      await sec.locator('[data-input="provider"]').selectOption('github')
      await sec.locator('[data-input="external-id"]').fill(extId)
      await sec.locator('[data-input="source-title"]').fill(srcTitle)
      await sec.locator('.ep-work-save-source').click()

      let srcs2 = null
      await expect.poll(async () => {
        srcs2 = await dbCall(page, 'querySourcesByTask', epTaskId)
        return srcs2?.length || 0
      }).toBe(1)
      expect(srcs2[0].sourceRefId).toBe(originalRefId)

      // 4. Copy Handoff button produces real markdown without [object Object]
      await page.bringToFront()
      await expect(sec.locator('.ep-work-copy')).toBeVisible()
      await sec.locator('.ep-work-copy').click()
      await expect(sec.locator('.ep-work-copy-state')).toHaveText('Copied to clipboard')
      const clip = await app1.app.evaluate(({ clipboard }) => clipboard.readText())
      expect(clip).not.toContain('[object Object]')
      expect(clip).toContain('# Handoff')
      expect(clip).toContain(epTask)
      expect(clip).toContain(`goal: ${goal1b}`)
      expect(clip).toContain(`outcome: ${outcome1}`)
      expect(clip).toContain(`nextAction: ${next1}`)
      expect(clip).toContain('[L0]')
      expect(clip).toContain(`github://${extId}`)

      // 5. Real process restart -> gate, episode, and linked source all render again
      await page.evaluate(() => window.appUI.$store.dispatch('ui/closeEditCleanup'))
      await app1.close({ keepDir: true })
      app1 = null

      app2 = await launchPickDone({ name: 'ep-2', userDataDir: sharedDir })
      expect(await app2.page.evaluate(() => window.appUI.$store.state.settings.workEpisode)).toBe(true)
      const epsAfter = await dbCall(app2.page, 'queryEpisodesByTask', epTaskId)
      expect(epsAfter.some(e => e.summary.includes(goal1b))).toBe(true)
      const srcsAfter = await dbCall(app2.page, 'querySourcesByTask', epTaskId)
      expect(srcsAfter.some(s => s.canonicalUri === `github://${extId}` && s.level === 'L0')).toBe(true)

      await openEditFor(app2.page, epTask)
      const sec2 = await expandWorkSection(app2.page, { advanced: true })
      await expect(sec2.locator('[data-block="history"] .ep-work-row').first()).toContainText(goal1b)
      await expect(sec2.locator('[data-block="resources"] .ep-work-row').first()).toContainText(srcTitle)

      // Delete source ref cleans joined read
      await sec2.locator('.ep-work-src-del').first().click()
      await expect.poll(async () => (await dbCall(app2.page, 'querySourcesByTask', epTaskId)).length).toBe(0)
      expect(app2.pageErrors).toEqual([])
    } finally {
      if (app1) await app1.close({ keepDir: true }).catch(() => {})
      if (app2) await app2.close({ keepDir: true }).catch(() => {})
      await removeDirWithRetry(sharedDir)
    }
  })

  test('capture HTTP door POST -> deep link #/todo-list/task/:id -> URL drop + repeat-drop dedupe', async () => {
    const secret = crypto.randomBytes(24).toString('hex')
    const ctx = await launchPickDone({
      name: 'capture',
      seedMeta: {
        _captureEndpointEnabled: '1',
        _captureEndpointSecret: secret
      }
    })
    try {
      const { page } = ctx
      // Wait for main capture server to record its bound port in SQLite meta
      let port = 0
      await expect.poll(async () => {
        const raw = await dbCall(page, 'getMeta', '_captureEndpointPort')
        port = Number(raw) || 0
        return port
      }).toBeGreaterThan(0)

      // 1. POST /capture over real loopback HTTP with X-PickDone-Key
      const fp = 'dl' + crypto.randomBytes(6).toString('hex')
      const res = await postJson(port, '/capture', { 'X-PickDone-Key': secret }, {
        content: 'Captured deep-link task',
        dedupeFingerprint: fp
      })
      expect(res.status).toBe(201)
      const { taskId } = JSON.parse(res.body)
      expect(taskId).toBeTruthy()

      // 2. Deep link #/todo-list/task/:id opens EditPanel on that exact captured task
      await gotoView(page, `#/todo-list/task/${taskId}`, '.edit-panel')
      await expect.poll(() => page.evaluate(() => {
        const panel = document.querySelector('.edit-panel')
        if (!panel) return ''
        const vals = [...panel.querySelectorAll('input, textarea')].map(i => String(i.value))
        return vals.join('\n') + '\n' + panel.textContent
      })).toContain('Captured deep-link task')

      // 3. Browser URL drop creates inbox task + SourceRef
      const dropUrl = 'https://example.com/pd20-drop?utm_source=drag'
      const dropResult = await page.evaluate(url => new Promise(resolve => {
        const onOk = e => resolve({ ok: true, taskId: e.detail?.taskId })
        const onErr = e => resolve({ ok: false, url: e.detail?.url })
        window.addEventListener('pd-capture-drop', onOk, { once: true })
        window.addEventListener('pd-capture-drop-error', onErr, { once: true })
        const dt = new DataTransfer()
        dt.setData('text/uri-list', url)
        window.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }))
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
        setTimeout(() => resolve({ ok: false, timeout: true }), 5000)
      }), dropUrl)
      expect(dropResult.ok).toBe(true)

      let dropTaskId = null
      await expect.poll(async () => {
        const rows = await dbCall(page, 'queryTodos', { deleted: 0 })
        dropTaskId = rows.find(r => r.taskContent.includes('pd20-drop'))?.taskId || null
        return Boolean(dropTaskId)
      }).toBe(true)

      await expect.poll(async () => {
        const srcs = await dbCall(page, 'querySourcesByTask', dropTaskId)
        return JSON.stringify(srcs)
      }).toContain('https://example.com/pd20-drop')

      // 4. Repeat drop of the SAME URL must dedupe via meta index (duplicate: true, still 1 task)
      const repeatResult = await page.evaluate(url => new Promise(resolve => {
        const onOk = e => resolve({ ok: true, taskId: e.detail?.taskId, duplicate: e.detail?.duplicate })
        window.addEventListener('pd-capture-drop', onOk, { once: true })
        const dt = new DataTransfer()
        dt.setData('text/uri-list', url)
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
        setTimeout(() => resolve({ ok: false, timeout: true }), 5000)
      }), dropUrl)
      expect(repeatResult.ok).toBe(true)
      expect(repeatResult.duplicate).toBe(true)

      const matching = (await dbCall(page, 'queryTodos', { deleted: 0 }))
        .filter(r => r.taskContent.includes('pd20-drop'))
      expect(matching).toHaveLength(1)
      expect(ctx.pageErrors).toEqual([])
    } finally {
      await ctx.close()
    }
  })
})
