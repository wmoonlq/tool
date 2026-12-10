# app-launcher

按自然语言启动本机应用：索引已安装软件，模糊匹配，**拿不准就反问用户**。

- CLI：`app open "微信"`、`app search "企划"`、`app list`
- 不依赖网络、不调用 LLM；模糊时的判断交给调用它的 agent
- 体积：几十 KB（复用共享运行时），索引缓存在 `%LOCALAPPDATA%\app-launcher\index.json`

## 为什么是 CLI 不是 MCP

- **上下文成本**：MCP 的工具 schema 每轮对话都要重发；CLI 只在真正调用时产生开销
- **一次性动作**：启动应用没有状态、不需要常驻进程
- 模糊语义由 agent 处理（它本来就有上下文），工具只做确定性的索引与排序

## 安装

随共享运行时提供：

```powershell
# 运行时会复制 app_launcher 到 tools\app-launcher，并生成 app.cmd
```

## 用法

```powershell
app index                  # 重建索引（装新软件后跑一次）
app list --limit 30        # 索引里有什么
app search 企微            # 只搜索：返回名称、路径、分数
app open 微信              # 分数足够高就直接启动
app open 那个画图的        # 模糊 -> 退出码 2 + 候选列表
app open 微信 --force 微信   # 明确指定，跳过确认
app --json open 微信       # 机器可读
```

退出码：`0` 已启动 / `2` 需要确认（附候选）/ `3` 出错。

## 歧义规则（写死在代码里）

| 情况 | 行为 |
|---|---|
| 最高分 = 100（完全匹配） | 直接启动 |
| 最高分 ≥ 85 且领先第二名 ≥ 10 分 | 直接启动 |
| 两个候选分差 < 10 | 返回候选，让用户选 |
| 最高分 < 85 | 返回候选，让用户选 |
| 没有匹配 | 返回空候选 |

## 索引来源

| 来源 | 说明 |
|---|---|
| 开始菜单快捷方式（系统 + 用户） | 桌面应用主力 |
| 桌面快捷方式（用户 + 公共） | 自建入口 |
| 注册表 Uninstall 键 | 显示名 + `DisplayIcon` 指向的 exe |

按 exe 真实路径去重；快捷方式名称优先（更贴近用户习惯）。

## 别名

内置常见中英文别名（微信↔WeChat、企微↔WeCom、记事本↔Notepad…）。
可自定义：`%LOCALAPPDATA%\app-launcher\aliases.json`

```json
{ "我的工具": ["mytool", "mt"] }
```

## 限制

- 只索引有 exe 的桌面应用；纯 UWP（商店应用）暂未覆盖
- 注册表项若没有 `DisplayIcon`，无法推断 exe，会被跳过
- 启动用 `os.startfile`，不传参数、不提权
