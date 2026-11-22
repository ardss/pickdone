# Lane 3（主进程 / DB / Sync）收敛变更记录 — fix/lane3-main

工位：`C:/PickDone-Ops/wt/lane3-main`，基线 `main` (`b60c8f7a`) + `54ea32cd`（db/sync 卫星目录收拢）。
围栏：`pickdone/src/main/**`、`pickdone/src/preload/**`、`pickdone/shared/**`、`pickdone/tests/unit/main/**`、`pickdone/tests/unit/lan-sync/**`。未触碰 7 大磁铁文件。

## 1. §4.1 移植 commit 清单（W34~W76 主进程高价值修复）

以下 40 个 commit 的 `pickdone/src/main` / `pickdone/src/preload` / `pickdone/shared` 部分已全部移植到本分支（`git apply --3way` 逐 hash 落地，冲突按"新波次修复优先于旧波次"人工合流）：

W34 `2c826253`、W35 `a4dc0027`、W36 `52c3c761`、W37 `eecfa1e3`、W39~W43 `9c03ec26` `148501fe` `0f4b5498` `f0031c8a` `a7866f27`、W44~W47 `224bfb3e` `4a6f5541` `55f5c1f1` `ad29a3ca`、W48~W51 `df4d9742` `eace2e44` `25b260a2` `910b6d13`、W52~W53 `b455bff6` `c4c50d2d` `20cfbef2` `f2d47871`、W54~W57 `21ca9d48` `7d09ed06` `0ec4060e` `fc4ecca3`、W58~W59 `0c76bc9f` `3870d1c0`、W61 `cf756c7d`、W62 `2fa4c925`、W63 `ace5cc51`、W66 `be76e6e6`、W67 `ca193070`、W68 `b814adb2`、W69 `0ad14596`、W70 `8474a014`、W71 `91cb1797`、W72 `27e97c46`、W73 `d15e71b6`、W75 `c64e2406`、W76-F2 `2be19e29`。

- 跳过项（无）：§4.1 表内无整条跳过。仅个别 hunk 因 main 基线重构（PR #232）后目标代码不存在而按等效位置落点：
  - `91cb1797` 的 `db-query-todos.cjs`（main 无此文件）→ 落入 `src/main/db.js` 的 `queryTodos`（布尔→1/0 绑定收敛 + categoryId '' 降级）；
  - `91cb1797` 的 `register-ipc-handlers.cjs`（main 无此文件）→ 落入 `src/main/index.js` 的 handler 合并点（Object.assign 改增量合并 + 启动期重复通道 loud-throw）。
- 波次测试文件（`wXX-*.test.mjs`）一律未按原拷贝（反模式 2）；存量测试改为按被修行为更新断言（见 §3）。

## 2. 收拢前后规模

- `54ea32cd`：16 个 `db-*` 卫星 → `src/main/db/`（facade `db/index.js`）；8 个 relay/sync 卫星 → `src/main/sync/`；旧平铺路径保留 1~2 行兼容 re-export。收拢 diff：53 文件，+4781/−4698。
- 本轮移植在收拢后的领域目录内进行：88 个 src/shared 文件变更（+3098/−734），38 个存量测试文件更新（+177/−107），新增 1 个领域命名测试文件（6 tests）。

## 3. 存量测试的断言刷新（对应移植行为的官方新契约）

以下存量测试按移植后的行为契约更新断言（与 archive 尖端同源，个别 archive 亦未同步的按现行代码刷新并注明）：
`d3/d4/d6/d10/d15/d19/d22/att-missing-guard/f2/f3/f6/f4/w7/w13/w16/w28/w29/w30/w31/w32` 系、`tomato-session-behavior`、`tq1-tomato-session`、`sync-groundwork`、`sync-verify-20260920`、`p2-settings-rows-tz`、`perf-boot-gc-after-registeripc`、`unit-ledger-writepoints`、`h7-quit-ack-abandon`、`plan-filter-egress-hydration`、`ux-review-20260919`、`round2-p1-20260921`（UDP 演练走 a52a658e 的 `LAN_SYNC_UDP_UPSERT_MIN_INTERVAL_MS=0` seam）等 38 个文件。要点：
- `machine-local-keys.mjs`：bare `tomatoRunningSession` / `tomatoFloatClosedByUser` 退役出分类器（W55 F2 / W52 F2a 迁移到 `sync.` 命名空间），w13/w16 两套断言按新契约统一。
- `w32` rebind 守卫统一为 W48 fail-closed 单一错误文案；`#3b` fresh-enrollment fixture 去掉 account 残留。
- `p2-settings-rows-tz`：`settingsRowPut` 按 W49 F2 返回落定时间戳（truthy），断言由 `=== true` 放宽为 truthy。
- `d4` meta-GC 测试按 W59 F2 fail-closed 背板显式传 `syncMetaGraceMs: 0`。
- 测试锚点路径随收拢更新（`db-oplog.js`→`db/oplog.js`、`relay-sync-bootstrap.js`→`sync/relay-bootstrap.js`、`db-stats-ops.js`→`db/stats-ops.js`、`lan-sync-egress.js`→`sync/egress.js`、`db-key-read.js`→`db/key-read.js`、`sync-apply-content.js`→`sync/apply-content.js`）。
- 三个 temp-tree 拷贝型测试（w29×2、w32）补拷 `shared/`（W75 F2 后 `src/main/fix-util.js` require `shared/date-key.mjs`）。

## 4. 新增测试

- `tests/unit/main/db-sync-hardening.test.mjs`（领域命名，6 tests）：WRITE_OPS 的 sync.* 排除面、v3 dayPlanState 迁移 5 次失败后升级策略、v10 plain-node 拒绝盖章、`hardDeleteMany` 数组守卫、`upsertCategoryMany` 毒行隔离 + rejected 通道、oplog 墓碑指针 honest-stamp（W42/W56）。

## 5. 验收输出

```
node --test tests/unit/main/*.test.mjs tests/unit/lan-sync/*.test.mjs
# tests 2273 · pass 2273 · fail 0（复跑两次确认；此前单次 run 曾出现 4 项并发时序 flake，
#   d3-sync-defects D2#8、d6-sec-todo-handlers F3、d6-sync-fixes F1 P1 / F6 P2 —— 三文件隔离跑
#   30/30 绿，属存量并行互扰，非本轮移植引入）
npm run build:renderer  # exit 0（CSP dist 环境故障基线前提已满足）
```

## 6. 需主控仲裁（structure-baseline / 门禁）

1. **file-size 棘轮 baseline 升档（代码保持可用，未改 `cli/structure-baseline.json`）**：移植使 5 个文件超出当前 baseline/硬上限，需主控仲裁登记新 baseline（只升此 5 项，其余维持只准降）：
   - `src/main/db.js`：877 行（baseline 801）→ 建议 880
   - `src/main/index.js`：864 行（无 baseline）→ 建议 865（W71 合并点展开所致）
   - `src/main/lan-sync/index.js`：814 行（无 baseline）→ 建议 815（W44/W47 采纳守卫所致）
   - `src/main/lan-sync-bootstrap.js`：820 行（baseline 815）→ 建议 822
   - `src/main/sync-apply.js`：802 行（baseline 800）→ 建议 805
   后续拆分建议：`db.js` 的 queryTodos 段可下沉 `db/`；`lan-sync/index.js` 的 onPeer/onMessage 接线可拆 `lan-sync/node-wiring.js`。
2. **收拢新目录入 baseline 白名单**：`src/main/db/`、`src/main/sync/` 及 `src/main/lan-sync/transport-frames.js`（W69 新增）等新文件按"新文件严档"规则已过门禁，但 `structure-baseline.json` 若有 HEAD 存在性判断，需主控确认收拢目录的登记方式。
3. **冻结门禁锚点**：`check-command-bus` / `check-schema-manifests` / `check-ipc-op-coverage` 等 Lane 1 门禁 pin 了 `db.js`、`db-sync-ops.js`、`db-write-ops.cjs`、`sync-apply*.js`、`lan-sync-bootstrap.js` 的平铺路径内容片段；本分支未改这些门禁脚本（Lane 1 围栏），上述平铺文件保留全量实现（非 stub），门禁可直接运行，但其中 `check-file-size.cjs` 的 5 项 baseline 需按第 1 条仲裁。
4. **`docs/AI-CONVERGENCE-MASTER-PLAN.md`** 在工作区未跟踪（Phase 0 分发的作战手册），未提交，留给主控统一归档。
