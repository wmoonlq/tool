"""渠道抽象：任何聊天软件只要实现这些方法，就能被 msg 统一调度。"""

from __future__ import annotations

from typing import Any, Protocol, runtime_checkable


class ChannelError(RuntimeError):
    """渠道操作失败（未登录、找不到会话、发送未确认等）。"""


@runtime_checkable
class Channel(Protocol):
    name: str
    description: str

    def status(self) -> dict[str, Any]:
        """返回连接状态，至少包含 {"ok": bool}。"""

    def send_text(self, to: str, text: str, at: list[str] | None = None) -> dict[str, Any]:
        """发送文本。"""

    def send_image(self, to: str, path: str, caption: str = "") -> dict[str, Any]:
        """发送图片（本地路径）。"""

    def read(self, chat: str = "", limit: int = 10) -> dict[str, Any]:
        """读取最近消息；chat 为空表示当前会话。"""


@runtime_checkable
class VisionChannel(Protocol):
    """可选能力：能给出窗口标题/句柄，供模板匹配定位。"""

    def window_hint(self) -> str:
        """返回该渠道主窗口标题关键字，例如 '微信'。"""
