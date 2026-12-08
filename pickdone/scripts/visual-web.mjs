#!/usr/bin/env node
/* eslint-env node */
/**
 * Web-host visual regression — occlusion-proof variant of tests/visual-regression.mjs.
 * 夜间/锁屏时 Electron 窗口停止绘制,CaptureScreenshot 会挂死;本脚本改打 5175 浏览器调试宿主
 * (Vite + localStorage shim,数据确定),用 agent-browser 截图,pixelmatch 对比,阈值同 0.4%。
 * 用法:
 *   node scripts/visual-web.mjs --baseline   # 重拍基线(tests/.artifacts/visual-web/)
 *   node scripts/visual-web.mjs              # 对比,超阈值 exit 1
 * 前置: 5175 宿主已启动,且 agent-browser 在 PATH。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import pixelmatch from 'pixelmatch'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const MODE = process.argv.includes('--baseline') ? 'baseline' : 'check'
const SPAWN = process.argv.includes('--spawn')
// --port=N: bind the self-spawned host on another port (5175 can land in a Windows WinNAT excluded range -> EACCES); pixels are port-independent so baselines stay valid
const PORT = (process.argv.find(a => /^--port=\d+$/.test(a)) || '--port=5175').split('=')[1] // check:all 模式:自拉起 5175 宿主(视觉门禁此前游离门禁外,删单条 SFC 规则无门禁可抓)
const THRESHOLD = Number(process.env.VISUAL_THRESHOLD || 0.004)
const DIR = path.join(ROOT, 'tests', '.artifacts', 'visual-web')
fs.mkdirSync(DIR, { recursive: true })
// W79-F3 orphan-profile sweep: profile dirs are keyed by pid and only their own pid is cleaned
// on exit, so a crashed run orphaned its profile forever (tests/.artifacts/visual-web grew to
// 5.8GB of browser-profile-* husks). Sweep at the creator: on every startup, force-remove
// browser-profile-* dirs whose mtime is older than 24h, before creating this run's own profile.
const PROFILE_STALE_MS = 24 * 60 * 60 * 1000
try {
  let swept = 0
  for (const name of fs.readdirSync(DIR)) {
    if (!/^browser-profile-/.test(name)) continue
    const p = path.join(DIR, name)
    try {
      if (Date.now() - fs.statSync(p).mtimeMs > PROFILE_STALE_MS) {
        fs.rmSync(p, { recursive: true, force: true })
        swept++
      }
    } catch { /* a live sibling run's profile may be locked — leave it */ }
  }
  if (swept) console.log(`[visual-web] swept ${swept} stale browser-profile-* dir(s) (>24h mtime)`)
} catch (e) {
  console.warn('[visual-web] stale profile sweep failed (continuing): ' + e.message)
}
const BASE = 'http://127.0.0.1:' + PORT
const SESSION = 'vweb'
// 专用浏览器 profile(每次 run 开跑前清空重建):--session 只隔离会话不隔离 profile,
// 默认 profile 的 localStorage 跨运行持久——并行会话的探针标签页在同 profile 写 colorMode/showNoDate
// 等设置,轻则主题翻转重则内容缺失(2026-09-10 实锤:早间并行会话把 6 张基线拍成同主题 + box 整列空)。
// [determinism 2026-10-25] profile 目录带 pid:两个 visual 进程并发(手动并行/双 worktree)
// 会互踩 Chromium profile 锁;pid 隔离让每次运行拿到自己的 profile。
const PROFILE_DIR = path.join(DIR, 'browser-profile-' + process.pid)
const STAMP = 'v' + Date.now()
// 冻结时刻(本地时区):宿主 index.html 的 ?pdFreeze 会把页面时钟钉死在此。
// 2026-09-09 实锤:种子/视图全按真实「今天」渲染,本地过午夜必红 6 图(today/calendar/statistics)。
// 定格后 today 高亮恒为 10:00 行、统计周窗恒为 09.07 起,基线跨真实日期不再漂移。
const FREEZE = '2026-09-09T10:05:00'

// 场景 = { hash, tag?, modal?, setup? }:W23 起从字符串数组升级为对象数组(既有 7 条行为不变)。
// tag 追加到场景名;setup 在导航后执行(打开弹窗等);modal 是弹窗可见性选择器,进 settle 条件。
const ROUTES = [
  { hash: '#/todo-list/today' }, { hash: '#/todo-list/todo-box' }, { hash: '#/todo-list/calendar' },
  { hash: '#/todo-list/completed' }, { hash: '#/todo-list/statistics' }, { hash: '#/todo-list/projects' },
  { hash: '#/todo-list/recycle-bin' },
  // 设置弹窗(W23 #1):general 默认页是确定性的——sync 子页 v-if 未渲染(peers 状态进不了 DOM),
  // updater 在 5175 shim 下是 no-op(updStatus 恒 'idle',模板 v-if 全不展示),无需额外稳定化。
  {
    hash: '#/todo-list/today', tag: 'settings', modal: '.modal--settings',
    setup: `(() => { try { const st = window.appUI && window.appUI.$store; if (!st) return 'nostore'; st.commit('ui/toggleSettings', true); return 'ok' } catch (e) { return 'err' } })()`
  }
]

import { execSync, spawn as cpSpawn } from 'node:child_process'
// agent-browser 偶发 ETIMEDOUT(浏览器实例跨 vite 重启后坏连接,实际命令已生效)——重试兜底,别让单点抖动掀翻整道门禁
// --profile: 所有调用统一挂专用 profile(全局选项,附着已启动实例时被忽略),把门禁与默认 profile 彻底隔离开
// W23 #3: ab 改 async,重试退避用 await Promise+setTimeout——win32 没有 `sleep` 命令,
// execSync('sleep 3') 在干净 CI 上必 ENOENT(本机能跑纯因装了 Git 的 sleep)。调用点全部 await。
const abOnce = (args) => {
  const out = execSync('agent-browser ' + args.map(a => JSON.stringify(a)).join(' ') + ' --profile ' + JSON.stringify(PROFILE_DIR), { encoding: 'utf8', timeout: 120000, shell: true })
  // 附着到已按专用 profile 启动的 daemon 时每次都告警——纯噪音(探针已确保 profile 正确),滤掉
  return out.split('\n').filter(l => !l.includes('--profile ignored')).join('\n')
}
const ab = async (args) => {
  let lastErr
  for (let i = 0; i < 2; i++) {
    try { return abOnce(args) } catch (e) {
      lastErr = e
      if ((e.stdout || '').includes('✓')) return e.stdout // 命令已生效,只是等回执超时
      // 僵尸 daemon:进程活着但其浏览器连接已死(os error 10060 连接超时)——retry 打不到
      // 别的实例,必须先关掉 daemon 让下一轮重新拉起
      const blob = (e.stdout || '') + (e.stderr || '') + String(e.message || '')
      if (/Could not configure browser|os error 10060|ETIMEDOUT/i.test(blob) && i === 0) {
        try { execSync('agent-browser close', { encoding: 'utf8', timeout: 30000, shell: true, stdio: 'pipe' }) } catch {}
      }
      await new Promise(r => setTimeout(r, 3000))
    }
  }
  throw lastErr
}

// --spawn: 自拉起 5175 vite 宿主(独占门禁自身生命周期,结束即杀,不依赖外部常驻服务)
let viteChild = null
if (SPAWN) {
  // 端口独占:5175 被残留宿主占用时,新 vite 绑不上、脚本却探测到旧宿主"就绪",
  // 旧宿主一死整轮全崩(2026-09-09 实锤 14 连败)——spawn 模式先清场再拉起
  try {
    const out = execSync('netstat -ano | findstr :' + PORT + ' | findstr LISTENING', { encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'ignore'] })
    for (const pid of [...new Set(out.split(/\r?\n/).map(l => l.trim().split(/\s+/).pop()).filter(p => /^\d+$/.test(p)))]) {
      // [safety 2026-10-25, determinism audit #10] fingerprint BEFORE killing: only a host
      // anchored at THIS repo (vite serving our ROOT) may be shot. 5175 is also the
      // browser-dev host's legal port — the user's own dev server must never die to a gate.
      // An unidentified occupier fails the gate loudly with the pid instead.
      let cmd = ''
      try {
        cmd = String(execSync(`powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine"`, { encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'ignore'] })).trim()
      } catch { /* gone between netstat and query */ }
      const ours = cmd && cmd.toLowerCase().includes(ROOT.toLowerCase()) && /vite|node/i.test(cmd)
      if (!ours) {
        console.error(`[visual-web] port ${PORT} held by pid ${pid} which is NOT this repo's vite host (cmd: ${cmd.slice(0, 140) || 'unreadable'}) — refusing to kill; free the port or pass --port`)
        process.exit(1)
      }
      execSync(`taskkill /pid ${pid} /T /F`, { shell: true, stdio: 'ignore' })
    }
    await new Promise(r => setTimeout(r, 1000))
  } catch (e) {
    if (e && e.__handled) throw e
    /* 端口空闲 */ }
  // 等端口真正释放(2026-09-25 check:all 实锤):taskkill 返回后旧宿主的子进程树可能还要几秒才退净,
  // 新 vite 立即 EADDRINUSE 静默退场,而轮询却短暂探到垂死的旧宿主"就绪"——随后 preflight 报
  // "宿主未启动"。杀完必须轮询到 LISTENING 彻底消失再 spawn。
  for (let i = 0; i < 20; i++) {
    let busy = true
    try {
      execSync('netstat -ano | findstr :' + PORT + ' | findstr LISTENING', { encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch { busy = false } // findstr 无匹配 = 端口已释放
    if (!busy) break
    await new Promise(r => setTimeout(r, 500))
  }
  // vite stdout/stderr 落盘而非 'ignore'(2026-09-25 check:all 实锤:spawn 宿主秒启秒死时零线索,
  // 只能对着"宿主未启动"猜)——EACCES(WinNAT 排除段)/EADDRINUSE/配置错都会在这里现形
  const viteLogPath = path.join(DIR, 'vite-spawn.log')
  const viteLog = fs.openSync(viteLogPath, 'w')
  viteChild = cpSpawn('npm', ['run', 'dev', '--', '--port', PORT, '--strictPort'], { cwd: path.join(ROOT, 'browser-dev'), shell: true, stdio: ['ignore', viteLog, viteLog] })
  // 就绪判定须连续 3 次探活成功(2026-09-25 check:all 实锤:残留旧宿主垂死期间仍能应答 1 次,
  // 单次 OK 即判 up → preflight 时宿主已死,"宿主未启动"。连续探活+短间隔排除垂死宿主假信号)
  // 2026-10-23: per-fetch timeout 2s -> 5s, window 40s -> 90s. In-gate the three pools race for
  // CPU (live Electron boots + unit tier); vite's FIRST on-demand transform regularly blew the
  // 2s budget, the abort re-triggered the transform, and the starve loop burned the whole 40s
  // window — while the same lane passed standalone every time. A warmed vite answers in ms, so
  // the streak completes quickly once the first fetch lands; true death still goes red (90s of
  // consecutive failures inside a 30min stage budget).
  let upStreak = 0
  let exitedEarly = false
  for (let t = 0; t < 90000 && upStreak < 3; t += 500) {
    if (viteChild.exitCode !== null) { exitedEarly = true; break }
    await new Promise(r => setTimeout(r, 500))
    if (viteChild.exitCode !== null) { exitedEarly = true; break }
    let ok = false
    try { ok = (await fetch(BASE, { signal: AbortSignal.timeout(5000) })).ok } catch { /* retry */ }
    upStreak = ok ? upStreak + 1 : 0
  }
  const up = upStreak >= 3
  try { fs.closeSync(viteLog) } catch { /* already closed */ }
  if (!up) {
    const tail = (() => { try { return fs.readFileSync(viteLogPath, 'utf8').trim().split(/\r?\n/).slice(-8).join('\n') } catch { return '' } })()
    console.error(`✗ visual-web --spawn: ${exitedEarly ? `vite exited early (code ${viteChild.exitCode})` : `90s 内 port ${PORT} 宿主未就绪`}(日志: tests/.artifacts/visual-web/vite-spawn.log)`)
    if (tail) console.error(tail)
    killVite()
    process.exit(2)
  }
}
function killVite () {
  if (!viteChild) return
  try { execSync(`taskkill /pid ${viteChild.pid} /T /F`, { shell: true, stdio: 'ignore' }) } catch { /* already gone */ }
  viteChild = null
}
process.on('exit', killVite)

// preflight (2026-09-07 review): crash-red mid-route-loop when 5175 is down or agent-browser missing;
// fail loudly BEFORE any scene runs, with actionable message instead of a cryptic eval error
try {
  execSync('agent-browser --version', { encoding: 'utf8', timeout: 30000, shell: true, stdio: 'pipe' })
} catch {
  console.error('✗ visual-web: agent-browser 不在 PATH —— 无法截图对比。安装/PATH 修复后重跑。')
  process.exit(2)
}
try {
  const res = await fetch(BASE, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error('HTTP ' + res.status)
} catch {
  console.error('✗ visual-web: 宿主未启动(port '+PORT+') —— 加 --spawn 自拉起,或在 browser-dev/ 跑 `npm run dev`(vite --port '+PORT+')再重跑。')
  killVite()
  process.exit(2)
}

const readBoot = async () => (await ab(['--session', SESSION, 'eval', 'String(window.__pdBootId)'])).trim().replace(/"/g, '')
async function setEnv (theme) {
  // theme 走 URL 参数(pdTheme),由宿主 head 脚本在应用启动前写 LS。此前是 eval 在上一个页面世界
  // 里改 LS 再 reload——旧世界的设置回写竞态覆盖成 light,前 4 个 dark 场景 100% 翻车(2026-09-09)。
  // seed=today re-injected per scene: shim tomatoes anchor to yesterday (deterministic all day);
  // pdFreeze pins the page clock so baselines stop drifting across real dates.
  const url = BASE + '/?' + STAMP + theme + '&seed=today&pdTheme=' + theme + '&pdFreeze=' + encodeURIComponent(FREEZE) + '#/todo-list/today'
  // 浏览器跨场景常驻(专用 profile 隔离兜底):2026-09-10 实测逐场景 close→open 冷启动握手会随机
  // 挂满 120s 超时(每场景拖到 3min,20min 期限只够 7 张)。纪元断言+双 rAF 屏障+稳定帧双拍兜住
  // 陈旧帧风险;close 仍保留在 run 级清理里。
  let boot = ''
  for (let i = 0; i < 3 && (!boot || boot === 'undefined'); i++) {
    await ab(['--session', SESSION, 'open', url])
    // D23: pin the viewport to the baseline geometry — the daemon otherwise inherits whatever
    // window size the ambient environment last used (a 1254x564 -> 1262x568 drift failed all 14
    // scenes on SIZE alone, masking the pixel compare entirely). Idempotent per scene.
    await ab(['--session', SESSION, 'set', 'viewport', '1254', '564'])
    for (let t = 0; t < 15000; t += 400) {
      await new Promise(r => setTimeout(r, 400))
      try { boot = await readBoot(); if (boot && boot !== 'undefined') break } catch (e) { /* retry */ }
    }
  }
  // 2026-10-23: pin and onboarding-click used to share ONE eval. On a cold profile the wizard
  // button exists, and completing it persists the CURRENT locale (zh-CN on a fresh host) OVER the
  // just-pinned appLocale — the reload then booted Chinese and every scene failed at a uniform
  // ~0.6% pixel diff (main's old profile had the wizard already dismissed, so it never showed).
  // Order is now: dismiss onboarding FIRST, then write the locale keys LAST so nothing re-stamps
  // them before the reload.
  // 2026-10-23 evening (second fix, same day): the pin was FIRE-AND-FORGET — when the boot
  // readiness window expired (three-pool contention slows the app boot), the pin evals fired
  // into a not-yet-live tab, swallowed their own failure, and the lane compared zh-CN captures
  // against en-US baselines (final8: today 1.57%, calendar 6.55% — the first-day-of-week column
  // also moves, so NOT the uniform ~0.6% of a pure string flip). The pin is now VERIFIED:
  // after the reload, read appLocale back through the same eval channel (which doubles as the
  // tab-liveness probe) and retry the pin+reload cycle up to 3 times; a still-unpinned lane
  // reds NAMED here instead of ghost-diffing 14 scenes for 13 minutes.
  let pinned = false
  for (let attempt = 1; attempt <= 3 && !pinned; attempt++) {
    await ab(['--session', SESSION, 'eval', `(() => { const b = [...document.querySelectorAll('button')].find(x => ['Stay yesterday', '留在昨天', 'Skip', '稍后'].includes(x.textContent.trim())); if (b) b.click(); return 'ok' })()`])
    await ab(['--session', SESSION, 'eval', `(() => { try { localStorage.setItem('appLocale', 'en-US'); localStorage.setItem('sidebarCollapsed', 'false'); localStorage.setItem('onboardingToursSeen', '1'); localStorage.setItem('onboardingDone', '1') } catch (e) {} return 'ok' })()`])
    // The LS write is only the BOOT CACHE — the locale's authority is the synced settings
    // blob (Y1): first boot persists a zh-CN default into the DB, and every later boot's
    // store hydration re-applies it over the LS pin (deterministic Chinese despite the
    // pin - final8/final13 evidence). Commit through the app's own store channel so the
    // DB truth flips too (same path setLocale itself uses).
    await ab(['--session', SESSION, 'eval', `(() => { try { const st = window.appUI && window.appUI.$store; if (st) { st.commit('settings/updateSettings', { appLocale: 'en-US' }); return 'ok' } return 'nostore' } catch (e) { return 'err' } })()`])
    await ab(['--session', SESSION, 'eval', `location.reload(); 'r'`])
    // reload 同样断言纪元变化(未变则重试一次)
    for (let i = 0; i < 2; i++) {
      let changed = false
      for (let t = 0; t < 8000; t += 400) {
        await new Promise(r => setTimeout(r, 400))
        try { if (await readBoot() !== boot) { changed = true; break } } catch (e) { /* retry */ }
      }
      if (changed) break
      await ab(['--session', SESSION, 'eval', `location.reload(); 'r'`])
    }
    // VERIFY: an unreadable locale means the tab still isn't live — keep polling.
    // Read form is quote-free by necessity: abOnce JSON.stringify-wraps every arg,
    // and inner double quotes terminate the outer quoting through cmd (first
    // verify attempt kept erroring silently — property access has no quotes to break).
    for (let t = 0; t < 8000 && !pinned; t += 400) {
      await new Promise(r => setTimeout(r, 400))
      try {
        const v = (await ab(['--session', SESSION, 'eval', 'String(localStorage.appLocale)'])).trim().replace(/"/g, '')
        if (v === 'en-US') pinned = true
      } catch (e) { /* retry */ }
    }
    if (!pinned) console.error(`  [visual] locale pin not verified after attempt ${attempt}/3 — re-pinning`)
  }
  if (!pinned) {
    console.error('✗ [visual] appLocale pin failed after 3 attempts — captures would ghost-diff the en-US baselines; red NAMED instead of silent drift')
    process.exit(1)
  }
}

// 每 run 重置浏览器:标签页累积状态(undo 栈/store/会话守卫)会让后面的场景渐次劣化(2026-09-09 实锤:
// 连续第三轮 check 10/14 崩)——run 级隔离比场景内补丁更治本
const resetBrowser = () => { try { execSync('agent-browser close', { shell: true, stdio: 'ignore', timeout: 30000 }) } catch { /* 首次无实例 */ } }
resetBrowser()
// 专用 profile 清空重建:daemon 存活时 --profile 会被静默忽略(实测 2026-09-10),必须先 close --all
// 让 daemon 退场,下一次 open 才会带着新 profile 重启。探针开 about:blank 校验,没带上就红——
// 宁可门禁红也不拿污染 profile 比出假差异。
try { execSync('agent-browser close --all', { shell: true, stdio: 'ignore', timeout: 30000 }) } catch { /* 无实例 */ }
// daemon(agent-browser-win32-x64.exe,专属二进制,误伤不了用户 Chrome)存活时 profile 目录被锁、
// --profile 也会被忽略——必须整段杀掉让下一次 open 以专用 profile 重启(机器独占门禁,与 5175 清场同级)
try { execSync('taskkill /IM agent-browser-win32-x64.exe /T /F', { shell: true, stdio: 'ignore', timeout: 30000 }) } catch { /* 无实例 */ }
// 2026-10-24 night (final17): killing the daemon and immediately opening races the OLD
// daemon's control-port teardown — the fresh daemon's browser configure then gets
// connection-refused (10061) and the whole lane crashes. Wait for the process to be
// GONE before any respawn, same discipline as the vite port poll above.
for (let i = 0; i < 20; i++) {
  let alive = false
  try { execSync('tasklist /FI "IMAGENAME eq agent-browser-win32-x64.exe" /NH', { encoding: 'utf8', timeout: 15000, shell: true }).includes('agent-browser-win32-x64') && (alive = true) } catch { /* gone */ }
  if (!alive) break
  await new Promise(r => setTimeout(r, 750))
}
// 孤儿托管 chrome(crashpad/gpu 子进程靠继承句柄锁 profile,命令行里没有 profile 字样,/T 也可能
// 因父已死够不着)——按本脚本的专用 profile 路径特征补杀(2026-10-24 实勘:agent-browser 在本机用
// 系统 Chrome,根本没有 '*agent-browser*browsers*' 布局,旧过滤器是死码;且宽匹配 --remote-debugging
// 会误伤用户的 BrowserOS 会话)。visual-web 路径串只存在于本脚本拉起的 chrome,零误伤面。
{
  const ps = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*visual-web*' } | ForEach-Object { taskkill /pid $($_.ProcessId) /T /F }`
  const enc = Buffer.from(ps, 'utf16le').toString('base64')
  try { execSync(`powershell -NoProfile -EncodedCommand ${enc}`, { shell: true, stdio: 'ignore', timeout: 60000 }) } catch { /* 无实例 */ }
}
// Crashpad 等后台线程滞后退出会短暂锁目录(ENOTEMPTY 实锤,实测可超 10s),重试清空
let wiped = false
for (let i = 0; i < 10 && !wiped; i++) {
  await new Promise(r => setTimeout(r, 3000))
  try { fs.rmSync(PROFILE_DIR, { recursive: true, force: true }); wiped = true } catch { /* lock lag, retry */ }
}
if (!wiped) {
  // 尽力而为:目录已专用,外部污染进不来;自己 run 之间残留是良性的(幂等种子+pdTheme 每次 boot 重写设置)。
  // 真正的硬失败是探针里的 "--profile ignored"(挂到了别人的 daemon 上)。
  console.log('⚠ 专用 profile 目录未清空(后台进程仍占用)——继续使用。')
}
let probe = ''
try {
  probe = execSync(`agent-browser --session ${SESSION} open "about:blank" --profile ${JSON.stringify(PROFILE_DIR)}`, { encoding: 'utf8', timeout: 60000, shell: true })
} catch (e) {
  // daemon 首启回执可 ETIMEDOUT 而命令实际已生效(与 ab() 同款容忍),stdout 里照样有判定信息
  probe = (e.stdout || '') + '\n' + (e.stderr || '')
}
if (probe.includes('--profile ignored')) {
  console.error('✗ visual-web: agent-browser daemon 未按专用 profile 重启(--profile ignored)——再跑一次 `agent-browser close --all` 后重试。')
  killVite()
  process.exit(2)
}
try { await ab(['--session', SESSION, 'close']) } catch { /* probe tab closes with the first scene's open anyway; a flaky daemon close must not crash the run (final17 pass-1 crash was exactly here) */ }

async function runAll () {
  // 硬期限:自愈(宿主重生/场景重试)必须让位于 check:all 的看门狗——超 20min 自断,
  // 否则"看门狗杀宿主→ensureHost 救活"无限循环,阶段永不出裁决(2026-09-09 实锤)
  const deadline = Date.now() + Number(process.env.VISUAL_DEADLINE_MIN || 20) * 60 * 1000
  let fail = 0
  for (const scene of ROUTES) {
    const route = scene.hash
    for (const theme of ['light', 'dark']) {
      if (Date.now() > deadline) { console.log('✗ hard 20min deadline — aborting remaining scenes'); fail++; return fail }
      const name = route.replace(/\//g, '_').replace(/^_/, '') + (scene.tag ? '-' + scene.tag : '') + '-' + theme + '.png'
      const file = path.join(DIR, name)
    // 场景级重试:偶发一帧抖动/一次数据未及 hydrate,整个场景重来一次即可自愈
    let verdict = null // null=成功;字符串=最终失败原因
    for (let sceneAttempt = 0; sceneAttempt < 2 && !verdict; sceneAttempt++) {
      if (sceneAttempt > 0) console.log('↻ retry ' + name)
      await setEnv(theme)
      // wait for readiness: app mounted + theme applied (fixed sleeps race against vite cold transforms)
      // single-line expr: win32 shell:true routes through cmd.exe, embedded newlines break the quoted arg
      const readyExpr = `(() => { const themed = document.documentElement.getAttribute('data-theme') === '${theme}'; const mounted = !!document.querySelector('#app .side-nav'); const overlay = !!document.querySelector('vite-error-overlay'); return (themed && mounted && !overlay) ? 'ready' : 'wait' })()`
      let ready = ''
      const readyDl = Date.now() + 90000 // wall-clock: ab() hang of 120s must not multiply the budget (2026-09-10 daemon-degradation lesson)
      while (Date.now() < readyDl && ready !== 'ready') {
        await new Promise(r => setTimeout(r, 500))
        // 主题 10s 仍不就位 = open 静默未导航(纪元断言被旧页面的 reload 骗过,URL 还是上一场景的)
        // ——重开整场景 URL 自愈,只靠重导航 hash 治不了错 URL(2026-09-09 验证轮实锤:整批主题错位)
        if ((readyDl - Date.now()) % 10000 < 600) { await setEnv(theme) }
        try { ready = (await ab(['--session', SESSION, 'eval', readyExpr])).trim().replace(/"/g, '') } catch (e) { /* retry */ }
      }
      // 等待场景沉降:同文档(__pdBootId 不变,免疫宿主种子/自愈的 reload 级联——2026-09-09 后半场
      // 曾截到刚重播种的 Today 启动帧)+ 主题 + 挂载 + hash 全部就位,且连续 8 次读数(≈4s)稳定:
      // 窗口短了会在任务数据 hydrate 完成前拍到「No events」空态帧(同日实锤)。
      // W23 #1: 有 setup 的场景(setup 弹窗)进沉降轮询——hash/modal 不对或纪元变化时重导航+重执行 setup。
      const enterScene = async () => {
        await ab(['--session', SESSION, 'eval', `location.hash='${route}'; 'nav'`])
        if (scene.setup) { try { await ab(['--session', SESSION, 'eval', scene.setup]) } catch (e) { /* retry next poll */ } }
      }
      await enterScene()
      const settleExpr = `JSON.stringify((function(){ return { boot: window.__pdBootId || '?', themed: document.documentElement.getAttribute('data-theme') === '${theme}', mounted: !!document.querySelector('#app .side-nav'), hash: location.hash, modal: ${scene.modal ? `!!document.querySelector('${scene.modal}')` : 'true'} } })())`
      const readSettle = async () => {
        const raw = (await ab(['--session', SESSION, 'eval', settleExpr])).trim()
        return JSON.parse(raw.replace(/^"|"$/g, '').replace(/\\"/g, '"').replace(/\\\\/g, '\\'))
      }
      let lastBoot = null
      let stable = 0
      const settleDl = Date.now() + 60000 // wall-clock bound, same reason as readyDl
      while (Date.now() < settleDl && stable < 8) {
        await new Promise(r => setTimeout(r, 500))
        try {
          const s = await readSettle()
          if (s.boot !== lastBoot) { lastBoot = s.boot; stable = 0; await enterScene(); continue }
          // hash 不对(启动期 router 未就绪会吞掉首次 hash 导航)必须主动补导航,不能只靠纪元变化触发
          if (s.hash !== route || !s.modal) { stable = 0; await enterScene(); continue }
          stable = (s.themed && s.mounted) ? stable + 1 : 0
        } catch (e) { stable = 0 }
      }
      // 稳定帧拍摄:合成器滞后帧会跨场景串台(2026-09-09 实锤:基线拍到上一场景的深色回收站)。
      // 连拍两帧 pixelmatch <0.05% 才采信;最多 5 轮。
      const shotPath = path.join(DIR, '.cur.png')
      let buf = null
      let prev = null
    for (let attempt = 0; attempt < 5 && !buf; attempt++) {
      try {
        // 绘制栅栏:高负载下 DOM 就绪但合成滞后,截图会拿到陈旧帧(空白/上一场景残影实锤)。
        // 双 rAF 等一次真实出帧;5s 兜底防止 rAF 被节流时挂死。
        // D23: 视口钉死在截图前重申一次(幂等)——守门截面=视口,任何环境漂移直接坏 14 场景。
        await ab(['--session', SESSION, 'set', 'viewport', '1254', '564'])
        await ab(['--session', SESSION, 'eval', `new Promise(r => { const t = setTimeout(() => r('timeout'), 5000); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r('painted') })) })`])
        await ab(['--session', SESSION, 'screenshot', shotPath])
          const b = fs.readFileSync(shotPath)
          if (b.length > 10000) {
            if (prev) {
              const pa = PNG.sync.read(prev)
              const pb = PNG.sync.read(b)
              if (pa.width === pb.width && pa.height === pb.height) {
                const d = pixelmatch(pa.data, pb.data, null, pa.width, pa.height, { threshold: 0.1 })
                if (d / (pa.width * pa.height) < 0.0005) { buf = b; break }
              }
            }
            prev = b
          }
        } catch (e) { /* retry */ }
        await new Promise(r => setTimeout(r, 1200))
      }
      if (!buf) {
        if (sceneAttempt > 0) verdict = '(no stable frame under load)'
        else console.log('↻ ' + name + ' no stable frame — retry scene')
        continue
      }
      if (MODE === 'baseline') {
        fs.writeFileSync(file, buf)
        console.log('baseline ' + name)
        break
      }
      if (!fs.existsSync(file)) { console.log('MISSING-BASELINE ' + name); verdict = 'missing-baseline'; break }
      const a = PNG.sync.read(fs.readFileSync(file))
      const b = PNG.sync.read(buf)
      if (a.width !== b.width || a.height !== b.height) {
        console.log('FAIL ' + name + ` size ${a.width}x${a.height} -> ${b.width}x${b.height}`)
        if (sceneAttempt > 0) verdict = 'size-mismatch'
        continue
      }
      const diff = pixelmatch(a.data, b.data, null, a.width, a.height, { threshold: 0.1 })
      const ratio = diff / (a.width * a.height)
      const ok = ratio <= THRESHOLD
      // 诊断:截图时刻的主题属性 + dark 样式表是否真挂上(区分属性层/CSS 层翻车)
      let seen = 'eval-err'
      try {
        seen = (await ab(['--session', SESSION, 'eval', `(() => { const t = document.documentElement.getAttribute('data-theme'); const l = document.querySelector('link[href*="theme-dark"]'); return 'theme=' + t + '|darkRules=' + (l && l.sheet ? l.sheet.cssRules.length : 'none') })()`])).trim().replace(/"/g, '')
      } catch (e) { /* keep */ }
      if (ok) {
        console.log('PASS ' + name + ' diff ' + (ratio * 100).toFixed(3) + '% [' + seen + ']' + (sceneAttempt > 0 ? ' (retry)' : ''))
        break
      }
      fs.writeFileSync(file.replace('.png', '.current.png'), buf)
      if (sceneAttempt === 0) { console.log('↻ ' + name + ' diff ' + (ratio * 100).toFixed(3) + '% [' + seen + '] — 重试整个场景') }
      else { console.log('FAIL ' + name + ' diff ' + (ratio * 100).toFixed(3) + '% [' + seen + ']'); verdict = 'diff ' + (ratio * 100).toFixed(3) + '%' }
    }
    if (verdict) fail++
    }
  }
  return fail
}

// run 级重试已移除(2026-09-10):两轮 20min 硬期限叠出来 44.6min,必吃 check:all 的阶段超时红。
// 抗抖动职责收敛在场景级重试 + 专用 profile 隔离上;真回归一轮就该红。
const fail = await runAll()
console.log(fail ? `✗ ${fail} failures` : '✓ all web visual checks passed')
try { await ab(['--session', SESSION, 'close']) } catch { /* 收尾关浏览器,别让常驻实例占着 profile */ }
killVite()
process.exit(fail ? 1 : 0)
