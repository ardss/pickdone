/**
 * End-to-end tests - drive the really running app via CDP (electron . --no-focus --remote-debugging-port=9333).
 * Covers user flows corresponding to real pre-release incidents: settings modal opening (unclosed template div incident),
 * tab underline alignment (EP nth-child(2)/last-child misalignment), and the quick-add full lifecycle.
 * The whole group SKIPs when the app has no debug port; the gate spawns its own instance via run-interactions-gated (eliminating skip=pass). Run: npm run test:e2e
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'

const CDP = process.env.TODO_CDP || 'http://127.0.0.1:9333'

// 隔离门:附着实例必须是隔离数据目录(启动时注入 TODO_USER_DATA_DIR,preload 暴露 isDataIsolated),
// 否则本组用例的增删改会落在真实用户库上。安全附着方式: npm run app:dev -- --remote-debugging-port=9333
let available = false
let isolated = false
try {
  const list = await (await fetch(CDP + '/json', { signal: AbortSignal.timeout(1500) })).json()
  const page = list.find(t => t.type === 'page' && !t.url.includes('__tomato-float'))
  available = !!page
  if (page) {
    const ws2 = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((res, rej) => { ws2.onopen = res; ws2.onerror = rej })
    const env = await new Promise(res => {
      ws2.onmessage = e => { const m = JSON.parse(e.data); if (m.id === 1) res(m.result?.result?.value) }
      ws2.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'JSON.stringify({iso: !!(window.todoAPI && window.todoAPI.isDataIsolated)})', returnByValue: true } }))
      setTimeout(() => res(null), 3000)
    })
    try { ws2.close() } catch {}
    try { isolated = JSON.parse(env).iso === true } catch { isolated = false }
  }
} catch { /* no debug port */ }

const sleep = ms => new Promise(r => setTimeout(r, ms))
const raceTimeout = (promise, ms, onTimeout) => {
  let timer
  const t = new Promise(resolve => { timer = setTimeout(() => resolve(onTimeout()), ms) })
  return Promise.race([promise, t]).finally(() => clearTimeout(timer))
}

// [signal-integrity 2026-10-25] positive-execution evidence: inside the shared pool the
// instance is GUARANTEED booted and data-isolated by the lane itself — a whole-group skip
// here means the environment handoff broke, and node:test would still exit 0 ("green with
// zero assertions ran"). Outside the pool (manual `npm run e2e`) skipping stays legitimate.
{
  const inPool = process.env.TODO_SHARED_CDP || process.env.TODO_CDP
  if (inPool && (!available || !isolated)) {
    console.error(`[e2e] ran inside the shared pool but the precondition failed (available=${available}, isolated=${isolated}) — skip=green is NOT acceptable evidence, failing loud`)
    process.exitCode = 1
  }
}

// Watchdog: WS handles keep the event loop alive; force-exit after 120s no matter what (results are already on stderr/stdout)
const watchdog = setTimeout(() => { console.error('E2E watchdog forced exit (counted as failure)'); try { ws?.close() } catch {} process.exit(1) }, 120000)
watchdog.unref?.()
process.on('exit', () => { try { ws?.close() } catch {} })

let ws = null
let id = 0
const pending = new Map()
const send = (method, params = {}) => new Promise(res => {
  const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params }))
})
const evalJson = async expression => {
  const r = await raceTimeout(
    send('Runtime.evaluate', { expression: `(async () => JSON.stringify(await (${expression})))()`, returnByValue: true, awaitPromise: true }),
    10000,
    () => null
  )
  return r ? JSON.parse(r.result?.result?.value ?? 'null') : null
}

test('E2E precondition: connect CDP and wait for the app to be ready', { skip: !available ? 'no debug port on ' + CDP : (!isolated ? 'attached instance is NOT data-isolated; refusing writes on real user data' : false) }, async () => {
  const targets = await (await fetch(CDP + '/json')).json()
  // Exclude the pomodoro float (the 132x44 index.html#/__tomato-float page once stole the match and sent every assertion sideways)
  const page = targets.find(t => t.type === 'page' && !t.url.includes('__tomato-float') && /#\/todo-list/.test(t.url)) ||
    targets.find(t => t.type === 'page' && t.url.includes('index.html') && !t.url.includes('__tomato-float'))
  assert.ok(page, 'no page target')
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  ws.onmessage = e => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  }
  await send('Runtime.enable'); await send('Page.enable')
  // Locale pin: assertions target the en-US surface — pin before any text-dependent check (CI runners boot en, dev boxes zh)
  await send('Runtime.evaluate', { expression: "try{localStorage.setItem('appLocale','en-US');localStorage.setItem('onboardingToursSeen', JSON.stringify({today:1,editpanel:1}))}catch(e){}" })
  await send('Page.reload', { ignoreCache: true })
  let booted = false
  for (let i = 0; i < 30 && !booted; i++) {
    booted = (await evalJson('document.querySelectorAll(".sn-nav-item").length')) > 0
    if (!booted) await sleep(1000)
  }
  assert.ok(booted, 'the app did not finish booting within 30s')
})

test('E2E: settings modal opens (regression: an unclosed template div once broke it plus all page clicks)', { skip: !available || !isolated }, async () => {
  await evalJson(`document.querySelector('.sn-account-gear:not(.sn-account-trash)')?.click()`)
  // Poll for the modal to mount (a first-launch instance may still be initializing; a single evaluation can time out)
  let st = null
  for (let i = 0; i < 10 && !st; i++) {
    await sleep(1000)
    st = await evalJson(`({
      open: !!document.querySelector('.modal-container--settings'),
      tabs: [...document.querySelectorAll('.settings-nav__item[role="tab"]')].map(e => e.textContent.trim())
    })`)
  }
  assert.ok(st, 'modal state evaluation timed out')
  assert.equal(st.open, true, 'the settings modal did not appear')
  // The widget tab was removed in an earlier iteration - this assertion rotted unnoticed while e2e was out of the gate (now wired into check.mjs it cannot rot again)
  // 关于 tab added (2282a78): standalone About+Feedback tab, appended before 数据管理
  // sync tab added (P3a LAN sync, 49f8be3): between Pomodoro and Data Management
  // capture tab added (S4 browser-extension capture endpoint, this branch): between Sync and
  // Data Management — a deliberate feature tab, not broken UI; expectation updated accordingly.
  // Mobile / Web sync bridge tab added (Lane A cross-platform, 94d4d585): between Sync and Capture —
  // QA S8 2026-11-10 caught this fixture rotting again; same deliberate-tab doctrine.
  // 2026-11-21 (CI run 44781550015): the label list is asserted in BOTH locales. The suite forces
  // `appLocale=en-US` in localStorage, but the locale is also persisted in settings and the boot
  // settings hydration wins over the localStorage seed, so a fresh isolated DB renders zh-CN. The
  // contract this test owns is "the deliberate tab set", not "the language" — pinning English only
  // made it fail for a locale, not for a UI regression.
  // 2026-12-06 (settings shell rework): 8 nav tabs — Calendar merged into Appearance & Display,
  // Capture and Mobile / Web sync merged into Sync/Connections, the AI tab added, About merged
  // with Feedback. Order follows SettingsModal.vue `tabs`.
  const EXPECTED_EN = ['General', 'Appearance & Display', 'Shortcuts', 'Pomodoro', 'AI Assistant', 'Connections', 'Data Management', 'Feedback & About']
  const EXPECTED_ZH = ['通用', '外观与显示', '快捷键', '番茄钟', 'AI 助手', '连接', '数据管理', '反馈与关于']
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
  assert.ok(
    same(st.tabs, EXPECTED_EN) || same(st.tabs, EXPECTED_ZH),
    `unexpected settings tabs (locale drift or a tab was added/removed): ${JSON.stringify(st.tabs)}`
  )
})

test('E2E: settings nav active state marks exactly the selected tab (regression: the old underline-bar alignment pin)', { skip: !available || !isolated }, async () => {
  // 2026-12-06 settings shell rework: the left nav no longer draws an ::after bar; the active
  // row is a raised panel (class is-active + aria-selected). The contract kept from the old
  // underline pin: every tab, once clicked, becomes the ONE visibly active row. The class is
  // Vue-reactive, so each click is its own round trip before the DOM is read.
  const items = await evalJson(`[...document.querySelectorAll('.settings-nav__item[role="tab"]')].map(e => e.textContent.trim())`)
  assert.ok(items.length >= 2, 'the nav must render its tabs: ' + JSON.stringify(items))
  for (const name of items) {
    const r = await evalJson(`(() => {
      const el = [...document.querySelectorAll('.settings-nav__item[role="tab"]')].find(x => x.textContent.trim() === ${JSON.stringify(name)});
      if (!el) return { error: 'tab vanished' };
      el.click();
      return new Promise(res => setTimeout(() => res({
        active: el.classList.contains('is-active'), selected: el.getAttribute('aria-selected'),
        actives: document.querySelectorAll('.settings-nav__item.is-active').length
      }), 120));
    })()`)
    assert.ok(!r.error, `${name}: ${r && r.error}`)
    assert.ok(r.active && r.selected === 'true' && r.actives === 1,
      `tab ${name} must be the single active row after its click: active=${r.active} selected=${r.selected} actives=${r.actives}`)
  }
  // Restore the first tab
  await evalJson(`document.querySelector('.settings-nav__item[role="tab"]')?.click()`)
})

test('E2E: close the settings modal', { skip: !available || !isolated }, async () => {
  await evalJson(`document.querySelector('.settings-header__close')?.click()`)
  await sleep(400)
  assert.equal(await evalJson(`!!document.querySelector('.modal-container--settings')`), false)
})

test('E2E: quick add -> delete to recycle bin -> hard purge (self-created self-cleaned, no user data left behind)', { skip: !available || !isolated }, async () => {
  await evalJson(`location.hash='#/todo-list/today'`)
  // W22 fix: bare sleep(800) raced view mount (a cold first launch can take longer) —
  // poll for the quick-add input like the boot/settings tests above, then assert.
  let qaReady = false
  for (let i = 0; i < 15 && !qaReady; i++) {
    await sleep(200)
    qaReady = await evalJson(`!!document.querySelector('.qa-input')`)
  }
  assert.ok(qaReady, 'the quick-add input (.qa-input) did not appear within 3s of navigating to today')
  const name = 'E2E全生命周期 ' + Math.random().toString(36).slice(2, 6)
  const added = await evalJson(`(async () => {
    const i = document.querySelector('.qa-input');
    if (!i) return 'no-input';
    i.focus(); i.value = ${JSON.stringify(name)};
    i.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 300));
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    await new Promise(r => setTimeout(r, 600));
    return document.body.innerHTML.includes(${JSON.stringify(name)}) ? 'ok' : 'missing';
  })()`)
  assert.equal(added, 'ok', 'the task was not seen in the list after adding')

  const cleanup = await evalJson(`(async () => {
    // Vue 3: the store comes from app.config.globalProperties (element-level __vue__ is a Vue 2 mechanism, unavailable here)
    const app = document.querySelector('#app')?.__vue_app__;
    const store = app && app.config && app.config.globalProperties && app.config.globalProperties.$store;
    if (!store) return 'no-store';
    const t = store.state.todo.todoList.find(x => x.taskContent && x.taskContent.includes(${JSON.stringify(name)}));
    if (!t) return 'not-found';
    const recBefore = store.state.todo.recycleList.length;
    await store.dispatch('todo/updateTodoFields', { taskId: t.taskId, patch: { delete: true, deletedAt: Date.now(), status: 'delete' } });
    await store.dispatch('todo/computeViews');
    const inBin = store.state.todo.recycleList.length === recBefore + 1;
    await store.dispatch('todo/purgeIds', [t.taskId]);
    await store.dispatch('todo/computeViews');
    const purged = !store.state.todo.todoList.some(x => x.taskId === t.taskId) &&
                   !store.state.todo.recycleList.some(x => x.taskId === t.taskId);
    return inBin && purged ? 'cleaned' : 'cleanup-incomplete';
  })()`)
  assert.equal(cleanup, 'cleaned', 'the test task was not fully cleaned up')
})

// Teardown: close the WS handle so the event loop drains naturally (previously the 120s watchdog exit(0) finished things - a hang disguised as a pass;
// 现在看门狗 exit(1) 只兜真正的挂死）
after(() => { try { ws?.close() } catch {} })
