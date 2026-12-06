#!/usr/bin/env node
/**
 * Cache-stamp discipline gate — renderer/index.html 的 ?v= 戳是 app:// 静态资源(immutable 缓存)的唯一失效手段。
 * 事故形态(2026-09-05 实锤):改了 assets/css/*.css 却没 bump 戳,连续 3 笔提交漏 bump,发版后已装用户改动永不生效。
 * 规则:任何 assets/css/** 或 assets/vendor-lib/** 的提交时间晚于 renderer/index.html 最后一次提交 = FAIL;
 *       工作区/暂存区有未提交的资源改动同样 FAIL(要求与 bump 同笔提交;W25 起豁免只认暂存位——见下方 W25 注)。
 * 注:SFC/renderer/js 改动走 vite 哈希产物,不需要 bump——本门禁只管 index.html 直引的静态资源(css/vendor-lib)。
 *
 * 豁免清单(2026-09-15 登记):index.html 直引但【无 ?v= 戳】的资源,本门禁对其 stale 报警视为人工豁免,
 * 第三方冻结 vendor 原则上不改;若确需升级,必须人工 bump(给 index.html 该行补/更新 ?v= 后再提交):
 *   - assets/vendor-lib/element-plus/index.css
 *   - assets/vendor-lib/driver.css
 *   - assets/vendor-lib/driver.iife.js
 *   - assets/vendor-lib/vue-i18n.global.prod.js
 *   - assets/vendor-lib/element-plus/locale-zh-cn.min.js
 *   - assets/vendor-lib/element-plus/locale-en.min.js
 *   - assets/vendor-lib/pinyin-pro.umd.js
 *   - assets/vendor-lib/dayjs.min.js
 *   - assets/vendor-lib/dayjs-plugin-isoWeek.js
 *   - assets/img/favicon.svg
 *   - assets/favicon.ico
 */
const { execFileSync } = require('child_process')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const WATCHED = ['assets/css', 'assets/vendor-lib']
const ASSET_EXT = /\.(css|js|mjs|woff2?|ttf|svg|png|ico)$/i
// W18 fix(2026-10-28): pin core.quotePath=false on EVERY call through this helper. git 默认把
// 非 ASCII 路径引成八进制转义(`assets/css/"\347\225\214..."`),ls-files 的输出过不了 ASSET_EXT
// /tsOf 的路径匹配 → 非 ASCII 资源文件从 stale 检查面静默消失,tsOf 恒 0,永不判 stale(假绿)。
// `-c` 是每次调用生效,不会传播进子进程,故统一在 helper 处 pin(与 W16 其余门禁同一手法)。
const git = (args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: ROOT, encoding: 'utf8' }).trim()

// Fail-closed guard — w26: the probe ran AFTER the first git calls (stagedDirty / tsOf /
// ls-files), so on a broken .git those threw raw and the deliberate refuse-fake-green messages
// were unreachable. Probe FIRST and refuse before any other git call.
let gitOk = true
try { git(['rev-parse', '--is-inside-work-tree']) } catch { gitOk = false }
if (!gitOk) { console.error('✗ 缓存戳:git 异常,检查结果不可信,拒绝假绿'); process.exit(1) }

// W25 fix(2026-11-01): dirty 豁免此前只看工作区脏(git status --porcelain)不区分暂存位——
// css 已 staged 而 index.html 的 ?v= bump 留在工作区时,门禁绿但【将要提交的内容】里没有
// bump(正是本门禁要防的 2026-09-05 事故形态)。改成分层判定:豁免只认「index vs HEAD」;
// 工作区-only 的脏与本笔提交无关,既不构成豁免也不触发门禁(正常单次提交路径——两者同时
// staged——行为不变)。
const stagedDirty = git(['diff', '--cached', '--name-only', '--', ...WATCHED]).split('\n').filter(Boolean)
if (stagedDirty.length) {
  // 资源与 index.html 同处【暂存】改动 = bump 与改动同笔在途,放行(门禁语义「同笔提交」的前置形态);
  // 只有资源的 index blob 变了而 index.html 的 index blob 没变才是真违规
  const htmlStaged = git(['diff', '--cached', '--name-only', '--', 'renderer/index.html']).trim().length > 0
  if (!htmlStaged) {
    console.error('✗ 缓存戳纪律:assets/css 或 assets/vendor-lib 有已暂存改动但 renderer/index.html 未同步 bump(本笔提交不含 ?v= 戳)——改直引资源必须同笔提交 ?v= 戳:\n  ' + stagedDirty.join('\n  '))
    process.exit(1)
  }
  // W82-F4 (2026-11-25): html staged alone was NEVER sufficient — the exemption must prove the
  // staged index.html actually CHANGES the ?v= stamps versus HEAD (an html edit that only touches
  // prose/comments still ships unchanged stamps = the exact 2026-09-05 incident). Compare the
  // ?v= parameter sets of the index blob (:0:) against the HEAD blob; identical sets = red.
  // (The post-hoc mtime fallback below can never catch this: same-commit timestamps compare
  // equal, so `>` is always false there.)
  const readBlob = spec => { try { return git(['show', spec]) } catch { return null } }
  // `:0:` / `HEAD:` blob specs are REPO-ROOT-relative, while every pathspec above is cwd-relative
  // (the gate may run from pickdone/ inside a larger worktree root). Resolve the cwd prefix once.
  const rootPrefix = git(['rev-parse', '--show-prefix'])
  const blobPath = `${rootPrefix}renderer/index.html`
  const idxHtml = readBlob(`:0:${blobPath}`)
  const headHtml = readBlob(`HEAD:${blobPath}`)
  // W84 F4(2026-11-25): HEAD blob 存在而 index blob(:0:)读不出 = 瞬时 git 错误,不是"新文件
  // 首次上戳"(那是 HEAD 也读不出)。旧 fail-open 在这里静默放行 staged 豁免,bump 证明丢失——
  // 与 css-freeze/file-size 家族对齐改为 fail-closed:读不出=红,宁误报不放行。
  if (idxHtml === null && headHtml !== null) {
    console.error('✗ 缓存戳纪律:无法读取已暂存的 renderer/index.html blob(:0:),bump 证明不可得——按 fail-closed 判红(git 瞬时错误请重试;若确为首次上戳请连同资源重新暂存后重跑):\n  ' + stagedDirty.join('\n  '))
    process.exit(1)
  }
  if (idxHtml !== null && headHtml !== null) {
    // W85 F4(2026-11-26): 集合级比对有旁路——6 枚戳共享同一 ?v= 值时,把 stampsOf 输出当作
    // 一个字符串,只要【任意一枚】戳变了整串就不同 → 改 base.css 却只 bump 别的资产即放行
    // (事后 mtime 层同笔提交恒 false,双拦皆空)。改行级关联:按 stagedDirty 里【具体资产
    // 路径】逐条抽取 index.html 对应行的 ?v= 与 HEAD 比对——被改资产自己的戳没动才是真违规。
    const stampFor = (html, asset) => {
      const esc = asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const m = html.match(new RegExp(`["'\\s=]${esc}\\?v=([^"'\\s&>]+)`))
      return m ? m[1] : null
    }
    const unbumped = stagedDirty.filter(f => {
      const idxV = stampFor(idxHtml, f)
      const headV = stampFor(headHtml, f)
      // 两态皆无 ?v=(豁免清单里的无戳资产):行级无从证明 bump,留 mtime 层既有判定
      if (idxV === null && headV === null) return false
      // 戳被删除(idx 无 head 有)= 失效手段被移走,与"没 bump"同一事故形态
      if (idxV === null) return true
      return idxV === headV
    })
    if (unbumped.length) {
      console.error('✗ 缓存戳纪律:assets/css 或 assets/vendor-lib 有已暂存改动,但 renderer/index.html 中【这些资产自己那一行】的 ?v= 戳相对 HEAD 未变(bump 缺失,发版后已装用户拿旧缓存;改 A 资产只 bump B 资产的戳不算)——请在本笔提交中真实更新对应行的 ?v= 戳:\n  ' + unbumped.join('\n  '))
      process.exit(1)
    }
  }
  // index.html newly added (no HEAD blob): a first stamp introduction IS a bump by
  // definition — fall through to the rest of the gate. (The index-blob-unreadable-with-
  // HEAD-present case above is fail-closed red, NOT this exemption.)
}

// W62 F3 port (from archive/w76 fc685755): per-file `git log -1 --format=%ct -- <file>` spawns
// (one per tracked asset, ~20 process launches on every commit) are merged into a SINGLE
// `git log --format=%ct --name-only` walk over the watched dirs + index.html. Each file's
// last-commit timestamp is its FIRST occurrence in the newest-to-oldest log; verdict and
// output semantics are unchanged (measured upstream: 1931ms → 113ms for the whole stage).
const logRaw = git(['log', '--format=%ct', '--name-only', '--', ...WATCHED, 'renderer/index.html'])
const lastCommitTs = new Map()
{
  let curTs = null
  for (const line of logRaw.split('\n')) {
    if (/^\d+$/.test(line)) { curTs = Number(line); continue }
    const f = line.trim()
    if (f && curTs !== null && !lastCommitTs.has(f)) lastCommitTs.set(f, curTs)
  }
}
const tsOf = (spec) => lastCommitTs.get(spec) || 0
// (gitOk probe moved to the top — w26: it used to run after the first git calls, too late.)
const htmlTs = tsOf('renderer/index.html')
const assetFiles = git(['ls-files', ...WATCHED]).split('\n').filter(f => ASSET_EXT.test(f))
const stale = assetFiles.filter(f => tsOf(f) > htmlTs)
if (!htmlTs) {
  console.log('✓ 缓存戳:renderer/index.html 无提交历史,跳过'); process.exit(0)
}
if (stale.length) {
  console.error('✗ 缓存戳纪律:以下资源在 renderer/index.html 最后一次修改之后又被改过,但 ?v= 戳未 bump——发版后已装用户将拿到旧缓存(immutable):\n  ' + stale.join('\n  ') + '\n  修复:改 renderer/index.html 的 ?v= 时间戳并随包发布(无 ?v= 的直引资源见脚本头部豁免清单,升级需人工 bump)')
  process.exit(1)
}
console.log('✓ 缓存戳纪律(' + assetFiles.length + ' 个直引资源全部早于或同于最后一次 index.html 提交)')
