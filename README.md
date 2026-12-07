# tool

个人工具集合，每个子目录一个独立工具，各自有 README、构建脚本和发布产物。

| 工具 | 说明 | 入口 |
|---|---|---|
| [wechat-mcp](wechat-mcp/) | 把本机 PC 微信 3.9.x 变成 CLI + MCP 工具（发消息/图片/截屏/文件） | `wechat-mcp/install.ps1` |
| [proc-mcp](proc-mcp/) | 检测本机进程 / 窗口 / 端口占用（只读），支持 CLI 和 MCP | `proc-mcp/install.ps1` |

## 约定

- 每个工具一个子目录，互不依赖
- 发布用固定 tag（如 `wechat-mcp-latest`），避免多工具的 `latest` 互相覆盖
- CI 按子目录路径过滤，改哪个工具只构建哪个
