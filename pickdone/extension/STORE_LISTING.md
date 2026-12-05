# PickDone Capture — Chrome Web Store Listing (ready to paste)

Store-ready copy for the Chrome Web Store developer dashboard. English first, Chinese (简体中文) below. No price, no revenue claims. Everything here describes the shipped v0.2.1 extension only.

---

## English

### Single-purpose description (review note)

PickDone Capture captures the web page (or selected text) the user is currently viewing and sends it to the user's own local PickDone desktop application on the same computer, so the page becomes a task on today's schedule. For recognized video pages (YouTube, Bilibili, Douyin) it additionally suggests a viewing duration and a due day. It does nothing else: no data collection, no analytics, no remote servers.

### Short description (132 characters max)

Pick the video or page you're looking at and put it on today's schedule — no account, stays on your machine.

(108 characters)

### Detailed description

Pick the video or page you're looking at and put it on today's schedule — no account, stays on your machine.

PickDone Capture is the browser companion of the local-first desktop app PickDone. One click sends the page you are reading or watching to the PickDone desktop app running on the same computer, where it lands as an inbox task. Nothing leaves your machine.

Highlights:
- One-click capture: current page or just your text selection, straight into your local PickDone inbox.
- Site-aware capture ("watching → scheduled"): on YouTube, Bilibili and Douyin video/note pages the popup offers a compact "Add to schedule" block — title, suggested minutes (read from the page when available), and a suggested day (captured before 20:00 → today; at or after 20:00 → tomorrow). You can edit every field before adding.
- Clean links: tracking parameters (utm_*, fbclid, …), share spam and hashes are stripped; YouTube/Bilibili/Douyin links are canonicalized (video id plus your timestamp, `t=` or `p=` kept).
- Offline-tolerant queue: if the desktop app is closed, busy or locked, captures are queued locally and delivered automatically with retry and backoff. Nothing is ever dropped silently.
- Loopback only: the extension talks exclusively to http://127.0.0.1 / http://localhost with a per-request access key that you paste once from PickDone's settings. There is no cloud component.

How it works:
1. Install PickDone (desktop, local-first to-do app) and enable Settings → Capture.
2. Connect once: click "One-click connect browser extension" in the PickDone desktop app (it opens a local pairing page), or paste the access key in this popup's Connection settings.
3. Capture pages, selections, and — on video pages — add them to today's schedule.

No account. No cloud. No telemetry. Your data stays on your machine.

### Permission justifications (required for review)

- `activeTab` — Read the URL, title and (on video pages) the duration of the page in the tab the user explicitly invoked the extension on (popup click or context menu). No access to any other tab, no background page scanning.
- `scripting` — Run a small read-only function on the active tab (only after the user clicks the popup) to read the video duration exposed by the page itself (player state, JSON-LD, duration meta tag). The function collects nothing else and sends nothing anywhere.
- `contextMenus` — Provide the right-click "Capture page to PickDone" menu item, including "capture selection".
- `storage` — Store the user's own settings locally (loopback endpoint URL, access key, theme) and the offline capture queue on this machine only. `chrome.storage.local` never syncs anywhere.
- `alarms` — Re-trigger delivery of queued captures after the desktop app was unreachable (retry backoff), even when the service worker was suspended.
- `host_permissions: http://127.0.0.1/*`, `http://localhost/*` — Restrict network delivery to the user's own machine, to the local PickDone capture endpoint. The extension has no other network destinations; requests to these hosts carry only the capture payload plus the locally stored access key.
- `externally_connectable: http://127.0.0.1/*`, `http://localhost/*` — Allow ONLY pages on the user's own loopback (the local pairing page served by the PickDone desktop app) to send the one-time `{ type: 'pd-capture-connect' }` handshake message that stores the loopback endpoint and access key. Any other site is denied by the browser; the extension never accepts messages from the public web.

### Suggested screenshots (4)

1. **The popup over a YouTube video.** Browser window showing a YouTube watch page; the PickDone Capture popup open, with the connection badge "Connected", the "Capture current tab" card, and the compact "Add to schedule" block visible below it: site pill "youtube", editable title, Minutes prefilled from the page duration (e.g. 25), Day prefilled with today's date, and the "Add to PickDone" button. Shows the core "watching → scheduled" flow.
2. **The schedule note on the desktop side.** The PickDone desktop app inbox with one captured task whose title is the video title and whose content carries the line "Suggested: 25 min · due 2026-12-04". Demonstrates the end-to-end result of screenshot 1.
3. **Right-click context capture.** A web article with a text paragraph selected, the browser context menu open showing "Capture page to PickDone". Communicates the plain page/selection capture path.
4. **Offline resilience.** The popup with the status badge showing "Offline · 2 queued", the queue list with two entries marked "Queued / Offline", and the "Retry now" button. Demonstrates that captures survive a closed desktop app.

---

## 简体中文 (Chinese)

### 单一用途说明（审核备注）

PickDone Capture 将用户当前正在浏览的网页（或选中的文字）捕获，并发送到同一台电脑上用户自己的 PickDone 桌面应用，使该页面成为今日日程中的一个任务。对于可识别的视频页面（YouTube、哔哩哔哩、抖音），它还会建议观看时长和截止日期。它不做任何其他事情：不收集数据、无统计埋点、无远程服务器。

### 简短描述（≤132 字符）

Pick the video or page you're looking at and put it on today's schedule — no account, stays on your machine.

（商店简短描述保留英文原文，108 字符；中文可选用下一行：）

把正在看的视频或网页一键变成今日日程——无需账号，数据只留在你的电脑上。

### 详细描述

把正在看的视频或网页一键变成今日日程——无需账号，数据只留在你的电脑上。

PickDone Capture 是本地优先桌面应用 PickDone 的浏览器伴侣。一次点击，即可把正在阅读或观看的页面发送到同一台电脑上运行的 PickDone 桌面应用，作为收件箱任务保存。任何数据都不会离开你的电脑。

功能亮点：
- 一键捕获：当前页面或仅选中的文字，直接进入本地 PickDone 收件箱。
- 站点感知捕获（“在看 → 已排期”）：在 YouTube、哔哩哔哩、抖音的视频/图文页面，弹窗会显示紧凑的“Add to schedule”区块——标题、建议分钟数（页面提供时长时自动读取）、建议日期（20:00 前捕获 → 今天；20:00 及之后 → 明天）。提交前所有字段均可修改。
- 干净的链接：去除跟踪参数（utm_*、fbclid 等）与分享垃圾参数；YouTube / 哔哩哔哩 / 抖音链接被规范化（保留视频 id 与你的时间戳 `t=` 或分集 `p=`）。
- 离线容忍队列：桌面应用关闭、忙碌或锁定时，捕获先在本地排队，之后自动重试投递。任何捕获都不会被悄悄丢弃。
- 仅限本机回环：扩展只与 http://127.0.0.1 / http://localhost 通信，并携带你从 PickDone 设置中粘贴一次的访问密钥。没有任何云端组件。

使用方式：
1. 安装 PickDone（桌面端，本地优先待办应用）并在 设置 → 捕获 中开启捕获门。
2. 连接一次：在 PickDone 桌面端点「一键连接浏览器扩展」（会打开本地配对页），或在扩展弹窗的连接设置中粘贴一次访问密钥。
3. 捕获网页与选中文字；在视频页面上，还可以一键加入今日日程。

无账号、无云端、无遥测。数据只留在你的电脑上。

### 权限用途说明（审核必填）

- `activeTab` — 在用户主动调用扩展的标签页上（点击弹窗或右键菜单）读取该页的 URL、标题，以及视频页面的时长。不访问其他任何标签页，不在后台扫描页面。
- `scripting` — 在活动标签页上执行一个小的只读函数（仅在用户点击弹窗后），读取页面自身暴露的视频时长（播放器状态、JSON-LD、duration meta）。该函数不采集其他内容，也不向任何地方发送数据。
- `contextMenus` — 提供右键“Capture page to PickDone”菜单项（含“捕获选中文字”）。
- `storage` — 仅在本机保存用户自己的设置（回环地址、访问密钥、主题）与离线捕获队列。`chrome.storage.local` 不会同步到任何地方。
- `alarms` — 当桌面应用不可达时，按退避计划自动重试投递队列中的捕获，即使 Service Worker 已被挂起。
- `host_permissions: http://127.0.0.1/*`、`http://localhost/*` — 把网络投递限制在用户自己的电脑（本地 PickDone 捕获端点）。扩展没有其他网络目的地；发往这些地址的请求只携带捕获内容和本地保存的访问密钥。
- `externally_connectable: http://127.0.0.1/*`、`http://localhost/*` — 仅允许用户本机回环上的页面（PickDone 桌面应用提供的本地配对页）发送一次性的 `{ type: 'pd-capture-connect' }` 握手消息，用于保存回环端点与访问密钥。其他任何网站都会被浏览器拒绝；扩展从不接受来自公网页面的消息。

### 建议截图（4 张）

1. **YouTube 视频页上的弹窗。** 浏览器窗口显示 YouTube 播放页，PickDone Capture 弹窗打开：顶部“Connected”状态徽章、“Capture current tab”卡片，以及下方紧凑的“Add to schedule”区块——站点徽章“youtube”、可编辑标题、分钟数已按页面时长预填（如 25）、日期预填为今天、“Add to PickDone”按钮。展示核心的“在看 → 已排期”流程。
2. **桌面端的排期结果。** PickDone 桌面应用收件箱中有一条捕获任务：标题为视频标题，内容带有一行“Suggested: 25 min · due 2026-12-04”。展示截图 1 的端到端结果。
3. **右键菜单捕获。** 一篇网页文章，选中一段文字后打开右键菜单，可见“Capture page to PickDone”。展示普通的页面/选区捕获路径。
4. **离线可靠性。** 弹窗状态徽章显示“Offline · 2 queued”，队列列表中有两条“Queued / Offline”条目，以及“Retry now”按钮。展示桌面应用关闭时捕获不会丢失。
