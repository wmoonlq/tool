# msg-mcp

可热插拔的消息渠道层。一个 MCP 服务管所有聊天软件，微信是第一个渠道。

```
msg (MCP/CLI)
 ├── wechat   内置（UIAutomation）
 ├── qq       后续：放一个 channels/qq/adapter.py 即可
 ├── feishu   后续
 └── douyin   后续
```

## 渠道

| 渠道 | 适用 | 定位方式 | 状态 |
|---|---|---|---|
| `wechat_auto` | 自动判断 | 3.9 → `wechat`；4.x → 提示切换 | ✅ 推荐 |
| `wechat` | PC 微信 3.9.x | UIAutomation（wxauto） | ✅ 稳定 |
| `wechat4` | Weixin 4.x（含 4.2+） | `Ctrl+F` + 本地 OCR 定位，无 UIA | ⚠️ 实验性 |
| `feishu` | 飞书 | 复用 `lark-cli`（bot 身份） | ✅ 可用 |

**版本策略**（`wechat_auto` 自动执行，也可 `msg version` 查看）：

| 运行版本 | 行为 |
|---|---|
| 只有 3.9 | 直接用 UIAutomation（稳定） |
| 3.9 + 4.x 同时 | 优先 3.9 |
| 只有 4.x | **拒绝自动化**，提示切换到 3.9 客户端 |
| 都没运行 | 报错 |

```powershell
msg version                  # 查看当前版本与推荐渠道
msg send --channel wechat_auto --to "文件传输助手" --text "hi"
```

飞书的申请路径、权限清单、chat_id 获取和报错对照见
[docs/feishu-setup.md](docs/feishu-setup.md)。

`wechat4` 的取舍：

- 4.x 不暴露 UIA / MSAA 控件树，所以走键盘 + OCR
- 会**抢占焦点**（必须把微信置前才能输入）
- 暂不支持读消息、暂不支持 @
- 校验失败会直接报错，不会盲发
- **不建议作为日常通道**，详见 [docs/wechat4-findings.md](docs/wechat4-findings.md)

## 为什么不是每个软件一个 MCP

- 渠道统一入口，agent 只需要记 `channel` 参数
- 新增渠道 = 放一个文件夹，调 `reload_channels` 热加载，不用改配置
- UI 自动化失败的兜底逻辑（本地模板匹配）对所有渠道复用

## 工具

| 工具 | 说明 |
|---|---|
| `list_channels` / `reload_channels` | 渠道列表 / 热插拔重载 |
| `channel_status(channel)` | 渠道连接状态 |
| `send_text(channel, to, text, at?)` | 发文本 |
| `send_image(channel, to, path, caption?)` | 发图片 |
| `send_screenshot(channel, to, caption?, window?)` | 截屏发送 |
| `read_messages(channel, chat?, limit?)` | 读消息 |
| `ui_capture_sample(channel, name, window?, region?)` | 上传界面样本 |
| `ui_find(channel, name, window?, threshold?)` | 本地像素匹配找位置 |
| `ui_click(channel, name, window?, threshold?)` | 找到并点击（找不到不点） |

## 三级兜底策略

1. **UIAutomation**（默认）：按控件名/类名定位，稳、快
2. **本地模板匹配**（本项目实现）：用你上传的界面样本做像素匹配，**不联网、不调 LLM**，
   毫秒级；样本存在 `<runtime>/templates/<channel>/`
3. **LLM/OCR**（未实现，留接口）：前两级都失败时的最后手段

### 样本怎么来

```powershell
msg sample --channel wechat --name search_box --window 微信 --region 0,0,300,60
msg find   --channel wechat --name search_box --window 微信
msg click  --channel wechat --name search_box --window 微信
```

- `sample` 截一张图存为样本（可裁剪区域）
- `find` 在当前画面里找它，返回坐标、分数
- `click` 找到才点，找不到直接报错，不会盲点

## 添加一个渠道

1. 建目录 `msg_mcp/channels/qq/`（内置）或 `<runtime>/channels/qq/`（热插拔）
2. 写 `adapter.py`：

```python
class QqChannel:
    name = "qq"
    description = "QQ NT（UIAutomation）"
    def status(self): ...
    def send_text(self, to, text, at=None): ...
    def send_image(self, to, path, caption=""): ...
    def read(self, chat="", limit=10): ...

CHANNEL = QqChannel()
```

3. 调 `reload_channels`（或 CLI `msg reload`）

## 限制

- Windows；`wechat` 渠道依赖 PC 微信 3.9.x
- 模板匹配对缩放/主题变化敏感，换 DPI 或深色主题后建议重新采样
- 样本是界面截图，可能含聊天内容，注意存放位置（默认在本地 runtime 目录）
