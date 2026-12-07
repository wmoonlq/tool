---
name: proc
description: 查询本机进程、窗口和端口占用（只读）。当用户问「某应用在不在运行」「现在开了哪些应用」「8080 被谁占了」「内存被谁吃了」时使用。不用于结束进程或修改系统。
---

# proc

本机进程/窗口/端口检测工具，只读。优先用 MCP 工具；没有 MCP 时用 CLI。

## 什么时候用

| 用户意图 | 调用 |
|---|---|
| 「微信/Chrome/Docker 在运行吗」 | `check_app` / `proc check <名称>` |
| 「现在开了哪些应用」「屏幕上有什么」 | `list_apps` / `proc apps` |
| 「谁占了 8080」「端口冲突」 | `find_by_port` / `proc port <端口>` |
| 「内存/CPU 被谁吃了」 | `system_summary` / `proc summary` |
| 「找一下某个进程」 | `list_processes` / `proc list --name <关键词>` |

## 参数约定

- `name`：不区分大小写，同时匹配**进程名**、**exe 文件名**、**窗口标题**
  - `微信`、`WeChat`、`chrome` 都能命中
  - 带路径分隔符（`D:\wechat`）时才按完整路径匹配
- `limit`：默认 50，按内存倒序取前 N
- `sort`：`memory`（默认）/ `pid` / `name` / `started`
- `include_background`：`list_apps` 是否包含无窗口的后台进程

## 回答规则

1. 先给结论（在不在 / 谁占用），再给证据（pid、名称、内存）
2. 端口查询结果里的 `com.docker.backend.exe`、`wslrelay.exe` 是 Docker/WSL 的端口代理，
   不代表真实服务进程；要确认容器内进程需进容器查
3. 查不到时说明「未运行 / 端口空闲」，不要猜测
4. 不要建议或执行结束进程——本工具不提供该能力

## CLI 速查

```powershell
proc apps
proc check 微信
proc port 8080
proc summary --top 5
proc list --name chrome --json
```
