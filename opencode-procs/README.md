# opencode-procs

OpenCode **V2** TUI 插件，提供 `/procs`（别名 `/ps`）会话面板：**htop 风格单行列表**，一屏展示最近 3 天内活跃的顶层会话，**跨工作目录汇总**（本机能看到的 OpenCode 会话都在同一个列表里）。

每行显示：

- **忙/闲指示灯**：蓝色闪烁 = 正在跑，暗绿色常亮 = 空闲
- 会话标题（中文按 2 列宽截断，列对齐不会错位）
- 目录标签（当前目录显示「本目录」，其他目录显示项目名或路径尾部）
- 轮次
- 上下文占用条 + 百分比（≥60% 变黄，≥80% 变红）
- 相对更新时间（刚刚 / 5m / 3h / 2d / 12-11）
- 标记：`★` 当前会话、`▣` 已开标签

底部固定显示选中会话的完整目录、模型、上下文明细和最近一条提问，不用跳进会话就能确认目标。按目录排序时会插入分组标题；筛选条件会以 chip 形式显示在顶部。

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
| `↑` / `↓`，`k` / `j` | 上 / 下移动一行 |
| `Ctrl+U` / `Ctrl+D` | 向上 / 向下翻一屏 |
| `Enter` | 跳到选中会话（有标签则聚焦，否则导航过去） |
| `i` | 中断正在跑的会话（5s 超时） |
| `x` | 关闭该会话标签；第一次按进入确认，再按一次才关闭 |
| `/` | 搜索标题 / 目录（`Enter` 应用，`Esc` 取消） |
| `s` | 切换排序：更新时间 → 创建时间 → 目录 → 运行优先 |
| `f` | 只看正在运行的会话 |
| `d` | 只看本目录 |
| `a` | 清除搜索和筛选 |
| `r` | 立即刷新 |
| `b` / `q` / `Esc` | 返回上一级（关闭面板） |
| 鼠标 | 单击选中，再点一次跳转；滚轮上下移动选中 |

排序、筛选和滚动位置会在面板关闭后保留，重新打开 `/ps` 回到上次的位置。

## 兼容性

- 开发并验证于 **OpenCode v2.1.1**（V2）。
- 使用 V2 插件 API：`session.panel` 插槽、`context.ui.panel.open`、`context.ui.router`、
  `context.keymap.layer` 的 `slash` 注册，以及 `context.data.session.*`。V1 不保证可用。
- 跨目录列表来自 `context.client.session.list()`（不传 `directory`）；忙/闲状态来自
  `context.client.session.active()`，每 5 秒轮询一次。跳转跨目录会话是否切换工作目录，
  取决于当前 TUI 版本的路由实现；列表 / 详情 / 中断不受影响。
- 由于插槽 / 命令 API 仍在演进，升级 OpenCode 后如遇异常，请先确认版本并把日志反馈上来。

## 数据与隐私

- 只读取你所连接的 OpenCode server 的会话 / 模型数据，不读取项目文件。
- `i`（中断）通过 `context.client.session.interrupt` 调用同一个 server。
- 不发起任何外部网络请求；没有 `postinstall` 脚本。

## 已知限制

- 只展示**顶层会话**（不含 subagent）、**未归档**、且 **3 天内**有更新；目前这是固定策略，尚不可配置。
- 跨目录列表按“创建时间倒序”取最近 500 个会话再过滤，理论上创建很早但当天仍在更新的会话可能落在窗口外；
  点 `r` 可立即刷新。最多展示 200 个会话；超出后请先归档。
- 轮次和最近提问按当前同步到的消息窗口计算，滚动时才补算；上下文占用取最近一次 assistant 的 token，不受影响。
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

An OpenCode V2 TUI plugin that adds `/procs` (alias `/ps`): an htop-style single-line session list for active
top-level sessions from the last three days **across all working directories**, with blinking busy indicators,
turn count, context usage bars, relative timestamps, directory grouping, search, filters and sort modes.
Jump to a session, interrupt a running one, or close its tab without leaving the keyboard; `Esc` returns to the
previous screen.

Install by copying this directory into `~/.config/opencode/plugins/oc-processes` and restarting OpenCode,
or point `plugins` in `opencode.json(c)` at this directory.

Requires OpenCode V2 (verified with v2.1.1). The UI strings are currently Chinese.

## License

MIT
