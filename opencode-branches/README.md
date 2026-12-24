# opencode-branches（Branchline）

OpenCode **V2** 分支路线可视化：既提供 OpenCode 内直接可用的命令（TUI 插件 `/branches`、`/branchline`），也提供独立的 Web 图形页面（`start.cmd`）。把会话的 fork 关系画成一棵树，分清**主分支**与**旁路分支**，点击/回车切换，在旁路里追问不会污染主分支上下文；零依赖、开箱即用，不修改 `opencode.json`。

![总览](docs/overview.png)

![轻旁路](docs/light-branch.png)

## 为什么

AI 回复一大段文字时，经常想追问里面的某个点；直接在主对话输入会占用主会话上下文。OpenCode 原生有 `fork` API，但 fork 之后只是多了一个独立会话，没有路线图，也很难分清谁是主线、谁是旁路。

Branchline 把这条链路补全：

| 模式 | 做什么 | 什么时候用 |
|---|---|---|
| **轻旁路** | 新建一个独立会话，只把**选中的片段**作为问题引用；不携带主分支历史 | 查术语 / 某个点在这段里什么意思——最快、最省 token |
| **深旁路** | 调用原生 `session/fork`，复制当前会话全部历史（或从某条消息前分叉） | 需要模型理解完整上下文，或想在旁路里连续多轮深入追问 |

两种旁路都会出现在左侧分支树里（`轻旁路` / `旁路` 标记，支持多层嵌套），和主分支互不写入；旁路里的回答可以一键**带回主分支输入框**（只填草稿，不自动发送）。

## 快速开始（开箱即用）

要求：**OpenCode V2 正在运行**（验证于 v2.1.1；`opencode` 或 `opencode serve`），以及 **Node.js 18+ 或 Bun**（二选一，无需 `npm install`）。

### 方式 A：OpenCode 内直接用的命令（TUI 插件，推荐）

安装一次（把插件复制到 `~/.config/opencode/plugins/opencode-branches`）：

```powershell
cd opencode-branches
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

然后**手动重启 OpenCode**。在任意会话里：

| 命令 | 作用 |
|---|---|
| `/branches`（别名 `/branch`） | 打开简洁的 **TUI 分支路线面板**：当前项目的主线 / 旁路 / 轻旁路树。只绑定 `↑` / `↓` 选择、`Enter`（或点击已选行）**切换到该真实会话**、`Esc` 关闭；不占用单字母快捷键，避免和 OpenCode 快捷键冲突。在首页/无会话时执行会自动回退为打开 Web 页面。 |
| `/branchline` | 启动本地 Branchline 服务（若没在跑）并直接在默认浏览器打开 Web 图形页面（轻/深旁路、划词、带回主分支等完整交互都在网页版）。 |

- TUI 面板只在打开期间刷新（每 5 秒拉一次最近 500 条会话与运行状态，关闭即停；数据没变时不触发重绘，时间文案每 30 秒更新）；切换会话走 TUI 原生 tabs/router，**不新建会话、不改上下文**。
- TUI 面板只做「看清分支 + 快速切换」这一件事；新建轻旁路、划词开旁路、深旁路、带回主分支都在 Web 图形页面完成（`/branchline`，与 TUI 共享同一批真实会话）。
- 插件无第三方运行时依赖（`@opencode/plugin` 等由 OpenCode 运行时提供）；也可手动把整个 `opencode-branches` 目录复制到 `~/.config/opencode/plugins/opencode-branches`（需含 `index.ts`、`tui.tsx`、`logic.ts`、`web.ts`、`package.json`、`start.cmd`、`start.sh`、`branchline-server.mjs`、`public/`）。

### 方式 B：独立 Web 图形页面（零依赖）

要求：**OpenCode V2 正在运行**（验证于 v2.1.1；`opencode` 或 `opencode serve`），以及 **Node.js 18+ 或 Bun**（二选一，无需 `npm install`）。

#### Windows 一键启动

双击：

```
start.cmd
```

或在终端：

```powershell
cd opencode-branches
.\start.cmd
```

会自动读取 `~/.local/state/opencode/service.json` 里的地址与密码、启动本地页面并打开浏览器。

其它用法：

```powershell
.\start.cmd --demo            # 演示模式：内置假数据，不需要 OpenCode
.\start.cmd --no-open         # 不自动开浏览器
.\start.cmd --port 4318       # 指定端口（默认 4318，被占用时会自动尝试下一个）
node branchline-server.mjs --help        # 查看全部参数
```

macOS / Linux / 手动：

```bash
node branchline-server.mjs --no-open      # 或 bun branchline-server.mjs --no-open
# 打开 http://127.0.0.1:4318/
```

> 没有 OpenCode 在运行时，页面会显示「连接不上 OpenCode」并给出重试按钮和「先看界面演示」入口。
> OpenCode 重启后地址或密码变化，代理会自动重新读取 `service.json`；页面刷新即可。

自定义地址（OpenCode 不在默认状态目录时）：

```bash
OPENCODE_SERVER_URL=http://127.0.0.1:4096 \
OPENCODE_SERVER_PASSWORD=xxx \
node branchline-server.mjs
```

其它环境变量：`OPENCODE_SERVICE_FILE`、`OPENCODE_SERVER_USERNAME`、`PORT`、`HOST`、`NO_OPEN=1`。

## 使用

- **左侧「主会话」**：同一项目下的主分支根会话（按更新时间排序），切换后查看该主会话的分支树。
- **分支树**：主线用实心圆点；原生 fork 是菱形虚线旁路；轻旁路带 `轻旁路` 标签。节点显示运行/空闲、更新时间、分叉锚点（如 `在「…」之前分叉` / `接在「…」之后分叉` / `轻旁路 · 只带所选「…」`）。**点击任意节点即切换**到那个真实会话。
- **右侧对话**：查看真实消息，支持常用 Markdown（标题、列表、表格、引用、代码块、行内代码/加粗/链接）。思考过程与工具调用默认折叠，可展开；每次加载最近 30 条，顶部可「加载更早消息」。
- **轻旁路**（推荐用于查术语）：
  - 划选 AI 回复中的文字 → 浮层选「**轻旁路 · 只带这段**」→ 问题草稿自动填好，可修改后发送；这个会话不携带历史，最快最省 token。
  - 或者点右上角「**轻旁路**」直接开空旁路，自己输入问题。
- **深旁路**（需要完整上下文）：
  - 划选文字 → 浮层选「**深旁路 · 带上下文**」；
  - 或点右上角「**从此开旁路**」复制当前会话历史；
  - 或在任意 **user 消息**下方点「↳ 从此前分叉」，在该提问之前原生 fork。
  - 旁路首次提问后，`… (fork #N)` 的默认标题会自动改成提问摘要，方便在树里辨认。
- **切换 / 跳转**：点击左侧节点、「回主分支」按钮、或顶部主会话下拉框。页面地址会同步为 `?root=<主会话>&session=<分支>`，可收藏/刷新保持当前选择。
- **带回主分支**：旁路中 AI 回复下方点「↩ 带回主分支」，会切回主分支并把回复填入输入框（**不会自动发送**），由你确认后再发。
- **复制**：AI 回复下方「复制」按钮复制纯文本。
- **刷新**：右上角「刷新」重新拉取会话列表、运行状态与当前消息。

> **关于「切换」的边界**：Branchline 是独立 Web 页面。点击分支是在**本页面内**切换到那个真实会话（读消息、继续发消息，直接走 OpenCode 后台服务），不会控制你终端/TUI 里当前打开的是哪个会话；原生界面与 Branchline 共享同一批真实会话。旁路会话在主分支之外独立存在，所以主会话上下文不会被写入；两个界面可以同时打开。

### 演示模式

不需要 OpenCode，直接看界面和交互：

```
start.cmd --demo
# 或浏览器打开 http://127.0.0.1:4318/?demo=1
```

演示模式的数据都在浏览器内存里（`public/demo.js`），**不会写入你的真实 OpenCode 会话**，刷新即重置。

## 设计与性能

### 数据流

```
浏览器页面  ──▶  本机 Node/Bun 服务 branchline-server.mjs  ──▶  OpenCode 后台服务
(public/*)       静态文件 + /oc/api/* 反向代理          (service.json 地址+密码)
```

- 浏览器**永远拿不到** OpenCode 密码；密码只在本地代理进程里用于 Basic Auth。
- 代理只暴露 `/oc/api/* → OpenCode /api/*`，默认只监听 `127.0.0.1`，页面有 CSP 限制。
- 所有 Markdown/消息文本先做 HTML 转义再渲染，链接只允许 `http(s)://`。
- 不驻留在 OpenCode 服务/TUI 进程内，不挂钩子、不轮询整个数据库。

### 用到的 OpenCode V2 API

| 能力 | API |
|---|---|
| 真实会话读取 | `GET /api/session`、`GET /api/session/{id}`、`GET /api/session/{id}/message`（分页）、`GET /api/session/{id}/message/{mid}`（懒加载分叉锚点） |
| 运行状态 | `GET /api/session/active` + SSE `/api/event` 生命周期事件 |
| 深旁路 | `POST /api/session/{id}/fork`（`{}` 完整 fork；`{before: messageID}` 在消息前分叉） |
| 轻旁路 | `POST /api/session` 新建独立会话，在 `metadata.branchline = { v, parent, quote }` 记录父会话与片段；`GET /api/session` 返回的 `metadata` 用于挂树 |
| 发消息 | `POST /api/session/{id}/prompt`（由 OpenCode 启动模型） |
| 自动命名旁路 | `PATCH /api/session/{id}` 改标题（仅对首次提问的 `(fork #N)` 会话） |

轻旁路不修改原生 fork 元数据，在 OpenCode 原生界面里就是一个普通会话（标题 `旁路 · …`）；Branchline 通过 `metadata.branchline` 把它画回对应父分支下面。

### 性能策略

- **按项目取数据**：首屏只取当前项目会话（本机 82 条 / 42KB / ~4ms），不拉全库 1199 条。
- **不轮询列表**：会话创建/fork/重命名/归档/删除走一条 SSE 生命周期事件流（只订阅必要类型，忽略 `text.delta` 等高频事件），事件到达后 350ms 防抖刷新。
- **空闲几乎零请求**：选中会话空闲时，只有每 5 秒一次 `GET /session/active`（约 62 字节）；SSE 连接空闲无事件。演示实测 6 秒只看到 **1 次请求 / 62 字节**。
- **运行中才轮询消息**：只有**当前选中的会话**被判定为运行中时，才每 ~900ms 取最近 30 条消息（并比较签名，无变化不重绘）；运行结束立即停止。树里其他会话的运行状态靠 active + SSE 维护。
- **窗口化读取**：消息每次只取最新 30 条并缓存；「加载更早」时分页合并并保持视口位置；不会把长会话（例如 117 条 / 1.48MB 历史）一次性拉进页面。
- **渲染优化**：每条消息按内容签名缓存 HTML；Markdown 只解析文本块，思考/工具调用按纯文本折叠；流式更新只重绘变化消息。
- **锚点懒加载**：分叉点文案（`在「…」之前分叉`）按需调用单条消息接口并缓存，失败自动退回标题文案。
- **有界缓存**：消息 HTML 缓存超过阈值自动清空；切换会话时释放；分叉锚点缓存按 session/消息键保存。
- **TUI 面板按需且去重**：TUI 插件加载时零请求、零定时器；`/branches` 仅在面板打开期间每 5 秒拉一次 500 条会话（≈245KB / ≈27ms）与 active（≈62B / ≈0.5ms），关闭即停。列表与运行状态做签名比较，结果未变时不写 signal、不触发重绘；时间文案由独立的 30 秒时钟更新。Web 服务只在 `/branchline`（或首页执行 `/branches`）时按需拉起。

### 本机冒烟实测（2026-12-24）

环境：Windows 11、OpenCode v2.1.1 后台服务、`opencode.db` ≈ 6.9GB、1199 个会话、Node v22.20、Bun 1.4.2、Chromium headless（Playwright）。数据来自 `branchline-server.mjs` + 真实 OpenCode API 的冒烟脚本；模型耗时受网络/供应商波动影响。

| 测试项 | 实测 |
|---|---|
| 会话列表 API | 200 条 ≈ 7–13ms / ≈100KB；全库 1199 条（7 页）≈ 58ms / ≈575KB |
| 当前项目会话 | 82 条 / ≈42KB / ≈4ms |
| 单条消息 / active | ≈1ms / ≈4.5ms（active 响应 ≈62B） |
| 页面空闲 6s | 1 次请求（active），62 字节；无消息轮询、无 SSE 事件 |
| 页面热重载（已缓存） | 可交互 ≈147ms；`renderMessages` ≈17ms；无 long task |
| 页面冷启动（首次打开） | 整体约 0.5–1s；首次样式/布局有 1–3 个 55–174ms 的 long task（一次性；之后无） |
| 分支切换压力 | 10 次切换 ≈0.74s（约 74ms/次，含等待）；JS 堆 5.3→3.3MB，无增长 |
| 轻旁路创建 | ≈112ms（新建会话，不复制历史） |
| 轻旁路提问（短问题） | 发送确认 60ms；用户消息 0.9s 可见；模型回复 5.8s；期间 16 请求 / 7.2KB、0 long task；主会话 117 条消息保持不变 |
| 深旁路（小会话 ~3 条） | fork ≈120ms；旁路提问 → 回复 ≈4.0s；16 请求 / 53KB；父会话不变 |
| 深旁路（117 条 / 历史 1.48MB） | fork API 仅 ≈28ms，但首次模型调用携带巨大上下文，实测 >20s 仍未结束 → **查单个点请用轻旁路** |
| 本地代理进程 | 空闲 RSS ≈42–55MB，CPU 占用极低；多轮测试错误日志 0 行 |

> 结论：页面本身很轻（空闲 1 次/5s、热启动 147ms、无持续重绘/泄漏）；真正影响体验的是**模型上下文大小**——所以提供轻旁路/深旁路两种模式，并默认在划词浮层里把轻旁路放在第一位。冷启动的一次性布局开销在首次打开时存在，重载后消失。

## 已知限制

- 仅支持 **OpenCode V2**（开发并验证于 v2.1.1）；V1 不适用。
- 界面文案为中文；Markdown 为常用子集渲染，没有代码高亮。
- 只展示**同一项目**下的会话；subagent 子会话不进入分支树（仅计数）；未归档、已删除会话按 API 实际返回展示。
- 轻旁路是通过会话 `metadata.branchline` 建立关系的独立会话：在 OpenCode 原生界面里它表现为普通会话；删除父/主会话不会级联删除轻旁路（需要时请手动在 OpenCode 中删除）。
- **权限审批**：本页没有权限弹窗。如果你的 OpenCode 配置了需要逐次询问的工具权限（默认可能为 ask），在旁路中触发需要审批的工具调用时会在 OpenCode 中等待——请到 OpenCode 原生界面处理，或把权限配置为 allow（本机配置为 `permission: {"*": "allow"}`，所以冒烟测试无需审批）。
- 深旁路复制完整历史，长会话首轮更慢且更贵；请优先用轻旁路查术语，需要完整上文再选深旁路。
- 没有删除/归档分支的界面按钮（避免误删）；需要时可在 OpenCode 或 API 中处理。
- Web 图形页面是独立页面，不会改变 OpenCode TUI 当前选中的会话；要**直接在 TUI 里切换**请用 TUI 插件的 `/branches` 面板。
- TUI 面板只展示当前会话所在项目的分支树，只做浏览与切换；划词、轻/深旁路创建、带回主分支等完整交互在 Web 图形页面（用 `/branchline` 打开）。TUI 面板与 `/branchline` 打开浏览器依赖本机 `cmd start` / `open` / `xdg-open`。

## 开发与测试

```
opencode-branches/
  index.ts            TUI 插件的 server 入口（让 OpenCode 加载包）
  tui.tsx             TUI 插件：/branches 分支面板、/branchline 打开网页版、/branch 别名
  logic.ts            TUI 侧纯函数：分支树行、宽度处理、轻旁路 metadata
  web.ts              TUI 调用的本地 Web 启动器（检测/启动 start.cmd + 打开浏览器）
  install.ps1         一键安装到 ~/.config/opencode/plugins/opencode-branches
  branchline-server.mjs          本地零依赖服务：静态文件 + OpenCode API 反向代理 + /healthz
  public/
    index.html        页面结构
    style.css         界面样式（暖色浅色主题）
    app.js            页面逻辑（会话树、消息、草稿、SSE/active 轮询、轻/深旁路）
    core.js           纯函数核心：树构建、消息合并、Markdown 安全渲染、格式化
    demo.js           演示模式内存客户端 + 假数据
    favicon.svg
  test/
    core.test.mjs     Web 纯函数单测
    logic.test.ts     TUI 分支树 / 宽度单测
    web.test.ts       TUI 本地 Web 启动器参数单测
  docs/*.png          README 截图
  start.cmd / start.sh
```

```bash
bun test        # 40 个用例，覆盖分支树/轻旁路/消息合并/Markdown 安全渲染/TUI 逻辑等
```

CI：`.github/workflows/opencode-branches-test.yml`（push/PR 改到 `opencode-branches/**` 时跑 `bun test` + 脚本语法/TSX 构建检查）。

独立 Web 页面零运行时第三方依赖；TUI 插件使用 OpenCode 运行时自带的 `@opencode/plugin`、`solid-js`、`@opentui/*`，不需要 `npm install`。发布/分发只需复制 `opencode-branches` 目录，或运行 `install.ps1`。

## English

An OpenCode V2 branch-map toolkit in one package: a minimal **TUI plugin** (`/branches`, alias `/branch`, a clean read-only branch tree with only ↑/↓, Enter and Esc bound — switch to any real session natively without conflicting with OpenCode shortcuts; `/branchline` opens the browser UI) plus a **zero-dependency standalone web UI** (`branchline-server.mjs` + `public/`). It visualises native `fork` sessions and adds **light branches** (`metadata.branchline`) that do not copy full history, supports click/Enter switching, quoted selection popovers, bringing a branch's answer back as a main-branch draft, loading older messages, and a `--demo` mode with built-in fake data. Requires OpenCode V2 (verified with v2.1.1). Install the TUI plugin with `install.ps1` and restart OpenCode, or run `start.cmd` (Windows) / `node branchline-server.mjs` for the web UI.

## License

MIT
