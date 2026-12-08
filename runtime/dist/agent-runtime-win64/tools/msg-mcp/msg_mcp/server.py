"""msg MCP Server：统一调度可热插拔的聊天渠道（首期：wechat）。"""

from __future__ import annotations

import json
import os
import tempfile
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
def send_text(channel: str, to: str, text: str, at: list[str] | None = None) -> str:
    """通过指定渠道发送文本消息。

    Args:
        channel: 渠道名，例如 wechat。
        to: 联系人/群名，需与客户端里显示的完全一致。
        text: 消息内容。
        at: 可选，群里要 @ 的人。
    """
    r = registry.get(channel).send_text(to, text, at=at)
    target = r.get("target", to) if isinstance(r, dict) else to
    return f"已通过「{channel}」发送给「{target}」：{text[:100]}"


@server.tool()
def send_image(channel: str, to: str, image_path: str, caption: str = "") -> str:
    """通过指定渠道发送图片。

    Args:
        channel: 渠道名。
        to: 联系人/群名。
        image_path: 本地图片绝对路径。
        caption: 可选，图片后补发的文字。
    """
    r = registry.get(channel).send_image(to, image_path, caption=caption)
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
def ui_click(
    channel: str,
    name: str,
    window: str = "",
    threshold: float = 0.9,
) -> str:
    """查找样本并点击其中心（UI 自动化失败时的兜底）。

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
