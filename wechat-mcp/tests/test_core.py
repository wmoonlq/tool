"""wechat_mcp 核心逻辑单测：不需要真实微信，用假对象模拟 UI。

运行：
    python -m pytest tests -q
"""

from types import SimpleNamespace

import pytest

from wechat_mcp import cli, core


@pytest.fixture(autouse=True)
def fast_sleep(monkeypatch):
    """_wait_chat / _search_open 里的 sleep 直接跳过，测试保持毫秒级。"""
    monkeypatch.setattr(core.time, "sleep", lambda *_: None)


# ---------------------------------------------------------------- 假对象


class FakeControl:
    def __init__(self, wx, exists=True):
        self.wx = wx
        self.exists = exists

    def Click(self, **kwargs):
        return None

    def SendKeys(self, keys, waitTime=0):
        if not keys.startswith("{"):
            self.wx.search_text = keys

    def Exists(self, timeout=0):
        return self.exists


class FakeItem:
    def __init__(self, wx, name):
        self.wx = wx
        self.name = name

    def Exists(self, timeout=0):
        return self.name in self.wx.search_hits

    def Click(self, **kwargs):
        self.wx.current = self.name


class FakeSessionBox:
    def __init__(self, wx):
        self.wx = wx

    def ListItemControl(self, Name=None, **kwargs):
        return FakeItem(self.wx, Name or "")


class FakeWx:
    def __init__(self, current=None, sessions=(), search_hits=(), messages=None):
        self.current = current
        self.sessions = list(sessions)
        self.search_hits = set(search_hits)
        self.messages = messages or []
        self.search_text = ""
        self.B_Search = FakeControl(self)
        self.UiaAPI = FakeControl(self)
        self.SessionBox = FakeSessionBox(self)

    def _show(self):
        return None

    def SwitchToChat(self):
        return None

    def CurrentChat(self):
        return self.current

    def GetSessionList(self, reset=False):
        return {name: 0 for name in self.sessions}

    def GetAllMessage(self):
        return self.messages


@pytest.fixture
def no_search_window(monkeypatch):
    monkeypatch.setattr(core, "_close_search_window", lambda: None)


# ---------------------------------------------------------------- 会话定位


def test_open_chat_already_current(no_search_window):
    wx = FakeWx(current="张三")
    assert core._open_chat(wx, "张三") == "张三"
    assert wx.search_text == ""  # 不应触发搜索


def test_open_chat_via_search(no_search_window):
    wx = FakeWx(current="李四", search_hits={"张三"})
    assert core._open_chat(wx, "张三") == "张三"
    assert wx.search_text == "张三"


def test_open_chat_falls_back_to_session_list(no_search_window):
    wx = FakeWx(current="李四", sessions=["张三"], search_hits=set())
    assert core._open_chat(wx, "张三") == "张三"
    assert wx.current == "张三"


def test_open_chat_not_found_raises(no_search_window):
    wx = FakeWx(current="李四")
    with pytest.raises(core.WechatError, match="未找到会话"):
        core._open_chat(wx, "不存在的人")


def test_search_open_vision_fallback(monkeypatch):
    """UIA 找不到搜索框时，用样本匹配点击并继续。"""
    class FakeVision:
        def __init__(self):
            self.clicks = []

        def find(self, channel, name, window="", threshold=0.9):
            return {"found": True, "matches": [{"screen_center": (10, 20)}]}

        def click_at(self, x, y):
            self.clicks.append((x, y))

        def template_dir(self, channel):
            raise RuntimeError("not used")

    v = FakeVision()
    monkeypatch.setattr(core, "_vision", lambda: v)
    wx = FakeWx(current="李四", search_hits={"张三"})
    wx.B_Search.exists = False

    assert core._search_open(wx, "张三") is True
    assert v.clicks == [(10, 20)]
    assert wx.search_text == "张三"


def test_search_open_vision_miss_returns_false(monkeypatch):
    class FakeVision:
        def find(self, *a, **kw):
            return {"found": False, "matches": []}

    monkeypatch.setattr(core, "_vision", lambda: FakeVision())
    wx = FakeWx(current="李四", search_hits={"张三"})
    wx.B_Search.exists = False
    assert core._search_open(wx, "张三") is False


def test_open_chat_empty_name_raises():
    with pytest.raises(core.WechatError, match="不能为空"):
        core._open_chat(FakeWx(), "   ")


# ---------------------------------------------------------------- 发送确认


def _msg(content):
    return SimpleNamespace(type="self", sender="Self", content=content)


def test_confirm_text_success():
    wx = FakeWx(messages=[_msg("你好")])
    ok, last = core._confirm_text(wx, "你好", timeout=1)
    assert ok and last == "你好"


def test_confirm_text_failure():
    wx = FakeWx(messages=[_msg("别的内容")])
    ok, last = core._confirm_text(wx, "你好", timeout=0.2)
    assert not ok and last == "别的内容"


def test_confirm_image_success():
    wx = FakeWx(messages=[_msg("[图片]")])
    ok, _ = core._confirm_image(wx, timeout=1)
    assert ok


def test_confirm_image_failure():
    wx = FakeWx(messages=[_msg("[文件]")])
    ok, _ = core._confirm_image(wx, timeout=0.2)
    assert not ok


# ---------------------------------------------------------------- 图片校验


def test_resolve_image_ok(tmp_path):
    img = tmp_path / "a.png"
    img.write_bytes(b"\x89PNG\r\n\x1a\n")
    assert core._resolve_image(str(img)) == str(img)


def test_resolve_image_missing(tmp_path):
    with pytest.raises(core.WechatError, match="图片不存在"):
        core._resolve_image(str(tmp_path / "nope.png"))


def test_resolve_image_bad_ext(tmp_path):
    f = tmp_path / "a.txt"
    f.write_text("x")
    with pytest.raises(core.WechatError, match="不支持的图片格式"):
        core._resolve_image(str(f))


# ---------------------------------------------------------------- CLI 解析


def test_status_reports_error(monkeypatch):
    def boom():
        raise core.WechatError("no wechat")

    monkeypatch.setattr(core, "_get_wx", boom)
    data = core.status()
    assert data["ok"] is False
    assert "no wechat" in data["error"]


def test_cli_status_format_error():
    text = cli._fmt_status({"ok": False, "error": "boom"})
    assert "False" in text and "boom" in text


def test_cli_parse_send():
    args = cli.build_parser().parse_args(["send", "--to", "张三", "--text", "hi"])
    assert args.cmd == "send"
    assert args.to == "张三"
    assert args.text == "hi"
    assert args.json is False


def test_cli_parse_send_at_multiple():
    args = cli.build_parser().parse_args(
        ["send", "--to", "群", "--text", "开会", "--at", "张三", "--at", "李四"]
    )
    assert args.at == ["张三", "李四"]


def test_cli_parse_shot_defaults():
    args = cli.build_parser().parse_args(["shot", "--to", "张三"])
    assert args.delay == 0
    assert args.primary is False
    assert args.window == ""


def test_cli_parse_json_flag():
    args = cli.build_parser().parse_args(["--json", "status"])
    assert args.json is True
    assert args.cmd == "status"
