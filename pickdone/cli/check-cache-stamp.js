#!/usr/bin/env node
/**
 * Cache-stamp discipline gate — the ?v= stamps in renderer/index.html are the ONLY way to
 * invalidate app:// static assets (immutable cache). Editing assets/css/** without bumping
 * the stamp leaves installed users on the old file forever.
 * Rules: FAIL if any file under assets/css/** or assets/vendor-lib/** has a commit time later
 *        than the last commit of renderer/index.html; FAIL if staged changes under the watched
 *        dirs are not accompanied by a stamp bump that is staged in the same commit (the dirty
 *        exemption only looks at the index vs HEAD — see the note on stagedDirty below).
 * Note: SFC/renderer/js changes go through vite hashed output and need no bump — this gate only
 * covers the static assets index.html references directly (css / vendor-lib).
 *
 * Exempt list — assets referenced directly by index.html that carry NO ?v= stamp. Stale warnings
 * for them are a deliberate manual exemption: frozen third-party vendor files are not edited.
 * To upgrade one, bump by hand (add/update the ?v= on that index.html line before committing):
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
// core.quotePath=false is pinned on EVERY call through this helper: by default git prints
// non-ASCII paths as quoted octal escapes (`assets/css/"\347\225\214..."`), which fail the
// ASSET_EXT / tsOf path matching, so non-ASCII asset files would silently vanish from the stale
// check (false green). `-c` applies to a single call and is not inherited by child processes.
const git = (args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: ROOT, encoding: 'utf8' }).trim()

// Fail-closed guard: probe git FIRST. The deliberate refuse-fake-green verdicts below must be
// reachable, so a broken .git has to be detected before any other git call throws raw.
let gitOk = true
try { git(['rev-parse', '--is-inside-work-tree']) } catch { gitOk = false }
if (!gitOk) { console.error('✗ 缓存戳:git 异常,检查结果不可信,拒绝假绿'); process.exit(1) }

// The dirty exemption is layered: it only looks at the INDEX vs HEAD. A worktree-only change
// (not staged) does not belong to the commit being created, so it neither grants the exemption
// nor trips the gate; css staged with the ?v= bump left unstaged is a violation, because the
// content about to be committed has no bump.
const stagedDirty = git(['diff', '--cached', '--name-only', '--', ...WATCHED]).split('\n').filter(Boolean)
if (stagedDirty.length) {
  // Assets and index.html both STAGED = the bump travels with the change (the pre-commit form
  // of "same commit"); only a changed asset index blob with an unchanged index.html index blob
  // is a violation.
  const htmlStaged = git(['diff', '--cached', '--name-only', '--', 'renderer/index.html']).trim().length > 0
  if (!htmlStaged) {
    console.error('✗ 缓存戳纪律:assets/css 或 assets/vendor-lib 有已暂存改动但 renderer/index.html 未同步 bump(本笔提交不含 ?v= 戳)——改直引资源必须同笔提交 ?v= 戳:\n  ' + stagedDirty.join('\n  '))
    process.exit(1)
  }
  // html staged alone is NOT sufficient — the exemption must prove the staged index.html
  // actually CHANGES the ?v= stamp of each staged asset versus HEAD (an html edit that only
  // touches prose/comments ships unchanged stamps). Compare the stamp on the asset's own line
  // in the index blob (:0:) against the HEAD blob, per asset; an identical stamp is red.
  // (The post-hoc mtime check below can never catch this: same-commit timestamps compare
  // equal, so `>` is always false there.)
  const readBlob = spec => { try { return git(['show', spec]) } catch { return null } }
  // `:0:` / `HEAD:` blob specs are REPO-ROOT-relative, while every pathspec above is cwd-relative
  // (the gate may run from pickdone/ inside a larger worktree root). Resolve the cwd prefix once.
  const rootPrefix = git(['rev-parse', '--show-prefix'])
  const blobPath = `${rootPrefix}renderer/index.html`
  const idxHtml = readBlob(`:0:${blobPath}`)
  const headHtml = readBlob(`HEAD:${blobPath}`)
  // Fail closed: a HEAD blob that exists while the index blob (:0:) cannot be read is a
  // transient git error, not a "first stamp" (that case has no HEAD blob either). Unreadable
  // index blob = red, same policy as the css-freeze / file-size gates.
  if (idxHtml === null && headHtml !== null) {
    console.error('✗ 缓存戳纪律:无法读取已暂存的 renderer/index.html blob(:0:),bump 证明不可得——按 fail-closed 判红(git 瞬时错误请重试;若确为首次上戳请连同资源重新暂存后重跑):\n  ' + stagedDirty.join('\n  '))
    process.exit(1)
  }
  if (idxHtml !== null && headHtml !== null) {
    // Compare stamp per asset, on that asset's own index.html line. A set-level comparison
    // is bypassed when several assets share one ?v= value: bumping any OTHER asset's stamp
    // would then pass (and the mtime layer is always false within one commit). An asset whose
    // own stamp did not move is the violation.
    const stampFor = (html, asset) => {
      const esc = asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const m = html.match(new RegExp(`["'\\s=]${esc}\\?v=([^"'\\s&>]+)`))
      return m ? m[1] : null
    }
    const unbumped = stagedDirty.filter(f => {
      const idxV = stampFor(idxHtml, f)
      const headV = stampFor(headHtml, f)
      // No ?v= in either state (an exempt-list asset): a bump cannot be proven at line level;
      // leave it to the mtime check below.
      if (idxV === null && headV === null) return false
      // Stamp removed (present in HEAD, absent in the index) = the invalidation means is gone;
      // treat exactly like a missing bump.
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

// A SINGLE `git log --format=%ct --name-only` walk over the watched dirs + index.html replaces
// one `git log -1 --format=%ct -- <file>` per tracked asset. Each file's last-commit timestamp
// is its FIRST occurrence in the newest-to-oldest log.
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
