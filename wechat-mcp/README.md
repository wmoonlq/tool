# wechat-mcp

把本机已登录的 **PC 微信 3.9.x** 变成：

- **CLI**：`wx send / wx shot / wx image ...`，脚本、定时任务、任意 agent 都能调
- **MCP**：opencode 里直接说「截个屏发给张三」

目标机器**不需要 Python**：Release 里是可移植的绿色包（自带 embeddable Python），解压即用。

> 个人微信没有官方消息 API。本项目用 Windows UI Automation 驱动你本人已登录的桌面客户端，
> 不做协议逆向、不注入、不破解登录。请仅在自己有权控制的设备和账号上低频使用。

---

## 环境要求

| 项 | 要求 |
|---|---|
| 系统 | Windows 10 / 11（x64） |
| 微信 | **PC 微信 3.9.x**（实测 3.9.12.55），保持登录 |
| opencode | 任意版本（支持本地 MCP） |
| 目标机 Python | **不需要**（用 Release 绿色包） |

微信 4.x 不兼容（UI 结构变了）。升级微信前请先确认本项目是否已适配。

---

## 安装（目标机只有 opencode）

**最省事：双击 `setup.cmd`**。它会下载绿色包、解压到 `%LOCALAPPDATA%\wechat-mcp`、并把 MCP 注册进 opencode 配置（先备份）。装完重启 opencode 即可。

命令行等价写法：

```powershell
git clone https://github.com/wmoonlq/tool.git
cd tool/wechat-mcp
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Register
```

`install.ps1` 会：

1. 下载 Release 里的 `wechat-mcp-win64.zip`
2. 解压到 `%LOCALAPPDATA%\wechat-mcp`（可写目录，comtypes 需要写缓存）
3. 自检微信连接
4. 直接改配置（`-Register`）或打印配置片段

> **升级时**：先完全退出 opencode，否则 `runtime\python.exe` 被占用，脚本会提示后退出。
> 不加 `-Register` 时只打印配置片段，不动配置文件。

> GitHub 直连不通时，可指定镜像下载：
> `-ZipUrl https://gh-proxy.com/https://github.com/wmoonlq/tool/releases/download/wechat-mcp-latest/wechat-mcp-win64.zip`

### 手动安装

1. 下载并解压 `wechat-mcp-win64.zip`（别放 `Program Files`，避免只读）
2. 编辑 `~/.config/opencode/opencode.json`：

```json
{
  "mcp": {
    "wechat": {
      "type": "local",
      "enabled": true,
      "command": [
        "C:/Users/<you>/AppData/Local/wechat-mcp/runtime/python.exe",
        "-m",
        "wechat_mcp.server"
      ],
      "environment": { "PYTHONIOENCODING": "utf-8" }
    }
  }
}
```

3. 重启 opencode

验证：`%LOCALAPPDATA%\wechat-mcp\wx.cmd status`

---

## CLI

绿色包里的 `wx.cmd`（源码安装则是 `wx.exe`）：

```powershell
wx status                                   # 连接状态
wx sessions --limit 10                      # 会话列表
wx read --chat 文件传输助手 --limit 20      # 读消息

wx send --to 文件传输助手 --text "构建完成"
wx send --to 张三 --text-file .\msg.txt
Get-Content .\msg.txt | wx send --to 张三 --text -   # 管道，免转义
wx send --to 项目群 --text "开会了" --at 张三        # 群里 @

wx image --to 张三 --path .\chart.png --caption "今日报表"
wx shot  --to 张三 --delay 3                # 3 秒后全屏截图并发送
wx shot  --to 张三 --window "Visual Studio Code"
wx capture --window "Chrome"                # 只截图，返回路径

wx file --to 张三 --path .\report.pdf,.\data.xlsx
wx --json status                            # 所有命令都支持 --json
```

退出码：`0` 成功 / `2` 参数错误 / `3` 微信操作失败 / `1` 未预期错误。

---

## MCP 工具

| 工具 | 说明 |
|---|---|
| `wechat_status` | 窗口可见性、当前会话、会话数 |
| `send_message(contact, message, at?)` | 发文本，可 @ |
| `send_image(contact, image_path, caption?)` | 发图片（本地或 http(s)） |
| `send_screenshot(contact, caption?, window_title?, all_screens?, delay?)` | 截屏并发送 |
| `capture_screenshot(window_title?, all_screens?)` | 只截屏，返回路径 |
| `send_file(contact, file_path)` | 发文件 |
| `list_sessions(limit)` | 会话 + 未读 |
| `read_messages(contact?, limit)` | 最近消息 |

---

## 安全设计

发送类操作固定流程：

1. `_show()` 恢复微信窗口；关掉可能残留的「搜聊天记录」窗口（`FTSMsgSearchWnd`）
2. 切到**聊天页**，用左上角「搜索」框按**全名精确匹配**定位会话；
   搜不到再退回会话列表点击
3. **校验 `CurrentChat()` 与目标完全一致**，不一致直接报错
4. 粘贴并发送
5. **回读最后一条消息**确认内容，不一致报错
6. 清空搜索框，恢复会话列表

> 注意：微信 3.9.12 里 `Ctrl+F` 打开的是「搜聊天记录」独立窗口，会盖住会话列表，
> 因此本项目不使用 `Ctrl+F`，只操作左上角的会话搜索框。

### UIA 失效时的本地兜底

如果微信更新导致搜索框控件找不到，会自动降级到**本地模板匹配**（不联网、不调 LLM）：

1. 第一次通过 UIA 成功定位搜索框时，**自动存一张样本**到
   `%LOCALAPPDATA%\agent-runtime\templates\wechat\search_box.png`
2. 之后 UIA 找不到搜索框时，用样本在窗口里匹配并点击，再继续输入会话名
3. 匹配分低于 0.9 就不点，直接报错

换 DPI 或深色主题后样本会失效，删掉样本重新跑一次即可自动重建。

另外：进程内 `RLock` + 跨进程文件锁（`%TEMP%\wechat-mcp\wechat.lock`），
CLI 和 MCP 同时调用也不会互相抢 UI。

---

## 限制

- 微信窗口必须能被恢复；最小化到托盘后一般可以，但**锁屏 / RDP 断连时 UIAutomation 失效**
- 联系人名必须与备注名 / 群名**完全一致**
- 同一时刻只允许一个调用驱动微信（已加锁，排队等待）
- 个人微信自动化存在平台风控风险，不适合批量群发、营销
- 依赖微信 3.9.x 的 UI 结构，微信升级可能失效

---

## 常见问题

**`无法连接微信客户端`**
确认微信已登录、能从托盘恢复窗口、版本是 3.9.x；`wx status --json` 看细节。

**`未找到会话「xxx」`**
备注名/群名不匹配。先在微信里手动打开一次该聊天，让它进入会话列表。

**`等待锁超时`**
有另一个 CLI / opencode 会话正在操作微信。等它结束，或关掉多余的 opencode 实例。

**发出去是「文件」不是「图片」**
图片必须以 `[图片]` 形式发送，本项目用剪贴板粘贴图片文件实现；若微信把它当文件，
检查扩展名是否在 `png/jpg/jpeg/gif/bmp/webp` 内。

**截图是黑屏**
目标窗口用 `PrintWindow` 抓不到时（部分游戏/受保护窗口），改用全屏截图；
或确认窗口没有最小化。

---

## 从源码开发（有 Python 的机器）

```powershell
git clone https://github.com/wmoonlq/tool.git
cd tool/wechat-mcp
powershell -ExecutionPolicy Bypass -File .\scripts\dev-setup.ps1
.\.venv\Scripts\python.exe -m pytest tests -q          # 单测，不需要微信
.\.venv\Scripts\python.exe .\scripts\smoke_mcp.py --python .\.venv\Scripts\python.exe --send
```

单测覆盖：会话定位（搜索优先 / 列表兜底 / 找不到）、发送回读校验、图片路径校验、CLI 参数解析。
不需要微信客户端，CI 每次构建前都会跑。

`vendor/wxauto` 是上游源码的副本（wxauto 已不在 PyPI 上），安装时以本地包方式装入。

## 发布

推送到 `main`（且改动在 `wechat-mcp/` 下）或手动触发 Actions，都会构建绿色包并更新
`wechat-mcp-latest` 这个固定 Release，`install.ps1` 永远从它下载：

```powershell
git push origin main
# 或在 GitHub Actions 页面手动 workflow_dispatch
```

也可以本地构建：`powershell -ExecutionPolicy Bypass -File .\scripts\build-release.ps1`

---

## 许可证

本项目 MIT。内置的 `vendor/wxauto` 为 Apache-2.0，详见 [NOTICE](NOTICE) 与
`vendor/wxauto/LICENSE`。

## 其他 agent

Claude Desktop、Cursor、Cline、Codex CLI 以及纯 Shell agent 的接入方式见
[docs/integrations.md](docs/integrations.md)。
