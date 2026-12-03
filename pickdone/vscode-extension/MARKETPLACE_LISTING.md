# PickDone — VS Code Marketplace Listing (ready to paste)

Store-ready copy for the Visual Studio Code Marketplace publisher portal. English first, Chinese (简体中文) below. The one-line hook used across all PickDone surfaces: **"Pick the video or page you're looking at and put it on today's schedule — no account, stays on your machine."**

---

## English

### Display name

PickDone

### One-line description (Marketplace `description` field)

Local PickDone in your editor: quick-capture tasks, browse tasks and projects, link files and git commits as sources, and read work-episode handoffs — loopback only.

### Full README-style description (Marketplace README)

Pick the video or page you're looking at and put it on today's schedule — no account, stays on your machine.

This extension connects Visual Studio Code to your **local PickDone desktop app** (local-first to-do app). It never talks to any server: all traffic stays on `127.0.0.1` / `localhost`, guarded by an access key you paste once from PickDone's Settings → Capture.

**Commands** (all prefixed `PickDone:` in the Command Palette):

- **Quick Capture Task** (`ctrl+alt+shift+p` / `cmd+alt+shift+p`) — turn the current selection (or file name) into a task in your PickDone inbox.
- **List Tasks** — browse open tasks, jump straight to a task's handoff.
- **List Projects** — browse projects (Project V2) and lists and their open tasks.
- **Link Current File/Commit to Task** — attach the active workspace file (repo-relative path + git commit) to a task as a SourceRef. File contents are never sent — references only.
- **Capture Current File/Selection/Diagnostics into Task** — capture context as a bounded summary: path, selection lines, problem counts per severity with source names and line numbers, git branch/sha. Diagnostic message text never leaves the editor.
- **Show Task Handoff** — read a task's work-episode handoff (goals, outcomes, next actions, source freshness) as a Markdown document. Work episodes are **on by default** in the desktop app (switch: Settings → General → Features); if the task has no episodes recorded yet, the command tells you exactly that instead of opening an empty file.
- **Open Task in PickDone (deep link)** — open the task in the PickDone web view via `#/todo-list/task/<id>` (copies the link if no web base URL is configured).
- **Set Access Key / Revoke Access Key** — the key lives only in VS Code SecretStorage; revoking ends every capability on this machine.

**Safety contract:**

- Loopback endpoints only; non-loopback endpoints are refused before any request is built.
- Before the first authenticated request, the extension probes ports 7789–7798 with an unauthenticated OPTIONS preflight and verifies the PickDone door identity header, so your access key is never sent to an unknown process occupying the port.
- If the desktop moved ports (default port busy), the extension reconnects automatically and offers to update your settings.
- No telemetry, no cloud, no account.

Requires: the PickDone desktop app running on the same machine with the Capture door enabled (Settings → Capture).

### Categories and keywords

- **Categories:** Other (primary, as declared in `package.json`); consider also *Notebooks* is not applicable — keep **Other**.
- **Search keywords:** `pickdone`, `todo`, `tasks`, `to-do`, `quick capture`, `inbox`, `project`, `git`, `source refs`, `handoff`, `work episodes`, `local-first`, `offline`, `loopback`, `productivity`

---

## 简体中文 (Chinese)

### 显示名称

PickDone

### 一句话描述

在编辑器里使用本地 PickDone：快速捕获任务、浏览任务与项目、把文件和 git 提交挂为来源、读取工作交接（handoff）——仅限本机回环通信。

### 详细描述（Marketplace README）

把正在看的视频或网页一键变成今日日程——无需账号，数据只留在你的电脑上。

本扩展将 Visual Studio Code 连接到你**本地的 PickDone 桌面应用**（本地优先待办应用）。它不与任何服务器通信：所有流量都停留在 `127.0.0.1` / `localhost`，由你从 PickDone「设置 → 捕获」粘贴一次的访问密钥保护。

**命令**（命令面板中均以 `PickDone:` 前缀）：

- **Quick Capture Task**（`ctrl+alt+shift+p` / `cmd+alt+shift+p`）— 把当前选中文字（或文件名）变成 PickDone 收件箱任务。
- **List Tasks** — 浏览进行中的任务，可直接跳到某任务的工作交接。
- **List Projects** — 浏览项目（Project V2）与列表及其进行中的任务。
- **Link Current File/Commit to Task** — 把当前工作区文件（仓库相对路径 + git 提交）作为 SourceRef 挂到任务上。从不发送文件内容——只发送引用。
- **Capture Current File/Selection/Diagnostics into Task** — 以有边界的摘要捕获上下文：路径、选区行号、按严重级别统计的问题数量（含来源名与行号）、git 分支/提交号。诊断消息文本从不离开编辑器。
- **Show Task Handoff** — 以 Markdown 文档读取任务的工作交接（目标、结果、下一步、来源新鲜度）。桌面应用中工作记录（Work Episodes）**默认开启**（开关位于 设置 → 通用 → 功能）；若该任务还没有工作记录，命令会如实提示原因，而不会打开一个空文件。
- **Open Task in PickDone (deep link)** — 通过 `#/todo-list/task/<id>` 在 PickDone 网页视图中打开任务（未配置 web 地址时复制链接）。
- **Set Access Key / Revoke Access Key** — 密钥只保存在 VS Code SecretStorage；撤销即终止本机的全部能力。

**安全契约：**

- 仅允许回环地址；非回环端点在任何请求发出前即被拒绝。
- 首次携带密钥的请求之前，扩展会先用未认证的 OPTIONS 预检探测 7789–7798 端口并校验 PickDone 门身份头，确保访问密钥永远不会发给占用端口的未知进程。
- 桌面端端口迁移（默认端口被占用）时自动重连，并提示是否更新设置。
- 无遥测、无云端、无账号。

需要：同一台电脑上正在运行、且已开启捕获门（设置 → 捕获）的 PickDone 桌面应用。

### 分类与搜索关键词

- **分类：** Other（与 `package.json` 一致）
- **搜索关键词：** `pickdone`、`todo`、`tasks`、`to-do`、`quick capture`、`inbox`、`project`、`git`、`source refs`、`handoff`、`work episodes`、`local-first`、`offline`、`loopback`、`productivity`、`任务`、`待办`、`交接`
