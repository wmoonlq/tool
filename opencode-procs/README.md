# opencode-procs

OpenCode **V2** TUI 插件，提供 `/procs`（别名 `/ps`）会话面板：**左侧目录栏 + 右侧一屏宫格展示最近 3 天内活跃的顶层会话**，**跨工作目录汇总**（本机能看到的 OpenCode 会话都在同一个面板里）。

每张卡片显示：

- **忙/闲指示灯**：蓝色闪烁 = 正在跑，暗绿色常亮 = 空闲
- 会话标题（中文按 2 列宽截断，列对齐不会错位），右上角 `★` 当前会话、`▣` 已开标签
- 目录标签（当前目录显示「本目录」，其他目录显示项目名或路径最后两段）
- 轮次与相对更新时间（刚刚 / 5m / 3h / 2d / 12-11）
- 上下文占用条 + 百分比（≥60% 变黄，≥80% 变红）
- 最近一条用户提问

宽屏（≥56 列）左侧常驻目录栏：`全部 / 本目录 / 其他目录`（其他目录按最近活跃排序），每项显示会话数，有运行中会话的目录计数高亮；右侧宫格列数按剩余宽度自适应（卡片最小约 34 列，最多 4 列）。`Tab` 在目录栏与宫格之间切换焦点；目录栏聚焦时 `↑↓` 选目录、`Enter` / `→` 回到宫格。用鼠标点击目录可切换并聚焦，滚轮只作用于所在栏。窄屏（<56 列）自动收起目录栏、退回单栏宫格，仍可用 `d` 循环切换目录。

一屏放不下时按宫格行滚动，顶部显示当前范围（如 `1-12/23`）。底部固定显示选中会话的完整目录、模型、上下文明细和最近一条提问，不用跳进会话就能确认目标。筛选条件会以 chip 形式显示在顶部（目录栏可见时不重复显示目录 chip）。

## 安装

要求：**OpenCode V2**（开发并验证于 v2.1.1）。V1 不保证可用。

### 方式一：复制到全局插件目录（推荐）

OpenCode 会自动发现 `~/.config/opencode/plugins/` 下的插件包目录。

```bash
git clone --depth 1 https://github.com/wmoonlq/tool.git
mkdir -p ~/.config/opencode/plugins
cp -r tool/opencode-procs ~/.config/opencode/plugins/oc-processes
```

Windows PowerShell：

```powershell
git clone --depth 1 https://github.com/wmoonlq/tool.git
Copy-Item -Recurse .\tool\opencode-procs "$env:USERPROFILE\.config\opencode\plugins\oc-processes"
```

目录名随意（插件 id 来自 `index.ts` 里的 `Plugin.define`）。复制后重启 OpenCode，输入 `/procs` 或 `/ps`。

> 只想快速试一下：也可以直接把 `opencode-procs` 文件夹发给对方，放到同样的 `plugins\oc-processes` 位置即可，不需要联网安装依赖。

### 方式二：用配置引用本地目录

克隆仓库后，在 `~/.config/opencode/opencode.jsonc` 里加：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["E:/AICoding/tool/opencode-procs"]
}
```

相对路径按配置文件所在目录解析；跨盘/跨目录建议写绝对路径。

### 方式三：CLI 安装本地目录

```bash
opencode plugin add -g /path/to/tool/opencode-procs
```

（新版 OpenCode 会把该目录写入配置；升级插件 API 后如命令行为有变化，以 `opencode plugin --help` 为准。）

### 关于 server 部分

本包同时导出 server 部分（`index.ts`，空的 `setup`，只负责让 server 加载这个包）和 TUI 部分（`tui.tsx`），
所以放在 `opencode.json` 的 `plugins` 里即可，TUI 部分会随 server 已加载的插件一起加载。
只有**纯 TUI 包**才需要配置到 `cli.json`。

## 键位

| 按键 | 行为 |
| --- | --- |
| `↑` / `↓`，`k` / `j` | 宫格聚焦时上 / 下一行宫格（按列数跨格）；目录栏聚焦时上 / 下选目录 |
| `←` / `→`，`h` / `l` | 宫格聚焦时左 / 右移动一格；目录栏聚焦时 `→` / `l` 回到宫格 |
| `Tab` | 在左侧目录栏与右侧宫格之间切换焦点（宽屏） |
| `Ctrl+U` / `Ctrl+D` | 当前焦点栏翻页（宫格按屏，目录栏按可见目录数） |
| `Enter` | 目录栏聚焦时进入宫格；宫格聚焦时跳到选中会话（有标签则聚焦，否则导航过去） |
| `i` | 中断正在跑的会话（5s 超时；目录栏聚焦时不生效） |
| `x` | 关闭该会话标签；第一次按进入确认，再按一次才关闭（目录栏聚焦时不生效） |
| `/` | 搜索标题 / 目录（聚焦宫格；`Enter` 应用，`Esc` 取消） |
| `s` | 切换排序：更新时间 → 创建时间 → 目录 → 运行优先 |
| `f` | 只看正在运行的会话 |
| `d` | 切换目录：全部 → 本目录 → 其他目录循环，并聚焦目录栏 |
| `a` | 清除搜索和筛选（回到「全部」） |
| `r` | 立即刷新 |
| `b` / `q` / `Esc` | 返回上一级（关闭面板） |
| 鼠标 | 单击目录切换并聚焦目录栏；单击卡片选中，再点一次跳转；滚轮在目录栏选目录、在宫格跨行移动选中 |

排序、筛选、目录、当前焦点栏、选中项、宫格与目录栏滚动位置会在面板关闭后保留，重新打开 `/ps` 回到上次的位置。

## 兼容性

- 开发并验证于 **OpenCode v2.1.1**（V2）。
- 使用 V2 插件 API：`session.panel` 插槽、`context.ui.panel.open`、`context.ui.router`、
  `context.keymap.layer` 的 `slash` 注册，以及 `context.data.session.*`。V1 不保证可用。
- 跨目录列表来自 `context.client.session.list()`（只取顶层未归档会话，最多 200 条）；
  忙/闲状态来自 `context.client.session.active()`。会话生命周期/执行状态事件会合并刷新列表（高频事件不触发），空闲时每 60 秒兜底轮询一次。
  跳转跨目录会话是否切换工作目录，取决于当前 TUI 版本的路由实现；列表 / 详情 / 中断不受影响。
- 由于插槽 / 命令 API 仍在演进，升级 OpenCode 后如遇异常，请先确认版本并把日志反馈上来。

## 数据与隐私

- 只读取你所连接的 OpenCode server 的会话 / 模型数据，不读取项目文件。
- `i`（中断）通过 `context.client.session.interrupt` 调用同一个 server。
- 不发起任何外部网络请求；没有 `postinstall` 脚本。

## 已知限制

- 只展示**顶层会话**（不含 subagent）、**未归档**、且 **3 天内**有更新；目前这是固定策略，尚不可配置。
- 跨目录列表按更新时间倒序取最近 200 个顶层未归档会话再按 3 天窗口过滤，理论上创建很早但当天仍在更新的会话可能落在窗口外；
  点 `r` 可立即刷新。最多展示 200 个会话；超出后请先归档。
- 轮次和最近提问按会话最近 100 条 user 消息估算，上下文占用取最近一次 assistant 的 token；
  统计按需加载：只为当前选中的卡片发 2 个轻量请求（80ms 防抖），结果写入插件内存缓存（最多 600 条），
  其他卡片命中缓存，没拉取过的卡片轮次显示 `-`、上下文显示 `ctx -`。不会把完整会话历史灌进 TUI 共享 store。
- 视图数据只在真实数据变化时重算：取消了每秒全量刷新，相对时间 15 秒粗粒度更新，
  流式 token / 工具增量事件直接忽略；没有运行中会话时会停掉闪烁定时器。
- 跨目录列表与统计缓存跨面板复用，重新打开 `/ps` 直接命中缓存，通常 0 个统计请求。

## 性能说明

OpenCode V2 的每个工作目录是一个独立的 location，加载一个 location 会启动该目录下所有本地 MCP server。
在同一个 TUI 里打开多个不同目录的会话标签后，重启 TUI 会恢复这些标签并为每个目录加载 location；如果全局配置了多个
`npx` 类 MCP server，很容易一次拉起上百个 `cmd.exe` / `node.exe` 子进程。这是 OpenCode core 的标签恢复行为，
不是 `/ps` 面板本身的请求。遇到这种情况可以关闭旧标签、清理 `~/.local/state/opencode/latest/tui/tabs.json`
中对应 cwd 的条目，或减少全局本地 MCP server / 从各项目目录启动 TUI。
- 目录只按完整目录路径平铺分组，不展开父子目录树；同名目录靠项目名或路径尾部区分。
- 搜索只匹配标题 / 目录 / 项目名，不搜索消息内容。
- 界面文案目前为中文，未做 i18n。

## 开发

```bash
bun install   # 可选，仅类型/编辑器体验需要
bun test      # logic.test.ts 为纯函数单测，无需安装依赖
```

本地联调直接把本目录放进 `~/.config/opencode/plugins/` 下即可；也可以
`opencode plugin add ./opencode-procs`（相对路径从当前目录解析）。

## English

An OpenCode V2 TUI plugin that adds `/procs` (alias `/ps`): a persistent left directory sidebar (`All / This folder / Other folders`)
plus a card grid showing active top-level sessions from the last three days **across all working directories**. Each card shows a
blinking busy indicator, title, directory label, turn count, context usage bar, relative timestamp, current/open-tab flags and the
latest question. The sidebar shows session counts (busy folders highlighted); the grid column count adapts to the remaining width (up
to 4 columns, down to 1 on narrow terminals, where the sidebar collapses). Use `Tab` to switch focus between the sidebar and the
grid; in the sidebar `↑↓` selects a directory and `Enter` / `→` returns to the grid. Move in the grid with arrow keys or `hjkl`,
scroll with `Ctrl+U` / `Ctrl+D`, jump to a session, interrupt a running one, close its tab, search (`/`), cycle sort modes (`s`),
filter running sessions (`f`), cycle directories (`d`) or clear filters (`a`). `Esc` returns to the previous screen.

Install by copying this directory into `~/.config/opencode/plugins/oc-processes` and restarting OpenCode,
or point `plugins` in `opencode.json(c)` at this directory.

Requires OpenCode V2 (verified with v2.1.1). The UI strings are currently Chinese.

## License

MIT
