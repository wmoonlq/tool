# agent-runtime

所有工具共用的 Python 运行时。目标机不装 Python，也不再给每个工具各带一份运行时。

## 结构

```
%LOCALAPPDATA%\agent-runtime\
├── python\                     # embeddable Python + 公共依赖
│   └── Lib\site-packages\
│       ├── mcp/ psutil/ PIL/ win32/ comtypes/ wxauto/ ...
│       └── sitecustomize.py    # 启动时把 tools\* 加入 sys.path
├── tools\
│   ├── wechat-mcp\wechat_mcp\
│   ├── proc-mcp\proc_mcp\
│   └── app-launcher\app_launcher\
├── wx.cmd                      # 微信 CLI
├── proc.cmd                    # 进程 CLI
├── app.cmd                     # 应用启动 CLI
└── python.cmd                  # 裸 python
```

工具只放自己的包（几十 KB），依赖全部共享。

## 安装

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Register
```

装到 `%LOCALAPPDATA%\agent-runtime`，并把 `wechat` / `proc` 两个 MCP 一次性写进 opencode 配置。

## 新增一个工具

1. 在仓库里建 `<tool>/`，包名例如 `foo_mcp`
2. `bootstrap.ps1` 里加一行：把 `foo_mcp` 复制到 `tools\foo-mcp\`
3. 可选：在 `bootstrap.ps1` 生成 `foo.cmd`
4. 客户端配置 `["...\agent-runtime\python\python.exe", "-m", "foo_mcp.server"]`

新增依赖就加到 `requirements.txt`，重新构建一次运行时即可。

## 体积

| 方案 | 下载量 |
|---|---|
| 每工具独立绿色包 | wechat 36.6 MB + proc 27.1 MB = **63.7 MB** |
| 共享运行时 | **35.9 MB**，之后每加一个工具 ≈ 几十 KB |

解压后约 82 MB（含 Pillow、pywin32 等 GUI 依赖）。

## 注意

- 工具间共享同一套依赖，升级依赖可能影响所有工具（个人工具场景可接受）
- 更新工具代码：替换 `tools\<name>` 即可，不必重装运行时
- 运行时目录被占用时（opencode 开着）无法覆盖，先退出 opencode
