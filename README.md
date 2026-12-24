# tool

个人工具集合，每个子目录一个独立工具，各自有 README、构建脚本和发布产物。

| 工具 | 说明 | 入口 |
|---|---|---|
| [wechat-mcp](wechat-mcp/) | 把本机 PC 微信 3.9.x 变成 CLI + MCP 工具（发消息/图片/截屏/文件） | `wechat-mcp/install.ps1` |
| [proc-mcp](proc-mcp/) | 检测本机进程 / 窗口 / 端口占用（只读），支持 CLI 和 MCP | `proc-mcp/install.ps1` |
| [app-launcher](app-launcher/) | 自然语言启动本机应用（模糊匹配，拿不准就反问） | `app-launcher/` |
| [desk-cli](desk-cli/) | **看清桌面 + 按文字操作**（see / hit），用于无 UIA 的应用 | `desk-cli/` |
| [msg-mcp](msg-mcp/) | **可热插拔的消息渠道**（微信内置，后续加 QQ/飞书/抖音），带本地模板匹配兜底 | `msg-mcp/` |
| [runtime](runtime/) | **共享运行时**：一个 Python 跑所有工具 | `runtime/install.ps1` |
| [opencode-procs](opencode-procs/) | OpenCode V2 TUI 插件：`/procs`（`/ps`）会话进程面板（左侧目录栏 + 宫格 + 搜索/筛选/排序） | `opencode-procs/` |
| [opencode-branches](opencode-branches/) | OpenCode V2 分支路线：TUI 命令 `/branches`（切换/轻旁路）+ 独立 Web 图形页面（轻/深旁路、带回主分支） | `opencode-branches/install.ps1` 或 `opencode-branches/start.cmd` |

## 共享运行时（推荐）

每个工具都带一份 Python 太浪费。`runtime/` 打一个公共运行时：

```
%LOCALAPPDATA%\agent-runtime\
  python\        # embeddable Python + mcp/psutil/pillow/pywin32/comtypes/wxauto
  tools\
    wechat-mcp\wechat_mcp\
    proc-mcp\proc_mcp\
```

装一次运行时，所有工具的 MCP 都指向同一个 `python.exe`：

```powershell
cd runtime
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Register
```

单工具绿色包仍然保留，适合只用一个工具、或需要完全隔离的场景。

## 约定

- 每个工具一个子目录，互不依赖
- 发布用固定 tag（如 `wechat-mcp-latest`），避免多工具的 `latest` 互相覆盖
- CI 按子目录路径过滤，改哪个工具只构建哪个
