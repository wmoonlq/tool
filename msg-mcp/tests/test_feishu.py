"""feishu 渠道单测（mock lark-cli）。"""

import pytest

from msg_mcp.channels.feishu.adapter import FeishuChannel
from msg_mcp.types import ChannelError


def test_resolve_chat_id_passthrough():
    ch = FeishuChannel()
    assert ch._resolve("oc_abc") == "oc_abc"


def test_resolve_by_name(monkeypatch):
    ch = FeishuChannel()

    def fake_run(args, cwd=None):
        assert "+chat-search" in args
        return {"ok": True, "data": {"chats": [{"name": "opencode事务群", "chat_id": "oc_1"}]}}

    monkeypatch.setattr(ch, "_run", fake_run)
    assert ch._resolve("opencode事务群") == "oc_1"


def test_resolve_missing_raises(monkeypatch):
    ch = FeishuChannel()
    monkeypatch.setattr(ch, "_run", lambda args, cwd=None: {"ok": True, "data": {"chats": []}})
    with pytest.raises(ChannelError, match="找不到"):
        ch._resolve("不存在")


def test_send_text_args(monkeypatch):
    ch = FeishuChannel()
    seen = {}

    def fake_run(args, cwd=None):
        seen["args"] = args
        return {"ok": True, "data": {"message_id": "om_1"}}

    monkeypatch.setattr(ch, "_run", fake_run)
    r = ch.send_text("oc_abc", "hi")
    assert r["message_id"] == "om_1"
    assert "--text" in seen["args"] and "hi" in seen["args"]
    assert "--as" in seen["args"] and "bot" in seen["args"]
