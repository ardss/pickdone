#!/usr/bin/env node
/* eslint-env node */
/**
 * CSS freeze gate (component-absorption refactor guardrail).
 * Global deposit files (theme-dark.css; style-1..4 are retired) may only shrink, never grow:
 *   the brace count (≈ rule count) of the worktree/staged version must not exceed git HEAD;
 *   migration batches that delete rules from the global file and move them into SFCs pass naturally.
 * When shared styles must be added, the only exits are base.css (tokens/skeleton) or the
 * component's own <style> block.
 * Temporary exemption: the explicit CLI argument --off (that one invocation only).
 * Fail-closed doctrine (same as the other gates): the exemption is granted ONLY by an explicit
 * CLI argument, never by an environment variable — not even in a soft "REASON required" form,
 * because a leaked environment variable can carry a REASON just as easily.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// Git subprocesses run with the hook-injected GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE removed
// (shared lib-git-env.cjs) — otherwise git still resolves to the real repository under a
// GATE_ROOT fixture tree.
import { gitEnv } from './lib-git-env.cjs'

if (process.argv.slice(2).includes('--off')) { console.log('  (css-freeze) --off 显式豁免跳过本次（责任在调用方命令行，台账须注明理由）'); process.exit(0) }
if (process.env.CSS_FREEZE_OFF) {
  console.error('  ✗ css-freeze: CSS_FREEZE_OFF 环境变量已不被接受（fail-open 环境泄漏通道，W21 移除）——需要豁免请在命令行显式传 --off')
  process.exit(1)
}

const ROOT = process.env.GATE_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..') // GATE_ROOT: golden-fixture self-tests point the gate at a temp tree
const FILES = ['theme-dark.css'].map(f => 'pickdone/assets/css/' + f)

const ruleCount = css => (css.replace(/\/\*[\s\S]*?\*\//g, '').match(/\{/g) || []).length

let failed = false
let compared = 0
const existsInHead = f => {
  try { execFileSync('git', ['cat-file', '-e', `HEAD:${f}`], { cwd: ROOT, stdio: 'ignore', env: gitEnv() }); return true } catch { return false }
}
for (const f of FILES) {
  let head = null, work = null
  try {
    head = execFileSync('git', ['show', `HEAD:${f}`], { cwd: ROOT, encoding: 'utf8', env: gitEnv() })
  } catch (e) {
    // Fail closed: a registered file missing from HEAD is a red, and any other git error is a red too —
    // never let the scan surface collapse to zero and still print green (same policy as cli/check-tokens.js).
    if (!existsInHead(f)) console.error(`  ✗ css-freeze: ${f} 不在 git HEAD 中（登记文件被删/改名,须更新本门禁 FILES）`)
    else console.error(`  ✗ css-freeze: 读取 ${f} 的 HEAD 版本失败（${String(e.message).split('\n')[0]}）—— 瞬时 git 错误也按红处理,重跑或人工核查`)
    failed = true
    continue
  }
  try {
    work = execFileSync('git', ['show', `:${f}`], { cwd: ROOT, encoding: 'utf8', env: gitEnv() })
  } catch { /* not in the index: fall through to worktree */ }
// `git show :f` succeeds for ANY file present in the index, including an UNMODIFIED one, so the
// index version alone never sees a worktree-only (unstaged) edit. Read the worktree version too
// and compare against the LARGER of (index, worktree) rule counts: whichever version is bigger
// is the one that could grow the deposit file.
  try {
    const wt = readFileSync(path.join(ROOT, f.slice('pickdone/'.length)), 'utf8')
    work = work == null ? wt : (ruleCount(wt) > ruleCount(work) ? wt : work)
  } catch (e) {
    if (work == null) {
      console.error(`  ✗ css-freeze: HEAD:${f} 存在但工作区/暂存区均读不到（${String(e.message).split('\n')[0]}）`)
      failed = true
      continue
    }
    // worktree read failed but the index version exists (e.g. staged-deleted file): the index
    // comparison above still guards — keep going.
  }
  compared++
  const h = ruleCount(head), w = ruleCount(work)
  if (w > h) {
    console.error(`  ✗ css-freeze: ${f} 规则数 ${h} → ${w}(全局沉积文件只许删不许增;新样式进组件 <style> 或 base.css)`)
    failed = true
  } else if (w < h) {
    console.log(`  ✓ css-freeze: ${f} 规则数 ${h} → ${w}(−${h - w},迁移推进)`)
  }
}
if (failed) process.exit(1)
console.log(`  ✓ css-freeze 通过(${compared}/${FILES.length} 个登记文件完成比较,全局 CSS 未增长)`)
