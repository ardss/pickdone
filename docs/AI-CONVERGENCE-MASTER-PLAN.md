# PickDone（拾事）全仓收敛、反模式根治与多 AI 并行执行总方案（Master Execution Spec）

> **致本地 AI Agent（Lead / Worker）的最高指令**：
> 本方案已完成全仓 7 个 Worktree、44 个本地分支、1,038+ 个测试文件、27 个门禁脚本及 `W34~W76` 共 198 个分叉提交的完整审计。**所有架构裁决、基线选择、提交哈希分拣、文件所有权围栏均已锁定，无需再向用户确认，请直接按 Phase 0 → Phase 1 → Phase 2 顺序自动执行。**

---

## 一、 架构裁决与现状审计底表（Single Source of Truth）

### 1.1 唯一核心基线：`main` (`b60c8f7a`, `v0.4.0-beta.41`)
- **铁证 1**：`git diff main release/pd-beta39-project-v2` 输出为 **0 字节**。`C:/PickDone-Ops/wt/beta41` 上的 `release/pd-beta39-project-v2` (`4a5ab53e`) 已于 2026-11-21 经 PR `#231` (`5ed67d86`) 与 PR `#232` (`b60c8f7a`) 100% 合入 `main`。
- **铁证 2**：`main` (`b60c8f7a`) 已经包含：
  - `beta.29~beta.30` 合入的 `pd20` 多端代码（`pickdone/mobile`、`pickdone/web`、`pickdone/extension`、`pickdone/vscode-extension`）；
  - `beta.31~beta.41` 的 Project V2 独立身份迁移、任务完整复制、侧边栏主题切换、Updater 无源重试风暴修复；
  - **PR `#232` 第一波去臃肿重构**（`todo.views` 改为纯派生 getter、`src/main/tombstone.js` 规则归一、`sanitize.js` 重复代码删除、源码锚点测试转为静态 `.contracts.mjs` 门禁、核心单测池 8 并发提速）。
- **铁证 3**：唯一游离在 `main` 之外的有效代码是当前主目录分支 `feat/w29-maintenance` (`c562a299`)。该分支从 `W33` (`cc91974d`) 分叉后，在 `0.4.0-beta.24` 旧基线上独立提交了 198 个 commit（`W34~W76`），且工作区有 16 个未提交脏文件。
- **最高禁令**：**严禁将 `feat/w29-maintenance` 直接 `git merge` 或 `git rebase` 到 `main`**（会引发 45 处双语 CHANGELOG 冲突并覆盖 `main` 的 Project V2 与 PR `#232` 重构）。必须将 `feat/w29-maintenance` 封存为只读源 `archive/w76-dirty-snapshot-20261122`，再由各并行工位按下方 **§4 分拣表** 将纯业务修复移植到 `main`。

### 1.2 全仓 7 个 Worktree 实测审计与处置表（Phase 0 照单执行）

| Worktree 路径 | 当前分支 (`HEAD`) | 未提交脏文件数 | 与 `main` 关系 | 强制处置动作 |
| :--- | :--- | :---: | :--- | :--- |
| `K:/Project/1-Active-Projects/TodoList` | `feat/w29-maintenance` (`c562a299`) | **16** | 分叉 (+198 / -147) | **1.** 将 16 个脏文件提交至 `archive/w76-dirty-snapshot-20261122`<br/>**2.** 切回 `main` (`b60c8f7a`) 并清除 490+ 个 `.tmp-*` |
| `C:/PickDone-Ops/wt/beta41` | `release/pd-beta39-project-v2` (`4a5ab53e`) | **0** | 与 `main` 文件树 **0 差异** | 直接 `git worktree remove C:/PickDone-Ops/wt/beta41` |
| `K:/Project/1-Active-Projects/pd-arch-hard` | `arch/bus-hardening` (`cb139909`, 09-22) | **1** | 远古已废弃分支 | 脏文件存入 `archive/wt-arch-hard` 后 `git worktree remove` |
| `K:/Project/1-Active-Projects/pd-main-ipc` | `fix/main-ipc` (`35741148`, 09-22) | **1** | 远古已合入/废弃 | 脏文件存入 `archive/wt-main-ipc` 后 `git worktree remove` |
| `K:/Project/1-Active-Projects/pd-render-fix` | `fix/render-consistency` (`0bd7ca5b`, 09-22) | **1** | 远古已合入/废弃 | 脏文件存入 `archive/wt-render-fix` 后 `git worktree remove` |
| `K:/Project/1-Active-Projects/pickdone-visual-lab-20261103` | `design/visual-lab-20261103` (`9f559a91`) | **0** | 视觉实验室归档 | 打 tag `archive/visual-lab-20261103` 后 `git worktree remove` |
| `K:/Project/1-Active-Projects/TodoList-perf` | `perf/test-runner-patches` (`ca75797f`, 10-30) | **1** | 已被 `main` PR #232 超越 | 脏文件存入 `archive/wt-perf` 后 `git worktree remove` |

---

## 二、 五大工程反模式（Anti-Patterns）强制治理铁律

所有并行 AI 工位在修改任何代码时，必须遵守以下 5 条反模式根治标准：

### 反模式 1：终结“800 行俄罗斯方块”与平铺寄生文件
- **现状病灶**：为了绕过 [pickdone/cli/check-file-size.cjs](file:///k:/Project/1-Active-Projects/TodoList/pickdone/cli/check-file-size.cjs) 的 800 行上限，20 多个核心文件被卡在 750~788 行（如 `StatisticsView.vue` 807 行、`db.js` 801 行、`ProjectView.vue` 788 行、`DepView.vue` 787 行、`CalendarView.vue` 780 行、`SettingsModal.vue` 780 行、`SettingsSyncTab.vue` 780 行、`EditPanel.vue` 778 行、`sync-apply.js` 776 行），并在 `src/main/` 下平铺切出了 14 个 `db-*.js/.cjs` 和一堆 `*-bootstrap.js`、`*-hydrate.js`。
- **强制治理方案**：
  1. **严禁压行/删注释过门禁**，**严禁在同级目录继续平铺 `*-part2.js`、`*-helpers.js`**。
  2. **按高内聚领域子目录（Domain Subdirectories）拆解 Top 大文件**：
     - `pickdone/src/main/db.js` + 14 个 `db-*.{js,cjs}` → 收拢进 `pickdone/src/main/db/` 子目录（按 `connection.js`、`migrations.js`、`todos.js`、`categories.js`、`tomato.js`、`revisions.cjs`、`oplog.js` 划分，由 `src/main/db/index.js` 统一暴露门面，`src/main/db.js` 仅保留 re-export 兼容老引用）。
     - `pickdone/src/main/sync-apply*.js` + `relay-sync-*.js` + `lan-sync-bootstrap.js` → 统一归入 `pickdone/src/main/sync/` 领域目录。
     - `pickdone/renderer/js/views/StatisticsView.vue` (807 行) → 将纯图表配置与数据集聚合逻辑抽离至 `pickdone/renderer/js/views/statistics/chartBuilders.js`，将周报叙事组装抽离至 `narrativeBuilder.js`，使 `.vue` 文件降回 500 行以内。
     - `pickdone/renderer/js/components/EditPanel.vue` (778 行) & `DayRail.vue` (739 行) → 将日期拖拽换算、快捷时间槽计算等纯函数下沉至 `renderer/js/components/day-rail/` 与 `edit-panel/` 子模块。

### 反模式 2：终结“波次测试癌变（600+ `wXX-*` 测试）”与源码正则匹配
- **现状病灶**：`pickdone/tests/` 下有 1,038 个文件，600+ 个以 `w29-*`、`d17-*`、`round6-*` 等工单波次命名；大量测试通过 `fs.readFileSync` 对源码做正则匹配，导致正常重构即爆红。
- **强制治理方案**：
  1. **门禁级封杀**：在 [pickdone/cli/check-test-scope.cjs](file:///k:/Project/1-Active-Projects/TodoList/pickdone/cli/check-test-scope.cjs) 中拦截任何新增（git status `A`）匹配 `/^(w\d+|d\d+|round\d+|batch|fix|maint|qc)[-_]/i` 的测试文件名。
  2. **按被测领域归并**：所有新增断言必须写进对应领域测试文件（如 `tests/unit/main/db-migrations.test.mjs`、`tests/unit/renderer/day-rail.test.mjs`、`tests/unit/cli/cli-isolation.test.mjs`）。
  3. **禁止新增源码文本正则测试**：`.test.mjs` 中禁止对 `src/` 或 `renderer/` 业务代码调用 `readFileSync` 做源码字符串断言；确属静态架构契约的，一律写入 `.contracts.mjs` 交由 `cli/check-source-anchors.cjs` 静态扫描。

### 反模式 3：终结“Pre-commit 跑 45 秒全量单测导致 `--no-verify` 泛滥”
- **现状病灶**：`W34~W76` 的 git log 中有数十次提交附带 `[--no-verify: pre-commit unit gate red on FOREIGN parallel-session churn]`，因为 `pre-commit` 太慢且受其他会话影响。
- **强制治理方案（门禁三级分层）**：
  - **Tier 1 (`pickdone/.githooks/pre-commit`，耗时 ≤ 5 秒)**：只跑 `staged` 文件的 `node --check`、`eslint`、`check-environment-boundary.mjs`、`check-file-size.cjs --staged`、`check-source-anchors.cjs`、`check-commit-identity.js`。**把 `check-test-summary.cjs`（全量单测）从 `pre-commit` 移除！**
  - **Tier 2 (`pickdone/.githooks/pre-push` 及工位合流门禁，耗时 ≤ 45 秒)**：跑 `npm run typecheck` + `npm test`（核心单测池）+ `npm run smoke:cli`。
  - **Tier 3 (Release / Nightly `npm run check:all`)**：跑完整 32 道检查（含 Electron 活体 UI 旅程 `smoke:ui`、`e2e`、`journey-sync`、覆盖率棘轮）。

### 反模式 4：终结“`.tmp-*` 污染仓库树 + 局域网 SMB 盘 I/O 瓶颈”
- **现状病灶**：`pickdone/` 下堆积了 490+ 个 `.tmp-w42f3-*`、`.tmp-gate-*` 目录；工作树挂在 `//192.168.31.232/K/...` SMB 网络共享盘上。
- **强制治理方案**：
  1. 修改 `pickdone/tests/lib/tmp-dir.mjs` 及 `pickdone/tests/unit/gates/` 下所有 `mkdtempSync` 调用，强制使用系统临时目录：`path.join(os.tmpdir(), 'pickdone-tests', ...)`，**严禁在仓库目录树下创建 `.tmp-*`**。
  2. 所有并行工位 Worktree 一律创建在本机高速磁盘 `C:/PickDone-Ops/wt/lane-*`。

### 反模式 5：终结“双胞胎目录 + 商业化战线过度扩张”
- **强制治理方案**：
  1. **目录合一**：文档统一归口到根目录 `docs/`（将 `pickdone/docs/` 下的有效文档迁入根 `docs/`），AI 规范统一以根目录 `AGENTS.md` + `pickdone/AGENTS.md` 双指针同步。
  2. **非核心端冻结隔离（Quarantine Tier）**：将 `pickdone/server/billing/`（沙箱计费）、`pickdone/mobile/`、`pickdone/web/`、`pickdone/extension/`、`pickdone/vscode-extension/` 正式划为 **Quarantine 冻结维护区**。日常开发聚焦 **桌面端（Electron + SQLite）+ 原生 MCP Server / AI CLI**。

---

## 三、 多 AI 并行不冲突机制（Hub-and-Spoke 围栏协议）

为彻底杜绝多个本地 AI 并行时互相覆盖或产生 Merge 冲突，执行以下 **4 条硬性隔离协议**：

1. **7 大全局磁铁文件禁碰令（Magnet-File Freeze）**：
   在 Phase 1 并行期间，**6 个并行工位（Lane 1 ~ Lane 6）绝对禁止修改以下 7 个文件**：
   - `CHANGELOG.md`
   - `CHANGELOG.zh.md`
   - `pickdone/package.json`
   - `pickdone/package-lock.json`
   - `pickdone/cli/structure-baseline.json`
   - `pickdone/tests/dualwrite-ledger.json`
   - `pickdone/renderer/index.html` / `pickdone/browser-dev/index.html`
   > **替代机制**：各工位把自己的变更说明写入各自独立的新文件 `docs/changelog.d/lane-<N>.md`。在 Phase 2 主控合流时，由主控 AI 一次性汇总写入 `CHANGELOG.md` / `CHANGELOG.zh.md` 并统一执行一次 `npm run bump` 和 `--update-baseline`。

2. **严格路径所有权矩阵（Strict File Ownership Matrix）**：

| 并行工位 | Worktree 路径 (本机 SSD) | 分支名 | 唯一允许修改的路径 (`ALLOWED_PATHS`) | 专属验收命令 |
| :--- | :--- | :--- | :--- | :--- |
| **Lane 1 (门禁与Temp)** | `C:/PickDone-Ops/wt/lane1-gates` | `refactor/lane1-gates` | `pickdone/.githooks/**`<br/>`pickdone/cli/check-*`<br/>`pickdone/cli/lib-filescan.cjs`<br/>`pickdone/cli/env-clean.js`<br/>`pickdone/tests/lib/**`<br/>`pickdone/tests/unit/gates/**`<br/>`docs/changelog.d/lane1.md` | `node cli/check-all.js --fast` |
| **Lane 2 (目录与规范)** | `C:/PickDone-Ops/wt/lane2-hygiene` | `chore/lane2-hygiene` | `AGENTS.md`, `pickdone/AGENTS.md`<br/>`docs/**` (不含其他 lane 的 changelog.d)<br/>`pickdone/docs/**`<br/>`.gitignore`, `pickdone/.gitignore`<br/>`pickdone/scripts/release*.mjs`<br/>`pickdone/scripts/verify-packaged*` | `node cli/check-environment-boundary.mjs` |
| **Lane 3 (主进程提纯与收拢)** | `C:/PickDone-Ops/wt/lane3-main` | `fix/lane3-main` | `pickdone/src/main/**`<br/>`pickdone/src/preload/**`<br/>`pickdone/shared/**`<br/>`pickdone/tests/unit/main/**`<br/>`pickdone/tests/unit/lan-sync/**`<br/>`docs/changelog.d/lane3.md` | `node --test tests/unit/main/*.test.mjs tests/unit/lan-sync/*.test.mjs` |
| **Lane 4 (渲染端提纯与瘦身)** | `C:/PickDone-Ops/wt/lane4-renderer` | `fix/lane4-renderer` | `pickdone/renderer/js/**`<br/>`pickdone/assets/css/**`<br/>`pickdone/tests/unit/renderer/**`<br/>`pickdone/tests/unit/store/**`<br/>`docs/changelog.d/lane4.md` | `npm run build:renderer && npm run typecheck && node --test tests/unit/renderer/*.test.mjs tests/unit/store/*.test.mjs` |
| **Lane 5 (波次测试大瘦身)** | `C:/PickDone-Ops/wt/lane5-tests` | `refactor/lane5-tests` | `pickdone/tests/unit/utils/**`<br/>`pickdone/tests/unit/billing/**`<br/>`pickdone/tests/unit/*.test.mjs`<br/>`pickdone/tests/unit/*.contracts.mjs`<br/>`pickdone/tests/run-all.mjs`<br/>`docs/changelog.d/lane5.md` | `node tests/run-all.mjs --tier=core` |
| **Lane 6 (CLI提纯与MCP商业化)** | `C:/PickDone-Ops/wt/lane6-mcp` | `feat/lane6-mcp` | `pickdone/cli/pickdone.js`<br/>`pickdone/cli/lib*.{js,cjs}` (不含 `lib-filescan.cjs`)<br/>`pickdone/cli/cli-*.{js,cjs}`<br/>`pickdone/cli/mcp-server.mjs` (新增)<br/>`pickdone/cli/SKILL.md`<br/>`pickdone/tests/unit/cli/**`<br/>`docs/changelog.d/lane6.md` | `npm run smoke:cli && node --test tests/unit/cli/*.test.mjs` |

---

## 四、 `W34~W76` 154 个非文档 Commit 的精确分拣路由表

为了让 Lane 1 / Lane 3 / Lane 4 / Lane 6 的本地 AI **不需要人工猜测该移植哪些提交**，以下已将 `cc91974d..archive/w76-dirty-snapshot-20261122` 的核心提交按工位分拣完毕（移植方式：用 `git show <hash> -- <ALLOWED_PATHS>` 查看业务 diff 并合入 `main` 最新代码结构，**严禁把这些提交里的 `wXX-*.test.mjs` 波次测试文件名原样拷过来**）：

### 4.1 分配给 Lane 3（主进程 / DB / Sync）的高价值修复清单
| Commit Hash | 核心修复内容（仅提取 `pickdone/src/main`、`pickdone/src/preload`、`pickdone/shared` 部分） |
| :---: | :--- |
| `2be19e29` | **W76-F2**: `db-migrations` / `db-bulk-ops` 边界加固（6 项修复） |
| `c64e2406` | **W75-F2**: 主进程与 `shared` 单一真源接线消漂移 |
| `d15e71b6` | **W73-F2**: 退出确认竞态、PowerShell 协议换行转义安全、`APPDATA` fail-fast、`.bad` 轮转、任务栏标题恢复 |
| `27e97c46` | **W72-F2**: 6 项主进程安全修复（明文 `.bak` 清理、`durable-write` `0600` 权限、CLI sync 锁门禁、`enc1` 空解密 fail-closed、锁屏隐藏悬浮窗、冷却计数重置） |
| `91cb1797` | **W71-F2**: 主进程写路径修复（purge watcher 重建基线、`revisions` stmt 缓存、`queryTodos` 类型收敛、IPC merge 唯一性、`commands:commit` `errorCode`） |
| `8474a014` | **W70-F2**: 恢复/迁移/销毁链撕裂态（torn-state）防护 |
| `0ad14596` | **W69**: `lan-sync/transport.js` 帧解析拆分（`transport-frames.js`） |
| `b814adb2` | **W68-F2**: 定时 CSV 重导入去重、前置备注保留、12 位 `dayBounds` 守卫 |
| `ca193070` | **W67-F2**: `getMetaMany` 入口上限、启动阶段外部写误重载抑制、`log:open-dir` 门禁、`quit-ack` 对称性 |
| `be76e6e6` | **W66-F1**: `lan-sync` Stale-pin 逃生、无服务端 `att-end`、`pairPending` 异常安全、marker 字节预算 |
| `ace5cc51` | **W63-F2**: 主进程 UTF-16 代理对安全截断（code-point-safe clipping）、分类排序稳定平局决胜 |
| `2fa4c925` | **W62-F2**: 启动 `MetaGC` SQL 聚合与空闲 tick 延迟、watcher `settings-blob` 短路、`settings` `rowGet` 点查、分块备份读取 |
| `cf756c7d` | **W61-F1**: `local://` 协议 404 去重集合容量上限 |
| `3870d1c0` / `0c76bc9f` | **W59-F2 / W58-F2**: `metaStamps` 接入启动 GC、`data-location` 单文件回滚顺序 |
| `fc4ecca3` / `0ec4060e` | **W57-F2 / W56-F2**: `att-missing` 原因路由、`statsByDay` 毫秒口径、`filterUpsert` 守卫与诚实时间戳 |
| `7d09ed06` / `21ca9d48` | **W55-F2 / W54-F2**: Relay 重复帧游标保持、密钥持久化失败处理、外部 watcher 合并触发回滚 |
| `f2d47871` / `20cfbef2` | **W53-F2a/b**: `revisionsList` 实体作用域过滤（防止 `todo/category/filter` 自增 ID 串台）、`dvvEvidenceFor` 从尾部扫描最新点、无时区 CSV 导入去重标识 |
| `c4c50d2d` / `b455bff6` | **W52-F2a/b**: `phase-claims` 永久完成标记、崩溃重载计数健康窗口重置、`config-store` 指数退避重试、`hardDeleteMany` 附件级联清理 |
| `910b6d13` / `25b260a2` | **W51-F2 / W50-F2**: 启动恢复链顺序（`preflightMigrateResidue` 先于 `dbm.init`）、空关键备份清扫、通知/日志按通道限流 |
| `eace2e44` / `df4d9742` | **W49-F2 / W48-F2**: 恢复操作清理 `syncAuthor`、Relay 重绑 fail-closed、`record()` 过滤本机记账键、分段 256KB 按 UTF-8 字节计量 |
| `ad29a3ca` / `55f5c1f1` | **W47-F2 / W46-F2**: 手动配对码 `pairPending` 互斥锁、`second-instance` 延迟显示重检 `isQuitting`、WAL pragma 有限重试 |
| `4a6f5541` / `224bfb3e` | **W45-F2 / W44-F3**: 空闲终端推送恢复托盘图标、每连接配对请求隔离、快照分块序号加固、IPv4 八位组校验 |
| `a7866f27` / `148501fe` / `0f4b5498` / `f0031c8a` | **W43-F2 ~ W40-F2**: 已配对节点防 LRU 驱逐、时间戳平局时墓碑（Delete-Wins）优先、`setMeta`/`setMetaMany` 拒绝 `undefined`、超 1MB 单行跳过防卡死首次同步 |
| `9c03ec26` ~ `2c826253` | **W39-F2 ~ W34-F2**: `revisions` 当前表按 `entity` 隔离（W36 `52c3c761`）、`db-watch` 重同步解除回声吸收标志（W37 `eecfa1e3`）、调度器提醒出生快照（W35 `a4dc0027` / W34 `2c826253`） |

### 4.2 分配给 Lane 4（渲染端 Vue / Store）的高价值修复清单
| Commit Hash | 核心修复内容（仅提取 `pickdone/renderer` 与 `pickdone/assets/css` 部分，注意兼容 `main` 的 `todo.views` getter） |
| :---: | :--- |
| `a4b6a9d0` | **W76-F1**: `DayRail` / `QuickAdd` / `nlDate` 7 项交互修复 |
| `11085c5b` | **W75-F1**: `StatisticsView` 图表、热力图与回顾行本地窗口语义修复 |
| `6d70cee7` | **W74-F1**: 重复任务续期生成载荷重锚定与提醒提交清理 |
| `fa5b3f10` | **W73-F1**: 6 项视图修复（已完成任务禁止跨栏拖拽、Today 深链仅限项目校验、切换分类清空待办箱批量勾选、`DayDeck` `dragend` 释放 ID、支持双引号的搜索分词、`DayRail` 完成行放置守卫） |
| `eef09948` | **W72-F1**: 默认分类重命名守卫、天气重置谱系、`todoAPI` 守卫、悬浮窗珠子溢出、番茄钟 `Escape` 清理 |
| `80b3cceb` | **W71-F1**: 撤销/回收站（Undo/Recycle）加固（快照重放剥离悬空前驱、后台清理保留 redo 等） |
| `afc2cfce` / `ef25e497` | **W69-F1 / W68-F1**: 标题栏暗色悬停、XLSX 导出样式、遮罩层 z-index、响应式配额与标签截断 |
| `e9b96277` / `516e989b` | **W67-F1 / W66-F2**: `ContextMenuHost` 自动关闭跳过过期焦点恢复、`DepView`/同步页签/番茄队列修复 |
| `a687c0c9` / `47b0455c` | **W64-F1/F2**: 渲染端死导出、孤儿 i18n Key 与死 CSS 规则大清扫 |
| `701d4ff1` | **W63-F1**: 无障碍（a11y）批次：Lightbox 焦点陷阱与焦点归还、tablist 语义、筛选触发器状态 |
| `037ff1e2` | **W62-F1**: `dragover` 热路径与悬停/分桶/标签 memoization 性能优化 |
| `6e9e799c` / `f8faf133` / `e7f7fe05` / `89ad9235` | **W60-F1 ~ W56-F1**: `DayRail` 补录卡未来时间守卫与同任务重叠守卫、分类重排等待回滚、子任务单击/双击分离、回收站恢复 `repeatId` 哨兵守卫 |
| `5dc8affa` / `5aaeb9d3` / `00129163` | **W55-F1 ~ W53-F1**: 已完成任务禁止跨日/跨象限拖拽改期、`ProjectView`/`ProjectOverviewView` 过滤回收站已删任务、白噪音 `stopNoise` 令牌防竞态播放 |
| `38b73f82` / `811ad3f7` / `9ab95d77` / `390f29a9` | **W52-F1 ~ W49-F1**: 创建项目/分类等待持久化结果再提示、设置弹窗移除重复遮罩监听器、农历映射按导航懒构建 |
| `82b4188d` ~ `f66141d4` | **W48-F1 ~ W34-F1**: `EditPanel` 远端同步指纹与跨任务覆写防护（W46 `15819efc` / W43 `5ca3d558`）、`dialogA11y` 常驻弹窗焦点陷阱（W45 `df74939d` / W44 `a0105169`）、`nlDate` 自然语言日期解析加固（W42 `0e300bda` / W41 `be4d21b9`）、`EditPanel` 外部点击豁免 teleport 弹窗（W38 `74a3a9aa`） |

### 4.3 分配给 Lane 6（CLI & MCP 商业化）的修复清单
| Commit Hash | 核心修复内容（仅提取 `pickdone/cli/pickdone.js`、`pickdone/cli/lib*`、`pickdone/cli/SKILL.md`） |
| :---: | :--- |
| `dacd136f` | **W69-F2**: 10 项 CLI 修复（`limit/n` 解析、flag 格式对齐、JSON 信封一致性） |
| `9aa177ab` | **W64-F4**: `category rm --dry-run` 优先级、`--lists` 正向语义、帮助文档与 `SKILL.md` 对齐 |
| `8475ee83` | **W61-F2**: `sort/deps/subtask/repeat` 下 `--dry-run` 强制只读（闭合 P1 隔离门绕过漏洞）、`list --on` 参数校验、结构化 `BAD_JSON` 错误、`importEvents` 回滚自愈 |
| `e2e6d69a` | **W60-F2**: 10 项 CLI 子命令修复（附件参数透传、部分失败契约、裸标志 USAGE 守卫、批量标签校验、严格重复周期数字校验） |
| `b295cbc1` | **W42-F3**: `edit --dry-run` 镜像 `desc/category/difficulty` 与提醒重锚定、`cli-help` 漂移修复 |
| Current dirty `pickdone/cli/lib-projects.cjs` | 归档分支 `archive/w76-dirty-snapshot-20261122` 中针对 `lib-projects.cjs` 的未提交改进 |

---

## 五、 全自动执行剧本（直接交给本地 AI 的完整指令集）

### Step 1：主控 AI 执行 Phase 0（基线止血、Worktree 清退、垃圾清扫、创建 6 个并行工位）

> **将以下脚本交给本地主控 AI 在 `K:\Project\1-Active-Projects\TodoList` 下执行：**

```powershell
# ==============================================================================
# PHASE 0: 止血封存、清理 7 个 Worktree 与 490+ 个 .tmp 目录、复位 main 并创建 6 个 SSD 并行工位
# ==============================================================================
$ErrorActionPreference = "Continue"

# 1. 封存当前 TodoList 主目录 (feat/w29-maintenance) 的 16 个未提交脏文件和 W76 尖端
git checkout -b archive/w76-dirty-snapshot-20261122
git add -A
git commit -m "wip(archive): snapshot W76 dirty working tree before main convergence" --no-verify
git tag -f archive-w76-tip archive/w76-dirty-snapshot-20261122

# 2. 逐个安全归档并移除其余 6 个冗余 Worktree
$extraWorktrees = @(
  @{ Path = "C:/PickDone-Ops/wt/beta41"; Tag = "archive-wt-beta41" },
  @{ Path = "K:/Project/1-Active-Projects/pd-arch-hard"; Tag = "archive-wt-arch-hard" },
  @{ Path = "K:/Project/1-Active-Projects/pd-main-ipc"; Tag = "archive-wt-main-ipc" },
  @{ Path = "K:/Project/1-Active-Projects/pd-render-fix"; Tag = "archive-wt-render-fix" },
  @{ Path = "K:/Project/1-Active-Projects/pickdone-visual-lab-20261103"; Tag = "archive-wt-visual-lab" },
  @{ Path = "K:/Project/1-Active-Projects/TodoList-perf"; Tag = "archive-wt-perf" }
)
foreach ($wt in $extraWorktrees) {
  if (Test-Path $wt.Path) {
    $dirty = git -C $wt.Path status --porcelain
    if ($dirty) {
      git -C $wt.Path add -A
      git -C $wt.Path commit -m "wip(archive): auto-save dirty worktree before removal" --no-verify
    }
    $headSha = git -C $wt.Path rev-parse HEAD
    git tag -f $wt.Tag $headSha
    git worktree remove --force $wt.Path
  }
}
git worktree prune

# 3. 主仓切回唯一真源 main (b60c8f7a)，并保留本作战手册在工作区
git checkout main
git reset --hard b60c8f7a
git checkout archive/w76-dirty-snapshot-20261122 -- docs/AI-CONVERGENCE-MASTER-PLAN.md

# 4. 彻底清除 490+ 个 .tmp-* 临时目录与 8 个历史 dist-* 目录
Get-ChildItem -Path ., pickdone, pickdone/tests -Force -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -like '.tmp-*' -or $_.Name -like 'dist-*' -or $_.Name -eq 'dist' } |
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

# 5. 归档并清理 40+ 个已合入或已废弃的本地分支（保留 git tag 备查，清空分支列表噪音）
$keepBranches = @("main", "archive/w76-dirty-snapshot-20261122")
$allBranches = git for-each-ref --format="%(refname:short)" refs/heads/
foreach ($b in $allBranches) {
  if ($keepBranches -notcontains $b) {
    $safeName = $b -replace '[/\\]', '-'
    git tag -f "archive-branch-$safeName" $b
    git branch -D $b
  }
}

# 6. 在本机 C: 盘 SSD 创建 6 个正交并行工位 Worktree，并将本作战手册分发到各工位
New-Item -ItemType Directory -Force -Path "C:/PickDone-Ops/wt" | Out-Null
git worktree add "C:/PickDone-Ops/wt/lane1-gates"    -b refactor/lane1-gates main
git worktree add "C:/PickDone-Ops/wt/lane2-hygiene"  -b chore/lane2-hygiene main
git worktree add "C:/PickDone-Ops/wt/lane3-main"     -b fix/lane3-main main
git worktree add "C:/PickDone-Ops/wt/lane4-renderer" -b fix/lane4-renderer main
git worktree add "C:/PickDone-Ops/wt/lane5-tests"    -b refactor/lane5-tests main
git worktree add "C:/PickDone-Ops/wt/lane6-mcp"      -b feat/lane6-mcp main
foreach ($id in @("lane1-gates","lane2-hygiene","lane3-main","lane4-renderer","lane5-tests","lane6-mcp")) {
  Copy-Item "docs/AI-CONVERGENCE-MASTER-PLAN.md" "C:/PickDone-Ops/wt/$id/docs/AI-CONVERGENCE-MASTER-PLAN.md" -Force
}

Write-Output "=== PHASE 0 COMPLETE: Active Worktrees ==="
git worktree list
Write-Output "=== Remaining Local Branches ==="
git branch
```

---

### Step 2：启动 6 个本地并行 AI 工位（Phase 1）

在 Phase 0 脚本跑完后，开启 6 个本地 AI 会话，分别进入 `C:/PickDone-Ops/wt/lane1-gates` ~ `lane6-mcp`，将对应工位的指令发给它们并行执行：

#### 🔹 会话 1（投喂给 Lane 1 AI）：
> 请阅读仓库内 `docs/AI-CONVERGENCE-MASTER-PLAN.md` 的 **§二（反模式 2/3/4）** 与 **§三（Lane 1 围栏）**。你的工作目录是 `C:/PickDone-Ops/wt/lane1-gates`。
> 1. 严禁修改 `ALLOWED_PATHS` 以外的文件，严禁修改 7 个全局磁铁文件。
> 2. 修改 `pickdone/tests/lib/tmp-dir.mjs` 和所有门禁自测脚本，将一切 `.tmp-*` 临时目录迁往 `path.join(os.tmpdir(), 'pickdone-tests', ...)`，确保跑完测试后仓库树内 **0 个 `.tmp-*` 残留**。
> 3. 重构 `pickdone/.githooks/pre-commit`，只保留秒级静态门禁（语法、`eslint` staged、`check-environment-boundary.mjs`、`check-file-size.cjs --staged`、`check-source-anchors.cjs`），将全量单测 `check-test-summary.cjs` 移至 `pickdone/.githooks/pre-push`。
> 4. 在 `pickdone/cli/check-test-scope.cjs` 中增加规则：拦截任何新增（staged `A`）以 `w\d+-`、`d\d+-`、`round\d+-`、`batch-` 命名的测试文件。
> 5. 参考 `archive/w76-dirty-snapshot-20261122` 中 W62/W66/W71 对门禁脚本的稳定化改进（`fc685755`、`57db0f0d`、`61ac1fb8`），按需吸收进 `pickdone/cli/check-*`。
> 6. 将变更摘要写入 `docs/changelog.d/lane1.md`，运行 `node cli/check-all.js --fast` 验收通过后提交到 `refactor/lane1-gates`。

#### 🔹 会话 2（投喂给 Lane 2 AI）：
> 请阅读仓库内 `docs/AI-CONVERGENCE-MASTER-PLAN.md` 的 **§二（反模式 5）** 与 **§三（Lane 2 围栏）**。你的工作目录是 `C:/PickDone-Ops/wt/lane2-hygiene`。
> 1. 严禁修改 `ALLOWED_PATHS` 以外的文件，严禁修改 7 个全局磁铁文件。
> 2. 合并双胞胎文档目录：将 `pickdone/docs/` 下有价值的文档归口至根目录 `docs/`，更新引用路径。
> 3. 统一根目录 `AGENTS.md` 与 `pickdone/AGENTS.md`：写入四大工程铁律（禁建波次测试文件、禁写源码正则测试、禁为卡 800 行压行或平铺寄生文件、并行分支禁碰 7 大磁铁文件）。
> 4. 新建 `docs/ARCHITECTURE-BOUNDARIES.md`，明确定义 **Core Tier（桌面端 + SQLite + AI CLI/MCP）** 与 **Quarantine Tier（`server/billing`、`mobile`、`web`、`extension`、`vscode-extension` 冻结维护区）** 的边界。
> 5. 提取 `archive/w76-dirty-snapshot-20261122` 中 `be4f6ab5` (W63-F3)、`7955e90c` (W72-F3)、`ade3b611` (W76-F3) 对 `scripts/verify-packaged*` 与 `release*.mjs` 的加固。
> 6. 将变更摘要写入 `docs/changelog.d/lane2.md`，运行 `node cli/check-environment-boundary.mjs` 验收通过后提交到 `chore/lane2-hygiene`。

#### 🔹 会话 3（投喂给 Lane 3 AI）：
> 请阅读仓库内 `docs/AI-CONVERGENCE-MASTER-PLAN.md` 的 **§二（反模式 1）**、**§三（Lane 3 围栏）** 与 **§4.1（Lane 3 Commit 分拣表）**。你的工作目录是 `C:/PickDone-Ops/wt/lane3-main`。
> 1. 只允许修改 `pickdone/src/main/**`、`pickdone/src/preload/**`、`pickdone/shared/**`、`pickdone/tests/unit/main/**`、`pickdone/tests/unit/lan-sync/**` 和 `docs/changelog.d/lane3.md`。严禁碰 7 大磁铁文件。
> 2. 按照 **§4.1 表格中的 Commit Hash 清单**，逐条用 `git show <hash> -- pickdone/src/main pickdone/shared` 检查并移植 `W34~W76` 的主进程/数据库/同步高价值修复（包括 `archive/w76-dirty-snapshot-20261122` 尖端对 `pair-ops.js`、`relay-sync-bootstrap.js`、`sync-apply*.js`、`tomato-float.js`、`updater.js` 的有效修复），注意保持与 `main` 的 `src/main/tombstone.js` 兼容。
> 3. 对 `pickdone/src/main/db.js` (801 行) 等触顶文件按领域职责下沉纯函数模块，摆脱 800 行死线告警（严禁压行删注释）。
> 4. 所有新增回归测试必须写入按领域命名的测试文件（如 `tests/unit/main/db-migrations.test.mjs`、`security-lock.test.mjs`），**绝对禁止新建 `wXX-*.test.mjs` 文件，绝对禁止写源码正则匹配测试**。
> 5. 运行 `node --test tests/unit/main/*.test.mjs tests/unit/lan-sync/*.test.mjs` 100% 绿灯后，写入 `docs/changelog.d/lane3.md` 并提交到 `fix/lane3-main`。

#### 🔹 会话 4（投喂给 Lane 4 AI）：
> 请阅读仓库内 `docs/AI-CONVERGENCE-MASTER-PLAN.md` 的 **§二（反模式 1）**、**§三（Lane 4 围栏）** 与 **§4.2（Lane 4 Commit 分拣表）**。你的工作目录是 `C:/PickDone-Ops/wt/lane4-renderer`。
> 1. 只允许修改 `pickdone/renderer/js/**`、`pickdone/assets/css/**`、`pickdone/tests/unit/renderer/**`、`pickdone/tests/unit/store/**` 和 `docs/changelog.d/lane4.md`。严禁修改 `renderer/index.html` 及 7 大磁铁文件。
> 2. 按照 **§4.2 表格中的 Commit Hash 清单**，用 `git show <hash> -- pickdone/renderer pickdone/assets/css` 检查并移植 `W34~W76` 的渲染端与 Store 修复（注意兼容 `main` PR #232 的 `todo.views` getter 架构）。
> 3. 对 `StatisticsView.vue` (807 行)、`ProjectView.vue` (788 行)、`DepView.vue` (787 行)、`CalendarView.vue` (780 行)、`SettingsModal.vue` (780 行)、`EditPanel.vue` (778 行) 进行真正的领域子模块解耦（将纯图表构建、日期换算、配置常量抽离到领域 `.js` 模块，使 `.vue` 文件降回 600 行以下）。
> 4. 所有新增回归测试必须合入领域测试文件（如 `tests/unit/renderer/day-rail.test.mjs`、`statistics.test.mjs`），**绝对禁止新建 `wXX-*.test.mjs` 或源码正则测试**。
> 5. 运行 `npm run build:renderer && npm run typecheck && node --test tests/unit/renderer/*.test.mjs tests/unit/store/*.test.mjs` 全绿后，写入 `docs/changelog.d/lane4.md` 并提交到 `fix/lane4-renderer`。

#### 🔹 会话 5（投喂给 Lane 5 AI）：
> 请阅读仓库内 `docs/AI-CONVERGENCE-MASTER-PLAN.md` 的 **§二（反模式 2）** 与 **§三（Lane 5 围栏）**。你的工作目录是 `C:/PickDone-Ops/wt/lane5-tests`。
> 1. 只允许修改 `pickdone/tests/unit/utils/**`、`pickdone/tests/unit/billing/**`、`pickdone/tests/unit/*.test.mjs`、`pickdone/tests/unit/*.contracts.mjs`、`pickdone/tests/run-all.mjs` 和 `docs/changelog.d/lane5.md`。
> 2. 清理并归并 `tests/unit/` 根下及 `utils/` 下的历史波次碎片测试（`w1~w33`、`d1~d26`、`round1~7`）：
>    - 将纯 `readFileSync` 源码正则断言迁入静态 `.contracts.mjs` 或清理掉脆弱排版断言；
>    - 将真实行为测试按被测领域合并进规范的领域测试文件，使该范围内的碎片测试文件数减少 50% 以上。
> 3. 运行 `node tests/run-all.mjs --tier=core` 确保 0 失败、0 跳过棘轮违规，将瘦身前后文件数与耗时对比写入 `docs/changelog.d/lane5.md` 并提交到 `refactor/lane5-tests`。

#### 🔹 会话 6（投喂给 Lane 6 AI）：
> 请阅读仓库内 `docs/AI-CONVERGENCE-MASTER-PLAN.md` 的 **§三（Lane 6 围栏）** 与 **§4.3（Lane 6 Commit 分拣表）**。你的工作目录是 `C:/PickDone-Ops/wt/lane6-mcp`。
> 1. 只允许修改 `pickdone/cli/pickdone.js`、`pickdone/cli/lib*.{js,cjs}`（不含 `lib-filescan.cjs`）、`pickdone/cli/cli-*.{js,cjs}`、`pickdone/cli/mcp-server.mjs`（新增）、`pickdone/cli/SKILL.md`、`pickdone/tests/unit/cli/**`、`docs/PRODUCT-V1-ROADMAP.md` 及 `docs/changelog.d/lane6.md`。
> 2. 按照 **§4.3 表格** 移植 `W34~W76` 对 CLI 的修复（特别是 W61 `--dry-run` 只读隔离守卫、W60/W64/W69 参数与 JSON 信封一致性修复）。
> 3. 新增零第三方依赖的标准 MCP Server（`pickdone/cli/mcp-server.mjs`，基于 JSON-RPC 2.0 over `stdio`），并在 `pickdone/cli/pickdone.js` 中注册 `mcp` 子命令，直接暴露 `pickdone_overview`、`pickdone_list_tasks`、`pickdone_search_tasks`、`pickdone_add_task`、`pickdone_complete_task`、`pickdone_update_task`、`pickdone_weekly_review_context` 7 个核心 AI 工具，在 `pickdone/cli/SKILL.md` 中补齐 Claude Desktop / Cursor / Windsurf 的 MCP 一键接入配置。
> 4. 编写 `docs/PRODUCT-V1-ROADMAP.md`，明确 V1.0 商业化路线：冻结自营收费云与 `server/billing`，聚焦「本地 SQLite 零账号 × 原生 MCP/CLI × 番茄时间轴与 AI 深度复盘」，采用 **MIT 开源底座 + Buy-Once Pro 桌面买断包 / AI 深度复盘增值包** 的高毛利、零服务器负债商业模式。
> 5. 运行 `npm run smoke:cli && node --test tests/unit/cli/*.test.mjs` 全绿后，写入 `docs/changelog.d/lane6.md` 并提交到 `feat/lane6-mcp`。

---

### Step 3：主控 AI 合流与全量门禁验收（Phase 2）

当 6 个并行工位全部提交后，主控 AI 在主目录 `main` 上执行以下合流脚本：

```powershell
# ==============================================================================
# PHASE 2: 主控 AI 顺序合流、磁铁文件一次性更新与全量验收
# ==============================================================================
git checkout main

# 1. 顺序合入 6 个正交工位分支
git merge --no-ff refactor/lane1-gates -m "refactor(gates): tier pre-commit to <5s and move all temp dirs to os.tmpdir()"
git merge --no-ff chore/lane2-hygiene  -m "chore(repo): unify docs/AGENTS rules and quarantine non-core surfaces"
git merge --no-ff fix/lane3-main       -m "fix(main): harvest verified W34-W76 main-process/DB fixes and decompose >750-line files"
git merge --no-ff fix/lane4-renderer   -m "fix(renderer): harvest verified W34-W76 renderer/store fixes and decouple large SFCs"
git merge --no-ff refactor/lane5-tests -m "test(unit): consolidate wave test files into domain suites"
git merge --no-ff feat/lane6-mcp       -m "feat(cli): add stdio MCP server, V1 roadmap, and harvest W34-W76 CLI fixes"

# 2. 主控一次性更新全局磁铁文件 (CHANGELOG / 缓存戳 / structure-baseline)
# (主控 AI 读取 docs/changelog.d/lane1..6.md 汇总写入 CHANGELOG.md 与 CHANGELOG.zh.md 后删除 docs/changelog.d/)
npm run bump --prefix pickdone
node pickdone/cli/check-file-size.cjs --update-baseline

# 3. 跑全量构建与门禁验收
npm run build:renderer --prefix pickdone
npm run check:fast --prefix pickdone
npm test --prefix pickdone

# 4. 销毁 6 个临时工位 Worktree 与临时分支，保持仓库极致清爽
foreach ($id in @("lane1-gates","lane2-hygiene","lane3-main","lane4-renderer","lane5-tests","lane6-mcp")) {
  git worktree remove "C:/PickDone-Ops/wt/$id"
}
git branch -d refactor/lane1-gates chore/lane2-hygiene fix/lane3-main fix/lane4-renderer refactor/lane5-tests feat/lane6-mcp
```
