# 飞书渠道接入指南（给 AI 读）

> 目标：让 AI 知道「飞书机器人怎么申请、权限开哪些、chat_id 怎么拿、报错怎么修」，
> 从而能自己引导用户完成配置，而不是每次重新摸索。

## 0. 两种模式

| 模式 | 适用 | 前提 |
|---|---|---|
| A. 复用本机 lark-cli | 本机已配置过机器人 | `lark-cli auth status` 显示 bot ready |
| B. 从零申请自建应用 | 新机器 / 新租户 | 有飞书开放平台账号（企业或个人的开发者） |

`msg` 的 `feishu` 渠道走的是 **A**：调用本机 `lark-cli`，以 bot 身份发送。

---

## 1. 从零申请（B 模式，按顺序操作）

### 1.1 创建应用

1. 打开 <https://open.feishu.cn/app>
2. 点「创建企业自建应用」
3. 填写名称、描述、图标 → 创建

### 1.2 添加机器人能力

应用详情 → **添加应用能力** → 选择 **机器人** → 添加

### 1.3 开通权限（权限管理 → API 权限）

必需：

| 权限 | 用途 |
|---|---|
| `im:message` | 读取消息（读消息功能） |
| `im:message:send_as_bot` | 以机器人身份发消息 |
| `im:chat:readonly` | 读取会话列表 / 会话信息 |

可选：

| 权限 | 用途 |
|---|---|
| `im:chat` | 创建群、改群名 |
| `im:resource` | 上传图片/文件 |

> 权限开完必须**发布新版本**才生效，只保存不发布等于没开。

### 1.4 发布

**版本管理与发布** → 创建版本 → 填写版本号与说明 → 申请发布 →
企业自建应用需要**管理员审核通过**（个人开发者账号一般自动通过）。

### 1.5 拿凭证

**凭证与基础信息** → 复制 **App ID** 和 **App Secret**（Secret 只显示一次，注意保存）。

### 1.6 把机器人拉进群

目标群 → 右上角设置 → **群机器人** → 添加机器人 → 搜索应用名称 → 添加。

> 机器人只能给**它所在的会话**发消息，不在群里就发不了。

### 1.7 拿 chat_id

```powershell
lark-cli im +chat-search --query "群名" --as bot --format json
# 或列出机器人所在的所有群
lark-cli im +chat-list --as bot --format json
```

返回里的 `data.chats[].chat_id`（`oc_` 开头）就是发送目标。

---

## 2. 配置 lark-cli（A 模式）

```powershell
lark-cli auth status
```

关注 `identities.bot.status` 是否为 `ready`。若未配置：

- 按 lark-cli 的登录流程填入 App ID / App Secret
- `--as bot` 表示以应用机器人身份调用
- `--as user` 表示以你本人身份调用（部分接口只支持 user）

`msg` 的 feishu 渠道固定用 `--as bot`。

---

## 3. msg 里的用法

```powershell
msg send  --channel feishu --to "opencode事务群" --text "构建完成"
msg send  --channel feishu --to "oc_xxxxxxxx" --text "直接用 chat_id"
msg image --channel feishu --to "opencode事务群" --path .\chart.png
msg read  --channel feishu --chat "opencode事务群" --limit 10
```

- `--to` 支持**群名**（自动 `+chat-search` 解析）或 **chat_id**
- 图片走 `--image`，lark-cli 要求**相对路径**，adapter 会自动切到文件所在目录
- 读消息走 `+chat-messages-list`

---

## 4. 常见错误对照

| 现象 | 原因 | 处理 |
|---|---|---|
| `99991672` / permission denied | 权限没开，或开了没发布 | 开放平台开通 → 发布新版本 |
| `230002` bot is not in chat | 机器人不在目标群 | 群设置 → 群机器人 → 添加 |
| 找不到会话 | 群名不匹配，或机器人看不到该群 | 用 `+chat-list` 确认真实群名/chat_id |
| `lark-cli 失败：...` | CLI 未登录 / 网络 / 参数错 | 先 `lark-cli auth status`，再 `--dry-run` 看请求 |
| 图片发送失败 | 用了绝对路径 | 换成相对路径，或让 adapter 处理 |

---

## 5. 安全约定

- App Secret 不进仓库、不进日志
- 发消息前确认目标（群名可能重名，优先用 chat_id）
- 机器人只能触达它所在的会话，这是天然的边界
- 群发/批量发送前先 `--dry-run` 或发一条测试
