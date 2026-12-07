# 在其他 agent 里使用

proc-mcp 有两个入口，按对方能力挑一个：

| 入口 | 适用 | 说明 |
|---|---|---|
| **MCP** | 任何支持 MCP 的客户端 | 标准 stdio JSON-RPC，5 个工具自动发现 |
| **CLI** | 任何能执行命令的 agent / 脚本 / cron | `proc ... --json`，不依赖 MCP |

路径约定（下文用 `$PY` 代替）：

```
$PY = C:/Users/<you>/AppData/Local/proc-mcp/runtime/python.exe
```

---

## MCP 接入

### opencode

```json
{
  "mcp": {
    "proc": {
      "type": "local",
      "enabled": true,
      "command": ["$PY", "-m", "proc_mcp.server"],
      "environment": { "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1" }
    }
  }
}
```

### Claude Desktop

`%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "proc": {
      "command": "$PY",
      "args": ["-m", "proc_mcp.server"],
      "env": { "PYTHONIOENCODING": "utf-8" }
    }
  }
}
```

### Cursor

`~/.cursor/mcp.json`，结构同上（`mcpServers`）。

### Cline / Roo Code

`cline_mcp_settings.json`，结构同上。

### Codex CLI

`~/.codex/config.toml`

```toml
[mcp_servers.proc]
command = "$PY"
args = ["-m", "proc_mcp.server"]
env = { PYTHONIOENCODING = "utf-8" }
```

### 其他客户端

只要是 **stdio 本地 MCP server**，填「命令 + 参数」即可，无端口、无 token：

```
command: <$PY 的绝对路径>
args:    ["-m", "proc_mcp.server"]
```

---

## CLI 接入

把 `%LOCALAPPDATA%\proc-mcp` 加进 `PATH`，任何 agent 都能调：

```powershell
proc apps --json                      # 当前打开的应用（窗口标题 + 内存）
proc apps --all --limit 20 --json     # 含无窗口的后台进程
proc list --name chrome --json
proc check WeChat --json
proc port 8080 --json
proc summary --top 5 --json
```

退出码：`0` 成功 / `3` 查询失败 / `1` 未预期错误。

给纯 Shell agent 的提示词模板：

```
需要了解本机状态时，调用 proc：
- 开了哪些应用：proc apps --json
- 某应用在不在：proc check <名称> --json
- 端口占用：proc port <端口> --json
- 资源概览：proc summary --json
名称匹配进程名 / exe 文件名 / 窗口标题，不区分大小写。
```

---

## Skill 模板

仓库里已经带了一份，直接复制到你的 skills 目录：

```
proc-mcp/skills/proc/SKILL.md
```

skill 只描述「什么时候用、参数怎么填」，执行仍然走 MCP 或 CLI，所以几 KB。

---

## 限制（对所有 agent 一致）

- **只读**：不提供结束进程、不修改系统状态
- 窗口标题依赖 Win32，仅 Windows
- 部分系统进程的 `exe` 需要管理员权限，返回空字符串
- 端口归属依赖 `psutil.net_connections()`；Docker/WSL 的端口会显示为
  `com.docker.backend.exe` / `wslrelay.exe`（Windows 侧只看到代理）
