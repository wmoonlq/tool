"""msg MCP Server：统一调度可热插拔的聊天渠道（首期：wechat）。"""

from __future__ import annotations

import json
import os
import tempfile
import time
from typing import Any

from mcp.server.mcpserver import MCPServer

try:
    from . import registry, vision
    from .types import ChannelError
except ImportError:  # 直接 python server.py
    import registry  # type: ignore[no-redef]
    import vision  # type: ignore[no-redef]
    from types import ChannelError  # type: ignore[no-redef]

server = MCPServer(
    "msg",
    version="0.1.0",
    instructions=(
        "统一的消息渠道入口。渠道可热插拔（wechat 已内置，后续可加 qq/feishu/douyin）。"
        "发送时先 list_channels 确认渠道可用；UI 自动化失败时，用 ui_find / ui_capture_sample "
        "做本地模板匹配（不需要联网，也不调用 LLM）。"
    ),
)


def _dumps(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2)


@server.tool()
def list_channels() -> str:
    """列出所有已加载的渠道（含加载失败的渠道及原因）。"""
    return _dumps(registry.describe())


@server.tool()
def wechat_version() -> str:
    """检测本机微信版本（3.9 / 4.x），返回推荐渠道和策略说明。"""
    from .wechat_version import detect

    return _dumps(detect())


@server.tool()
def reload_channels() -> str:
    """重新扫描渠道目录（热插拔：新增/更新渠道后调用一次）。"""
    registry.discover(force=True)
    return _dumps(registry.describe())


@server.tool()
def channel_status(channel: str) -> str:
    """查看渠道连接状态。

    Args:
        channel: 渠道名，例如 wechat。
    """
    return _dumps(registry.get(channel).status())


@server.tool()
def send_text(
    channel: str, to: str, text: str, at: list[str] | None = None, dry_run: bool = False
) -> str:
    """通过指定渠道发送文本消息。

    Args:
        channel: 渠道名，例如 wechat / wechat4。
        to: 联系人/群名，需与客户端里显示的完全一致。
        text: 消息内容。
        at: 可选，群里要 @ 的人。
        dry_run: 只定位并校验会话，不输入、不发送（默认 False）。
    """
    r = registry.call(registry.get(channel), "send_text", to, text, at=at, dry_run=dry_run)
    if isinstance(r, dict) and r.get("dry_run"):
        return f"dry-run：已定位「{r.get('target', to)}」并通过标题校验，未输入任何内容"
    target = r.get("target", to) if isinstance(r, dict) else to
    return f"已通过「{channel}」发送给「{target}」：{text[:100]}"


@server.tool()
def send_image(
    channel: str, to: str, image_path: str, caption: str = "", dry_run: bool = False
) -> str:
    """通过指定渠道发送图片。

    Args:
        channel: 渠道名。
        to: 联系人/群名。
        image_path: 本地图片绝对路径。
        caption: 可选，图片后补发的文字。
        dry_run: 只定位并校验会话，不发送（默认 False）。
    """
    r = registry.call(
        registry.get(channel), "send_image", to, image_path, caption=caption, dry_run=dry_run
    )
    if isinstance(r, dict) and r.get("dry_run"):
        return f"dry-run：已定位「{r.get('target', to)}」并通过标题校验，未发送图片"
    target = r.get("target", to) if isinstance(r, dict) else to
    return f"已通过「{channel}」向「{target}」发送图片：{os.path.basename(image_path)}"


@server.tool()
def send_screenshot(channel: str, to: str, caption: str = "", window: str = "") -> str:
    """截屏并通过指定渠道发送。

    Args:
        channel: 渠道名。
        to: 联系人/群名。
        caption: 可选，图片后补发的文字。
        window: 可选，只截标题包含该关键字的窗口；留空截全屏。
    """
    ch = registry.get(channel)
    hint = window or getattr(ch, "window_hint", lambda: "")()
    img, _ = vision.capture(hint)
    path = os.path.join(tempfile.gettempdir(), "msg-mcp", f"shot_{os.getpid()}.png")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, "PNG")
    r = ch.send_image(to, path, caption=caption)
    target = r.get("target", to) if isinstance(r, dict) else to
    return f"已通过「{channel}」向「{target}」发送截屏（{window or '全屏'}）"


@server.tool()
def read_messages(channel: str, chat: str = "", limit: int = 10) -> str:
    """读取指定渠道的最近消息。

    Args:
        channel: 渠道名。
        chat: 会话名；留空读取当前会话。
        limit: 最多返回条数。
    """
    return _dumps(registry.get(channel).read(chat, limit))


# ---------------------------------------------------------------- 眼睛和手


def _window_hint(channel: str) -> str:
    ch = registry.get(channel)
    return getattr(ch, "window_hint", lambda: "")() or ""


@server.tool()
def ui_focus(channel: str) -> str:
    """把渠道窗口置前，准备后续点击/输入。

    Args:
        channel: 渠道名。
    """
    ch = registry.get(channel)
    fn = getattr(ch, "activate", None)
    if callable(fn):
        ok = bool(fn())
    else:
        hint = _window_hint(channel)
        ok = vision.activate_window(hint) if hint else False
    if not ok:
        raise ChannelError("窗口无法置前（可能被系统锁定）")
    return _dumps({"focused": True, "channel": channel})


@server.tool()
def ui_screenshot(channel: str, window: str = "") -> str:
    """截取渠道窗口（或全屏），返回图片路径，供 agent 查看后决定点哪里。

    Args:
        channel: 渠道名，例如 wechat4。
        window: 可选，窗口标题关键字；留空用渠道默认窗口。
    """
    hint = window or _window_hint(channel)
    img, origin = vision.capture(hint)
    folder = os.path.join(tempfile.gettempdir(), "msg-mcp")
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f"ui_{int(time.time())}.png")
    img.save(path, "PNG")
    return _dumps({"path": path, "size": list(img.size), "origin": list(origin)})


@server.tool()
def ui_click(channel: str, x: int, y: int, confirm: bool = False) -> str:
    """按屏幕绝对坐标点击（agent 看截图后决定坐标）。

    Args:
        channel: 渠道名。
        x: 屏幕 X 坐标。
        y: 屏幕 Y 坐标。
        confirm: 必须显式传 True 才会真正点击，防止误触。
    """
    if not confirm:
        raise ChannelError("坐标点击是危险操作，请确认坐标后传 confirm=true")
    _ = channel
    vision.click_at(x, y)
    return _dumps({"clicked": True, "at": [x, y]})


@server.tool()
def ui_type(channel: str, text: str, submit: bool = False) -> str:
    """向当前前台窗口输入文本（不会自动抢焦点）。

    Args:
        channel: 渠道名，用于校验前台窗口是不是它。
        text: 要输入的内容（走剪贴板，支持中文/emoji）。
        submit: 输入后是否按回车。
    """
    import pyperclip
    from msg_mcp.channels.wechat4.w4 import SendKeys

    hint = _window_hint(channel)
    if hint and not vision.is_foreground(hint):
        raise ChannelError(f"「{hint}」不在前台，拒绝输入（避免打错窗口）")
    pyperclip.copy(text)
    time.sleep(0.15)
    SendKeys("{Ctrl}v", waitTime=0.2)
    time.sleep(0.2)
    if submit:
        SendKeys("{Enter}", waitTime=0.2)
    return _dumps({"typed": True, "submit": submit, "length": len(text)})


@server.tool()
def ui_key(channel: str, keys: str) -> str:
    """向当前前台窗口发送按键（如 {Enter}、{Esc}、{Down}）。

    Args:
        channel: 渠道名，用于校验前台窗口。
        keys: uiautomation 语法，例如 "{Enter}"。
    """
    from msg_mcp.channels.wechat4.w4 import SendKeys

    hint = _window_hint(channel)
    if hint and not vision.is_foreground(hint):
        raise ChannelError(f"「{hint}」不在前台，拒绝发送按键")
    SendKeys(keys, waitTime=0.2)
    return _dumps({"sent": keys})


@server.tool()
def ui_capture_sample(
    channel: str,
    name: str,
    window: str = "",
    region: list[int] | None = None,
) -> str:
    """截取界面样本，供后续模板匹配使用（上传一次，之后无需 LLM）。

    Args:
        channel: 渠道名，样本按渠道分目录保存。
        name: 样本名，例如 search_box / send_button。
        window: 可选，只截该窗口；留空截全屏。
        region: 可选，裁剪区域 [left, top, width, height]（相对截图）。
    """
    return _dumps(vision.save_sample(channel, name, window, region))


@server.tool()
def ui_find(
    channel: str,
    name: str,
    window: str = "",
    threshold: float = 0.9,
) -> str:
    """在屏幕上查找已上传的界面样本，返回坐标与匹配分数（本地像素匹配，不联网）。

    Args:
        channel: 渠道名。
        name: 样本名。
        window: 可选，在该窗口内查找；留空查全屏。
        threshold: 匹配阈值 0~1，默认 0.9。
    """
    return _dumps(vision.find(channel, name, window, threshold))


@server.tool()
def ui_click_template(
    channel: str,
    name: str,
    window: str = "",
    threshold: float = 0.9,
) -> str:
    """按样本模板查找并点击其中心（本地像素匹配，不联网）。

    Args:
        channel: 渠道名。
        name: 样本名。
        window: 可选，在该窗口内查找。
        threshold: 匹配阈值，低于该值不会点击。
    """
    result = vision.find(channel, name, window, threshold)
    if not result["found"]:
        raise ChannelError(
            f"未找到「{name}」（阈值 {threshold}），不会盲点。先截图确认或重新上传样本。"
        )
    best = result["matches"][0]
    x, y = best["screen_center"]
    vision.click_at(x, y)
    return _dumps({"clicked": True, "at": [x, y], "score": best["score"]})


def main() -> None:
    server.run()


if __name__ == "__main__":
    main()
