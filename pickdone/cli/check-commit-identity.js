#!/usr/bin/env node
/**
 * Commit-identity gate (SOP-02 §7) — commit metadata in a public repo must
 * not carry a personal identity. Text scrubbing alone is not enough: a personal author email
 * on a commit is exposed the moment the repo goes public.
 * Rules: red if the author/committer email of any of the last 10 commits matches a personal
 * mailbox shape; the GitHub noreply shape is green.
 * Hardening rules:
 *   1) Fields are separated by the ASCII unit separator %x1f, not `|` — a `|` inside user.name
 *      would split or shift the fields and fake a green.
 *   2) The sweep covers the last 10 commits (`git log -10`), not only HEAD, so a single
 *      misconfigured commit is still named.
 *   3) The personal-mailbox regex anchors on the last domain label(s) and allows a subdomain
 *      chain of any depth (`user@vip.qq.com`, `user@mail.163.com`); the domain suffix must still
 *      be a personal-provider domain with an optional second registry tail (e.g. .com.cn).
 *   4) Git subprocesses run with the hook-injected GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE removed.
 */
const { execFileSync } = require('child_process')
const ROOT = require('path').join(__dirname, '..')
// Git subprocesses run with the hook-injected GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE removed.
// Inlined here on purpose instead of requiring the shared cli/lib-git-env.cjs: this gate is a
// single-file self-contained contract — the unit suite copies it alone into a fixture repo and
// runs it there (no GATE_ROOT; ROOT derives from __dirname), so any extra file dependency would
// fail with MODULE_NOT_FOUND.
const gitEnv = () => {
  const e = { ...process.env }
  delete e.GIT_DIR; delete e.GIT_WORK_TREE; delete e.GIT_INDEX_FILE
  return e
}
const git = a => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', env: gitEnv() })
// The suffix pattern admits an OPTIONAL second registry tail from the same country set: a
// two-part form such as user@qq.com.cn (personal provider on a .com.cn second-level registry
// domain) must match too, not only the bare TLD form.
const PERSONAL = /@(?:[a-z0-9-]+\.)*(?:qq|foxmail|163|126|sina|gmail|outlook|hotmail|yahoo)\.(?:com|net|cn)(?:\.(?:com|cn|net))?$/i
const SEP = '\x1f' // %x1f: user.name/user.email cannot legally contain a unit separator

const isPersonalEmail = e => PERSONAL.test(e || '')

// Exported so the hooks and other gates reuse this ONE discrimination rule (the pre-push HEAD
// check and the pre-commit config check share this exact regex contract).
module.exports = { PERSONAL, isPersonalEmail }

if (require.main !== module) return

// Config-level pre-check: the identity the NEXT commit will carry, checked before the commit
// exists (a history sweep only sees commits that already exist, so a misconfigured user.email
// must be caught here, not after it has been written into history).
const configEmail = (() => {
  try { return git(['config', 'user.email']).trim() } catch { return '' }
})()
if (configEmail && isPersonalEmail(configEmail)) {
  console.error(`✗ 提交身份门禁:当前 git config user.email = ${configEmail} 是个人邮箱——即将创建的提交会直接携带个人身份,拒绝提交`)
  console.error('  修复: git config user.email "92158419+ardss@users.noreply.github.com"')
  process.exit(1)
}

// --head mode — sweep ONLY the HEAD commit (pre-push tier: the push boundary re-checks the tip
// so a --no-verify commit with personal metadata is caught too).
const headOnly = process.argv.includes('--head')
// A failing git log (bare repo, broken git install) and an EMPTY log output are both reported
// as a named gate verdict, never as a raw execFileSync stack or an undefined author/email.
let out = ''
try { out = git(['log', headOnly ? '-1' : '-10', '--format=%an' + SEP + '%ae' + SEP + '%cn' + SEP + '%ce']) } catch { out = '' }
if (!out.trim()) {
  console.error('✗ 提交身份门禁:git log 无输出(空仓库或 git 异常)——无法校验提交身份,拒绝放行')
  process.exit(1)
}
const bad = []
for (const line of out.split('\n')) {
  if (!line) continue
  const [an, ae, , ce] = line.split(SEP)
  if ([ae, ce].some(e => PERSONAL.test(e || ''))) bad.push({ an, ae, ce })
}
if (bad.length) {
  console.error(`✗ 提交身份门禁:最近 10 个提交中 ${bad.length} 个的 author/committer 邮箱是个人邮箱（首个 HEAD(author=${bad[0].an}): ${[...new Set(bad.flatMap(b => [b.ae, b.ce]))].filter(e => PERSONAL.test(e)).join(',')}）——公开仓一律用 GitHub noreply`)
  console.error('  修复: git config user.email "92158419+ardss@users.noreply.github.com" && 对涉事提交 rebase --reset-author 后强推')
  process.exit(1)
}
const [headAn, headAe] = out.split('\n')[0].split(SEP)
console.log(headOnly
  ? `✓ 提交身份(HEAD ${headAn} <${headAe}>)不含个人邮箱`
  : `✓ 提交身份(最近 10 提交, HEAD ${headAn} <${headAe}>)不含个人邮箱`)
