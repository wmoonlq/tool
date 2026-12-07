# 在其他 agent 里使用

wechat-mcp 有两个入口，按对方能力挑一个：

| 入口 | 适用 | 说明 |
|---|---|---|
| **MCP** | 任何支持 MCP 的客户端 | 标准 stdio JSON-RPC，工具自动发现 |
| **CLI** | 任何能执行命令的 agent / 脚本 / cron | `wx ... --json`，不依赖 MCP |

> 同一台机器可以同时挂多个 agent：服务端有跨进程文件锁，调用会自动排队，不会抢微信 UI。

路径约定（下文用 `$PY` 代替）：

```
$PY = C:/Users/<you>/AppData/Local/wechat-mcp/runtime/python.exe
```

---

## MCP 接入

### opencode（已内置）

```json
{
  "mcp": {
    "wechat": {
      "type": "local",
      "enabled": true,
      "command": ["$PY", "-m", "wechat_mcp.server"],
      "environment": { "PYTHONIOENCODING": "utf-8" }
    }
  }
}
```

### Claude Desktop

配置文件：`%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "wechat": {
      "command": "$PY",
      "args": ["-m", "wechat_mcp.server"],
      "env": { "PYTHONIOENCODING": "utf-8" }
    }
  }
}
```

### Cursor

配置文件：`~/.cursor/mcp.json`（或用 Settings → MCP）

```json
{
  "mcpServers": {
    "wechat": {
      "command": "$PY",
      "args": ["-m", "wechat_mcp.server"],
      "env": { "PYTHONIOENCODING": "utf-8" }
    }
  }
}
```

### Cline / Roo Code（VS Code 插件）

MCP 设置里的 `cline_mcp_settings.json`，结构同上（`mcpServers`）。

### Codex CLI

配置文件：`~/.codex/config.toml`

```toml
[mcp_servers.wechat]
command = "$PY"
args = ["-m", "wechat_mcp.server"]
env = { PYTHONIOENCODING = "utf-8" }
```

### 其他客户端

只要支持 **stdio 本地 MCP server**，把「命令 + 参数」填成：

```
command: <$PY 的绝对路径>
args:    ["-m", "wechat_mcp.server"]
```

不需要 HTTP、不需要端口、不需要 token。

---

## CLI 接入（没有 MCP 也能用）

把 `%LOCALAPPDATA%\wechat-mcp` 加进 `PATH` 后，任何命令执行能力都能调：

```powershell
wx status --json
wx send --to "张三" --text "构建完成" --json
wx image --to "张三" --path .\chart.png --json
wx shot --to "张三" --delay 3 --json
wx read --chat "张三" --limit 5 --json
```

约定：

- 成功退出码 `0`，微信操作失败 `3`，参数错误 `2`
- `--json` 输出结构化结果，便于 agent 解析
- 中文、emoji、多行消息都能直接传（PowerShell 用 `--text-file` 或管道更稳）

给纯 Shell agent 的提示词模板：

```
需要发微信时，调用命令行工具 wx：
- 发消息：wx send --to "<联系人/群名>" --text "<内容>" --json
- 发图片：wx image --to "<名称>" --path "<绝对路径>" --json
- 截屏发送：wx shot --to "<名称>" --delay 3 --json
- 读消息：wx read --chat "<名称>" --limit 10 --json
目标名称必须与微信备注/群名完全一致；返回码非 0 时把 stderr 原文反馈给用户。
```

---

## 能不能直接做成 skill

可以，而且推荐：把上面那段提示词写成 `SKILL.md`，skill 只负责「什么时候调用、参数怎么填」，
真正的执行仍然是 MCP 或 CLI。skill 本身只有几 KB。

---

## 限制（对所有 agent 一致）

- Windows 10/11 + PC 微信 **3.9.x**，且已登录
- 微信窗口要能被恢复；锁屏 / RDP 断连时 UIAutomation 失效
- 同一时刻只有一个调用真正操作 UI（已加锁，其他排队）
- 个人微信自动化有风控风险，仅限本人低频使用
