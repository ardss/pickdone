## [Unreleased]
- 深链落地与统计加固：TaskDeepLinkView 轮询加销毁守卫（导航离开后晚到的同步结果不再劫持路由或弹编辑面板）；auth 小计覆盖键守卫在 null 增量轮保留（重试后恢复可读的增量不再重复计数）；新手引导进入无遮罩拖拽阶段前销毁 driver 实例（旧弹层/遮罩不再拦截指针、不再出现重复横幅）；CategoryView 把非数字路由 id 视为未知而非静默落到未分类清单；成就连击窗口与 StatisticsView 穿入响应式 nowTick 锚点（跨午夜挂开的统计页不再冻结连击基线）；设置热同步在 blob 缺席时也随行水位推进触发；习惯同毫秒取消勾选 vs 打卡平局保留打卡；snowDedup 清理改用范围谓词（LIKE 全表扫消除）且空转 bump 跳过；staged 版本一致性门回退 HEAD 锁文件 blob（未 add 的 lock 不再伪造 staged 绿）；pre-push 收集全部推送 ref（多 ref 推送宽备而非静默只取首条范围）；TOCTOU 容错读覆盖 fingerprint/i18n/op-feedback 三门；run-all 暂缓打印真实等价命令且 --max-files=0 按 USAGE 拒绝；CLI 日期拒绝带符号时间戳；addTodo 对回收站重复抛 DUPLICATE_IN_RECYCLE_BIN 而非返回 null（importEvents 不再把从未创建的行误报为无法回滚）；dida/TickTick CSV 子任务导入可表示的子字段随行携带、其余计入 lost/skipped（对齐 W77 Todoist 合同）。
- 同步安全对齐：机器本地设置谓词吸收 W16 的 8 个设备配置键（winBounds/winIsMaximized/closeActionMinimize/closeTrayNotified/appLocale/enableHardwareAcceleration/autoDownloadUpdates/aiAllowWrite——对端不能再推送 AI 写授权门），锁屏 CLI sync 通道同时拒绝 set-enabled/relay-disable/relay-forget/relay-sync（只读 status 保持开放）；hardDelete/hardDeleteMany 级联删除 pd.taskProject.v2 成员键（加匹配的启动 GC 规则让既有孤儿收敛），孤儿不再向对端扩散；加密库恢复探针对瞬态页读取失败回答 unknown（不再因磁盘噪声重命名/回滚健康加密库）；ProjectOverviewView 证据重载加 seq token（旧快照不再后到覆盖）且逾期计数与负载芯片统一 dayStart 口径；TagAllView 改用 memo 化 countTags 单一来源、芯片补 Space 激活对齐；SearchView clearQ 置回声守卫；run-all DEEP_FILES 路由加裸名碰撞守卫、native-crash 重跑吸收写入 flake 台账、被拒收的红跑不再向覆盖率棘轮写 failCount:0；MCP resolveDay 校验日历日期（2026-02-30 → USAGE）、裸 tomato record fix --succeed 抛 USAGE、里程碑索引要求严格整数、pre-commit 语法门覆盖大写 .JS/.MJS 扩展名。
- 幽灵旧项目 id 不再复活为空 prj_legacy_* 记录（PROJECT_IDS blob 与活行+墓碑求交）；projectV2 fromCategory/recoverLegacy 对部分写做补偿（还原旧链接、中途失败移除本次新建记录）；项目重命名守卫对齐 projectV2/update 真实契约；回收站「还原到今天」与 leftovers 打扫改读 store/todayBounds 锚点（跨午夜安全，净删 4 处内联 startOf）；共享英文时间 peel 成为真单一来源（W88 保守守卫并入、renderer 本地副本删除、CLI 自然语日期终于解析「明天 3pm」）；episode timeline 限 1000 条出线、actorType 闭族校验；date-key 容忍非法 Date；oplog 旧指针播种进事务；推送期波名拦截不再误杀被修改/重命名的既有波名测试；fail-wide 推送不再带 60 文件预算（宽备不再静默零测试）；损坏 flake 台账跳过 30s 等待；work add-episode 备注清洗内嵌换行（杜绝字段键注入）；sync pair 严格校验 --port/--timeout、relay --root-key 按 64 位十六进制校验；env-clean 给 .dev-data 加 12h 陈旧守卫（活体开发数据目录不再被中途删除）；tap-blocks 保留连续 Subtest 序言。
- 复盘 insights 不再拿多日周期总量对比单日基线（平淡一周曾虚报 +199%）；EditPanel 采用远端（刷新）现在丢弃待存本地编辑而非冲刷覆盖对端（W43 discardPending 终于接线）；editSave requeue 以较新待存补丁优先、持久化探针 cancel() 可废止在途重试；ProjectDocs 撤销对原生 Project V2 项目生效；DepView 不再卡 Loading 且渲染 V2 截止日；日历时间块拖放记录芯片真实拖前日供撤销、芯片同步与 rowChipSync 排队串行；DayRail 拖放走 crossDayMovePatch（提醒重锚）、彻底清除覆盖原生 V2 里程碑属主；revisions.cjs 闭柄不再抛错、NOT-NULL 约束帧不再楔死拉取轮；调度器重复 key 清除旧定时器（消灭幻影提醒）；含「二」的中文自然语日期（十二天后/二十天后）可解析；越界 12 小时制时间（25am/3:75pm）被拒绝；milestone-gc 容忍损坏数组元素；run-all 组合 TAP 真实计数 not-ok 块（假绿守卫修复），pre-push 二层改按推送区间取范围（此前每次干净 push 静默零测试）；skill/mcp 子命令按解析位置参数派发；sync relay 应答失败响亮报错；MCP 补空标题、null/负 limit、写门提示语、纯通知批次四类守卫；restore --dry-run 按回收站池解析；clean --dry 通过隔离门；env-clean 文件工件报告真实体积。
### 新增
- 跨端共享架构底座（`shared/`）：统一浅色/深色设计令牌（`shared/design-tokens.css`，曜石深色 `#12151a`/`#1a1e26` + 品牌青 `#0f9d8f`/`#22b3a4`）、统一跨端客户端 SDK（`shared/cross-platform/client-sdk.mjs`，持久化令牌 + 30 天静默续期 + 三路冲突解决）、跨端番茄与工作量引擎（`shared/cross-platform/pomodoro-engine.mjs`，`idle|focus|paused|break` 状态机与日负载计算），以及统一的日期时间戳换算原语。
- 桌面端专注支持暂停/继续（`pauseFocus` / `resumeFocus` 状态流转、`TomatoBar.vue` 暂停/继续按钮与双语词条），并在已挂载任务时保持全页专注入口可见。
- 配套生态端基于共享底座全面升级至统一 v1：Android 移动端（`mobile/` 接入统一 `--pd-*` 曜石深浅色主题、修复 `scheduledDay` 单位错位、持久化会话与静默续期、SQLite 富字段迁移/墓碑删除/`projectsV2`、番茄与负载容量条、中英双语并通过 `cap sync android` 同步）、浏览器插件（`extension/` 补齐品牌 PNG 图标、统一深浅色弹窗、备注字段、`423`/`503`/`401` 状态提示与打包脚本）、VS Code 插件（`vscode-extension/` 新增 `pickdone.quickCapture`、支持 Project V2 与安全端口探测及打包校验）、Web PWA（`web/` 修复写队崩溃与离线队列绕过、接入持久化会话/静默续期/三路冲突/番茄负载条与 `projectsV2`）及自托管中继（`server/sync-relay.mjs` 新增 `/v1/healthz`、`--store` 别名、`Dockerfile` 与部署说明）。

### 变更
- 桌面端本地门加固与生命周期闭环：`capture-endpoint`（`127.0.0.1:7789`）与 `cross-platform/http-bridge.mjs` 统一接入锁屏 `423 Locked` 拦截、`onMutate` 实时刷新桌面端/调度器/监听、`safeStorage` 密钥加密、`POST /crossplatform/refresh`（24h 令牌 + 30d 续期宽限）、开机自启以及退出/迁库时干净关闭。
- 桌面端核心体验一致性打通：`QuickAdd.vue`、`TodayView.vue`、`TodoItem.vue` 统一支持 Project V2（`prj_*`）与传统分类；今日时间轴（`DayRail.vue`）与日历时间块（`CalendarView.vue`）拖拽双向同步；今日空列表新增一键快速添加引导；编辑面板恢复“中”优先级；放弃专注确认弹窗按钮顺序统一为 `[继续 | 放弃]`；`SettingsSyncTab.vue` 样式抽离至独立 CSS；移除生产依赖中的开发期类型包。
- 隐私与仓库治理：清除 `browser-dev/todo-browser-shim.js` 中的个人任务泄露、脱敏 `LR-REPORT.md` 本地绝对路径、替换单测中的真实局域网段，并清理 50 个已合并/过期远端分支。

- 撤销跨同步重载历史屏障时，用户重载前自建任务现在会落软删墓碑（按行屏障 id 门控）；删除已被对端移除的任务不再弹假成功撤销 toast；被取代的 pending-upsert 条目立即回写 LS 镜像。LAN 发现 stale-pin 的 host+port 原子保持（不再制造不存在的地址对）；重复 att-chunk 重传不再双计已收字节；plan/tomato 删除回退戳的 updatedAt 对齐已解析 deletedAt（消除 NULL 纪元最老墓碑年龄）。MCP list_tasks 对未知 range 抛 USAGE（缺省 range 的全库查询不变）；edit --reminder "" 走完整 B3/B13 清除路径（锚定 offsets/extras 随主提醒消亡）；裸 add --estimate 抛 USAGE；edit --dry-run 预览 remind-offset/extra/estimate 并执行空内容守卫；list <错token> --on 抛未知首词 USAGE；run-all 失败重试路径不再依赖 cwd。
### 新增
- 原生 MCP Server：`pickdone mcp` 启动零依赖的 JSON-RPC 2.0 stdio 服务，暴露 7 个 AI 工具（`pickdone_overview` / `pickdone_list_tasks` / `pickdone_search_tasks` / `pickdone_add_task` / `pickdone_complete_task` / `pickdone_update_task` / `pickdone_weekly_review_context`）。默认只读；写入需 `--allow-writes` 加隔离 `TODO_DB_DIR`。`cli/SKILL.md` 内置 Claude Desktop / Cursor / Windsurf 一键接入配置，`docs/PRODUCT-V1-ROADMAP.md` 给出 V1 商业化路线（MIT 底座 + 买断 Pro）。
- `docs/ARCHITECTURE-BOUNDARIES.md`：Core Tier（Electron 桌面端 + SQLite + AI CLI/MCP）与 Quarantine Tier（`server/billing`、`mobile`、`web`、`extension`、`vscode-extension` 冻结维护区）边界定稿，根目录与 `pickdone/AGENTS.md` 双指针同步四大工程铁律。

### 变更
- 门禁三级分层：pre-commit 降为秒级静态门（语法、staged eslint、环境边界、文件尺寸、源码契约、提交身份、波次命名测试拦截），全量单测池移入新建的 pre-push 层，终结 `[--no-verify]` 时代。新增测试文件命中 `wNN-`/`dNN-`/`roundN-`/`batch-` 等波次命名将在提交时被硬拦截。
- 测试临时目录全部迁出仓库树：夹具统一落 `os.tmpdir()/pickdone-tests/`，`env-clean` 同时清扫命名空间根与历史家族，仓库树内 `.tmp-*` 残留归零。
- 文档归口：`pickdone/docs/` 并入根 `docs/`（git mv 保留历史，引用全量更新）；44 个历史分支与冗余 worktree 打 `archive-*` tag 后移除，六个 SSD 工位合流回 `main`。

### 修复
- 从封存的 W34–W76 波次（`archive/w76-dirty-snapshot-20261122`）按分拣表移植 40 个主进程/DB/同步修复：启动恢复链顺序、撕裂态防护、LAN-sync stale-pin 逃生、marker 字节预算、UTF-16 安全截断、MetaGC SQL 聚合、Relay 重复帧游标、快照分块加固等，全部落在新 `src/main/db/` 与 `src/main/sync/` 领域目录内并保留兼容 re-export。
- 渲染端/Store 同法移植：DayRail/QuickAdd/nlDate 交互修复、统计窗口语义、撤销/回收站加固、无障碍批次（Lightbox 焦点陷阱、tablist 语义）、dragover 热路径 memoization、已完成任务拖拽守卫；七个超限 SFC 解耦为领域模块（全部 .vue 回到 600 行以内），db.js/tomato/habits/main.js/todo/category 的超棘轮块同步拆分。
- CLI 波次移植：`sort/deps/subtask` 强制只读 `--dry-run`（闭合 P1 隔离绕过）、严格数字旗标解析、负 `--limit` USAGE 拒绝、`edit --dry-run` 镜像 desc/category/difficulty、JSON 信封一致性、空白名分类不再出项目卡。
- 发版门禁加固：linux `latest-linux*.yml` 对账审计真实 dist 根；js-yaml 缺失 fail-closed 不再静默跳过；Windows 三件套对账 `latest.yml` 与打包内 `resources/package.json`；发布日期改 Asia/Shanghai；找回 `release-finalize.mjs` 丢失的 `patchJsonLd` 导入。

### 修复
- 导入去重在真实管线里终于生效。W53 的免时区身份键在生产路径是死代码：`rowsToItems` 总是先把 due 字符串转成毫秒数，而身份判断遇到数字直接跳过，于是跨时区的定时任务重复导入依旧发生。现在原始 due 字符串一路携带，存储侧由行内 `tz` + 时间重建同一身份。`2026-02-31` 这类越界日期改由 strict 解析（注册 `customParseFormat`）拒绝，不再悄悄滚到 3 月；导入指纹改用脱敏后的内容，含制表符或连续空格的标题不再永久重复；`packReminders` 与读取侧同一套归一化；Todoist labels 映射为 `#标签`，子任务丢失的日期/优先级计入报告。
- 休息阶段放弃前先认领相位，浮动窗 tick 并发不再把已取消的休息二次结算并重复播报；空闲态放弃提前返回，不再为这个窗口从未见过的相位发 clear/idle 公告。过期专注作废改为对照相位自己的计划时长戳，专注中途调小番茄时长不再吞掉一次真实完成的专注。
- 启动顺序：设置先于分类 init 合并 LS 墓碑加载，刚同步完的机器上「永不清理」的保留设置被尊重，而不是被 30 天默认值抢先定格。习惯模块见过未来 schema 的 blob 后持久化响亮拒绝，堵住降级淹没：一次编辑就抹掉未来版本数据的洞。
- 卫生：删除两个语言分片里恒为空的 `previewSuffix` 死槽位及 RepeatModal 的死插值；删掉 boot-contract 里恒真断言；修正陈旧测试头注释（dw2-taskmenu、misc-ipc）；孤儿 `.tmp-*` 目录纳入 env-clean 家族清单清扫（ESM/CJS 两份同步维护）。
- W91 维护波：P1 —— flush 隔离区再次为 todos/tomatoes 记录真实 id（提取器只读 `r.id`，而这两个缓冲按 `taskId`/`tomatoId` 键控，且 parked-blob 读者从不匹配 parking 实际写的 op 名键——W39 F2 的 relay 停驻游标保活对这两个家族一直静默失效）；遗留零 deletedAt 的分类墓碑出站带指针年龄而非纪元最老 0（不再输给任何入站活行，与兄弟分支对齐）；脏 day-0 锚的年度重复规则回退到 1 号而非整年静默跳过；置顶/取消置顶与全部子任务开关快捷键不再在弹窗或锁屏后触发；编辑面板改截止日不再平移锚在其他日子的附加提醒（与拖移通道对齐）；失败的诊断日志批次重新武装重试定时器而非永久滞留；番茄 attach 对内存未命中任务先做一次 getById 再决定是否空挂；Ctrl+N 改轮询快速添加挂载而非固定 120ms 竞态；`list --view --limit N` 按视图上限取数、过滤后再切片（截断哨兵不再被视图过滤吞掉）；`add --dry-run` 镜像真实 add 守卫；`repeat on --skip-weekends=false` 真正能关闭种子默认的周末跳过；MCP 负 limit 报 USAGE。
- W90 维护波：P0 —— `milestone <project> add|rm|link|unlink` 现在与 `work` 一样过 P0 隔离门（W80-F1 的门对 milestone 的双参数形态从错误的 argv 位取子 op，所有 milestone 写入一直无门直落真实用户库）；`edit <t> --date none --reminder <time>` 不再销毁刚写入的提醒（日期清除后重显式提醒，dry 镜像一致）；`subtask <t> add --dry-run` 镜像真实运行的 EMPTY_CONTENT 拒绝；`category cleanup-empty` 预览不再要求写门（仅 --yes 受门）；裸 `deps` 报 USAGE 而非 TASK_NOT_FOUND "undefined"；journey-sync 在非 Windows 上清理临时实例目录；字符串 sort 的相同过滤器重复保存不再重aging LWW 戳（幻影 delta）；窗口内未来戳的番茄专注在启动时恢复而非无账作废；遗留 "null" 重复哨兵不再在完成时铸造幽灵重复实例、不再把字面 "null" 写进 xlsx 导出；番茄浮窗回退任务池跨午夜跟随响应式日戳；演示播种器用日历原语步进日期（DST 安全）。
- W89 维护波：`edit --dry-run` 现在与真实运行同样校验 `--priority` 0-3，并镜像 `--date none` 的完整清除形状（提醒/偏移/附加 + wouldClearChips 注记）；`tomato record rm|fix --dry-run` 改为只读预览，不再不可逆改账；`tomato record fix --task X --free` 矛盾组合拒绝、裸 `--task` 报 USAGE；损坏的调度器提醒水位不再能重新武装历史提醒轰炸（整串数字校验）；共享文件扫描器兑现其声明的 skipDirs 选项；大写 V 版本 tag（`V1.2.3`）不再按 0.0.0 比较；快速添加补账拒绝 "0" 分钟（不再有种出 1 分钟幻影专注）；NL 日期 chip 在过时时间滚动后不再与落地日发散（yesterday/weekend 标签跟日期走）；日历离开时间块视图恢复光标月份而非跳回今天；置顶/取消置顶改用共享重排序尺度哨兵，同日下一次重排不再静默抹掉置顶。裁决回滚：本轮挖掘出的三个反向修复按权威学说撤销（plan/category 戳守卫 vs D20-B12 冲突恢复 verbatim 契约、tomato-session 过去钳制 vs 过期专注补偿流、时间线去重键 vs W25 双补账合法学说）——原钉为准。
- W88 维护波：`repeat on --skip-weekends=false`（与 `--skip-holidays=false`，两种旗标形式同）现在真正关闭该选项而非开启——lib 层读取点从未纳入 W84/W87 真值家族；MCP `update_task {date:""}` 执行完整日期清除（提醒/偏移/附加提醒/芯片快照），不再因只清 todoTime 把它们留在旧日；中英混排文本里的裸 `H:MM` 不再被当成提醒时间吞掉标题（"比赛 2:45 结束"），非法数字日期不再阻断其后的星期/月份词，Ctrl+Shift+N 不再唤起快速添加，无日期芯片保留已消费的 NL 时间进标题而非静默丢弃；deps `rm --dry-run` 与真实运行同样拒绝非前置任务；`view add --priority/--category` 裸旗标报 USAGE 而非静默建出无条件视图；`settings set <数字键> clear` 报错而非静默写 0；capture 端点与其他路由一致接受 /capture 带查询串；审计内容截断不再切断代理对；任务标题消毒器补齐 DEL 与 C1 控制符；仅 ".xlsx" 的导出文件名回退 todos.xlsx 而非隐藏点文件；跨平台桥回报真实绑定地址。
- W87 维护波：空格形式布尔旗标（`--replace false` 等）与等号形式一致地 coerce，不再存入真值字符串 "false"（W84-F2 只覆盖了最初四个旗标，扩容后的旗标集整批回归）；findings/decisions 现在才真正在配对设备间增量同步——v14 迁移漏注册了这四个写 op，此前编辑只在全新设备的全量快照里 travel；习惯同步 blob 不再每轮对自己的 savedAt 戳做墓碑→复活churn（blob 行所有权改由 settings-families 真相源派生，两套手维护集合不再漂移）；恢复习惯列表时墓碑同步作用到持久化副本，删除的习惯不再在下次启动复活；撞零点钳制的手动番茄补账按真实窗口落账，不再种下幽灵专注分钟；给过去的日子补账保留点击的分钟，不再搬到今天的 now−30；番茄跨窗口陈旧对端同步不再覆写进行中相位的计划时长戳（可恢复的专注可能被误判作废且无账本行）；env-clean 不再删除 %TEMP% 里命中家族名的陈旧文件；版本码对 100+ 分量正确排序；run-all 延迟提示重建 --suite；另修：删除 relay 死分支、commit-identity 门在无历史仓库给出具名错误、--minutes 0 的 CLI/db 边界注释定为有意更严。
- W86 维护波：重复模板实例生成按日历日步进携带截止时间/附加提醒，DST 切换不再让生成的每个实例墙钟偏移 ±1 小时；MCP `update_task` 改日期现在像 `edit --date` 一样重锚提醒并迁移日程芯片（第三条写通道把 D18 已关闭的分叉 bug 又引回来了）；`env-clean` 不再清掉 `tests/.artifacts/visual-web` 视觉基线与 flake 台账（保护名单 + 与其他目标相同的 12h 新鲜度守卫）；/handoff 导出传真实 episode role 与来源 `lastVerifiedAt`，不再硬编码 human/未验证；审计归档清理改为逐字段比较排序，pid 更宽的写者不再让自己的新归档被删；统计日标签在自定义区间跨年时带年份消歧（同标签两天曾静默合并成一行 CSV）；日历边缘自动翻页不再每次被中断的拖拽泄漏一个 document mousemove 监听；`restore-backup` 对 JSON null 快照报 SNAPSHOT_INVALID 而非裸 TypeError；`check-version-consistency --staged` 与兄弟门禁一样洗涤 GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE；「凌晨12点」解析为午夜而非中午；无法解析的 `auto-*` 备份名纳入 W34 给 `evt-` 侧的同款垃圾回退；AltGr 快捷键（保存为 `altgr+x`，实际按键是 ctrl+alt）现在真正能触发。
- W85 维护波：任务 A 的预估冷取不再被"取回在途时用户编辑了任务 B"清零（写优先守卫此前比较全局序号，A 的取回值被丢弃且停在 0 直到下次缓存失效）；日历中已完成的 chip 不能再被拖去别天或拖出月缘（其余拖拽入口早已拒绝，唯此漏）；DayRail 事实轴保住 DST 回拨日的最后一小时（24h 毫秒日界把 23:30 起的记录整条吞掉而非裁边）；项目总览"今日负载"按共享 dayStart 口径计入漂移行；番茄账本弹窗跳过无结束时间的记录，不再 NaN 排序渲染 Invalid Date；超过 13 小时的日程事件导入按账本上限截断专注分钟，不再在任务已建后失败并回滚整条事件；`backfill/record fix --at` 拒绝 `24:30` 类时间（dayjs 溢出曾把账本静默写到别的日子）；默认分类指向已删分类时降级为"未分类"+警告，不再卡死每条 `add`；`attachment rm` 在回收站孪生行共享文件键时拒绝（此前 restore 拿回断链附件）；裸 `plan --date` 旗标报错而非静默锚到任务自身日；损坏的芯片快照保留并警告，不再未恢复即删。
- 门禁修复：cache-stamp 暂存豁免按每个被改资产自己的行比对（六枚戳共享同值——任何无关 bump 都曾放行）；fingerprint 与环境边界路径规则识别本仓真实盘符布局（`X:\Project\...` 两道门都看不见）；ESM import 图扫描双 script SFC 的第二个块；hover-contrast 自检移到通过行之前并改 `--selftest` 旗标；esm-graph 解析容忍文件在遍历中消失；ui-smoke 汇总行打印真实换行。
- W84 维护波：CLI 布尔旗标等号形式支持 `--flag=false`（空格形式与 W69 四个特例早已支持；此前 `--replace=false` 会真清当日芯片、`--folder=false` 会建出文件夹）；`settings set <key> clear` 可把字符串设置清回空默认（空串此前直接被拒）；导入事件校验 tag 名，含分隔符的 tag 不再变成幽灵（侧栏有计数、任务永不可达）；`tomato list --limit 0` 按 B12 契约返回零行，不再静默翻 30 条；`record fix --rest 0` 被接受（0 是合法存储时长）；时间块视图不再双侧丢漂移行（todoTime 锚在可见周外的行），小时槽与落点改日历原语，DST 换日不再错位一小时；账本里编辑 0 分钟弃账保持 0；跨零点回绕的提醒行移到次日，不再落在同一天早已过期；习惯月历补位格显示打卡点；恒真的死接口 `category/add` 删除。
- 门禁修复：command-bus 门禁四套 op 提取正则数字感知（`projectV2Keys` 曾被拦腰截断，带数字写 op 静默漏出写全集）；file-size 基线遵守 legacy net:null 契约（只做行数判定——修辞检查曾对真拆必假红）且 `--update-baseline` 终于迁移这些条目；i18n 扫描看见 element-plus 选项对象键（`title:`/`message:` 形态）；token 规则封堵 `white`/无 α `rgb()`/`hsl(…,100%)` 白底；cache-stamp 豁免在读不出 staged blob 时 fail-closed；摘要门禁的 runner stderr 不再与 TAP 同文件（迟到的 stderr 行可伪造 `# fail 0`）；gate-doctor 的 node_modules 检查真的测 vitest。
- W83 维护波：项目页截止日期弹窗恢复可用——`inputPattern` 写成了字面量正则 `\S`（反斜杠+S），任何输入在日期校验前就被拒；任务删除与编辑面板改用共享重复任务谓词，legacy `'null'` repeatId 哨兵不再弹范围删除弹窗（其"全部"档可能批量误删同哨兵普通任务）；里程碑倒计时与总览截止文案改日历差（毫秒除法在 25h DST 日读"还剩 2 天"，与自己的配色类互相矛盾）；统计 7 日时间轴注入响应式 now，跨零点重算；NL 日期解析与里程碑全日期校验锚定目标月 1 号并逐位 roundtrip（W82 月末家族最后两个副本）；里程碑 id 生成碰撞后 fail-closed 不再返回被占 id（union-merge 唯一性前置）；settings 同步行接 W37 单调戳守卫，重放旧戳不再把行龄拨回污染 LWW；events 导入把负值 estimate 钳制计入报告。
- 门禁加固：staged-lint 覆盖兄弟 `test/` spec 目录；dualwrite 台账对动态键写点做 0 基线棘轮（template-literal 键此前永久仅 warn）；boot-order staged 熔断守卫与主过滤同锚定（仓根布局下原为死接线）；i18n 块窗口扫描 EOF 不再裸栈崩溃；灰字 token 规则覆盖 4/8 位带 α hex；IPC op 覆盖扫描识别双引号与模板串 op 名。
- W82 维护波：月末日期解析不再溢出到错误月份——CLI 裸 `月/日` 与里程碑日期（共享解析器）先锚定 1 号再设月/日，29-31 号当天 `2-15` 落 2 月（不再落 3 月）、`2-30` 被拒绝而不是静默进位；取消勾选子任务不再误删 `repeat on` 预生成的未来实例（undo 路径的 renewal 判别器接管清理）；对从未完成的任务执行 `done --undo` 直接跳过，不再幻影重盖 `updateTime` 假 LWW 新鲜度（也不误删重复组未来实例）；三条行级 delete 路径（番茄/计划/episode）绑定前归一化垃圾墓碑戳，sync 通道的 `"0"` 不再打爆 NOT NULL 约束回滚整批删除；TagView 遵循共享到期窗口语义（`today`=1 天）且排序 NaN 安全；清单同日重排在任一行缺 `taskSort` 时保持确定顺序（脏序不再批量落盘）；番茄专注记录时间轴按日长比例定位段，DST 换日不再偏移；today 行拖到无日期行改为静默原地，不再弹假"已移动"。
- 门禁完整性：设置弹窗逐 tab 巡检真的在走 tab（原循环条件 `i < undefined` 零执行=永久假绿）；DEFERRED 标记不再可被测试打印同形行伪造（plan 锚定+尾窗契约）；cache-stamp 的 staged 豁免校验 `?v=` 戳真的变了；提交身份在提交创建前做 config 级拦截、pre-push 再查 HEAD，堵住配错邮箱直接公开的窗口。
- W81 维护波：跨端桥接入口不再截肢任务富字段——别名行 put 分支补全全部持久化列（子任务/依赖/优先级/排序/提醒/重复组/状态/预估/图片等），移动端 push 不再经默认值路径静默清空它们（fileAttach 按 DTO 安全契约保持设备本地）；filter 删除改走共享墓碑戳规则，字符串 `'0'`/垃圾年龄不再污染 LWW；无戳 blob 墓碑不可反驳且豁免保留窗剪除，关闭删除/复活 ping-pong；CLI 焦点绑定识别迁移后的 `sync.tomatoRunningSession` 键（带一版 legacy 回退），专注中任务删除时的 detach 真正落写；staged-lint 镜像移回仓内，部分暂存文件重新在项目 eslintrc 下 lint（并补根配置副本与 `--no-ignore`）；`ui-smoke` 失败传播真实退出码；repeatOn 批量实例同日排序递降链（1024→512）不再碰撞；跨零点后 todo 视图分组重推导（响应式今日基准 + viewEpoch bump）；完成不存在的行不再播报成功；跨日拖拽在 DST 变更日保持钟面时刻。
- 门禁修复：run-all 的 EXCLUDE 加碰撞守卫（裸文件名命中登记路径之外即硬红，不再静默剔除）；flake-retry 覆盖 `.test.cjs` 套件；check-test-summary 的 DEFERRED 分支不再把全量 TAP 泄漏进 `%TEMP%`。
- W80 维护波：CLI work 隔离门现在能拦住 `work <id> add-*` 写操作（此前子命令解析错位一个位置参数，finding/decision 记录绕过了隔离库门禁——P0）；恢复的任务保留交接字段（`handoffTo/From/Note/AckedAt` 曾在某条写入分支被丢弃），restore 重打 `pd.project.v2`/`pd.taskProject.v2` meta 家族（备份/恢复此前会静默丢掉它们——HIGH）；清除任务时连带删除项目成员键，恢复指向已删项目的任务会丢弃过期成员键而不是复活幽灵成员；MCP server 不再广播已删工具，分页返回诚实的截断元信息，batch 数组逐元素校验，协议版本协商补齐；FilterView/SearchView 排序与搜索窗口全应用对齐（NaN 安全比较器、缺 taskSort 沉底、年窗口边界基于 `dayStart`）；带引号的 CSV 单元格导入后保留引号。

## [0.4.0-beta.41] - 2026-11-20

### 新增
- `sync forget --device <id>`：只删一条失效的设备记录。已经不存在的设备（早前在第二个端口上跑的开发实例）以前没有安全的清理办法——`sync unpair` 会轮换唯一的共享配对密钥，所有正常设备都会被踢下线重配。`forget` 只清掉这台设备的 peer 记录、手动地址镜像、番茄运行公告行和推送水位，保留共享密钥，其他设备无感。

### 修复
- 侧栏主题按钮不再借用"设置"按钮的类名。六个活体 UI 套件用 `.sn-account-gear:not(.sn-account-trash)` 定位设置入口，而新按钮在 DOM 里排在齿轮之前，于是点击被主题切换吞掉、设置面板打不开——提交门禁看不见（活体池被推迟），是这条分支的第一次 CI 运行抓到的。主题按钮改用自己的 `sn-theme-toggle` 身份，外观由联合规则共享。
- 自动更新不再对「没有更新源」的安装反复重试。`electron-builder --dir` 打的包不含 `app-update.yml`，而 `autoUpdater.isUpdaterActive()` 只判断是否为打包态，于是每 4 小时的检查照常发起、抛 `ENOENT ... resources\app-update.yml`，又被归为网络瞬时故障——每次唤醒重试 3 次，一个永远无法自更新的包每天白写 4 行日志。现在更新源文件缺失时更新器直接静默停用（`active:false`，不检查、不重试、设置页不显示入口），同时把「更新源文件缺失」归类为更新源缺失而不是网络故障。

### 工具链
- 覆盖率棘轮改为读本轮自己写出的 `coverage-summary.json`，不再从 node 的原始 TAP 表里抠数字。那张表把测试文件本身也算进分母，于是 Windows 腿读成 60/70/49，而基线 79/83/75 是在不含测试文件的仪器下校准的——这是一条再怎么补测试也消不掉的假红。TAP 抠取只保留为"本轮没写摘要"时的兜底。
- 备份同秒冲突测试不再把墙上时钟当夹具：CI 里第三次写在第一次之后 3.7 分钟才落地，根本没有冲突，实现正确却被判红。`-dup1`/`-dup2` 链改由私有目录 + 固定 stamp 直接调用 `uniqueSnapshotName` 证明（`handlers/backup.js` 已把它导出为测试缝）。
- 新增 `cli/check-version-consistency.cjs`：`package.json` 与 `package-lock.json` 必须报同一个版本。手工改清单版本号时漏改 lockfile，而提交门禁把两个文件都判为"版本中性"（清单仅差 version 字段、lockfile 完全没动），单测阶段被整体跳过，漂移只以 P1-4h 单测的形式存在——而那条单测正好被同一个门禁 DEFERRED 掉了。新门禁进 pre-commit（毫秒级，读 staged blob）与 `check:all`；同时 `lockVersionOnly()` 在两侧版本不一致时不再给出中性判定。

## [0.4.0-beta.40] - 2026-11-20

### 新增
- 左侧栏底部新增深浅色切换图标，位于同步、回收站、设置之后，折叠态同样提供。图标显示当前主题（深色时是太阳），点一下切到相反的明确模式；设置里的「跟随系统」仍然有效并实时跟随 Windows 切换。底部四个图标改为独立紧凑间距，账号名不再被挤成省略号。

## [0.4.0-beta.39] - 2026-11-19

### 更新
- 独立项目模型与任务显式关联：项目新建、改名、归档及恢复不再混用分类和标签；历史无名项目按原 ID 保留，不猜名称、不改原任务。
- 桌面项目总览、任务编辑、CLI、工作交接和 LAN 更新统一读取独立项目。项目截止日期、文档和里程碑纳入备份，浏览器与类型接口补齐。
- 补充跨端与恢复测试；此版本在完整门禁及安装验收前仍为本地候选版本。

# Changelog（中文版）

## [0.4.0-beta.31] - 2026-11-18

### 修复
- 右侧抽屉：「继续工作」及项目交接实验区不再默认显示；必须明确启用开发者预览和功能开关。旧版本同步过来的开启状态也不会强制向普通用户显示，已保存的工作轮次、发现、决策和来源记录保留不动。
- 番茄钟列表按钮：统一图标左右空间，修复选中或取消时高亮图标不居中；将样式从新手引导组件迁回任务列表组件。
- 番茄钟专注条：开始专注后和「放弃专注」按钮恢复语义红色；未开始保持品牌绿色，休息保持橙色。
- 增加相关界面回归断言，更新隔离 Electron 中默认隐藏、预览开关、记录增删改、交接复制及重启恢复的验收测试。

## [0.4.0-beta.30] - 2026-11-16

### Fixed
- LAN 同步（QA-R7 P0，真机双机演练）：发起端配对在持久化新 peer 之前就重启了活节点，导致每轮同步 targets=0 直到下次完整重启，删除只能靠对端 5 分钟周期拉取传播。两条配对流程现在都在重启前先持久化 peer（重启时的 restorePeers 是被证实的注册路径），重启失败时回滚刚写入的记录、保住 fail-closed 契约。端到端：配对后首轮立即确认，发起端删除 ≤2 秒到达对端（原约 5 分钟）。
- LAN 同步发现（QA-R7 §7）：六位码配对跨机失效，根因是 UDP 兜底通道只在 bonjour-service 缺席时才启动——正常安装下发现完全依赖 mDNS，而 mDNS 查询经常跨机无应答（广播却能跨机到达）。UDP 兜底现在无条件与 bonjour 伴跑，广播+监听不再依赖跨机 mDNS 查询回路。

## [0.4.0-beta.29] - 2026-11-10

- PickDone 2.0 工作连续性里程碑（PD20 长程）：Task→Episode→Finding/Decision→SourceRef→Handoff 全链闭环（迁移 v14、CLI、EditPanel UI、handoff 导出）；跨端桥接受理无 Origin 头的已认证原生客户端（loopback 锚定，认证零弱化）并加固错误恢复；Android/Web/扩展三客户端落地（离线 PWA outbox 真桥同步、Capacitor 原生 HTTP 配对、MV3 捕获含用户可见端口冲突哨兵、深链与拖拽互通、VS Code VSIX MVP）；安装链新增五表面身份审计与一键备份/升级/回滚演练；独立 QA 判定候选 GO-READY（候选态 ≠ Publish）。
- 本线以下为维护分支累积的 [Unreleased] 条目，随本候选一并交付。
## [Unreleased]

- 更新链路（W33，#224）：404 重试风暴根治——release feed 缺失（HTTP 404 / ENOTFOUND / 无已发布 release）归类为 FEED_MISSING 且绝不再挂 30s 退避（瞬时错误保留每次唤醒 3 次预算），状态暴露 lastCheckError {kind, at} 使"该 tag 无公开 release 资产"可与网络故障区分，同类 feed 缺失错误只广播一次。回归测试钉死：持续 404 → 零重查；瞬时错误 → 有界。

- 渲染层（W33）：回收站恢复失败会永久丢掉面板里未保存的子任务/附件编辑（takeDirty 排掉脏标记后失败分支无补偿——现在 catch 里补标回）；远端同步指纹漏 deadlineTs，同行只改截止日的入站编辑被判为"无变化"，面板可拿陈旧 UI 值静默覆盖 peer（与 repeatId 同类 J3）；30s nowTick 不再每半分钟销毁重建全部 Chart.js 画布（ChartCard 内容指纹守卫）；DayDeck 注入样式去重；浮窗放弃 ghost 定时器与 SearchView 回显多余 commit 清理。
- 主进程（W33）：番茄崩溃补偿不再把墙钟时长当专注记账——专注中段宕机两天后只记阶段预算（tomatoTime），不再是 600 分钟幻影账；snowDedup 键帽真正收敛（全键年轻时按年龄删匹配 0 行、表无界增长且每次落账空付 COUNT）；渲染端发起的通知补上锁屏感知 click 路由（原来点了没反应）；浮窗重建后不再继承死窗的握手新鲜度（20s 假健康窗口关闭）；显示器探测全失败时 quick-add 不再落屏外（x=-240）；setMetaMany 补 manifest 行（该写 op 游离在总线契约外——一条路径抛 USAGE、另一条静默绕过盖章门）。
- 门禁（W33）：ESM 模块图开始下探嵌套动态 import（defineAsyncComponent(() => import(...)) 形态此前完全不受检），动态裸名必须真实可解析而非无条件豁免；IPC OPS 键正则补齐数字类（与其声称镜像的 OP_ID 口径对齐）；check-fingerprint 换共享 TOCTOU 安全 walker，盘符规则覆盖 url()/方括号前缀；结构基线退役低于硬上限的条目（关闭免费回涨空间）；token 自检改 CLI 参数且移到通过行之前（fail-closed）；unit-more3 泄漏清理。
- 测试（W33）：门禁测试夹具跟随 fingerprint 门禁的 lib 依赖搬家；番茄补偿测试更新为预算封顶语义（远未来 startedAt 用例锁死记账 == tomatoTime）。

- 渲染层（W32）：快速添加小窗三路丢数据——忙碌期提交时粘贴的多行只存在内存队列里被自动隐藏销毁；排水路径把用户排队期间继续打的草稿静默清掉（未创建也未持久化）；焦点不在输入框时 Esc 只清文本、队列残留到下次 Enter 被悄悄创建。现在：排队行持久化 localStorage（唤起还原、排水/显式取消清除）、排水保留草稿、Esc 委托完整取消、成功 toast 读 await 前的日期快照、重唤起不再复活过期的失败横幅。另：backup-degraded 监听器卸载时移除。
- 主进程（W32）：data:relocate 的 relaunch 路径完全绕过 quit 链——DB 关闭前先做同步 stop/settle（对齐 updater W16）；关键备份"空快照"隔离不再误伤合法删光全部任务的场景（计入全部恢复段而非只数 todoState，主恢复源不再冻结在删除前）；relay enable() 在已注册设备密钥但无记录 relay URL 时拒绝静默换 origin（旧 bearer 与 cursor 可能发往另一主机）；disable-lock 的写失败兜底改为落恢复标记而非假报成功，下次启动可读时补写解锁；数据迁移把目录 symlink 重建为 junction、文件 symlink fail-closed 列出冲突而非中止/错拷。
- 门禁（W32）：活体池 skip 不再不可见——run-interactions-shared 聚合各目标 TAP skip 计数，check-test-summary 可并入 skip 棘轮（--live-pool-skip / 环境变量；check-all 接线待其结构禁区解锁）；低置信重试流的合成摘要改为合并 pass1+retry 的 skip 数（pass1 新增 skip 不再逃逸）；parity-cli-ui 不再泄漏 tmp 目录与环境变量；boot 日志 fd 在 reap 时关闭。

- 门禁（W31）：三个真实测试套件对所有 runner 不可见——`TEST_EXTS` 缺 `.test.cjs`，多实例 lock/port 与 relay 证据维护套件从未执行过，且 fail-closed 检查看不见这种缺口；现已全部被发现且实测全绿。gate-doctor 的 git 子进程未剥离 GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE（换共享 gitEnv）；覆盖率仪器锚测试把任何非零/null 退出都当"预期红"（`notEqual(0)` → 钉死 `equal(1)`）；check-command-bus 的 electron-log `Module._load` stub 在 require 时无条件安装并静默泄漏进三个进程内消费测试（改 require.main 门控）；w30-stopsync 测试质量三连：no-op 用例恒真断言 `ok(true)`、exit 钩子里的装饰性还原永不生效、裸 mkdtemp 泄漏（改断言真实可观察量 + try/finally + isolatedTmpDir）。
- 渲染层（W31）：番茄记录弹层手动补录用 startTs 确定性生成 id——同一分钟补第二条记录被按 id 幂等去重静默吞掉，但每日限额照扣、成功 toast 照弹（id 加随机尾，与 DayRail/TaskAccountModal 同款）；DayRail 补录卡可把结束时刻存进未来（卡片内 time-picker 可把 startMin 推到 23:59；saveEntry 现在在创建与编辑两条路径都拒绝当日 end>now）；删除死代码 computed `selDayLabel`（毫秒时间戳直接拼"今天"后缀）；dragOverSeg 复位哨兵统一为 null。
- 主进程（W31）：sync-apply 的 S1 causal-current 覆盖逐行探测 `revisionsList`——主线程同步 better-sqlite3 查询，数千行 relay 首拉会阻塞整个 ingest 期间的 IPC/提醒；现在按 ingest pass 记忆化（每个 distinct id 至多探测一次，per-pass cache 生命周期已核验，保守的 no-head 落 LWW 路径保持不变）。

- 覆盖率仪器统一（W30）：单测门的 run-all 调用从不传 `--suite=unit`，CI 的 coverage summary 标签恒为 suite=all，棘轮拿全量口径读数对 unit 口径基线硬比（只警告不拦）；且 EXCLUDE 出池的 live journey 文件按 0% 计入分母——任何碰同步域的分支都会确定性撞红。现在 check-test-summary 产 unit 池摘要（--core+--with-coverage 组合直接拒绝；--affected dirs 与 unit 池求交），棘轮 12 分钟等待降 3 分钟封顶，基线按平台以 fresh unit 证据重校准（win32@node22 80/83/75、win32@node24 65/74/55；linux@node22 两步走待 CI），四个最差文件落下约 1000 行真实行为覆盖（external-db-watch 9.5→98.8%、backup.js 17.9→98.3%、updater 25.6→99.4%、windows.js 49.7→87.9%）。
- 附件领域架构第一刀（W30）：EditPanel 保存路径区分「已入队」与「SQLite 已确认」（2 秒 pendingUpserts 探测，双语"保存未确认"弱提示+重试）；附件渲染收敛到共享四态助手（ok/syncing/missing/broken）；protocol 404 打结构化 reason（无用户内容）；启动对账零引用附件文件（默认只审计，TODO_CLI_ATTACH_ORPHAN_SWEEP=1 才删）。
- 主进程（W30）：bumpSnow undo 不再把 focusMinutes 打成负数（MAX(0,…) 下限，多 dedupKey 叠加覆盖）；F2 共享引用守卫补齐全部四条批量/级联删除路径（此前只守单文件入口——复制粘贴/repeat 模板共享 key 在级联删除时静默丢文件）；sync-kick 重试计时器泄漏（重复投递）关闭；restartLatestDbWatch 幂等化（先 stop，杜绝 fs.watchFile 叠加双重处理）；stopSync 在 node 已消失时仍冲洗安全环节流并清定时器；scheduler 持久化重试耗尽后 120s 兜底 re-flush。
- 渲染层（W30）：nlDate 混合 CJK 分支补 explicitYear 门（钉死历史日期不再被 +1 天挪走）；导览 tour 在 driver 抛错时释放 inert（此前可全应用永久锁死）；filters.remove 按 W8 惯例宽松比较 id；CLI 一次性番茄时长在 startFocus 跨窗静默 abort 时恢复原值；editSave 不再对 null taskId 无痕排空脏标记；projectWarn 与统计 streak 改读 todayTimestamp/nowTick owner。

- 门禁（W30）覆盖率仪器统一：check-test-summary 的 --with-coverage 现在必钉 --suite=unit，run-all 写出的 coverage-summary.json 恒带棘轮校准 suite 标签（裸跑原本写的是 all 全量池摘要——另一台仪器，棘轮只能比对不能上调）；--with-coverage 与 --core 组合立即红退（摘要会带 unit+core 标签被棘轮判共享槽污染，无合法口径）；--affected dirs 与 unit 池（tests/unit/** + test/）求交集，交集为空降级为全量 unit 口径而非 run-all 空命中硬红；棘轮 --await-summary 死等 12min→3min（上游 stage 已死不再陪尸），复用摘要 suite 不匹配的警告升级为显著横幅（阈值硬比语义不变）；成功路径补删 retry-once 的 pass-1 TAP 存证（临时文件泄漏）。基线以 fresh unit 口径重校准：win32@node22 83/83/77→80/83/75，win32@node24 68/74/58→65/74/55；linux@node22 82/81/75 暂留旧口径作下限，等 CI 产出首个 suite=unit 读数后按 CI 打印值改写（两步走重校准）。
- 粘贴图裂图根修（P0，用户报告 3 次）：活体 journey 复现揪出真凶——W16 的"path 形态 URL"修复对非 ASCII 文件名从未生效：`local` 是 standard scheme，Chromium canonicalization 把 `local:///名字.png` 折叠进 host 并 punycode 转码，中文名在协议 handler 永远 404。本次：serve 边界 punycode 还原（含 handler 先 decode 把 punycode label 里 %20 变空格的坑）；启动迁移 v10 从磁盘反查改写 legacy host 形态 URL（救不回的显式"附件缺失"占位，不再是裸裂图）；活体 journey 断言 img.complete && naturalWidth>0（中文名钉死，进 check:all 活体池）；同步"先裂后好"竞态改为 img error 自动拉取一次重试。
- 渲染层（W29）：Vuex commit() 吞掉 updateCategory 的 persist 布尔（ProjectView 改名/换色与 SnManageCategoriesModal 在 SQLite 写失败时弹成功 toast）——mutation 体提升、同名 action 直返布尔、调用点改 dispatch；番茄放弃弹窗 Esc 静默取消整个放弃（含 IME Esc）、类别改名 Esc 无 IME 守卫；零数据统计谎报"最专注日是周一"；跨零点回填番茄 endTime 落在未来；英文 NL 显式年份被顺延；SearchView 卸载把半输入词固化进全局搜索态。
- 主进程（W29）：relay pull 响应缺 items 时每轮 TypeError 被归类 RETRYABLE（同步永久空转）——按空页容忍+malformedPull 诊断；data:relocate close-failed 分支不重启外部库监视；安全锁窗口重建后不武装（锁开启却以解锁态展示数据）；local:// handler 对畸形编码 404 而 attachmentPath 有 raw-key 兜底（引用计数视为存在却删不掉的死文件）；todos.db ENOENT 走 15s 退避不改立即失败；app 版本首读失败永久缓存空串（hello 广播版本恒空）。
- 门禁（W29）：env-clean 的 d/r 编号前缀族会圈走用户 TEMP 下同名形态目录（共享面上的 rm -rf）且 EPERM 被当进程已死——收窄为实测枚举、仅 ESRCH 判死；check-file-size 目录豁免裸 startsWith（tests-utils.js 整条逃逸）；env-clean 清单再次漂移；check-i18n 反引号 t( 箭头参数洗白通道；check-tokens 8 行回溯豁免改同行锚；pre-commit 退役冗余 --retry-once。

- 渲染层（W28）：EditPanel spellcheck 守卫条件写反成死代码——动态新建输入框从未被关拼写检查；批量上传中途切换任务把后续文件挂到新任务（批次归属快照+不匹配中止）；日历年月面板/周锚与项目页 deadline class 用裸墙钟无响应式依赖（跨月/跨周日冻结，统一 todayTimestamp 口径）；番茄记录弹层窗口左端排他——恰在次日零点整结束的记录两天都不可见（改 [start, end)，与 metrics.js 同口径）。
- 主进程（W28）：data:relocate 拷贝中途失败留下孤儿半拷贝树不在回滚清单（written.push 前移）；nextSort 把全 0 sort 列表当空表（sort=0 是合法存储值，新任务反而拿到 1024 落顶）；统计完成日键 dayjs 本地时区 vs SQL 固定 +8 口径分裂（非 +8 时区机器 0-8 点完成事件被剔）；snowDedup 每次 focus 记账做全 meta 表 LIKE 扫描（改 B-tree 有序界）；external-db-watch 退出窗口 gate 关闭分支不回滚基线——窗口内到达的外部写被静默消费。
- 门禁（W28）：check-commit-identity 个人邮箱正则只匹配首标签域名（vip.qq.com/mail.163.com 逃逸）；四个门禁 git 子进程未剥离 GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE（新增 cli/lib-git-env.cjs 统一）；env-clean 清理前缀族与实际 mkdtemp 前缀全不匹配（同步 tmp-dir 清单+活 pid 跳过+新鲜度守卫）；check-esm-graph 动态导入白名单子串包含匹配逃逸（且该分支因只遍历顶层语句是死代码——已下探激活）；check-ipc-op-coverage 换共享 walker 封 TOCTOU；check-hover-contrast 暗色选择器只认一种拼写；check-licenses 解析失败的 package.json 静默退出审计面；lint-staged blob 临时路径内嵌 pid 使 --cache 永不命中。

- 保存完整性（P2，W27）：多任务防抖保存批次在某条失败时把**已成功落库**的兄弟补丁整批重放——过期快照以 LWW 覆盖他窗新编辑；现在只重排未发出的条目、drained keys 条件恢复。Relay 同步 round 进行中到达的 kick 只能等下个 5 分钟 tick（与契约注释不符）——现在从 round 的 finally 补排一轮。
- UI 正确性（W27）：番茄时间轴弹层的色块排序比较器对不存在的属性做减法（NaN→色块与时间轴反向）；遗留 `repeatId === 'null'` 哨兵普通任务可能被撤销/回收路径误当续期幽灵实例软删（两个入口加 isRepeatTask/哨兵守卫）；DepView 逾期/今天徽标与统计成就墙用裸墙钟无响应式依赖——跨午夜冻结（todayTimestamp / nowTick）。
- 主进程（W27）：data:relocate 迁移进度 IPC 永远到不了渲染端（webContents 被二次包裹，TypeError 被吞）；updater 终态守卫放任并发 check 把进行中的自动下载标成已是最新；quit-ack 的 onDone 回调在退出拆除 tick 里裸奔；审计日志轮转的 existsSync→rename 探测可被双进程竞态（POSIX 静默覆盖）——改 ms+pid+seq 唯一目标。
- 门禁/测试（W27）：check-file-size 的 ls-files 钉 core.quotePath=false（非 ASCII 跟踪文件曾被误判新文件）；lint-staged 的 W25 staged-blob 抽取按原目录镜像（摊平临时路径丢 .eslintrc 目录 overrides——错 env linting）；journey-relay 暂存文件 pid 唯一化、jrelay- 家族进 tmp 清扫器；check-media-lang 可见含空格/尖括号的 markdown 引用（fail-open 封堵）；check-fingerprint 抓正斜杠与 file-URL 形态本机路径；check-i18n 的 bracketDelta 跳过字符串/注释字面量；j-todo-core 的 J1 日期条导航对 ±7 天箭头步进稳健（0.1.0 起的行为）。

## [0.4.0-beta.29-ui2] - 2026-11-06

### 新增
- 项目页多视图（P1）：任务区可切换 列表 / 看板 / 轻时间线，选择跨重启保留。
- 看板：按真实完成状态的两列简单看板；卡片点击打开任务详情。
- 时间线：项目全部工作历程按日分组，突破 recent-8 汇总上限。

### 修复
- 编辑面板"继续工作"区此前没有任何布局规则（窄窗口字段重叠）；现为清晰纵排。
- 项目页交接/看板/时间线行点击必开，不再因任务缓存未跟上静默失效。

### 变更
- 内部候选号 0.4.0-beta.29-ui2（仅验收用未发布构建）。

## [0.4.0-beta.28] - 2026-11-05

- 托管升级恢复（内部 A/B 安装脚本，scripts/windows）：deploy-in-place 预检在任何进程停止之前校验安装包哈希、旧版本、运行中程序根、自启任务与现用加密数据库/密钥；先完整备份旧程序 + 数据库/WAL/SHM + db.key + 配置 + 附件；NSIS 安装失败或装错构建时隔离失败包并用 restore-program.ps1 还原旧程序；回滚永不自动覆盖用户数据（数据库哈希变化时收回自动重开）。
- 更新源错误分类：缺失的发布源（HTTP 404 / ENOTFOUND / 无已发布 release）归类为 FEED_MISSING 且不再挂在 30 秒退避上反复重试；DNS/网络故障保持瞬态并有界重试；状态暴露 lastCheckError {kind, at}，"该 tag 无公开 release 资产"与网络故障可区分。

## [0.4.0-beta.27] - 2026-11-04

- LAN 同步：对端存活判定改为跟随周期性 LAN 轮次（刚应答过轮次的对端不再被误判下线）；同步状态页反映真实 LAN 节点状态而非过期计划文案。

## [0.4.0-beta.26] - 2026-11-04

- 更新安装确认：进入更新重启需用户显式确认，并加版本感知的 A/B 升级门（候选版本不高于运行中构建时在停止任何进程前拒绝）。

## [0.4.0-beta.25] - 2026-11-04

- 打包门禁：`npm run dist` 末尾接入 verify-packaged（fail-closed）——坏包产物（如 beta.24 那次符号链接事故：代码门禁全绿、app.asar 却静默丢了约 60 个 Electron 运行时包）不再能作为"成功构建"流出流水线；内部验收候选版本升至本版，装机的机器一眼区分新构建与 beta.24。

## [0.4.0-beta.24] - 2026-11-01

- 门禁基础设施竞态（P0×2，10-31 release 门禁 5 连红的真凶——不是 runner 抖动）：child-registry 仍是读改写且 writeAll 会 prune 整个目录，并行车道互删注册（子进程变不可收割孤儿）；meta#2 对共享的真实 runner-children 目录做前后 diff（任何并发注册=假 leftover）；meta#5 直接改写真实 coverage-summary.json（10/10/10 假摘要）被并行覆盖率棘轮车道读到。child-registry 重写为每 pid 只写/删自己的文件（兼容旧格式残留）；新增 PICKDONE_CHILD_REGISTRY_DIR 覆盖让 meta#2/meta#5 全部 sandbox 化（泄漏仍红语义保留）；meta#9 重写为真实行使 live 池端口分配器。交错复现测试钉 12/12 存活（修前 0/12）。
- 加密迁移丢数据（P1）：克隆分支的 DDL 重写对本应用全量 `CREATE TABLE IF NOT EXISTS` 形态产出非法 SQL，恰好把该分支要救的遗留表静默跳过——而迁移报告成功。正则吸收可选 IF NOT EXISTS；真实 vendor sqlite 回归测试（修前红）。
- local:// 临时文件守卫是死的（P2）：bookkeeping 正则 `^\.att-tmp-` 与真实临时命名（`<名>.att-tmp-<ts>-<rand>`、`<名>.<pid>.<ms>.<seq>.dtmp`）永不匹配，崩溃残骸可经 local:// 读走。正则改后缀形态；aliases.json 与正常附件 key 不受影响（测试钉）。
- firedReminders 墓碑修剪被下一次 flush 整体复活（P2）：hardDelete 修剪 meta blob 而 scheduler 内存 LRU 在下个 flush/quit 整包写回（含已删任务）。所有权合并：scheduler 暴露 pruneFired(taskIds)，db-bulk-ops 修剪前调用；测试钉「删→flush→不复活」。
- 统计（P2+P3）：趋势图天数用 round((end-start)/DAY_MS)——end=now 时「今天」列正午前消失正午后出现（近7天一天内 6/8 柱翻转）；改日历口径并显式排他性午夜端规则（unit-review 口径同步）。成就墙专注分钟把无 endTime 的脏行计入而 KPI/热力图跳过——累加挪到判空之后。
- 编辑面板（P2）：撤销「删除最后一行提醒」永久丢 reminderOffsets chips（clear 路径落库 [] 而 undo patch 不带）；删空前快照、经既有 offsets 通道恢复。番茄跨窗休息结算：±2s 兜底漏掉慢 IPC 间隙、按计划值记满额休息；确定性行 id 随相位 LS blob 跨窗携带（id 优先、时间窗兜底）。repeatSettings 净化器放行 null 永久越过默认值——对齐 B3 null-tombstone 契约（null 回落克隆默认）。
- 旅程测试（跨月边界，11-01 双红）：J7 把渲染为上月 `out` 格的昨天改走既有上月 pager 分支；J1 先把「截至今天」的 7 日条带前滑一天再选明天（明天构造上不在条上；`.today` 之后日号全等替代 startsWith）。
- 门禁仪表（P2）：run-all 的 flake 重试 30s 静默只对有 flake 台账历史的文件支付；合成 TAP `# pass` 单位修正（测试点−skip/非通过，旧公式可为负），check-test-summary 的 `# pass` 锚定到最后一个 plan 之后。

- 门禁（W25）：composed TAP 计划改测试点口径，check-test-summary 对 composed 流 plan≠pass+fail+skip+cancelled 即红（fail-closed；裸 node:test 顶层 plan 不匹配保持响亮警告）；flake 吸收低置信分支不再无条件把红翻成 exit 0——翻绿需原始证据（retry exit 0 + plan 行 + 零 not-ok 行）；skip 棘轮回放正则匹配缩进嵌套 ok#SKIP 行；spawnApp 只向自建临时目录播种空 todos.db（外部 userDataDir 复用不再被清零）；tmp 清扫家族覆盖 todo-cov-。pre-commit 语法/eslint 钩改检 STAGED blob（git show :0:$file）而非工作区——被并行编辑中的暂存文件不再毒害邻居的提交；check-cache-stamp 改读 diff --cached，css 已暂存而版本号未暂存能抓到红。
- 渲染层（W25）：任务菜单快速番茄入口补上 tomatoId 加盐（对齐另两个入口，消除同秒碰撞）；sortMode 的 difficulty 排序改为真实比较任务预估时长（读 ./tomatoEstimate.js），不再静默退化为插入序；SearchView 跨午夜守望日历日翻转（30s tick、非响应式实例字段），过夜会话不再残留过期的「今天」结果。
- 附件（W25）：第三种崩溃残渣形状——writeFileDurable 复合名 `<名>.<pid>.<ms>.<seq>.dtmp` 在上传中途崩溃后既不匹配 D19 残渣正则也不属 W16 零字节幻影类：永不清扫、永久占配额。分类器吸收该形状（无铸造碰撞风险——dtmp 不在 ALLOWED_EXT）；年龄门不变。

- 同步 LWW（P1，W26）：putRow 的陈旧回声门只保护已存在行——本地没有行的字段在整包 blob 回声是陈旧快照时仍以本地 now 盖章 INSERT，铸造最新 LWW 的 oplog delta，跨设备压过 peer 真正较新的编辑（Round-3 回退环的「缺失字段」变体）。镜像-born INSERT 改盖因果快照章（gateTs）；并发写者安全——真实写入方都在写入时刻盖 `_savedAt`，天然高于 Sync-10 墓碑水位线（测试口径同步更新 + 反向钉补齐）。
- 设置/配置（P2，W26）：config-store 的 mergeConfig 是浅合并——局部 writeConfig `shortcutKeySettings` 会整体替换对象，把被省略的自定义快捷键静默重置回出厂默认（还会按默认重注册）；现在对该键做一层递归合并（过滤原型键）。CLI 设置热同步水位线在主窗不存在时不再前移（tray 常驻 quit-mode）：变更曾被静默消费、重建的主窗永远显示 CLI 改动前的设置；水位线回滚，窗口恢复后下一 tick 补推。
- 渲染层（P2/P3，W26）：编辑面板子任务的重命名/删除/移动改按稳定 `_key` 定位而非数组索引——重命名输入框横跨拖拽 splice 或 LAN re-hydrate 打开时会把文本写进错误的子任务；提醒行 v-for 改每行铸造 id（带内部状态的日期/时间选择器在索引位移时被复用串值）；layout 秒开秒关竞态不再泄漏孤儿 document mousedown 监听；「今日已询问昨日遗留」标记只在搬移循环成功后写入（中途失败不再静默到明天）。
- 番茄会话（P3，W26）：时钟回拨超过时间戳钳制宽度曾让 durable 会话行永远 'pending'（每次退出都弹进行中确认、行永不清除）——未来戳行现在按 'void' 处理；restTime 补上共享 REST_MAX_MINUTES 上限钳制，与 tomatoTime 对称。
- 门禁（W26）：cssom-integrity 的转义扫描分支是死代码（`'\\\\'` 运行时是 2 字符串永不等单字符——CSS 字符串内的转义引号让精确规则比对失真；抽取器共享至 tests/lib/css-top-level-rules.mjs + 锚测试）；hover-contrast 主判定归一 `var(--brand)` 与 `var(--brand, fallback)` 拼写（混合拼写的隐形文字曾漏检、只有归一化的自测样本绿）；command-bus op 扫描接受下划线/数字 op（`export_v2` 类），与 ipc-coverage 口径一致；run-interactions-gated 解码 appCwd（空格/中文路径曾挂到 10min watchdog）并在 spawn error 时拒绝；cache-stamp 的 fail-closed 探测提前到一切 git 调用之前（git 损坏走设计好的红路径而非裸栈）；file-size baseline 改原子写（tmp+fsync+rename，与覆盖率棘轮同款）。

## [0.4.0-beta.23] - 2026-10-31
- 番茄相位链：finishRest 落账失败不再永久卡死相位（释放相位认领、下一 tick 可重试，与 completeFocus 同款守卫）；startFocus 启动前重读共享瞬态，浮窗滞后副本不再静默覆盖他窗进行中的番茄；内联保存失败不再把刚输入标题的任务当未命名孤儿删除（flush 结果可感知，失败保留任务并记日志）。
- 习惯可靠性：浮窗 relay 改为持久化合并后的主窗口状态（LS+DB meta），不再写入未合并的原始 blob——合并掉的打卡不再在重启时丢失；repeatSettings 在 LS 载入/同步 blob/设置净化器三个入口加键级白名单，封死 F-C2 未知键策略的嵌套对象旁路。
- 浮窗：握手超时重建不再复活用户刚隐藏/收纳的浮窗（重建前检查用户意图标记、保留关闭标记、下次显式唤起惰性重建）；通知限流日志对缺失 sender 的事件加守卫。
- 门禁/测试：tmp-dir-sweeper 夹具移入私有根并为 sweep 增加可选 rootDir（并行车道不再互删夹具）；commitments 到期判定改用本地日历日（UTC+8 不再白送夜里 8 小时）；e2e 快速添加导航改轮询替代裸 sleep；gate-doctor 处理 core.quotePath 八进制编码的 worktree 路径；ui-smoke 的 axe-core 读取与 cwd 解耦。


- 运维：三机发版更新脚本（scripts/ops/update-machine.sh + README）——一个分发器覆盖本机/win64/板机，固定备份→确认门→停应用→换装→启动→健康验证流程，失败自动打印回滚指引；破坏性步骤默认需交互确认。发版不再需要逐台手工操作。
- 重构：src/main/index.js 860→790 行——按内聚拆出 tray-lease.js / broadcast.js / critical-backup-restore.js，显式依赖注入、行为等价（含源码形状锚测试在内单测全绿，启动顺序与 ESM 图门禁通过，dev 启动冒烟干净）。退出确认簇与 quit flush 链因测试钉形与闭包网过深暂不拆，已在代码注释记录。

- 附件裂图在 CSP 层修复：beta.22 收紧 CSP 时渲染端 Content-Security-Policy 丢掉了 `local:`（74cb8378），所有 `local:///` 附件 URL——包括粘贴的截图——全部渲染为裂图；img-src/media-src/connect-src/default-src 恢复 `local:`，script-src 刻意保持不含（回归测试双向钉住，并附 CDP 端到端上传/渲染探针脚本入库 scripts/）。
- 设置页布局：顶部异常间距归一到共享 `--space-4` 刻度（原为一次性 rem 值），清理死布局规则，提示文案换行不再溢出，裸表单行改用显式变体；主界面补上缺失的白噪音/音乐入口（♪ 按钮打开噪音 chips 弹层，与浮窗已有控制同款）。
- 附件可见性：同步在途的附件改为显示带文件名悬停提示的「已同步」占位格而非空白格；任务列表支持图片附件行内缩略图（TodoItem listThumbs）。
- 浮窗自动弹出：auto-show 注册提升为模块级第一语句（晚到的 require 曾让浮窗永久无法出现），配置值类型清洗，重建耗尽路径改为上报而非静默失败；唤起链补诊断日志。
- 门禁：web 视觉套件扩到 16 场景（新增 today-settings 覆盖）、check-i18n 锚定显式 pane id、win32 CI 去除固定 sleep、lan-sync e2e 改轮询、W22 新测试纳入 skip 棘轮余量、lint-staged 范围扩到 shared|scripts|server|browser-dev。

## [0.4.0-beta.22] - 2026-10-30
- 窗口绑定（win-bind）：把任务行拖出 PickDone 窗口、释放在任意外部 Windows 窗口上即完成绑定；任务行出现窗口徽标——点徽标（或任务菜单项）一键唤回绑定窗口（还原+置前），原地可解绑，绑定关系应用重启后保留。窗口身份绝不信任过期 HWND：重定位沿「带 pid 守卫的 HWND 快路径 → 进程 → 精确标题」梯级攀升，同名歧义时拒绝猜测（返回 AMBIGUOUS 附候选清单，绝不激活错窗口）；共用 applicationframehost 宿主 pid 的 UWP 窗口仅按标题匹配；对拒绝 text/move 拖放的 OLE 目标（画图等整类）的释放，与 Esc 取消靠按键事件证据加 200ms 复查窗口区分，两种语义互不劫持。激活对 OS 前台锁逐级升级（直接 SetForegroundWindow → AttachThreadInput + ALT 伪装 → 任务栏闪烁），每种失败原因都有 fail-closed 的用户反馈。窗口探测用常驻 PowerShell 子进程内嵌 user32 P/Invoke——Windows 通用能力，不要求任何目标应用装插件，不新增依赖；持久化为主进程自有存储，渲染端 dbCall 白名单分毫未动。全程测试先行（6 份 RED 测试在实现前因契约模块不存在而失败，证据存档）；7 份测试文件落位回归池（94 用例，含常驻 PS 适配器活体套件）；由独立 QA 以真实 OS 级拖拽注入与激活链在隔离用户数据目录下实机验收——绑定、最小化/后台唤回、同名歧义、目标关闭与重启重定位、取消拖拽、重启持久化、F5 回归——并以 sha1 核验真实用户数据库全程未变。

- 第 19 波维护批次（15 项修复，4 个切片，全部带回归测试）：
  - 「改期过期任务」的撤销不再把提醒遗留在过期日：快照现携带完整原始行与正向补丁，分类/项目/标签三视图改用 `crossDayRevertPatch(orig, patch)` 精确还原（旧的两字段还原漏掉正向改期对提醒时间的重锚，撤销后提醒仍在错误日期触发）。
  - 中英混输自然日期里的非法时刻词（「明天 45pm 买菜」）不再被静默吞掉：整体放弃并保留原文（旧路径返回已剥词的解析结果，45pm 从任务标题里无痕消失）。
  - 截止逾期红标与日期徽标跨午夜后正确刷新：比较基准改读响应式仓库所有者 `todo.todayTimestamp`（与回收站逾期同款 W9 口径），替代无响应式依赖、跨午夜后整日缓存旧值的裸墙钟读。
  - QuickAdd 多行重试队列改为先进先出（后失败的批次不再插队到已排队行之前），且不再覆写用户在创建等待期间手输的新草稿。
  - 番茄浮窗圆环不再在工作首帧闪成 0% 空环（与数字盘同款的 remaining 空值守卫）。
  - CSV 导入：对话框选文件的授权收敛为单个原子对象——失败的预览不再留下「半授权」（旧路径残留+空哈希），导致此后每次导入必然 HASH_MISMATCH 直到重新预览；契约码（AUTH_EXPIRED / FILE_MISSING / HASH_MISMATCH）不变并有专属用例钉住。
  - open-file IPC 通道补齐与 app:// 服务边界同款的 realpath 包含校验——附件目录内被植入的符号链接不再能把任意路径递给 `shell.openPath`（fail-closed）。
  - 窗口恢复边界先校验（height/x/y 有限性、合理最小高度）再交给 `BrowserWindow`，损坏的存量配置回退默认值而不是畸形首帧。
  - 锁屏密码验证改走与锁标志同款的「写版本号失效 TTL 缓存」（D18 口径）：config.json 被 AV 持锁时每次解锁尝试不再卡顿主进程数秒；仅缓存不透明的存储串，解密与比对仍逐次执行。
  - 门禁补洞 5 处：i18n 门扫描多行用户可见调用（`ElMessage.error(...)` 内独立成行的中文串曾永久漏检）；`--all` 真正覆盖 `src/`；双写台账捕获跨行与动态键的 localStorage/safeSet 写点；许可证审计封禁 `UNLICENSED` / `SEE LICENSE IN` / LGPL-2.1；token 门的组件 `<style>` 半边跟随 GATE_ROOT（金标夹具可达）。

- 第 20 波维护批次（15 项修复，4 个切片，全部带回归测试）：
  - 编辑任务后 350ms 防抖窗口内点「从回收站恢复」不再静默丢编辑（恢复路径先冲刷保存队列，而不是只取消定时器）。
  - 多任务保存部分失败时不再「失败横幅闪现即灭」（任一条目失败即跳过成功回调，重试横幅保持可见）。
  - 撤销重复任务的完成现在同时回收自动续期的「下一次」实例（撤销路径此前绕过续期清理，日历上留下幽灵实例）。
  - 日历切到时间块视图再切回后，格子内键盘建任务与右上角「+」/展开按钮不再永久失效（委托监听器原一次性绑在会被视图切换替换的元素上，现跨重建重绑）。
  - CSV/XLSX 导出：渲染端可控的文件名先清洗（basename+非法字符替换+强制 .xlsx）再拼进保存对话框默认路径。
  - 审计日志可从瞬时 mkdir 失败中恢复（目录就绪标志仅成功时置位，下次 flush 重试而非静默丢弃整个会话的审计行）。
  - 局域网同步：配对请求方在确认窗内断线不再卡死 pendingPair 槽位（socket close 现在收尾流程）；冲突备份恢复对对象值的 meta 备份在触碰任何存储前拒绝（对象值曾被 String() 成 "[object Object]" 且唯一副本被删——B16 同款损坏形态，现于恢复边界 fail-closed）。
  - 门禁补洞 7 处：lint-staged 钉 core.quotePath=false（非 ASCII 暂存源文件曾静默绕过 ESLint）；IPC 主窗守卫检查锚进通道自身注册块（文件后部任意 handler 的守卫曾可顶替）；操作反馈白名单改相对路径键（同名声文件不再互相保活豁免）；ui-coverage 快捷添加种子断言自身增量而非脱钩的「总数≥3」；pre-commit 语法阶段对部分路径塌缩报红（此前只防全灭）；a11y-scan 找主窗不再死写路由哈希；品牌名指纹正则接受多空格/连字符/大小写变体（Day-Todo、DAY TODO、Todo清单…）。

- 第 21 波维护批次（16 项修复 + EditPanel 真拆分，全部带回归测试）：
  - 撤销栈：嵌套 action 的前置快照不再在 400ms 合并窗口内顶掉外层操作的基线（此前完成重复任务会丢掉「完成」这步撤销；purge/回收站恢复的基线被静默替换——现在合并只折叠同内容回声）。
  - 「昨日遗留」与「今日接下来」共用同一日期档位（带漂移的 dayStart 行不再从昨日组静默消失却在今日组出现）。
  - 分类/项目页：完成态兜底组不再把已落在「过期已完成/明天/后天」桶的行双份渲染（与标签页 B9 修复共用排他谓词）。
  - QuickAdd 多行粘贴不再把草稿的自然语言日期泄漏进粘贴行（只有手动选择的日期 chip 生效）。
  - DayDeck：跨午夜窗口收缩后卡片高亮不再与仓库选择态脱钩（误判已对齐的陈旧守卫已移除）。
  - 测试日志不再能落进生产日志：日志隔离改为无条件安装、写入时动态判定隔离环境（此前测试进程在设置 TODO_DB_DIR 之前加载生产模块会把日志写进真实 %APPDATA% 日志——今日实锤）；lan-sync drill 子进程在任何生产 require 之前自设隔离目录；两个同步模块补上缺失的隔离 require；辅助窗口加载失败现在会撤销挂起的握手哨兵（重建/重试不再竞争）；quit-ack 计数轮拒绝 abandon（未知 sender 不能压缩落盘窗口）。
  - 尺寸门禁完整性（回应「为过门而过门」的批评）：棘轮在行数旁新增净代码字符量度量——压注释行擦线过门（如 653a9000）会被判「修辞合规」拒绝；新文件按 600/400 严档；`server/` 脱离 fallback 盲区；staged 后从工作区消失的文件逐条点名而非静默跳过。
  - 门禁补洞：双写扫描容忍可选链与跨行成员写点；CSS 冻结的关闭开关从裸环境变量改为显式 CLI 旗标（env 出现即红）；提交身份检查改用不可伪造的字段分隔符并扫最近 10 个提交；op-feedback 遍历不再因扫描中文件消失而崩栈。
  - EditPanel.vue 沿职责线真拆分（799 → 724 行：回收站横幅、日期 chips、子任务拖拽、拼写检查/导览、提醒操作各自成模块落 `components/editpanel/`）；剩余体量被 ~30 个把实现细节锚进主文件的既有源码锚测试锁住——迁移这些锚点是把它降到 560 行以下的后续专项。

## [0.4.0-beta.21] - 2026-10-29
- 更新器修复（当日热修已落三台存量机器与已发布安装包）：9 月 19 日为修 beta.yml 404 把更新通道钉死在 `latest`，而 electron-updater 6.8.9 的 GitHubProvider 预发布匹配器要求通道为 null 或 alpha/beta（`shouldFetchVersion`）——通道一钉，此后所有 beta 版本对应用内更新器永久不可见（永远报 "No published versions on GitHub"），这正是存量机器一个月来只能手动升级的根因。现在通道保持不设：beta 版本号自动解析出 beta 通道正常匹配标签，beta.yml 404 在 allowPrerelease 下回落 latest.yml。三台机器实测：已装版本能正确解析已发布版本。
- 第十八波每日循环（三域挖掘，23 项修复，4 个零重叠修复代理）：渲染端——右键共享菜单（taskMenu.js）自持一份延后基点副本，w17 的 TodoItem 修复没覆盖到，纯日期未来任务在任意视图右键仍被拉回（base 同样改为优先归一化 dayStart）；今天页逾期分组键用原始 dayStart，同步来的字符串/漂移值渲染出 "Invalid Date" 组头且同日行裂成两组（分组键归一，与 w17 选中日分支同口径）；日历卡片视图 created() 对齐在 idx===front 时也置 _selSync，残留标志吞掉下一次本地翻页的 store 回写，日期条高亮脱节一次（与两个 watcher 同款守卫）；折叠态日侧栏迷你时间轴只 push 第一条专注记录就返回（折叠态测量路径永为 null）——现在渲染全部记录；月历弹窗「有任务」圆点与补录卡任务候选用严格相等匹配漂移 dayStart，这些行双双消失（均归一化）。主进程——CSV 导入的单次授权门在入口检查、清授权却在全部 await 之后，解析窗口内并发 import:run 把同一批字节导入两次（过门即消耗授权）；local://aliases.json 与 .att-tmp-* 在 serve 边界已 404，但 open-file/delete-file 无簿记守卫——别名表可被编辑器打开或被 unlink，LAN 冲突 re-pull 被静默破坏（两处复用 isLocalBookkeepingFile）；w17 的 get-settings 锁门把存活的番茄浮窗也锁死（锁屏只隐藏主窗/quick-add）——浮窗 sender 现获豁免；206 Content-Range 的 total 取自读取前的 stat，附件被并发截断时客户端续传命中 416（total 以实际读到为准）；claimSlot 循环穷尽后的兜底 openSync('wx') 裸抛 EEXIST（改结构化错误）；拔显示器回夹对最大化窗口直接 setBounds 破坏最大化态（最大化时跳过）；备份去重比对违反 O(chunk) 契约一次性分配全量 Buffer（64MB 载荷 ~128MB 峰值，改 ≤1MB 切片比较——第一版逐字符实现在多字节文本上实测 O(n²) 卡死后换二分字符边界）。门禁——ESM 图从不收录 `export { x } from './y'` 的边，目标被删/改名是白屏级盲区（命名再导出现在与 import 同待遇：解析、存在性、大小写）；单行 <script> 的 SFC 整文件静默脱检（正则放宽）；check-boot-order 把解构 KEY 注册成绑定名（{ a: b } 造出幻影 `a`，上方同名 import 即假红——现只取 value，数组/剩余/赋值模式一并处理）；其 --staged 分支仍继承 GIT_DIR 等 env（照 file-size 剥除）；check-i18n 增量的 dirty 兜底不滤 ../ 路径，pickdone 外任何脏 js 触发「扫描面塌缩」假红阻断所有提交（IGNORE_FILES 的 i18n 匹配还是未锚定子串，my-i18n 类目录在两种模式下被静默剔除）；test-scope 是最后一个没 pin quotePath 的 git 调用，cache-stamp 的 ls-files 把非 ASCII 资源名引号化成永不 stale（假绿——两处都 pin）；token 门的白 hex 正则漏 4/8 位形态（#fff8、#ffffffee），深色模式白块回归可绕过 R1（覆盖 3/4/6/8 位并补自检样本）；覆盖率棘轮首次校准先落基线再警告口径不符（非 unit suite 现在首次校准即拒绝）。
- 第十七波每日循环（三域挖掘，15 项修复）：渲染端——日历卡片视图的 front 是裸下标：窗口收缩/平移（跨午夜、选择被重置为 0）后下标停在原地——越界时整版 display:none 且右方向键假死，普通场景中心卡静默偏离列表视图一天；新增 days watcher 经纯函数 anchorFrontIndex 重锚（窗口平移但同一日历日不扰动、绝不回写 store）。日侧栏 selTs 无响应式时间锚——主流状态（从未点过日期条）跨午夜后时间轴冻结昨天的计划段，且新拖的芯片持久化进昨天的日桶（数据级错日）。右键「延后一天」的基点只读 todoTime——排在下周一的纯日期任务被 Math.max 拉回明天（方向反转），基点改为优先 dayStart。列表视图仍用裸 === 过滤 dayStart（w16 的漂移归一化只落在卡片视图）——同步来的非午夜行卡片可见、列表消失。超出卡片窗口 180 天帽的未来任务零展示零信号——末日卡加 +N 数字徽标。主进程——主窗只在 restore/show 时回夹屏内：副屏上有未最小化的主窗时拔掉该显示器，窗口永远停在死区（浮窗 w16 已修同款，主窗是同构遗漏）；补 display-removed/metrics-changed 监听（关闭时移除）。附件打开/删除用裸路径而 serve 边界有 w16 大小写回退——图片能渲染但点击报 missing 且每点一次踢一轮无谓同步、删除 ENOENT；两处统一解析真实盘名，解析器并要求唯一不敏感匹配（case-only 双胞胎不再 serve 错误字节）。get-settings 是锁屏期间唯一不设门的数据读——aux 窗可读完整 config；按标准锁屏窗豁免模式设门。门禁——i18n 扫描器与 file-size/boot-order 门把 git 引号八进制的非 ASCII 文件名在扩展名正则处静默丢弃（两道假绿防线用同一正则同时失效，扫 0 文件假绿）；所有门内 git 调用自带 core.quotePath=false。test-scope 是最后一个 ACM 过滤器，「git mv + 文档」会跳过整个单元层；覆盖率棘轮拒绝比较 tier 化的摘要槽（并发 pre-commit core 跑污染共享槽导致全量误红）；ESM 图不再把合法再导出（export { x as default } 与 export * from）误报白屏；i18n --all 的目录裁剪锚定为路径段，i18n-helpers 类目录重新进入扫描面。
- 第十六波每日循环（例行挖掘 17 项 + 用户报告 6 项，7 个修复代理）：安全/同步——app:// 子树白名单可被编码反斜杠（%5C）绕过：段守卫跑在 normalize 前的路径上，renderer-dist%5C..%5C.. 走出白名单读整个安装树（白名单改在 normalize 后的相对路径上取段）；专注运行态 meta 行（tomatoRunningSession）漏在机器本地过滤器外，退出确认与 reconcile book-or-void 跨机同步；LAN 配对加入版本兼容门（hello protoVer 强制校验——对端过新/过旧拒绝配对但保留配对关系，升级即自愈；snapshot schemaVersion 超过本端认知整轮拒绝而非静默降级 v1；hello 携带 appVersion；更新安装前等同步收尾）。渲染端——QuickAdd 在 keyup 提交，其 isComposing 防护在 Chromium 上看不见组合标志，确认拼音候选即建任务（改 keydown，对齐 SideNav/EpSubtasks 先例）；番茄 pips 新手引导只有走「完成→撤销→再完成」的怪路径才能触发（prev 挂载时种子化）；保存失败的 requeue 整包替换其他任务的排队补丁（pending 改按任务分槽）；撤销窗口内删除附件时任务已进回收站则磁盘文件被误删（守卫同查回收列表）；同步降级一次性 toast 在检查 Element Plus 就绪前就烧掉 shown 标记；过滤视图智能列表跨午夜冻结在旧 Date.now 桶。统计/附件主进程——任务栏进度条只在分钟数字变化时前进（25 分钟专注每分钟爬 4%，看起来冻结在起点），改每秒推送 + 主进程 0.004 防抖；totalSec 缺失退化成 total=1 把进度钉死在 0（改为跳过写入）；粘贴图片裂图：local:// 的 key 在 URL host 上被 Chromium 小写化+IDNA 转码——铸造改 path 形态 URL 并双形态解析，存量行照常加载；分类下拉能滚过几十行幽灵行（空 id/空名行在唯一内存入口清洗，叶子下拉排除文件夹）；卡片视图把所有逾期任务倾倒进今天卡、窗口内逾期行重复显示、只物化 ±7 天、选更老日期被拽回（逾期归位自己日期的卡；窗口 ±30 天且向后延伸至 180 天覆盖选择而不改写；漂移 dayStart 消费端归一；窗外逾期封顶 5+N）。悬浮窗——分层诊断探针（route/DOM/paint，executeJavaScript + capturePage）可区分页面未初始化/组件失败/合成层空白；aux-load-guard 不再把 ready-to-show 当健康（页面须在 10s 内确认卡片真实挂载）；自恢复有预算（滚动 5min 最多 3 次重建，超限发一次结构化事件）；显示器指标变化不再把副屏浮窗抢回主屏。门禁——W15 尾段按名挑选本地双跑视觉池且 burst 顺延组漏回；三处 staged 门禁漏 git 改名（ACM→ACMR）且非 ASCII 文件名被引号八进制路径跳过；共享池从 OS 动态段抽端口（WinNAT 保留段教训）且任意 argv 当目标；CDP 隔离断言在无 APPDATA 时退化裸子串；stopApp 泄漏 exit 监听器并白等 pid 复用；旅程前置过滤可附着 widget 页。IME 修复后活体门禁合成 Enter 改按 keydown 契约更新；delFile 源码钉 stub 补回收列表。
- 第十五波每日循环（三域挖掘，18 项修复）：渲染端——DayDateStrip 日历弹层内按 Esc 会穿透到全局 EditPanel 处理器，关掉背后的面板并软删内联新建任务（遮挡白名单与 .stop 双缺）；英文自然语言日期把 "jan 2027" 误解析为今年 1 月 20 日（1-2 位日贪婪吃掉年份前两位、标题残留 "27"），周六当天说 "this weekend" 落到下周六，日期 chip 强制小写化用户输入；象限跨视图拖放在行被移出当前过滤集时静默失效，拖拽高亮穿越子元素时闪灭。主进程——oplog 的 onAppendFailure 钩子（2026-09-28 r3 修复：把失败的 delta 追加上报设备中心）被后来的行内注释改写整段吞进注释，追加失败重新不可见直到下次全量快照；config.json 一次瞬时锁超时后永久关闭隔离与写入（即使后续内容真损坏）；明文→加密迁移全有全无，SCHEMA 外遗留表让该用户永久跑明文（未知表现按自身 DDL 克隆进加密侧）；运行中番茄会话的时钟窗 60s 与全库 10 分钟 stamp clamp 不一致，时钟偏快机器的专注启动被静默拒绝；外部库监听稳定读失败时回落变更前基线，每 500ms 重放全量 reload+广播。门禁——composed TAP 的 skip 计数只看顶层块，嵌套子测试的 SKIP 指令恰在 flake 吸收路径上逃过棘轮；预算杀端口清理 findstr :5175 子串匹配到 :51750-51759 强杀无辜进程树；css-freeze 从不比较仅工作树未暂存的 theme-dark.css（git show :index 恒成功）；J7 旅程用 previousElementSibling 定位昨天单元格，月初逢周一即命中星期标头假红；pre-commit 每次运行在 /tmp 留临时文件；check-all 按切片索引挑尾段组（重排 GROUPS 就在 CI 静默跑视觉池）且 --fast 下静默丢弃 --a11y；Runtime.enable 仍走无界 CDP send；共享池把任意 argv 当目标脚本。
- 第十四波每日循环（三域挖掘，18 项修复 + 2 项分诊）：同步——LAN/relay 应用行的瞬时 DB 失败（SQLITE_BUSY 等）被吞进与「已裁决 no-op」同一个 false，双方游标越过从未落地的行、远端变更永久丢失且无重试——契约显式化（false=LWW 输/同内容/幽灵墓碑，throw=未裁决行，回滚 ingest 事务下轮幂等重放）；tomatoAppendMany 把被墓碑门静默拦截的 upsert 照计 accepted，push watermark 越过从未落地的行——changes===0 现入 rejected/quarantine。统计——切换统计周期后所有 canvas 图冻结在挂载时数据（只有语言切换触发重绘）；周热力图把缺 endTime 的成功专注记录静默丢进 'Invalid Date' 桶；双轴图在完成轴全零时连专注分钟 overlay 一起隐藏；清晨专注徽章按会话结束小时分类，23:00→00:30 的夜猫子被计成早起；批量删除在 dispatch 前就清选择集，失败后无重试入口。主进程——首装加密重建吞掉 rmSync 失败，整会话写进下次启动报「损坏」的明文库（现 fail-closed 转恢复链）；非数字分类 id 的 catFiltersBak 备份永久逃过 GC 正则（无界累积且同步到每个 peer）；quit-ack abandon 缺 ack 侧的发送方成员门。门禁——pre-commit 只认 pickdone/ 前缀的 staged JS（合法提交被熔断误拒、仓根文件静默漏检）；CDP harness 在 app:// 下重放 Page.reload{ignoreCache:true}（有案可查的挂死）且无超时；共享池路径解析遇空格/中文全灭；ELECTRON_RUN_AS_NODE 剥除在各 spawn 点不一致；composed TAP skip 计数子串误匹配诊断文本；旅程前置失败级联 4 红 + 清理泄漏；check-all 存在 import 期 env 副作用且预算杀被记成普通红。
- 第十三波每日循环（三域挖掘，自修 + 12 项修复）：门禁——check-all ③ 组所有活体阶段的预算数字都在 extraEnv 槽位（展开数字=静默空操作），包括交互池在内的全部活体阶段实际一直跑在 15min 默认值下，数字已移到真正的超时槽；W12 的「有取消则拒绝吸收」守卫是无锚正则拼尾永匹配不到的空操作，改逐行解析并加行为金标。主进程——跨设备专注账本发散：B1 的 MAX(focusMinutes) 陈旧快照守卫烙在同步路径共用的语句上，W7-R 撤销补偿（合法减少）在对端永不落地；口径分家（本地 upsert 保留 MAX，同步来源应用裁决后的减少）；浮窗「用户已关闭」标记改为机器本地 meta（原会同步并在所有配对设备上永久压制浮窗）。渲染端——预估表淘汰残留 fetched memo 使被淘汰任务永远读 0 番茄（回收 id 显示邻居的值）；番茄台账弹窗对未保存的手动添加草稿先确认再销毁。旅程——文件级 watchdog 按测试重臂入池预算、cleanupFn 用后置空（消除并发双重清理/半删泄漏）；池对 spawn 错误具名判负而非永久挂起。遗留记账：统计 P3 三件套 + 批量粘贴清草稿。
- 第十二波每日循环（三域挖掘，修复 10 项）：渲染端——设置恢复的 settings 段是唯一缺 schemaV 降级守卫的 stamped 段（更新版本构建的备份被静默降级读且误读值随即写穿持久层）；辅助窗口习惯中继把平戳报成已接受而变异体实际拒绝，被拒 blob 原样写入持久 DB meta 行（回调改用变异体自身谓词）；天气组件加载中切换数据源不再被静默吞掉。主进程——「重启安装」不再整会话卡死：checking-for-update 是唯一缺 ready 终态守卫的状态处理器，周期复查会打掉已下载状态使 quitAndInstall 永远 false。门禁——交互池阶段上限适配 9 目标（原 6 目标 50min 预算，合法慢跑会被 SIGKILL 且零逐目标裁决）；run-all 恢复 pass1 实时流式（挂死运行曾退化为 0 字节 tap 文件），组合流前加响亮分隔行；共享池页重置加 60s 命名截止（原最坏 ~14min 无预算）；旅程 watchdog 退出前先跑清理（慢旅程不再把播种数据泄漏给 8 个下游目标）；j-todo-core 清理浮现页面异常并验证持久层；组合 TAP cancelled 两轮求和；两处产物日志无限增长修复。
- 核心用户旅程 E2E 套件落地（tests/e2e-journeys/，三个共享池常驻目标，全部钉用户可见结果）：英文自然语言快速添加 "meeting tomorrow 3pm" 必须落在明天；习惯删除→撤销必须连同打卡记录一起恢复；时间轴过载徽标必须只算今天排的日程；计划芯片、回收站恢复、编辑面板改名、统计一致性、设置持久化各得一条永久旅程。上线首轮就抓到一条单元层曾放行的真 bug：习惯撤销的 force 恢复仍是无效的——删除产生的粘性墓碑把刚恢复的习惯又过滤掉了；现在 force 恢复的权威状态高于本地墓碑（并经 persist 把撤销删除传播给对端）。
- 第十波每日循环（三域挖掘，修复 8 项）：渲染端——习惯/倒数日删除的「撤销」真正恢复了（快照 savedAt 早于删除 persist 的重打戳，LWW 守卫静默丢弃恢复，按钮点了没反应而记录已丢）；英文自然语言日期任意位置匹配（"meeting tomorrow 3pm" 不再静默排到今天 15:00 且标题残留 tomorrow）。主进程——备份名排序恢复解析同秒碰撞名（auto-…-dup<n>.json）与 CLI 事件名（evt-…-<epochMs>.json），两份正则副本分叉后它们被判为最旧、去重可能选到陈旧孪生；数据迁移成功提示改为阻塞等确认，不再被 400ms 重启定时器销毁。门禁——flake 吸收后的组合全量 TAP 真正发出（恰好一次、单一连贯 plan；此前消费方解析的是原始双 plan 流、skip 棘轮只看到重试子集），重试集之外的 pass1 失败拒绝吸收，fail/cancelled 用真实计数；flake 台账写时合并，并发门禁不再丢条目；lint-staged 在界 staged 源归一化后选择为空时熔断红；skip 棘轮基线环境变量覆盖仅自测模式生效。
- 第九波每日循环（三域挖掘，修复 8 项）：渲染端——浮窗任务菜单打开即崩溃修复（tasks/tasksTruncated 把 computed 当函数调用）；回收站过期判定改读 store 响应式今日戳（原墙钟缓存跨午夜失真）。主进程——番茄账本更新的 patch 自带 id 不再劫持 WHERE 绑定写穿另一条账本行；数据迁移失败后仅在对重开句柄探活（getMeta）成功才重挂外部写监视（死句柄不再整会话 warn 循环）；scheduler 同臂空条件收敛。门禁——pre-commit 语法门与 boot-order staged 门自仓布局变更起一直检查 0 个文件（git 输出仓根相对路径；两者现在剥前缀并在 staged 有 js 却 0 检查时熔断红）；i18n 增量扫描不再对合法删文件假红。

## [0.4.0-beta.20] - 2026-10-25

### Fixed
- 编辑面板跨任务撤销脏写：删除子任务（或移除 `#标签`）后在 5 秒撤销窗内把面板切到另一个任务，撤销会把 A 任务的行拼进 B 任务的列表/标题并持久化——附件模块早修掉的同类脏写，子任务与标签两条路径漏网。两者现均捕获属主任务，切换后拒绝并给陈旧提示。
- W78 修复的退出生命周期同族缝：崩溃重载定时器与番茄浮窗两条重建路径都在触发时刻复查 `isQuitting()`（退出确认前的崩溃不再在拆解中重载渲染器、不再对着正在关闭的 DB 复活浮窗），冲刷窗内的托盘退出重入不再在拆解中弹「专注进行中」确认框。
- 领域拆分后的门禁失明：`check-schema-manifests` 一直在文本扫描 2 行的 `db-migrations.js` 垫片（匹配到零条 ADD COLUMN——迁移加了列而建表语句漏列完全不可见；重锚到真实 `db/migrations.js` 并以 RED-first 探针验证），波次测试名禁令补齐全量词表（`f\d+`、`pd\d+`、`dw\d+`、`j-`、`qa-`），组件结构遍历器对缺失目录改为 fail-closed。
- 设置面诚实性：五个死设置键（持久化、同步、脱敏全都在，无人读）从 schema/manifest 移除并在加载时从存量 blob 剥离；设置弹窗放弃确认不再从遮罩/Esc/关闭钮重入叠两层；项目文档撤销拒绝在已删项目名下复活文档；localStorage 写失败不再谎报成功；visual-web 启动清扫超 24h 的孤儿 `browser-profile-*` 目录。
- 退出模式点 X 不再把应用挂成无窗常驻。W73 的退出确认重入门卫在 `app.quit()` 同步重入关窗阶段时仍未释放，已提交的退出把自己的关窗事件吞掉——`will-quit` 永不触发、冲刷窗与其 3s 挂死兜底从未武装，进程无窗常驻（`e2e-exit-close` 红；实机定位，根因修在 `quitFromTrayInner`）。
- 设备身份来源：启动路径用 JSON 编码形态（带引号的 `"uuid"`）盖 `syncAuthor` 戳，sync 关闭（或 CLI 开库）时每行本地写入都带引号作者，LWW 平局裁决命名空间与其他解析器分裂。启动戳、恢复重盖戳、legacy meta-`nodeId` 兜底现在共用一个解包收口点；`relay-bootstrap` 的 `require('./db')` 错路径（曾迫使每次 lookup 都走兜底）一并修复。
- 更新停滞看门狗（#229）：一次性定时器在负载 runner 上提前 ~1ms 触发即自我消耗且不重臂，停滞的下载永远停在 `downloading`。现在窗内无进展时重臂剩余时长；Ubuntu CI 症状由确定性早触发回归测试钉住。
- 项目文档自动保存改走与其备份/恢复家族同一命令总线门（裸 `setMeta` 绕过总线盖章/镜像）；附件错误 toast 改走 chrome 下方包装器，不再压在快速添加区上；仓内 `.tmp-*` 清扫不再删除 `.tmp-daily-report` 维护报告交付物。
- 第八波审查轮（3 份审查 38 条发现，修复 31+ 项）：同步/数据——陈旧设置镜像不再复活已删字段的墓碑；灾难恢复携带习惯/倒数日删除墓碑；同毫秒 plan/filter 删除对编辑保留墓碑并留冲突备份（>= 平局）；flush 隔离区样本上限不再静默丢弃 20 行以外的被拒行；oplog 指针 ts 兜底回归 D13 教义（meta 取 epoch 最老戳而非 now）；新设备从首条入站 todo 学习 userId，不再以 840001 占位戳行。渲染 store——undo 回放重打 updateTime，peer 无法再 LWW 回滚撤销；习惯取消打卡在对端合并后存活（逐日 recordsAt/uncheckedAt 墓碑）；habits blob 拒绝未来 schema 版本；智能列表重名守卫改为松散 id 比较；设置镜像只吞精确自家戳（时钟偏移安全）；dayOverride-only 建任务内存与 DB 同日收敛。可靠性——迁移失败后重新武装外部写监视（此前 CLI 直写整会话失明）；备份目录 empty-quarantine 轮转（留 5 份）；LAN discovery bind 回调加竞态守卫；evt- 快照 dup 名不再挤占 eventKeep 配额；提醒水位在带 pending flush 的驱逐路径不再丢失；撕裂 plain-bak 不再被恢复成 todos.db；锁屏内联脚本转义可终止 script 的字符。CLI——stats 非法日历日期报错（消灭 2 月 31 日静默漂移）；repeat off 关键词多命中要求消歧；list 截断哨兵不再污染 --json 消费面；损坏的备份目录白名单告警而非静默降级。UX——矩阵视图真实空态；分组 ⚙ 直达设置通用页签；今日页筛选下拉接入共享键盘契约；EditPanel 补 listbox 方向键、两处 Space 激活、优先级 aria-pressed；设置搜索 Esc 先清后关；统计页签方向键 + 24h 时间轴读屏可读；热力图 tooltip 不再残留；日历弹层本地化日期 + 焦点可见；习惯非当日卡片显示提示并支持 Enter；硬件加速切换提示需重启。
- 第七波审查轮（3 份审查 47 条发现，修复 33+ 项）：同步/数据——对端裸墓碑不再整行覆盖本机回收站行（内容与 recurGroupId 存活，恢复双生守卫继续生效）；blob union-merge 排序加 id 决胜键成全序，重复 id 落 whole-key LWW 兜底；习惯/倒数日删除墓碑打通同步全链路（blob owned 集 + 折叠路由 + 渲染端消费）；MetaGC 为同步态 meta 家族增加 24h 宽限缝。CLI——undo 不再误删 repeat on 预生成的未来实例（createTime 判别收敛到共享核心）；purge 对齐 App 清理孤儿 repeatRule。迁移/恢复——目标目录做 realpath 校验（指向源树的 junction 拒绝）；引导文件 fsync 持久化；并发迁移直接拒绝；非 64-hex 的 db.key 不再把健康加密库判为损坏；恢复哨兵文件纳入迁移清单。运维——更新器 ready 状态不再被迟到的 error/uptodate 事件降级；提醒点击回退失败关闭（不再裸显锁屏主窗）；首次自动备份也隔离空快照；检测到投递失败跳过提示音；主窗销毁后的设置写入降级为 forbidden。渲染端——番茄账目纠错回滚任务侧专注积分（undo: 负补偿 + 服务端负值钳制）；倒数日获得删除墓碑（union-merge 复活修复）；备份转储携带习惯墓碑；四象限快捷键改为 Ctrl+Alt+1..4（原 Ctrl+1..4 与全局导航冲突）；统计 CSV 导出用本地化周期标签与诚实文案；统计错误横幅可恢复；习惯星期标签排序；纪念日不可选未来日期；番茄台账拒绝同任务重叠时段并在 Esc 时确认放弃编辑；快捷键支持单条清除（录制中按 Delete）；关闭编辑面板不再撤销面板期间的手动调宽。
- 数据位置迁移 UX 加固：迁移改为分块异步执行并推送实时进度（拷贝计数，随后校验/切换阶段），渲染层新增不可关闭的迁移弹窗提示「请勿关闭应用」；完成提示明确说明旧位置文件完整保留、确认新位置正常后可自行删除；若下次启动时引导文件指向的目录已被外部移动/删除，启动时弹窗明示已回退默认位置，而不是静默回退。回归覆盖：进度单调性/总数、无进度回调的旧调用形态、引导状态四分支（ok/missing/invalid/none）、启动通知接线（data-location.test.mjs，26 例）。
- 数据存储位置可配置（用户需求）：设置 > 数据 现在显示当前数据目录并提供「更改存储位置」——主进程校验目标（绝对路径、可写、剩余空间 ≥512MB、空目录或已存在的有效数据目录=切回旧位置）、确认后做 WAL 检查点并关库、把数据库+密钥+备份+配置复制到新位置并做拷贝后校验、在用户主目录写入引导重定向文件后自动重启。源目录从不修改——复制本身就是回滚，迁移失败会用原位置重新打开数据库并如实报错。TODO_USER_DATA_DIR 环境变量（测试用）优先级仍高于引导文件。
- 启动诊断诚实化（用户报告的反复弹窗）：系统盘接近写满时，打开数据库会以裸「disk I/O error」被包进吓人的「todos.db 与 db.key 不匹配」文案，诱导对完全健康的数据库执行重置。现在初始化先检查磁盘剩余空间（不足 256MB 时直接明确提示需要清理），解密探测遇到的磁盘 I/O 失败也会按 I/O 问题如实呈现（指向空间不足或文件被占用），不再伪装成密钥不匹配。
- 降级从此始终可见（静默失败清扫，5 处用户可见修复）：同步开关显示「已开启」但武装失败的，重试耗尽后如实通知（补一次 60s 延迟武装，然后一条诚实通知）；增量丢失与隔离区同步失败在主窗以 toast 呈现（限频、每类型每会话一次）；备份停止写入时主窗明说而不是悄悄跳过；恢复对话框明说恢复期间同步状态是否被重置；加密迁移失败不再静默跑明文——告诉你，一次。
- 同步账户身份加固：已有本地任务的设备，账户身份不再被首条入站 peer 行劫持——本地证据（行扫描 + 持久 memo）优先于 peer 证据为入站行盖章；只有真正的新设备（无本地行、无 memo）才学习 peer 的 userId。
- 习惯卡诚实化：不在今日计划的习惯显示明确的「今日不在此计划」提示，而不是神秘消失的打卡圈；恢复保留完整毒批次证据（最多 500 行 / 256KB，仍远小于修复前的 ~1MB，诊断能看见整批）。

## [0.4.0-beta.19] - 2026-10-21

### Fixed
- 第六波审查轮（3 份审查 48 条发现，修复 25 项）：数据迁移加固（隔离实例守卫防止测试实例劫持生产引导文件；拒绝祖先目录与 Windows 仅大小写不同的目标；引导文件写失败也纳入回滚；WAL 在场即中止 + 源文件拷贝前后身份校验的撕裂副本防御；附件 files/ 目录与备份目录白名单一并迁移；CLI 解析引导文件——迁移后 CLI 不再与 App 分叉；迁移暂停外部写轮询、披露运行中的番茄、迁移完成闸可查询）。同步/blob 完整性：blob union 平局裁决恢复对称（双设备同戳编辑可收敛）；旧格式 blob 不再每轮 pull 回声写；purge 清洗不再因 peer 中途删 blob 而静默中断；machine-local oplog 过滤在 CLI 侧恢复生效（谓词下沉到零依赖模块）；oplog ring 与 hydrate 双侧过滤幽灵 entityId。可靠性：配对后同步轮次自捕异常；同步标志写失败回滚 relay enable 而不是空 DAG 上线；更新器看门狗在零进度挂起时也会武装，卡死的手动下载可重试。UX：通知点击直达对应任务；番茄菜单项不再与推迟共用图标；子任务重命名有双击提示；非自定义排序下拖拽在拖起时即被阻止；搜索空态提供一键清除重搜；引导向导按 Esc 先回上一步而不是静默跳过；空任务箱提供建任务入口。
- CLI 审查波（两轮审查 29 条发现，P1/P2 已修）：flag 拼写错误不再静默写错数据（未知 flag 与缺失值一律 USAGE 报错）；CLI 日期中的越界时分被拒绝而不是被 dayjs 静默进位到另一天（与 App 口径对齐）；裸 --estimate 与估算值钳制都会显式呈现而不是写入意外值；edit --content 空串现在可以清空描述；done/undo 不再静默改到回收站里的行；CLI 写里程碑与 App 并发编辑改为按 id union 合并、损坏 blob 拒绝覆盖；sort 刻度重写改为单事务全有或全无；标签重命名报告部分失败；SQLITE_BUSY 得到结构化可重试的 DB_BUSY 错误；list/search 截断输出会明确标注；批量契约对齐。新增 31 个回归测试，cli-smoke 扩充。
- 每日维护波（2026-10-21，28 项修复，均带回归测试）——跨设备 blob 完整性：项目里程碑与项目文档列表在同步落库时改为按条目 id 合并，不再被后写设备整块覆盖（此前任一设备同步整个 blob 都会静默抹掉另一台设备本地新增的里程碑/文档；同内容冲突两端确定性收敛，脏形状回落原 LWW 路径并保留冲突备份）。里程碑保存路径不再因无关编辑销毁脏兄弟条目（仅「无 id 且无标题」的纯垃圾仍被丢弃）。
- 标签重命名安全（App + CLI）：改名目标含 `$` 替换模式字符（如 `$&x`）不再经替换串损坏全语料标签文本（四处改名点全部改函数式替换）；非法新名（含 `.`/`，`/`。` 等标签边界字符、标签提取器永远解析不出的名字）双端前置拒绝并给明确错误，不再产生幽灵标签；CLI sort 命令在中点插入空间耗尽时全池重排（此前连续 sort up/down 会静默失效）；标签管理器的删除确认按钮改为动作命名，不再用通用「确定」。
- 退出、更新器与窗口健壮性：退出时关键备份的确认预算从 1s 提到 1.8s（在主进程 2s flush 窗口内，此前高负载下最后一次关键快照会缺 plan/meta 段）；番茄进行中点「重启以更新」现在走与托盘退出相同的确认；更新下载卡死 90s 判失败走重试路径而非永远挂起；被拖到半屏外的窗口会回位（任一角落在工作区即算可见，不再只看中心点）；窗口移动位置防抖持久化、最大化状态跨重启恢复；启动恢复对话框现在披露快照缺失段。
- 配对与 relay 状态机：配对不再「UI 报失败但本端已落库」（持久化移到同步重启成功之后，失败带结构化错误码说明真实跨端状态）；relay 关闭/忘却先等在途 round 排空再动持久状态（顺带抓出并修复真 bug：`whenIdle` 此前读错作用域、ReferenceError 被 catch 静默吞掉）；relay 启用校验失败不再留下 revisions 标志与全表 backfill 副作用（deferStart 参数化，校验前置）。
- 渲染端数据形态：任务描述输入与数据库 5000 字上限同源钳制（含粘贴）；DayRail chip 同毫秒 id 撞车不再经 upsert 改写无关 chip；折叠动画不再跳变（collapsed 态补 width 过渡）；QuickAdd 失败抖动可重放；手动补记番茄改用加盐 id（同毫秒碰撞曾致合并吞记录）；store removeLocal 补置 viewsDirty，UNIQUE 竞态落败不再留 60s 幽灵行。
- UX 打磨：回收站「彻底删除」确认按钮命名（全应用最不可逆操作），批量删除与删习惯/删时刻同款（复用既有键）；TodoBox/回收站/习惯页/番茄条动效时长令牌化到 --dur-* 三档；矩阵视图 hover 规则合一、box-shadow 与背景同步过渡；死动画清除；全库 ESLint 清零（依赖视图 139 处历史 var 现代化 及各处 lint 旧债），文件行数棘轮全部回线。

### 修复
- 每日维护波次（2026-10-19，22 项，全部带回归测试）——重复任务与自然语言日期核心（App 与 CLI 共享）：闰年 2 月 29 日创建的年重复不再在非闰年整年消失（年分支与月分支统一月末钳制，非闰年落 2/28）；带年份前缀的「2月30日」不再静默 carry 到 3 月 2 日（非法日期拒绝并回落为无日期）；「N 个月后」按目标月月末钳制（1 月 31 日 + 1 个月 → 2 月 28/29 而非 3 月 2 日）；周/月脏数据（0 或 8）不再制造跨周/跨月实例；「晚上12点」解析为午夜而非正午；「廿/卅」数字可解析（廿三号 = 23 号）。
- 跨设备与回收站数据完整性：习惯「moments」（倒计时/纪念日）改按 id 并集合并——较新的设备 blob 不再整组抹掉他机新增的条目（此前整数组 LWW）；永久清除任务时同步剥离幸存行 predecessors 中的被删 id（悬空引用此前永久累积、blocked 统计无声缩水）；回收站自动清理只认 deletedAt（回收站内编辑任务不再无限重置过期时钟，无时间戳的 legacy 行保守退出自动清理）。
- 附件与协议加固：含控制字符的文件名净化而非整个上传失败（NTFS 拒绝）；空闲名探测与 rename 之间的 TOCTOU 用 `wx` 独占占位关闭（并发同名上传此前可互相覆盖、击穿 -1/-2 去重）；`local://` 协议读取前解析符号链接——附件目录内被放置的 symlink 不再能读到目录外任意文件（读取本身也走 realpath，关闭检查与读取之间的替换窗口）。
- UX 状态与异步修复：切换视图不再继承上一视图的滚动位置；已完成页分组折叠态持久化（此前一离开页面就复位，与今天页不一致）；待办箱工具按钮与彩色分组标题在深色模式恢复可读颜色；依赖视图拖拽把手支持键盘焦点显影；快速添加占位符展示自然语言日期与 #标签语法示例（并把「事件」纠正为「任务」，中英同步）；反馈弹窗提交失败不再永久禁用提交按钮；连点撤销 toast 不再把任务来回翻转（在途守卫）；多行粘贴批量创建不再循环中重读日期 chip——后续行不会落到与 toast 宣称不同的日期。
- 存储健壮性：日程栏折叠偏好改走标准 try 包裹读取（禁用存储的宿主不再在 data() 里挂掉整个组件）；引导已读台账的损坏 JSON 现在重置而非永久跳过后续合并。

### 修复
- 每日维护波次（2026-10-18，21 项，全部带回归测试）——快捷键与弹层归属：全局快捷键（Ctrl+D 删除 / Ctrl+T 专注 / 视图切换 / Ctrl+N / Ctrl+Z / Ctrl+Y）在任意弹窗打开时统一短路——此前会在用户正操作的设置/筛选弹窗底下删任务、开专注或悄悄改路由；本地弹层（标签/分类管理、里程碑编辑）打开时按 Esc 不再连带关闭编辑侧栏并删掉弹窗背后的内联新建任务；数据初始化失败不再伪装成「永久空列表」——视图显示加载失败态与重试按钮。
- 备份与恢复安全：备份目录迁移不再「先删目标再改名」（EXDEV/杀软锁/盘满会让两份快照双双丢失；现为先复制到临时名再原子替换，任一步失败保留两侧原件并告警日志）；每份备份快照现附带附件 sidecar 清单，恢复路径可检测缺失附件文件（结果带 `missingAttachments` 并大声记日志——灾备恢复后每个 `local://` 附件不再静默悬空而无人知晓）。
- 统计正确性：热力图当前连续打卡不再除周日外恒为 0（未来网格格不再参与 streak 扫描）；热力图按日历日步进而非裸毫秒步进（DST 回拨日不再错格/重复 key）；24 小时时间轴去重键纳入记录 id（两条合法同形专注记录不再被当重复吞掉）；复盘页最佳连续天数上限与成就墙对齐（3650，此前 365 vs 3650 分裂）。
- 计时与跨日完整性：损坏/遗留的本地存储计时偏好不再裸驱动倒计时（loadState 套用与设置通道相同的钳制）；完成或放弃休息时账本行的 restDuration 按实测时长结算而非计划值；拖动「时间锚已漂到第三天」的任务现在也一并重锚（此前只迁 dayStart 的 patch 会在下次重启回跳）；智能列表排序补 createTime 并列键，导入（sort=0）任务与今日页同序。
- 可靠性加固：LAN 同步轮次循环加重入守卫（定时轮与写 kick 此前可对同一 peer 并发双 round）；提醒音发送点加窗口销毁守卫（窗口拆除期间触发的提醒此前被吞而静音）；快速添加回焦前复查窗口可见性；CLI 错误信封退出前确保管道 flush（AI 消费者不再收到截断 JSON）；计划芯片 id 碰撞探测的 prepare 提到循环外（不再每尝试编译一次）。
- 文案修正：QuickAdd 纯日期输入的拒绝提示改为「只识别到日期，请补充要做什么」（此前错借「项目名不能为空」）；新建重名标签提示改为「同名标签已存在」（此前错显「同名分类已存在」，两键中英齐备）。

### 修复
- 每日维护波次（2026-10-15b，22 项，全部带回归测试）——备份与恢复完整性：JSON 灾备恢复不再铸造新设备身份（sync.deviceId/pairingSecret 随恢复保留，配对设备与逐 peer 水位不再全部悬空、不再静默要求逐台重新配对）；critical 通道的空快照守卫现在真的会数行数（真实 dump 形态让它此前完全惰性——给 auto/evt 通道补同款守卫时发现；此前渲染端水合失败会让空 dump 污染最新恢复点，现空快照被隔离到恢复列表之外）；plain-bak 恢复拷贝失败改走恢复对话框而非启动崩溃；启动灾备恢复现与 UI 恢复路径同款降级悬空 repeatId；「重置数据」同时清除 recovery-pending 哨兵与 critical-state 备份——刚被销毁的数据不再被下次启动的 clean-init 回放复活。
- 重复任务完整性：恢复回收站里存在同日存活孪生的重复实例时，App 与 CLI 一致给出结构化拒绝（此前在恢复中途撞裸 UNIQUE 约束堆栈）；定时重复续期不再复活用户明确删除的实例（回收站行纳入双端续期去重）；CLI 删除被专注绑定的任务时先脱离专注（完成记录不再落到回收站 taskId）；恢复回收站任务后重跑依赖环校验（写时守卫看不见回收站行），成环则剥离。
- 分类结构与同步一致性：CLI 的文件夹守卫（禁嵌套文件夹/禁环/父级必须是存活文件夹）下沉为共享核心并落在 DB 写瓶颈，同步通道与渲染端 patch 再也写不进 CLI 会拒绝的结构；远端 peer 删除分类现在与本地删除同款级联保存过滤器（被删视图先盖恢复备份再墓碑化，不再残留）；渲染端分类 patch 的 folderId/folderIs 变更走同一核心校验。
- 交互与视觉状态：反馈弹窗的表单控件终于有样式（全部 fb-* 类被引用却从未定义）；番茄专注记录描述文字改主题令牌（原硬编码 #666，深色模式接近不可读）；日程栏拖拽取消/失败不再把放置高亮永久卡在最后一个悬停小时行；依赖视图把里程碑加载失败如实呈现并给重试（此前伪装成「暂无里程碑」）；任务行工具按钮找回可见键盘焦点环（旧的 outline:0 吃掉了它）；项目趋势条与番茄账目行遵循本地化日期格式契约（不再硬编码 MM-DD）；deadline 格式提示不再中英示例互相矛盾（+7d vs +14d）；重复任务弹窗行标签在英文界面不再溢出固定 44px 列。

### 修复
- 每日维护波次（2026-10-15，19 项，全部带回归测试）——重复任务完整性：定时重复任务的续期实例不再逐字携带上一代的绝对 deadline（每个续代实例天生「已逾期」且过期 deadline 代代累积；现按与提醒相同的续期日差做位移）；重复系列删除在空/无效范围下不再报成功（base 无日期时「此条及以后」要么什么都没删、要么退化成整组删除，却弹成功撤销 toast）；编辑既有系列不再用该系列规则覆盖全局默认重复规则；依赖视图删除重复任务现与列表行一致走「仅此条/此条及以后/整组」范围确认。
- 附件：物理文件仍被其它任务行引用时，单删通道拒绝删除（续代重复实例与副本会静默共享同一文件；App 端 handler 与 CLI `attachment rm` 均扫描引用，提供显式 `--force` 覆盖）；CLI `attachment add` 改为 durable 写入（tmp→fsync→rename，与 App 端同门——断电不再留下被「仅存在性守卫」放行的半截坏文件）。
- 假成功家族（2026-10-15）：项目页四处里程碑写路径现先 await 持久化结果再报成功（meta 写失败曾显示「已添加/已更新」而重启后里程碑静默消失）；移出项目、分类重命名（概览页与管理弹窗）改为检查 store 的失败信号而非无条件成功 toast；项目重命名不再把持久化失败当「用户取消」吞掉；标签重命名——会批量改写全部存活与回收站任务——现与标签删除一样提供 5 秒撤销。
- 习惯删除具粘性：删除习惯在 blob 中记录墓碑，所有入站合并（LAN fold、relay 镜像、陈旧回声）过滤已墓碑的 id——从未见过该删除的对端不再把习惯连打卡历史一起复活（向后兼容；打卡 union-max 保留）。
- 可靠性/CLI 加固（2026-10-15）：LAN 同步 pendingWrites 缓冲新增上限并大声记录丢弃日志（持续失败的 flush 曾无界增长内存）；覆盖率棘轮门禁对损坏基线给出指名报告并退出而非裸 SyntaxError 崩溃，基线写入改原子；`verify-packaged` 对缺失的 SKILL.md 输出语义化 FAIL 而非 ENOENT 堆栈；`events import --dry-run` 遇非数组 JSON 返回结构化 EMPTY_EVENTS 而非 INTERNAL 崩溃；无 HOME/USERPROFILE 时 `skill install` 返回可读错误而非 TypeError 堆栈。
- 构建完整性：内联分类重命名 handler 的 `async` 修饰符保留（波次中一处 await 落进了非 async 方法、短暂破坏渲染端构建）；修复后构建验证绿。

### 修复
- 每日维护波次（2026-10-14，16 项，全部带回归测试）——数据安全：relay v2 通道不再把未物化的非 todo 信封 ack 后被服务端 GC（settings/番茄/分类/日程/过滤器/meta 的远端变更曾在 relay 通道静默丢失；拉取游标现停在最后一个成功物化的 todo 信封，重复拉取幂等无害）；双端并发打卡不再被整文档 LWW 互相吞掉（外部折叠现按「逐习惯逐日期 union-max」合并记录映射——任一端的打卡都存活，配置字段仍走 blob 级 LWW）；relay 快照存储拒绝低代快照（旧内容不再被标成最新代）；relay 请求带中止预算（半死 relay 不再以每次约 5 分钟的挂起拖死整轮同步）。
- 可靠性（2026-10-14）：OS 投递失败的提醒不再被重建指纹搁浅（重试入口此前已死，须等到无关编辑才恢复）；配对请求与隔离通知补齐 failed 事件守卫（OS 投递失败可能崩溃主进程）；附件上传在解码前按长度预检拒绝超大 base64（失控渲染端可把主进程内存峰值放大到上限的 4-5 倍）；更新器「已就绪待安装」状态不再被后续检查冲掉（下载完成后几分钟「重启并更新」曾失效）；锁屏同时隐藏快捷输入条（锁屏期间键入的提交被静默丢弃）；退出 flush 窗口内的二次启动不再复活对接已关闭数据库的主窗。
- 交互正确性（2026-10-14）：键盘用户可以真正编辑回收站任务（此前 Enter 把键盘事件当任务对象传入编辑器，弹出坏空面板）；回收站按日期恢复与普通恢复一样带防重入守卫（连发曾双 toast）；快加输入解析出日期但无任务内容时给内联报错（独立小窗此前静默吞掉）；多行粘贴部分失败后按行保留未发送余量供精确重试（不再折叠成一个空格拼接的垃圾任务，忙时粘贴同样入队）；今日页筛选 chips 成为规范按钮（Space 激活 + 正确 role）。
- 另外：5175 浏览器调试宿主提供只读 getDefaultBackupDir 桥接，设置页可正常打开而非报错。
- 每日维护波次（2026-10-13，18 项，全部带回归测试）——故障路径：追赶/重建路径上的提醒在 OS 层投递失败不再以未处理事件崩溃主进程，也不再跨重启崩溃循环（失败现在不落提醒水位）；浮窗写白噪音设置不再整体重注册全局快捷键（注册瞬时失败曾静默丢失全部热键）；主窗已销毁时上锁不再有整窗永久隐藏风险（intent 置位 + 隐藏 + 锁窗构建现在是同一个受守卫事务）；快速输入小窗唤起与前一次 blur 定时器竞速不再丢失用户输入；CSV 导入 worker「正常退出但无结果」时立即报错而不是占着 BUSY 槽等满 30 秒；日程芯片移到它已在的那天不再重写 updatedAt（每次改时刻的幻影同步 delta 消除）；备份保留策略不再让 dup 后缀快照占据真实快照需要的日/周锚位。
- 账本一致性（2026-10-13）：单条任务删除现在先快照日程芯片再提交行写入，与批量路径对齐（窗口内崩溃曾留下可恢复但芯片永久丢失的行）；`deleting` 脏字段在 undo 快照序列化收口处剥离，不再经撤销/同步跨窗口跨设备扩散；回收站恢复或续期链推进时的瞬时 meta 读失败不再剥除 repeatId（读失败 ≠ 规则不存在——链路下轮重试而不是静默降级为普通任务）；从时间块单元格创建的任务排序值改从目标日池取，而非无日期池。
- 撤销与交互（2026-10-13）：删除/移动 toast 里的「撤销」链接键盘可达（role=button、可 Tab、Enter/Space 触发）——键盘用户终于能反悔删除；撤销一个操作不再连带关闭其他未决撤销 toast；番茄账本引导 tour 恢复弹出（锚点选择器在 2026-09-03 一体胶囊重构中失活，tour 此后一直静默无-op）；引导旅程的示例任务在完成或中途退出时自动清理（用户已编辑过的绝不删）；无日期任务在搜索结果中不再丢失番茄胶囊与快捷删除；任务行的重复/附件/专注分钟图标 hover 与键盘聚焦时显影；右键菜单不再对已完成任务提供「移到今天/推迟到明天」。
- 每日维护波次（2026-10-12，31 项，全部带回归测试）——可靠性：锁屏窗崩溃自愈在应用退出期间不再触发（拆除竞态曾可能清空用户锁屏密码）；编辑任务不再顺带取消其未来偏移提醒实例（改个标题曾让明天的提醒静默消失直到全量重载）；启动时一次瞬时 DB 读失败不再导致整个启动失败；提醒重建在写入落库后打嗝不再被上报为写入失败；回收站清空对 collect→commit 窗口内新入站行的附件补做清扫。
- 账本完整性：撤销后 400ms 内的编辑不再破坏历史链；番茄放弃在存储失败时释放相位认领（到期 tick 曾把用户的放弃记成完整成功番茄）；未挂任务的专注完成同样复核共享相位；待落账番茄追加携带入队时间戳，浮窗崩溃重放不再复活用户在另一窗口删除的记录；启动补偿不再对渲染端已盐化落账的放弃重复记账。
- 中继/资源：relay 适配器定时器注册表不再无界增长；浮窗加载期每次唤起不再堆叠监听器；系统无外部链接处理器时诚实上报失败；0 分钟雪积分不再触行（无意义 oplog/同步抖动消除）。
- 交互：项目/分类改名撞名现在给出警告而不是静默失败（僵尸内联编辑框已修，焦点还原保留）；日历时间块视图年月直达生效；番茄台账拒绝未来时刻的专注记录；快速输入纯日期词不再创建以此命名的任务；删除撤销 toast 在任务已被彻底清除时如实提示；日期选择器上按 Esc 不再连带关闭整个编辑栏；项目截止天数与详情页统一口径；今日已落账清单跨零点不再冻结；子任务删除/拖拽把手对键盘焦点可见。

### 修复
- 每日维护清扫（2026-10-11，30 项）：同步/中继存储加固——冲突备份恢复 tomato 记录时重打时间戳，LWW 追加仲裁器不再静默拒绝用户主动的恢复；plan/filter 删除胜出时对输掉的活跃编辑补铸 metaConflictBackup + 冲突标记，不再无声销毁；隔离区 blob 只存有界行样本（前 20 条 + 截断标记），首次同步一次冲刷失败不再把 meta blob 撑到数 MB；附件传输在 id 切换/元数据错误时正确标记失败并退还配额；autoBackup 改为清理重复后缀的旧命名而不是永久保留；habits blob 桥接受写入方的 `savedAt` 戳，并按 blob 家族作用域化墓碑推断（空的 habits 镜像曾可把 settings 行打成墓碑 / 过期回声的 LWW 回滚无人设防）。
- 稳定性/生命周期：托盘退出确认框打开失败改为中止退出，不再无确认杀掉进行中的番茄钟；辅助窗口加载守卫与崩溃重载定时器纳入跟踪并在关闭时清除（关闭后不再迟到重载）；日志隔离 require 移出热路径（模块加载/仅 catch 内）；渲染端 startFocus 等待在途的番茄结算/放弃完成，快速双击不再双记账；last-sync 时间戳改严格比较，相同戳回落到按键差异而不是随机覆盖。
- Store 一致性：改期撤销能把任务恢复到改期后的日期标签（快照恢复生效）；分类新建/重命名按共享 normKey 去重，'Work' 与 'work'/'Ｗｏｒｋ' 不再把 CLI 的分类寻址锁死；批量删除在行提交之前快照日期标签（崩溃曾留下无法恢复的幽灵标签）；tomatoAppendMany 的 oplog delta 只对受理行铸造。
- 组件/交互：矩阵网格接受跨视图拖入（从 dataTransfer 解析任务）；RepeatModal 在规则展开为 0 条时禁用生成并给出内联原因；QuickAdd 日历按钮不再触发表单提交；番茄账本行切换时静默自动提交脏草稿（"已保存"轻提示）；习惯空名警告改用专属 i18n 键；番茄专注记录弹窗允许 0 分钟休息并拒绝未来开始时间；日历月份弹层 Esc 关闭后焦点还原。

### 调整
- shared/norm-key.mjs：名称规范化单一事实源（NFKC → 小写 → 去空白变体），CLI 与渲染端分类守卫共用。

### 修复（夜间加固第 1-2 轮，2026-10-10）
- 局域网设备名在配对前不再泄露机器主机名（新设备广播不透明的 `PickDone-xxxx`）；C9 UDP 发现测试仅在真正无法绑定 UDP 的主机上环境门控通过（根治 ubuntu CI 偶发失败）；全部 pre-commit 门禁（文件尺寸、token、启动顺序、ESM 图、i18n、css 冻结）都补上 must-fail 金样自检——检测力腐烂的门禁不可能再永远绿灯；渲染层传入的备份保留档位在 IPC 边界做下限钳制（`{recent:0}` 曾可把整个快照目录标记为可清理）；合法但为空的灾备快照不再原子覆盖最后一份可用恢复源（改为隔离到旁路文件）；恢复路径的冲突备份键不再与同毫秒铸造的应用路径备份键碰撞；外部写监视器不再静默吞掉处理失败的变更（基线回滚并告警）；启动期设置基线在 DB 竞态下不再退化为零（避免开机全量设置热应用覆盖本地未持久化编辑）；退出冲刷补偿入队失败会上报而不是只留一行控制台输出。

### 安全
- `src/main/db.js` 新增决策记录，说明为何数据库密钥不用 safeStorage/DPAPI 包裹：用户域 DPAPI 防不住同用户恶意进程，且会破坏无头 CLI。

## [0.4.0-beta.17] - 2026-09-26

### 新增
- 灾备链重建：灾备 JSON 现在写入与读取同一位置（`<userData>/backups/`），旧快照自动迁移，库损坏时有诚实的明文 bak 兜底——恢复到新设备端到端可用。
- 备份携带 metaState 段（重复规则、项目截止、番茄预估）并重打时间戳：恢复不再丢重复规则、不再被局域网"后写胜"回滚。
- 测试体系：覆盖率棘轮门禁（行/分支/函数只升不降、按平台分基线）、39 条新 integration 用例（31→70，真实跨模块 SQLite 管线）、check:all 落 flake 事件度量并带阈值告警。

### 变更
- 性能：外置写入监视器不再每秒 ~4 次全量 SQLite+JSON 设置扫描（改为 mtime 门控）；撤销不再每次编辑序列化整张任务表；今日页分组预算化；时间轴与依赖图 resize 工作合并进动画帧；空闲番茄面板不再每秒两次提交 store。
- 启动：vendor 脚本全部 defer（解析不再阻塞 ~1.9MB JS），明暗主题在首帧前应用——深色用户启动不再闪白。
- check:all 活体池 1→2 车道并与静态池重叠（实测 579s→326s）；CI 去重 push 与 PR 的重复全量、跳过纯文档改动；更新器与破坏性通道在配置状态不可知时一律 fail-closed。
- 设置热同步携带删除墓碑、canonical 比较、绝不扩散密钥键；局域网附件接收执行与本地一致的配额/数量守卫；purge 落计划墓碑，对端不再回灌已删芯片。

### 修复
- 灾备链 P0：恢复端读的是旧路径而备份写在别处——整条链失效；现读真实写入路径。
- 重复任务的「仅删除此事件」现在真的删掉该实例；无日期任务开重复不再"预告 N 条实发 0 条"报成功。
- 局域网附件：同名不同内容冲突落地为来方字节并修正行引用，不再张冠李戴。
- 稳定性：首个实例未完成启动时拉起第二个实例不再双双崩溃（窗口创建推迟到 app-ready）；退出不再与外置写入监视器的挂起 kick 竞速、不再丢最后一轮同步的对端水位；config.json 损坏不再静默关掉安全锁；提醒 LRU 在突发下不再逐出未持久化的去重标记；oplog 采集失败不再拒绝已落库的写入。
- 界面：破坏性恢复/清理按钮增加忙碌/重入守卫；白噪音超限拒绝给出反馈；统计页每次渲染的 O(records×todos×5) 扫描消除。

## [0.4.0-beta.15] - 2026-09-19

### 新增
- 局域网同步加固（0.4.0 线）：变更触发的同步回合，配对设备间 3 秒内传播；AES-256-GCM 传输加密 + ECDH 混合配对握手；首次同步的快照请求协议与分块快照传输。
- 设备中心：对端设备卡片（在线/待同步/错误状态点）、双向确认配对（60 秒窗口）、活动动态流、列出被拦截配对尝试的安全通告条。
- 番茄钟远程播报：配对设备开始的专注会话在本机显示为实时角标；附件文件可跨设备同步，文件落地后缩略图自愈刷新。
- CSV 导入、项目总览视图、按设备的解除配对（带破坏性操作确认）。
- 备份现在携带日程芯片与智能筛选器；灾备恢复到新设备不再丢失日程安排和保存的视图。
- XLSX 导出新增「优先级」与「完成时间」列（共 17 列）。

### 变更
- 设备本地设置键（布局、引导、每机 UI 元数据）不再参与同步，对端无法再覆盖本机布局；同步回合先写设置 blob 再热应用，打开中的窗口收敛而不再来回抖动。
- beta 版更新通道已固定：更新器改为读取实际发布的 `latest.yml`，而不是从未发布的 `beta.yml`（beta 版首次检查更新不再 404）。
- 架构：所有写入（应用界面、CLI、恢复/备份、镜像）统一经过单一校验命令管线，每个操作的同步语义显式声明——"旁门绕过同步纪律"这类 bug 被结构性关闭，并由新门禁机器强制。
- 删除分类改为遵循全局撤销范式：一条撤销 toast 即可恢复分类、被重派的任务、被级联删除的筛选器与相关设置键。
- CLI `settings set` 经同步真值行存储写入单字段：CLI 读写的不再是过期缓存值，无法覆盖对端新值；CLI 读取时行数据覆盖 blob。
- CLI 建任务/续期/撤销与 App 完全对齐：相同排序落点、续期携带番茄预估、`done --undo` 连带撤销自动续期出的次日实例。

### 修复
- 局域网同步入站回合不再清空本地撤销栈（远程编辑本就不可撤销，现在你自己刚做的编辑 Ctrl+Z 依然可用）；外部程序写库保持原有行为。
- 备份恢复 / CSV 导入之后按撤销，不会再把恢复出来的任务批量删除（并传播删除到对端）；撤销本地编辑不再把对端新建的任务打成墓碑删掉。
- 从对端同步来的番茄账本行保留对端的编辑时间（不再互相抖动或旧值获胜）；设置、日程芯片、筛选器落地时同样保留获胜方时间戳。
- 备份恢复的收集阶段失败现在会中止整个恢复（原先行被清了、私密附件文件却永久残留）。
- 灾备读取通道与破坏性附件/更新器通道加主窗口门禁（被攻陷的辅助窗口不再能拖走灾备快照、批量删除附件文件或强制重启更新）；SVG 附件不再可通过系统处理器打开（脚本逃出应用沙箱）。
- 同步加固：机器本地簿记不再进入同步账本（设备中心"落后几百条"此前纯属自我回声）；计划/筛选墓碑落地保留发送方删除时间（不再重打戳、不再回弹）；全新 meta 键落地不再误报冲突 toast；损坏的 CLI 命令槽不再挂死 CLI。
- 可靠性：正常退出不再让对端显示"专注中"幽灵（空闲通告在最后一轮发出）；批量落库失败不再被广播为已应用；提醒去重不会再逐出未持久化的标记（重启后不再重复通知）；一条坏设置行不再拖垮整段入站数据。
- CLI 对齐：CLI 回收站清理会像 App 一样清洗里程碑链接；应用关闭时经 CLI 写入的配置消费型设置（关闭行为、开机启动等）现在会到达 config.json 和系统登录项。
- 界面体验：日历内联创建在 Esc/点击外部后不再遗留"(untitled)"孤儿任务；Ctrl+N 在所有视图可用；重复系列生成支持逐日失败恢复并给出单一诚实总结；天气组件过期数据置灰并提供显式刷新；编辑面板关闭时还原窗口宽度、保存失败提供重试按钮；多词搜索逐词高亮；快加窗口 Esc 后草稿保留。
- 安全：设置/配置合并对原型污染免疫；发现服务的限速不再被伪造源重置。

## [0.3.7] - 2026-09-16

### 修复
- 数据安全：`limit=0` 查询改为"零返回"而不是"全量返回"；计划芯片快照恢复不再丢失排序；统计接口拒绝非法日期输入，不再污染日桶。
- 分类：改名为相同值不再在每次启动时产生假同步增量；同名重建分类不再破坏回收站墓碑。
- 番茄账本：300 分钟休息不再被静默截断成 120（UI/CLI 与数据库上限统一走共享常量）；被拒绝的账本行现在会上报而不是凭空消失；删除任务同时清掉番茄预估，回收 id 不再复活旧预估；快速连续编辑不再丢防抖窗口内的修改。
- CLI：`settings set` 检测并发写入（陈旧守卫 + `--force` 覆盖），拒绝非有限/负数；`import` 不再为未来日期事件伪造完成历史；`stats --from/--to` 支持关键词日期、坏输入快速报错；`list --range week` 对齐 ISO 周；`record --rest` 上限与 App 一致（600 分钟）。
- 键盘/输入法：中文输入法组词时按 Enter 不再误触分类重命名、子任务、标签和番茄放弃弹窗。
- 无障碍：上下文菜单分隔线不再截获焦点；关闭菜单/收起编辑面板后键盘焦点归还原处；QuickAdd 保存失败时弹错误提示并保留输入（原来是静默）；日历按钮暗色模式不再闪白。
- 可靠性内功：meta 删除纳入变更捕获为同步铺路；到达 CLI 的任务描述做消毒处理；浮窗积分路径不再指向已软删任务。

## [0.3.6] - 2026-09-15

### 修复
- 番茄记账跨窗口防竞态：被节流的浮窗不再重复认领同一次专注（积分/通知不再翻倍），陈旧窗口不再杀掉他窗刚开的休息，聚焦任务在他窗被删后积分不再静默丢失。
- 习惯：连续天数尊重自定义频率（一三五习惯不再因周末断签），浮窗/快速窗口里的打卡现在能可靠写入数据库。
- 分类：删除分类后任务不再指向幽灵分类；软删分类重启后回收站入口不再失明；彻底清除的分类不再每次重启复活。
- 附件（CLI）：构造路径不再能删到应用目录之外的文件；同毫秒同名上传不再互相覆盖。
- CSV 导入：标签列不再被丢弃（转为 #标签 后缀），滴答已完成行（status -1）正确导入为已完成。
- CSV 重复导入注意：去重指纹改为含 #标签 后缀的完整内容，旧版本导入过的带标签行（存的是裸标题）会再导入一次。
- CLI：回收站恢复失败不再丢失一次性撤销快照；删除重复实例能正确传播删除；`backfill` 被拒时大声报错而不是假报成功。
- 可靠性：失败的数据库写入会重试而不是静默丢（设置镜像、任务编辑队列、退出冲账）；批量番茄导入不再被单条坏行劫持整批。
- 崩溃防护：统计/CLI 遇到畸形日期给出明确报错；畸形通知、附件打开与提醒命令不再抛异常；异常频率的习惯连续天数不再卡死渲染。
- 撤销/重做与手动同步现在有真实的成功/失败反馈（含纯键盘操作）；撤销 toast 在路由切换后不再泄漏监听器。
- 界面：任务主标题两行截断带悬停全文；回收站与数据清除给出诚实的成败提示；统计 CSV 导出中和公式注入；TodoBox 行与已完成行按钮键盘可达且有焦点环；全屏模态（番茄放弃、新手引导）层级高于通知。

- 过去日期的项目里程碑现在会正确显示为**逾期**（红色标记 + 逾期天数），除非其关联任务确实全部完成——此前任何过去日期都被静默渲染为"已完成"，掩盖错过的里程碑。
- 过往日期的任务分组（昨天、上周的已完成项）恢复可折叠——此前一段清理逻辑会悄悄撤销对它们的每次折叠点击。
- 项目页：依赖看板高度改为按真实头部尺寸自适应，头部随里程碑增长不再把看板挤出可视区。
- 项目页：项目间切换不再残留上一个项目的页签、展开的里程碑行或未关闭的编辑弹窗。
- 退出时排队中的任务保存失败后会按原顺序重试，快速连续编辑不再被乱序回写。
- 修复回收站行自我循环同步、退出时监听器累积、快速编辑丢失脏标志三处问题。

### 变更
- 同步地基（内部）：物理删除路径（清空回收站、彻底删除、计划清理）暂未纳入变更捕获——这些路径的多端对账依赖未来同步版本的周期性全量快照。
- 里程碑编辑合并为单个对话框（标题+日期一次填完），取代旧的两次弹窗链；项目页改为整页单列滚动，头部、页签与内容全部可达。
- CSV 导入前自动生成事件快照备份，导入预览返回结构化错误码而非泄漏内部报错。
- 测试基建：单测门禁对 skip/cancelled 也判红；活体 Electron 测试移出快速回归，pre-commit 约 45 秒且零环境依赖；CI 把活体测试集中到 Windows 跑（ubuntu 任务约 1 分钟完成）。

## [0.3.5] - 2026-09-12

### 新增
- 依赖画布连线模式，支持完整键盘操作。
- 大型 CSV 导入移至后台执行（应用保持可交互；卡住的导入 30 秒后干净中止并给出明确错误）。

### 修复
- 导入大体积 CSV 不再卡死整个应用：导入过程中窗口、提醒和计时器照常响应；导入失败会给出明确报错而不是无声挂起，且导入改为原子写入（中途崩溃不再留下半截任务）。
- 中英两种语言的日期输入同样智能：纯时间（“15:30”）、过去的“月-日”、以及中英混排输入都能被正确识别。
- 任务依赖画布支持完整键盘操作，含独立的连线模式，且切换项目时状态会正确复位；空态、删除依赖菜单、加载指示等问题均已修复。
- 退出与保存的可靠性：关闭应用不再卡在失效窗口上；任务/番茄保存失败会重试或明确提示，不再被静默丢弃；搜索筛选值与连接状态在切换项目后不再残留。
- 带时间的中文日期会保留指定日期而不再跳到今天；里程碑列表会忽略畸形日期，保存失败时也会提示。
- 小而可感的修复：窗口控制按钮恢复了键盘焦点圈（且不再出现启动时的幽灵圈）；撤销提示的自动消失对鼠标和键盘行为一致；任务栏进度标记不再滞留；提示音遵循自定义地址；删除文档纳入 5 秒撤销窗口；项目总览获得更清晰的空态、状态反馈与无障碍标签。
- CLI：deps/after/view/lunar/limit/edit 等子命令的边界情况更宽容、报错更明确。

### 变更
- 对任务编辑器、设置与统计界面做了底层梳理以利长期维护；除上述修复外无预期行为变化。


## [0.3.4] - 2026-09-11

### 新增
- Linux 支持：应用现以 AppImage（x64 + arm64）与 deb（arm64）发行，加密数据库、托盘、提醒与 CLI 与 Windows 完全一致。自本版起 Linux 用户走同样的应用内更新通道。

### 修复
- Linux 打包：每个 Linux 包发版前强制校验渲染层与对应架构的 sqlite 驱动真实在包内（更早的构建曾出过只有 "not found" 的白窗，以及装错架构驱动导致数据库打不开的 arm64 包）。
- Linux/macOS CLI：默认数据目录改按各平台惯例解析（与桌面应用存储位置一致）——此前走 Windows 专属路径，CLI 看到的是空数据库。
- 安全：番茄浮窗、快捷添加与锁屏窗口的页面导航限制为应用自身来源（旧的子串匹配可被携带路由标记的任意 URL 穿越）；锁屏窗额外禁止一切弹窗；账本记录忽略 extras 中的 `__proto__` 类键。
- 稳定性：账本写入失败不再导致本次会话剩余时间的账本变更广播永久静默；分类保存的写失败现在会显式暴露而不是与数据库静默分叉；清理了无法触发的死设置/窗口通道。
- 维护：为可维护性重组了任务 store（撤销/备份/排程芯片关注点拆分）、主进程窗口与 IPC 表、测试目录（按功能域分组+快速套件过滤），并把重复的 600/720 分钟上限与中文日期解析收敛为单一共享源。无行为变化。

## [0.3.3] - 2026-09-11

### 修复
- 锁屏：锁屏窗渲染进程崩溃不再让应用永久藏在空白云锁屏后（锁屏窗现与主窗/浮窗/快加窗同样自愈，重建次数封顶后宁可解锁也不变砖）；主窗加载彻底失败时仍会落锁，不再整个会话静默跳过。
- 回收站：「清空回收站」在清理 IPC 失败时不再本地硬删（数据库被锁时曾出现界面已清空、重启后条目全部复活）；对回收站任务的永久删除改为先确认行恢复成功、再消费日程芯片快照。
- 外部写监视器：应用自身写库不再在 2.5-3 秒后被误判为「外部写入」而触发全量重载并清空撤销栈——现在每次本地写库后立即重同步监视基线。
- 退出冲刷：渲染端对退出冲刷广播进行确认（上限 2 秒），取代盲等 500ms 的旧窗口——后者可能在迟到写入到达前就关库导致静默丢失。
- CLI 番茄命令：超过渲染端 60 秒 TTL 的命令（锁屏中、主窗已关）现在会写回 `expired` 回执，CLI 端解除挂起而不是永远等待。
- 主进程加固：危险 IPC 通道改用活体主窗守卫而非裸 `win` 变量（访问已销毁窗口曾抛原生 "Object has been destroyed"）；notification 通道补锁定门禁 + 10 次/10 秒频控；`about:blank` 子窗挂导航守卫；`close` 事件内的配置写容错；文件删除失败抛结构化错误而非谎报成功；数据库监视器在退出链解除；「关于」窗加载失败不再累积僵尸窗。
- 数据库：`close()` 后 `isOpen()` 如实返回 false（曾恒为 true）；句柄存活时二次 init 先干净重建而非遗留悬空预编译语句；自动备份中断残留的 `.tmp-*` 文件在下次备份时清扫。
- CLI：`batch date` 与 `edit --date` 共享同一重锚规则（此前 batch 静默把提醒留在旧日期）；分类 ID 类设置声明为数值（字符串 `"3"` 曾让 App 内所有严格等值过滤失效）；清空回收站同步清理任务级日程芯片快照 meta；CLI 打开时执行番茄 meta→行表迁移（升级后未启动 App 就先跑 CLI 曾读到空账本，此时补录还可能丢掉旧账）；`done`/`edit` 默认只解析在册任务（回收站唯一命中仍可用但 stderr 警告，不再无感操作不可见任务）；删除分类同步清理 `projectStatus` meta。
- 设置：字符串形态的数值设置（分类 ID、时长）在加载/恢复时矫正为数字，顺带修复旧版 CLI 已写入的字符串值；CLI 侧设置变更现在广播到所有窗口（浮窗曾要重启才能拿到新番茄时长）。
- Store：拖拽排序失败像单行写入一样入队重试（瞬时 IPC 失败曾让界面顺序与磁盘静默分叉）；专注期间任务被删除时按自由专注落账，不再向死任务 ID 发 bumpSnow；只有时间没有日期的任务内存归组与数据库同字段派生，重启不再换组；软删分类同步清理项目 meta（截止+状态），与 CLI 对齐。
- 界面：年度重复的固定日期选择器不再可被清成静默的「每年 1 月 1 日」；补录卡片 720 分钟上限对齐存储层 600 分钟钳制（不再静默截断）；「月视图（当前实现）」假菜单项移除；设置快捷键页异步返回前显示加载占位而非空白；习惯重命名支持 Esc 取消。
- 无障碍：待办行以按钮语义+可读名称宣读；可见 4 个之外的标签以「+N」徽标呈现；日期条与习惯月历箭头具备可达名称；选中日期携带 `aria-current="date"`；日期条日历浮层支持 Esc 关闭；已完成页帮助气泡键盘/触屏可达；搜索框具备可达名称、回收站行内日期选择器不再成为 Tab 序幽灵焦点。
- 发版管线：release 脚本 `git push` 失败现在回滚本地提交并给出具体补救指引，不再卡死在下一次运行。

## [0.3.2] - 2026-09-10

### 新增
- 「今日·实验」获得自己的模块开关（默认关）：此前它只挂在开发者模式总闸下，实验期开着开发者模式就无法单独隐藏实验室入口。门控逻辑抽取为纯函数并有单测守护；项目/习惯/依赖维持原有两层门不变。

### 修复
- 今日页：项目筛选现在对卡片视图同样生效（此前只影响列表与矩阵视图，工具栏显示筛选中而其他项目任务照常回流）；项目筛选下拉与行上徽标遵循项目模块开关；残留的 `?project=` 深链不再布下无法清除的筛选。
- 依赖视图门控统一为两层门口径：项目页 deps 页签与编辑面板依赖行此前无视模块开关。
- 待办箱批量删除对周期任务改走与单条删除相同的范围确认弹窗（此前静默只删所选实例），并回归统一撤销出口。
- CLI `edit --date` 改期现在把主提醒重锚到新日期同时刻、附加提醒按天数差平移，与 App 行为一致——此前提醒静默留在旧日期、到点即成过去时。
- CLI 加固：`project --deadline` 与 `edit --deadline` 同词汇表；`edit --reminder none` 清除提醒；`--date ""` 走完整清空级联；batch `--dry-run` 有失败时退出码 2；文本模式 dry-run 不再打印 "[object Object]"。
- 更新链路：更新包下载完成即刻冲刷渲染端待写，安装器强杀应用不再跑赢退出冲刷窗口；预安装清理若无法关闭被锁定/提权的实例，会弹出可见双语提示并中止，而不是在下游静默失败。
- 稳定性：审计轮转归档改时间戳并修剪，App+CLI 并发轮转不再互删历史；损坏的 config.json 以 `config.json.bad` 保留证据，不再被默认值静默覆盖（此前窗口尺寸/语言/锁屏密码会在下一次写入时全部丢失）；数据库关闭后的二次 quit 不再广播死信冲刷；退出看门狗触发时若更新已就绪则走安装而非硬退绕过。
- 发版流水线：打包白名单闭包校验在 tag 构建同样执行（此前仅 CI 有，tag 可绕过依赖漂移的唯一防线）；门禁失败自动还原工作区、重跑即可；发布正文按 workflow 文件名与 git remote 解析仓库，替代硬编码名。

## [0.3.1] - 2026-09-10

### 修复
- 应用内「立刻重启更新」点击后毫无反应：安装前的清场逻辑会沿进程树强杀，而更新器是把安装包作为运行中应用的子进程拉起的，安装器在安装开始前就把自己终止了。现在改为按镜像名精确匹配，仍能覆盖主进程及其 Chromium 子进程，但不会再杀到安装器自己。

## [0.3.0] - 2026-09-10

### 新增
- 项目获得显式状态字段（进行中 / 暂停中 / 已完成 / 已取消），取代在名称里写前缀的习惯：总览卡片带点击轮换的状态胶囊与 全部/进行中/暂停/已完成/已取消 筛选行，项目详情页头部提供选择器，CLI 通过 `project <名> --status` 读写同一字段（`projects` 亦支持 `--status` 过滤）。
- 排程负载预警：新增单日阈值设置（番茄页签，0=关闭）。当日排程预计番茄超过阈值时，今日页时间轴头部显示过载胶囊（含具体数字），项目总览每张卡片显示该项目的今日负载徽标。
- App 内操作统一落审计流水（`userData/cli-audit.jsonl`，与 CLI 同一份）：渲染端每个变更操作都会记录——任务保存细分为 add/done/undo/delete/restore/subtask 并带真实前后快照，日程/番茄/元数据/视图操作映射到 CLI 动作词表——`pickdone log` 一条流里同时可见 App 与 CLI 的历史。
- CLI：`batch done/date/category/tag` 批量操作（仅收精确任务 id，支持 `--dry-run`、逐条失败报告、改期自动迁移日程块）；保存视图与 App 筛选视图双端共享（`view list/add/rm`、`list --view <名>`）；分类文件夹层级（`category add --folder/--parent`、`category move` 带环守卫、`categories` 树状展示）；`list --lunar` 在文本与 JSON 输出中附农历注记。
- 项目详情页新增底部里程碑横条：时间轴下沿每个里程碑一枚标记，悬浮显示日期与关联任务进度（完成数/总数及前几个任务名）。
- 今日页项目关联：任务行显示项目色徽标（点击打开项目详情），工具条新增按项目筛选下拉，`#/todo-list/today?project=<id>` 可直达筛选视图（下拉会把筛选同步回 URL，双向可分享）。
- CLI `edit --date none|clear` 清空日期并把任务移回待办箱，与 App 字段形态完全一致（主提醒随日期清、当日日程块移除、已无日期时友好 no-op）——取代过去「新建+删旧」的曲线方案。

### 修复
- CLI `category add --parent <文件夹>` 此前必然报错（把裸 id 当分类行读了 `.folderIs`）——挂到文件夹下现已可用。
- 备份内容去重比错方向（排序按最新在前、比对却取数组尾=最旧）：常态下去重永不生效，且陈旧快照可能被当作当前备份返回。
- CLI 写入的 `project --status`/`--deadline` 现在能到达运行中的 App——项目元数据加载改为每次无条件重读，不再粘住首次加载值。
- `list --view` 不再在抓取上限处截断匹配任务：视图的日期/分类条件下推进查询（且只取未完成，与 App 智能清单口径一致）。
- CLI 加固：拒绝嵌套文件夹创建（`category add --folder --parent`）；`project --status X --deadline Y` 两个旗标同时生效；`list --view X --on <日期>` 改为用法错误；`batch done` 对已完成任务幂等跳过、不再改写 `completedAt`；App 内 CSV 导入落显式审计流水；App 侧审计追加在轮转窗口内重试，并发轮转不再丢行。

### 修复
- 可靠性批次：快加窗渲染进程崩溃后现在能自愈（此前全局快加快捷键只会唤起一条死掉的透明条直到重启应用）；锁屏密码解密失败不再把用户永久锁在门外（此前会拿密文串做比较导致正确密码也打不开）；退出冲刷广播现在送达所有窗口——托盘驻留时浮窗的待落番茄账、主窗已销毁时的待落任务编辑不再随进程消亡；拖拽排序与 Ctrl+S 同步的批量任务行先去 Proxy 再过 IPC（嵌套响应式数组可能让结构化克隆失败、整批静默丢弃）；清空回收站不再能被撤销「复活」出附件与日程快照早已被销毁的行；损坏的旧番茄账本 blob 迁移时不再被删除（此前等于不可逆丢历史账）。
- 一致性批次：一键补录的日期口径改按结束时间、幂等 id 与 600 分钟上限和 CLI 统一（跨午夜补录不再 App 与库各记一天，App+CLI 同槽位补录不再双记）；完成绑定任务的番茄不再因广播回声清空撤销历史；完成任务/拖动排序/还原回收站在 400ms 合并窗内不再融成一步撤销；CLI `overview`/`stats` 新增与 App 对齐的「今日完成（按完成时间）」口径（原计划日口径保留兼容）；CLI 建任务与导入按目标日池正确插队排序（不再恒 0）；CLI `repeat off --all` 级联清理未来实例的日程块（不再留幽灵日程）；补录上限对齐数据库 600 分钟（超出报用法错误）；`--remind-offset 0` 不再假成功；Todoist 导入保留子任务完成态；导入的已完成任务回退用截止/创建时间而非全部记成导入瞬间；浏览器调试 shim 补齐 getById/deleteMeta。
- 体验与无障碍批次：时间轴日程块删除纳入全局 5 秒撤销契约（此前静默直删）；任务已删的日程块显示本地化文案而非内部 id；键盘可达性大扫除——搜索清除钮、习惯按周几选择器（改为真按钮+aria-pressed）、习惯间隔输入标签、待办箱排序/筛选下拉、四象限拖放高亮覆盖整个象限（此前 over 类根本没有 CSS）、子任务上/下移按钮真正可聚焦且点文本即可勾选、快加隐藏日期选择器不再吞 Tab 焦点、今日实验版抽屉收起后不再泄漏可聚焦元素、番茄预估 −/+ 按钮各自有明确标签、依赖候选列表截断时明确提示、日历月份箭头补标题（连带补上此前缺失的年份箭头文案）、习惯 30 天格子悬停显示格式化日期、无日期任务不再宣告无效快捷键、分类/标签重命名有悬停提示；删除附件时若任务落库失败不再删除磁盘文件；更换自定义白噪音立即生效（新增主进程→渲染端缓存失效广播，含 preload 绑定）。

## [0.2.3] - 2026-09-09

### 修复
- 撤销/重做（Ctrl+Z/Ctrl+Y）现在能正确回放日程块：撤销软删除会回灌删除前的块快照，撤销新建会快照并清除其计划块，撤销改期会把计划块随任务迁回原日期（此前快照回放绕过芯片同步链，块被遗留在错误的日期）；损坏的历史快照不再凭空消失成未处理 rejection（先解析后出栈，快捷键处理器补挂失败捕获）。
- 关键状态灾备：浮窗/快加窗每完成一个番茄不再刷一条未处理 rejection（灾备本就仅限主窗，现已有守卫提前返回）；无变更的手动同步不再跳过灾备写入。
- 按 id 前缀清除演示数据时，若账本重载失败不再误清内存副本。
- 退出冲刷竞态：退出时先问渲染端冲刷防抖写入、却立刻关库，2 秒防抖窗口内的编辑/番茄账提交在关库后到达即被丢弃。现在退出保留 500ms 有界冲刷窗口，再落盘关库。
- Windows 上「重置数据并重启」静默失败：删除打开中的 SQLite 文件必报 EPERM 且被吞掉，数据实际未销毁却告知已重置。现在先关闭句柄再删除；仍删不掉的文件改名挂起、下次启动清理；最终失败会明确回报而不是静默。
- 渲染进程崩溃不再留下死窗：非正常退出的崩溃自动重载主窗（至多 3 次），超限自动重启应用；番茄浮窗崩溃后同样销毁重建。
- 备份列表/读取失败不再静默：设置页现在区分「尚无备份目录（正常空态）」与真实读取失败，失败时显示错误提示。
- 锁屏窗加载失败此前会让应用永久锁死（空锁窗 + isLocked 恒真）；现在回退为禁用锁并强制重设密码。
- 清除演示数据现在同样级联删除对应计划块（此前时间轴残留幽灵块）。
- 锁屏期间浮窗追加番茄账收紧为仅限当天结束的记录，与更新路径同规则（无法伪造历史账）。
- CSV 导入预览先校验 20MB 上限，超限报错，不再因同步读取大文件卡死整个应用；应用内导入完成后立即刷新提醒与任务列表。
- 附件上传严格校验 base64（字符集、长度、解码回代），损坏数据不再被静默解码落盘。
- macOS/Linux 无存活主窗时提醒音不再无声（系统蜂鸣兜底）。
- 白噪音文件选择窗在主窗销毁重建后不再因引用失效而报错。
- CLI/浏览器调试修复：`pickdone done` 现在遵循 `isCompleteWithSubtasks` 设置（`undo` 对称反勾子任务，应用不再把刚取消完成的父任务瞬间自动完成）；重复任务生成时逐实例把提醒时间重导到各自日期（不再拷贝模板时间戳导致提醒在错误日期响），生成上限缺省读 `maxRepeat` 设置（原硬编码 24），且不再把缺省的 `--count` 压缩成仅 1 条；清空回收站现在同时删除对应附件文件（`files/` 前缀规则与 App 一致）；专注记录修正超过数据库 600 分钟上限时报用法错误（原来报 ✓720 实落 600）；项目聚焦统计剔除已放弃的番茄；浏览器调试 shim 与桌面端一致按 `endTime` 重导账本 `dateKey`；渲染端 `DbCallOp` 类型补上 `deleteMeta`。

- 组件交互一致性：在叠加弹窗（重复删除确认/番茄账目/放弃确认/专注记录列表）里按 Esc 不再连带关闭底下的编辑面板；专注中「放弃专注」按钮按定稿改回品牌青（弃用被否决的攻击性砖红）；番茄倒计时数字不再伪装可点击；四象限拖拽换象限现在可撤销（toast+还原快照），不再静默改写三个字段；清空搜索确定性地返回来源视图（不再依赖可能失效的路由 back）；搜索结果超过 200 条渲染上限时明确提示。
- 习惯与账目：习惯终于可以改名（改名逻辑早已存在只是没接上）；频率表单拒绝「每周哪天都不勾」「每 0 天」这类永不触发的非法配置；番茄账目弹窗可以直接纠正「已放弃」状态，不再只能删了重录。
- 日历与无障碍：日期条日历弹层遵循「周日起始」设置（不再硬编码周一对齐导致表头错位）；全部自绘 checkbox 在 Enter 之外补齐 Space 键；截止日期清除钮补 aria-label；键盘移动的读屏播报改为完整句（不再拼出 "Completed Moved down" 病句）；过期的逾期分组折叠键不再永久堆积进设置。

- 发版终审加固：冲刷窗口结束后改为重新走正常退出流程，退出时已下载的更新仍会自动安装（此前 app.exit 会跳过 quit 事件）；「关闭按钮直接退出」时从托盘退出不再因窗口已销毁而崩溃；重做一次删除会重新拍日程块快照，删除/撤销/重做/再撤销的往返不再丢日程；role=checkbox 的空格激活不再双重触发互相抵消（此前键盘勾选看似无反应）；`pickdone undo --no-sub-cascade` 现在生效；锁屏回退不再被良性加载中断误触发。

## [0.2.2] - 2026-09-08

### 新增
- 关闭按钮行为可选择了：设置 → 通用新增「关闭时最小化到托盘而非退出」开关，首启向导增加对应一步；第一次关闭到托盘时弹一次性 Windows 气泡，告诉用户程序去了哪里。
- `pickdone skill install` 现在同时注册到 `~/.cursor/skills/pickdone/`——Cursor 原生支持 Agent Skills，一条命令覆盖 ZCode、Claude Code、Cursor。
- 官网新增「AI 接入」页：一段可复制的提示词交给你的 AI 即可自动完成接入，另附 Claude Code / ZCode / Cursor / Codex CLI / OpenCode / Gemini CLI 分平台指南。

### 变更
- 安装目录与主程序名改为 ASCII：应用安装到 `%LOCALAPPDATA%\Programs\PickDone`，主程序为 `PickDone.exe`。原中文目录名（`...\Programs\拾事`）在非中文代码页下会让 AI 代理的 shell 无法调用、看起来像个 bug。数据不受影响（`%APPDATA%\pickdone`，与程序目录相互独立）；安装器会清理残留的旧程序目录。≤ 0.2.1 用户直接运行 0.2.2 安装包覆盖安装即可。
- 发布产物已预接 SignPath 免费代码签名（维护者证书批准后自动生效；本版本照旧未签名）。

### 修复
- 应用驻留托盘时 0.2.0 → 0.2.1 升级会报「Failed to uninstall old application files」；安装器现在会在安装/卸载前先结束运行中的实例（新旧程序名都处理）。
- 加密备份的 ATTACH 语句现在会转义键/路径中的引号字符，不再因此失败。

## [0.2.1] - 2026-09-08

### 修复
- 首次使用的引导旅程在无任务时崩溃（TDZ 引用错误）并泄漏轮询器，设置里的「重看引导旅程」在空工作区必然失效；阶段驱动的同步销毁回调也不再导致引导步骤被重复推进。
- 危险操作二次确认弹窗（恢复备份/清除演示数据）此前显示毫不相干的文案——正文是「与番茄面板实时同步」、确认按钮是「休息时长（分钟）：」；现已改用专属文案（中英双语）。
- 启动时的 meta 垃圾回收自上线以来从未运行：调用了不存在的 DB op 且异常被静默吞掉，导致孤儿 meta 键（已删除的重复规则、已删除的分类）无限累积；失败的 schema 迁移不再被后续迁移推进版本号而永久跳过。
- 白噪音播放器快速切换时可能出现两个音源同时播放；番茄计时器不再接受 startedAt 为 0 的异常完成（凭空记账）；放弃专注不再把完整计划休息时长记成实际发生。
- 放弃专注的休息时长记为 0；完成的专注按实际进行时长记账（而非当前设置值）；CLI `stats` 的每日专注统计排除已放弃的番茄，与应用内统计页口径一致。
- 番茄账本写入失败后自动重试（待处理队列 + 退出冲刷回队），不再因瞬时 DB 故障静默丢账；任务编辑获得同等可靠性；编辑面板保存失败不再静默丢弃脏标记。
- 附件/图片上传期间切换任务不再挂到另一个任务上；浮窗开关反映真实显示状态，而非乐观翻转。
- 拖拽排序现在按指示线的承诺位置插入，指示线也不再残留在目标行上；同名子任务的勾选状态不再串位；行尾删除按钮键盘可达；搜索筛选条件不再永久残留；快速添加手动选好的日期在清空文本后不再丢失。
- 多步重做（Ctrl+Y）恢复可用（此前第一步之后的所有 redo 都被栈重设杀掉）；任务改期后日程芯片真正跟随移动到新的一天，不再留在原日期。
- 修复依赖视图的陈旧响应竞态（快速切换项目时套用了上一个项目的布局）；移除两个常驻轮询定时器（依赖视图重绘、时间轴自适应），空闲 CPU 占用下降。
- 数据安全：永久删除的任务不再泄漏其日程快照 meta 键（本应兜底的 GC 正是从未运行的那个）；习惯/时刻的 id 不再同毫秒碰撞；快捷键冲突兜底不再把 electron-log 对象当函数调用（此前可弹主进程崩溃对话框）。
- 深色主题：设置弹窗标题改用品牌色（原为硬编码蓝色）；回收站页头图标在深色下可见。
- 单任务保存不再每次重建整个提醒调度；CLI `tomato start -m N` 不再永久改写你的专注时长偏好设置。
- 批量生成的重复任务实例子任务一律未勾选（与自动续期一致）；取消完成父任务后不再被子任务全勾状态顶回已完成；删除重复组最后一个实例不再让规则静默断头。
- 其他：合法的 `autocomplete="off"`；被 `outline: none` 杀掉的键盘焦点改为 focus-visible 描边；200 条渲染截断后计数显示真实总数；更新提示不再依赖无关 API 是否存在。

### 变更
- 内部：渲染层 store 与主进程的可靠性加固；发版管道加固（发布正文双语化、CI 跳过本机视觉门禁、IPC 白名单补 deleteMeta）。

## [0.2.0] - 2026-09-07

### 新增
- 项目模块（实验性，默认关闭——设置 → 开发者模式开启）：项目总览带里程碑环与 7 天趋势，内嵌依赖图，项目文档自动保存
- 依赖视图（实验性，默认关闭）：自动布局重写（重心排序，不再交叉飞线）、依赖连线方向性落点、拖拽高亮与选中态
- 日程卡片堆视图：居中轮播 + 两侧卡片可窥视可点击（今日页）
- `npm run clean:env`：一键清理测试/调试产生的临时数据目录（不碰真实用户数据）
- Web 宿主视觉回归门禁（14 场景 × 深浅，0.4% 像素阈值）接入 `check:all`

### 变更
- CSS 架构重构：退役 style-1..4 四个沉积样式表——组件样式回归 SFC `<style>` 块；全局 CSS 精简为 `base.css`（token/骨架/共享）+ `theme-dark.css`（暗色 token/补丁）；冻结门禁护航（全局文件只减不增）
- 深色模式：遗留 `html.dark` 选择器统一为 `html[data-theme="dark"]`；Element Plus 暗色强调色修正
- 内部：组件样式中的 z-index 与品牌色改走 token

### 修复
- 修复特定操作时序下撤销/重做失效的回归
- 开发环境默认与真实用户数据隔离
- 搜索支持多关键词（空格分隔，需全部命中）
- 「添加到底部」排序在部分场景落到列表中间
- 永久删除/清空回收站时的附件清理顺序与单项容错
- 循环任务按「仅此事件」删除不再遗留孤儿规则
- 初始化失败现在弹错误对话框并退出（此前是静默僵尸进程）
- 移除约 220 行无引用死代码
- 项目总览里程碑环百分比文字不再被裁剪
- 依赖图连线在拖拽完成后不再残留

## [0.1.2] - 2026-09-06

### 修复
- CI 加固：Ubuntu Electron 门禁接入 xvfb、拖拽手势加固与失败诊断、vendor 库 CRLF 免疫
- i18n live 门禁锚定 en-US 界面

## [0.1.1] - 2026-09-06

### 修复
- Release 工作流：步骤名中的裸冒号破坏 YAML 解析（此前每次 push 都显示启动失败）
- `check:all` 在 CI 自动降并行档（GitHub runner 4 vCPU 扛不住本地 3+3 并行度）
- 新增提交身份门禁（个人邮箱上公共仓会被拒绝）

## [0.1.0] - 2026-09-03

首个公开版本。

### 新增
- 今日清单（列表 / 艾森豪威尔四象限视图）、最近待办、待办箱、已完成、回收站
- 日程月历：农历 + 节假日 + 拖拽改期 + 已完成展示
- 分类 / 标签
- 番茄工作流全套：25+5 轮换、桌面悬浮计时器、环境音、24h 专注时间轴
- 复盘：叙事报告 · 图表 · 成就三个页签，本地规则引擎驱动（不依赖 AI）
- 子任务、重复任务、撤销/重做、附件、Excel/PDF 导出
- 自动备份 + 滚动清理；SQLite 加密存储（SQLCipher 系）
- 面向 AI 助手与脚本的内置 CLI
- 首启设置向导（语言 / 颜色模式 / 默认清单）
- 基于 GitHub Releases 的应用内自动更新
- 简体中文 / 英文双语界面