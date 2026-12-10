# desk-cli

两个通用桌面能力，不依赖控件树，**任何应用都能用**：

- `see`：一次调用看清桌面（窗口列表 + OCR 文字坐标 + 截图）
- `hit`：按屏幕上的文字定位、点击、输入

设计目标：替代「一个软件写一个适配器」。微信 4.x 那种没有 UIA 的自绘界面，用这两个就够。

## see

```powershell
see --pretty                # 人类可读：窗口 + 焦点 + 截图路径
see                         # JSON：窗口、OCR 行（含坐标）、截图
see --window "微信"          # 只看某个窗口（被遮挡也能抓，用 PrintWindow）
see --no-ocr --no-screenshot # 只要窗口列表（快）

# 放大看细节：裁剪 + 放大，坐标自动映射回屏幕
see --window "微信" --crop 200,40,130,100 --scale 6
```

输出结构：

```json
{
  "screen": {"size": [2560, 1440], "origin": [0, 0]},
  "focused": "微信",
  "windows": [{"title": "...", "class": "Qt...", "rect": [...], "pid": 123, "process": "Weixin.exe", "focused": true, "minimized": false}],
  "text": [{"text": "发送", "norm": "发送", "x": 1200, "y": 980, "w": 60, "h": 24, "screen_x": 1200, "screen_y": 980}],
  "screenshot": "C:/.../see_xxx.png"
}
```

## hit

```powershell
hit --window "微信" find "发送"          # 返回坐标与分数
hit --window "微信" click "发送" --confirm
hit click-at 1037 339 --confirm          # 按屏幕坐标点（看图后决定）
hit type "你好" --window "微信" --submit
hit key "{Enter}" --window "微信"
```

- `click` 必须 `--confirm`，找不到**不点**
- `type` / `key` 要求目标窗口在前台（按进程名校验），否则拒绝
- 多匹配时用 `--index` 指定第几个

## 安全

| 防护 | 说明 |
|---|---|
| 坐标点击需确认 | `--confirm`，防止误触 |
| 找不到不点 | 返回码 2 + 提示 |
| 输入前校验前台 | 目标进程必须在最前，否则拒绝 |
| 不做结束进程/卸载 | 只读 + 点击 + 输入 |

## 限制

- OCR 依赖 Windows 本地识别（中文会按字拆开，代码里做了去空格归一化）
- 窗口被遮挡时截图会拍到上层窗口
- 换 DPI/主题不影响 OCR，但坐标是物理像素

## 为什么不做 MCP

`see`/`hit` 是「按需调用一次」的动作，CLI 零上下文开销；
需要连续操作时，agent 自己循环调用即可，不需要常驻进程。
