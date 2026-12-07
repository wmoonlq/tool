# proc-mcp

把本机**进程 / 窗口 / 端口**检测做成 CLI 和 MCP 工具，只读，不杀进程。

- CLI：`proc apps`、`proc list`、`proc check WeChat`、`proc port 8080`、`proc summary`
- MCP：5 个工具，任何支持 stdio MCP 的客户端都能接
- 目标机**不需要 Python**：绿色包自带运行时，双击 `setup.cmd` 即可
- 体积：zip **27.1 MB** / 解压 **62.7 MB**（自带 Python 运行时 + mcp + psutil）

---

## 为什么单独做一个

排查问题第一步永远是「那个东西还活着吗、谁占了端口」。这件事不该每次临时写
`Get-Process` / `netstat` 再肉眼解析，也不该让 agent 反复跑不同命令。

统一成 `pid / name / exe / 内存 / 窗口标题 / 端口归属` 的结构化输出，人和 agent 都能直接用。

---

## 工具

| 工具 | 参数 | 返回 |
|---|---|---|
| `list_apps` | `limit?` `include_background?` | **当前打开的应用**（窗口标题 + 内存） |
| `list_processes` | `name?` `limit?` `sort?` | 进程列表（含内存、窗口标题） |
| `check_app` | `name` | 是否运行、pid 列表、详情 |
| `find_by_port` | `port` | 占用者 pid/进程名/exe |
| `system_summary` | `top?` | CPU、内存、进程数、开机时间、最占内存的进程 |

`name` 会同时匹配**进程名、exe 路径、窗口标题**，所以 `微信`、`WeChat`、`chrome` 都能命中。

---

## CLI

```powershell
proc apps                      # 当前打开了哪些应用（窗口标题 + 内存）
proc apps --all --limit 20     # 连后台进程一起列
proc list --name chrome --limit 10
proc list --sort memory --json
proc check 微信
proc port 8080
proc summary --top 8
```

退出码：`0` 成功 / `3` 查询失败 / `1` 未预期错误。

---

## MCP 接入

```json
{
  "mcpServers": {
    "proc": {
      "command": "C:/Users/<you>/AppData/Local/proc-mcp/runtime/python.exe",
      "args": ["-m", "proc_mcp.server"],
      "env": { "PYTHONIOENCODING": "utf-8" }
    }
  }
}
```

opencode 用 `"mcp": { "proc": { "type": "local", ... } }`，Codex 用 TOML，其余客户端见
[docs/integrations.md](docs/integrations.md)；给 agent 的说明模板在
[skills/proc/SKILL.md](skills/proc/SKILL.md)。

---

## 安装（目标机只有 opencode）

双击 `setup.cmd`，或：

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Register
```

装到 `%LOCALAPPDATA%\proc-mcp`，并写入 opencode 配置（会先备份）。

---

## 开发

```powershell
.\.venv\Scripts\python.exe -m pytest tests -q
powershell -ExecutionPolicy Bypass -File .\scripts\build-release.ps1
```

测试覆盖：匹配逻辑、排序、当前进程识别、端口占用（真实 bind 一个临时端口）、CLI 解析。

---

## 限制

- 只读，不提供结束进程（有需要再加，但默认不给 agent 这种能力）
- 窗口标题依赖 Win32，仅 Windows
- 部分系统进程的 `exe` 需要管理员权限才能读到，返回空字符串
- `find_by_port` 依赖 `psutil.net_connections()`，个别受保护进程可能读不到 pid
