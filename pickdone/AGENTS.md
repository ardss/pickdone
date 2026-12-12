# AGENTS — 工程铁律速览

**Repository boundary:** This public repository contains portable product code, reusable build/test/release automation and product-facing rules only. Personal hostnames, SSH aliases, LAN addresses, installed paths and operator-specific deployment recipes stay in private operations storage. The executable boundary gate is `node cli/check-environment-boundary.mjs` (also included in CI and local checks).
**Delivery contract:** A git commit, passing tests, an installer file and a running application are different evidence levels. Do not claim runtime acceptance from file/registry checks; verify the actual application and user journey independently. Public Release Publish needs separate explicit approval; prepare Draft artifacts without publishing.

完整规范见仓库根 `../docs/开发规范.md`（相对本文件，即 `<repo>/docs/开发规范.md`）；本文件是给人和 AI 的最小铁律集。与规范冲突时以该规范为准。

**Dual pointer:** the repo-root `../AGENTS.md` is the repository-wide entry point. Its **Four Iron Laws** section applies to every change in this package too — the two files must stay in sync (edit both or neither).

## Four Iron Laws (mirrored from root AGENTS.md, keep identical)

1. **No wave-test files** — never create `wXX-*` wave-numbered test files; new tests join the tiered suites with behavior-descriptive names.
2. **No source-regex tests** — never assert on source code via regex/string matching; test observable behavior.
3. **No size-gate gaming** — never squash lines/minify or create flat parasitic files to duck the 800-line structural gate; split by real responsibility or record the debt.
4. **Parallel-lane magnet-file freeze** — never touch the 7 magnet files (CHANGELOG.md, CHANGELOG.zh.md, pickdone/package.json, pickdone/package-lock.json, pickdone/cli/structure-baseline.json, pickdone/tests/dualwrite-ledger.json, pickdone/renderer/index.html / pickdone/browser-dev/index.html); lane notes go to `docs/changelog.d/lane-<N>.md`.

Architecture boundary: Core Tier (desktop Electron + SQLite + AI CLI/MCP) vs frozen Quarantine Tier — see `../docs/ARCHITECTURE-BOUNDARIES.md`.

## 工程形态（2026-09-05 起）

- 渲染端 = 真实 `.vue` SFC（`<script lang="ts">` options API）+ Vite 构建（`npm run build:renderer` → `renderer-dist/`，gitignored）。
- 主进程 = `src/main/`（CommonJS）；preload = `src/preload/index.js`（TodoAPI 显式枚举，禁止索引签名逃生口，契约在 `renderer/js/contracts.d.ts`）。
- `vue` 导入由 `renderer/js/vue-shim.js` 桥到 vendor `window.Vue`；升级 Vue 版本须重新生成 shim 并跑门禁。

## 三禁止

1. 禁止把 `.vue`/`.ts` 文件当 `.js` 引用（检查/台账/脚本路径必须与实际后缀一致）。
2. 禁止绕过门禁写死路径/颜色/序号：颜色用 token（`--brand` 等），z-index/space/radius 用变量。
3. 禁止在渲染端出现 Node 能力/私有 IPC 逃生口；一切持久化经 `dbCall` 白名单（30 op，与 `ALLOWED_RENDERER_OPS` 三方对齐）。

## 高频坑（历史事故沉淀）

- CSS 改动必 bump 缓存戳 `?v=`（`scripts/bump-cache.mjs`）；CSS 禁控制字符。
- 关闭/取消/移除按钮一律用 `.close-x` 体系，禁自造 ✕。
- el-date/time-picker 只发 `update:model-value`；el-select 只发 `change`。
- 动态目录/产物：`renderer-dist/assets*` 由构建生成，别手工塞文件；强杀加载中的 Electron 会腐化产物目录（K 盘曾出坏名目，绕障见 `scripts/clean-renderer-dist.mjs`）。
- 主窗可销毁重建：taskbar/updater/shortcuts 都必须在重建路径 re-init；任何"启动时挂一次"的全局状态都要问一句"重建后还在吗"。
- 每个可验证里程碑立即分批提交；并行期禁 `git add -u`，提交后 `git show --stat` 核对。
- **语言纪律（2026-09-06 定稿）**：提交信息/代码注释/标识符一律英文（国际接轨）；中文只允许出现在 `i18n` 语言包文案里。测试断言不得依赖 OS locale——活体门禁已统一钉 `localStorage.appLocale='en-US'` 后用英文断言；新增门禁必须沿用此范式。git 作者邮箱用 GitHub noreply（`92158419+ardss@users.noreply.github.com`），个人邮箱有 identity 门禁拦（`cli/check-commit-identity.js`）。

## 体检

- 日常三命令：`npm test`（Vitest 单元 + 集成）、`npm run test:e2e`（Playwright Electron 桌面旅程，每条用例一个隔离临时实例）、`npm run ci`（唯一合入门槛：构建 + 全部静态门禁 + 全部测试套件 + 桌面 E2E）。
- **CLI 写命令必须带隔离**（2026-09-25 结构性门禁）：CLI 的 add/edit/done/delete 等一切写命令在无 `TODO_DB_DIR`/`TODO_USER_DATA_DIR` 时直接拒绝（默认落 `%APPDATA%\pickdone` 真库）；确要写真实库须显式 `--yes-i-know`。开发/测试一律 `TODO_DB_DIR=<隔离目录>`；勿裸 `electron .`（用 `scripts/app-dev.mjs`）。
- **旅程审计（第 4 路挖掘，2026-10-10）**：代码级审查发现不了"每层都对、拼起来不成立"的断裂（discovered[] 丢失事故）。动了某个功能，就按 `docs/journey-audit.md` 的清单走一遍该功能的用户旅程；有自动化的一定要跑——同步是 `node cli/journey-sync.cjs`（需先 `npm run pack`，双真实实例 8 步全流程）+ `tests/unit/lan-sync/status-payload-contract.test.mjs`（状态载荷三层交接契约，UI/CLI 新读的字段载荷没提供会直接红灯）。
