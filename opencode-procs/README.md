# opencode-procs

OpenCode **V2** TUI 插件，提供 `/procs`（别名 `/ps`）会话进程面板：一屏宫格展示最近 3 天内活跃的顶层会话，**跨工作目录汇总**（本机能看到的 OpenCode 会话都会出现在同一个面板里）。

每个会话一张卡片，显示：

- **忙/闲闪烁灯**：蓝色 = 正在跑，绿色 = 空闲（450ms 交替）
- 目录标签（当前目录显示「本目录」，其他目录显示项目名或路径尾部）
- 创建时间 → 最近活动时间
- 轮次，以及上下文占用 `已用/上限 百分比`（≥60% 变黄，≥80% 变红）
- 最近一条用户提问

面板内可直接跳转会话、中断正在跑的会话、关闭标签页，不用来回切 tab。会话多到一屏放不下时，鼠标滚轮（或 `↑↓` / `jk`）按行移动选中项，视口自动跟随滚动。其他目录里正在跑的会话也能直接中断。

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
| `↑` / `↓`，`k` / `j` | 上 / 下一行（按列数跨格） |
| `←` / `→`，`h` / `l` | 左 / 右移动一格 |
| `Enter` | 跳到选中会话（有标签则聚焦，否则导航过去） |
| `i` | 中断正在跑的会话（5s 超时） |
| `x` | 关闭该会话标签（仅当开在当前窗口） |
| `r` | 立即刷新 |
| `q` / `Esc` | 关闭面板 |
| 鼠标 | 单击选中，再点一次跳转；滚轮上下跨行移动选中 |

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
- 卡片统计只按当前可见的一页计算，滚动时才补算；消息按需同步（最近一页），所以「轮次」是已同步窗口内的计数，不是全量历史；上下文占用取最近一次 assistant 的 token，不受影响。
- 界面文案目前为中文，未做 i18n。

## 开发

```bash
bun install   # 可选，仅类型/编辑器体验需要
bun test      # logic.test.ts 为纯函数单测，无需安装依赖
```

本地联调直接把本目录放进 `~/.config/opencode/plugins/` 下即可；也可以
`opencode plugin add ./opencode-procs`（相对路径从当前目录解析）。

## English

An OpenCode V2 TUI plugin that adds `/procs` (alias `/ps`): a grid board of active top-level sessions from the
last three days **across all working directories**, with blinking busy/idle indicators, turn count, context usage,
and the latest user question. Jump to a session, interrupt a running one, or close its tab without leaving the keyboard.

Install by copying this directory into `~/.config/opencode/plugins/oc-processes` and restarting OpenCode,
or point `plugins` in `opencode.json(c)` at this directory.

Requires OpenCode V2 (verified with v2.1.1). The UI strings are currently Chinese.

## License

MIT
