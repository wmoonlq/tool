"""微信渠道：复用 wechat_mcp.core 的 UIAutomation 实现。"""

from __future__ import annotations

from wechat_mcp import core as wx


class WechatChannel:
    name = "wechat"
    description = "PC 微信 3.9.x（UIAutomation；文本/图片/截屏/文件/读消息）"

    def window_hint(self) -> str:
        return "微信"

    def status(self):
        return wx.status()

    def send_text(self, to: str, text: str, at=None):
        return wx.send_text(to, text, at=at)

    def send_image(self, to: str, path: str, caption: str = ""):
        return wx.send_image(to, path, caption=caption)

    def read(self, chat: str = "", limit: int = 10):
        return wx.read(chat, limit)


CHANNEL = WechatChannel()
