"""wechat_auto：按运行版本自动路由到 3.9 或 4.x 渠道。"""

from __future__ import annotations

from msg_mcp.types import ChannelError
from msg_mcp.wechat_version import detect


class WechatAutoChannel:
    name = "wechat_auto"
    description = "微信自动路由：3.9 → UIAutomation；4.x → 实验 OCR（会提示切换）"

    def _route(self):
        from msg_mcp import registry

        info = detect()
        if info["running"] in ("3.9", "both"):
            return registry.get("wechat"), info
        if info["running"] == "4.x":
            raise ChannelError(
                "当前只运行微信 4.x：不暴露 UIA，自动化不稳定。"
                "请切换到 3.9 客户端（D:\\Wechat39），或显式使用 wechat4 渠道接受实验性风险。"
            )
        raise ChannelError("未检测到微信在运行（3.9 / 4.x 都没有主窗口）")

    def status(self):
        info = detect()
        return {
            "ok": bool(info["ok"]),
            "running": info["running"],
            "recommended_channel": info["recommended_channel"],
            "note": info["note"],
        }

    def send_text(self, to: str, text: str, at=None):
        ch, _ = self._route()
        return ch.send_text(to, text, at=at)

    def send_image(self, to: str, path: str, caption: str = ""):
        ch, _ = self._route()
        return ch.send_image(to, path, caption=caption)

    def read(self, chat: str = "", limit: int = 10):
        ch, _ = self._route()
        return ch.read(chat, limit)


CHANNEL = WechatAutoChannel()
