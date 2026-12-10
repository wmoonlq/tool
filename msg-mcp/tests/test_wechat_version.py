"""版本探测与自动路由单测。"""

import pytest

from msg_mcp import wechat_version
from msg_mcp.channels.wechat_auto.adapter import WechatAutoChannel
from msg_mcp.types import ChannelError


def test_decide_matrix():
    assert wechat_version._decide(True, False)["running"] == "3.9"
    assert wechat_version._decide(False, True)["running"] == "4.x"
    both = wechat_version._decide(True, True)
    assert both["running"] == "both" and both["recommended_channel"] == "wechat"
    assert wechat_version._decide(False, False)["running"] is None


def test_auto_routes_to_39(monkeypatch):
    ch = WechatAutoChannel()
    monkeypatch.setattr(
        "msg_mcp.channels.wechat_auto.adapter.detect",
        lambda: {"running": "3.9", "recommended_channel": "wechat", "note": "", "ok": True},
    )

    class Fake:
        def send_text(self, to, text, at=None):
            return {"target": to, "engine": "3.9"}

    monkeypatch.setattr("msg_mcp.registry.get", lambda name: Fake())
    assert ch.send_text("文件传输助手", "hi")["engine"] == "3.9"


def test_auto_refuses_4x(monkeypatch):
    ch = WechatAutoChannel()
    monkeypatch.setattr(
        "msg_mcp.channels.wechat_auto.adapter.detect",
        lambda: {"running": "4.x", "recommended_channel": "wechat4", "note": "", "ok": True},
    )
    with pytest.raises(ChannelError, match="4.x"):
        ch.send_text("文件传输助手", "hi")


def test_auto_refuses_when_not_running(monkeypatch):
    ch = WechatAutoChannel()
    monkeypatch.setattr(
        "msg_mcp.channels.wechat_auto.adapter.detect",
        lambda: {"running": None, "recommended_channel": None, "note": "", "ok": False},
    )
    with pytest.raises(ChannelError, match="未检测到"):
        ch.send_text("文件传输助手", "hi")
