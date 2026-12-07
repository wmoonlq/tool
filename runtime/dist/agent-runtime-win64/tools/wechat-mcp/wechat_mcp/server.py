"""微信 MCP Server —— 薄适配层，所有实际逻辑在 wechat_core.py。

CLI（cli.py / wx.cmd）与本服务共用同一套核心，接口差异只在这里体现。
"""

from __future__ import annotations

from mcp.server.mcpserver import MCPServer

try:  # 包内运行（python -m wechat_mcp.server）
    from . import core
except ImportError:  # 直接 python server.py
    import core  # type: ignore[no-redef]

server = MCPServer(
    "wechat",
    version="0.1.0",
    instructions=(
        "通过本机已登录的 PC 微信（3.9.x）收发消息。"
        "首次使用前请确保微信已启动并登录，且窗口能被恢复。"
        "所有发送类工具都会先切换会话、校验当前会话名，发送后回读确认；"
        "联系人名称需完全一致。支持文本、图片、截屏、文件。"
    ),
)


@server.tool()
def wechat_status() -> str:
    """检查微信连接状态：是否运行、窗口是否可见、当前会话、最近会话数。"""
    return core.dumps(core.status())


@server.tool()
def send_message(contact: str, message: str, at: list[str] | None = None) -> str:
    """给指定微信好友或群发送文本消息。

    Args:
        contact: 好友备注/昵称或群名，需完全一致（会先切换会话并校验）。
        message: 文本内容。
        at: 可选，群里要 @ 的人，例如 ["张三"]。
    """
    r = core.send_text(contact, message, at=at)
    return f"已发送给「{r['target']}」：{r['message'][:120]}"


@server.tool()
def send_image(contact: str, image_path: str, caption: str = "") -> str:
    """给指定微信好友或群发送图片（本地路径或 http(s) 链接）。

    Args:
        contact: 好友备注/昵称或群名。
        image_path: 本地图片绝对路径，或 http(s) 图片链接。
        caption: 可选，图片发送后再补一条文字说明。
    """
    r = core.send_image(contact, image_path, caption=caption)
    extra = f"，并附文字：{caption[:60]}" if caption.strip() else ""
    return f"已向「{r['target']}」发送图片：{r['path'].split(chr(92))[-1]}{extra}"


@server.tool()
def capture_screenshot(window_title: str = "", all_screens: bool = True) -> str:
    """截屏并返回图片路径（不发送）。可用于先确认画面再发送。

    Args:
        window_title: 可选，按窗口标题截取指定窗口（支持部分匹配）；留空截全屏。
        all_screens: 全屏时是否包含所有显示器（默认 True）。
    """
    import os

    path = core.capture(window_title, all_screens)
    return core.dumps({"path": path, "bytes": os.path.getsize(path)})


@server.tool()
def send_screenshot(
    contact: str,
    caption: str = "",
    window_title: str = "",
    all_screens: bool = True,
    delay: int = 0,
) -> str:
    """截屏并发送给指定微信好友或群。

    Args:
        contact: 好友备注/昵称或群名。
        caption: 可选，图片后补发的文字说明。
        window_title: 可选，只截指定窗口（标题部分匹配）；留空截全屏。
        all_screens: 全屏时是否包含所有显示器。
        delay: 可选，延迟多少秒后截屏（给用户留出切换窗口的时间）。
    """
    r = core.send_screenshot(
        contact,
        caption=caption,
        window_title=window_title,
        all_screens=all_screens,
        delay=delay,
    )
    extra = f"，并附文字：{caption[:60]}" if caption.strip() else ""
    return f"已向「{r['target']}」发送截屏（{r['screenshot'].split(chr(92))[-1]}）{extra}"


@server.tool()
def send_file(contact: str, file_path: str) -> str:
    """给指定微信好友或群发送文件（绝对路径）。

    Args:
        contact: 好友备注/昵称或群名。
        file_path: 本地文件绝对路径。
    """
    r = core.send_file(contact, file_path)
    return f"已向「{r['target']}」发送文件：{r['files']}"


@server.tool()
def list_sessions(limit: int = 30) -> str:
    """列出微信当前会话列表（名称 + 未读数）。"""
    return core.dumps(core.sessions(limit))


@server.tool()
def read_messages(contact: str = "", limit: int = 10) -> str:
    """读取指定会话（或当前会话）的最近消息。

    Args:
        contact: 会话名；留空表示读取当前打开的会话。
        limit: 最多返回条数（默认 10）。
    """
    return core.dumps(core.read(contact, limit))


def main() -> None:
    server.run()


if __name__ == "__main__":
    main()
