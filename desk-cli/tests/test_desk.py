"""desk 单测：文字匹配、窗口选择、CLI 解析。"""

from desk import core, hit, see


def line(text, y=10, x=10, w=100, h=20):
    return {"text": text, "norm": core.norm(text), "x": x, "y": y, "w": w, "h": h}


def test_norm_removes_spaces():
    assert core.norm("发 送 (S)") == "发送(S)"


def test_find_text_exact_first():
    lines = [line("发送文件"), line("发 送"), line("取消")]
    got = core.find_text(lines, "发送")
    assert got[0]["score"] == 100
    assert got[0]["norm"] == "发送"


def test_find_text_substring_and_limit():
    lines = [line("发送", 1), line("发送文件", 2), line("发送给", 3)]
    got = core.find_text(lines, "发送", limit=2)
    assert len(got) == 2


def test_find_text_no_match():
    assert core.find_text([line("取消")], "发送") == []


def test_find_window_prefers_exact(monkeypatch):
    wins = [
        {"hwnd": 1, "title": "微信开发者工具", "class": "Qt5", "rect": [], "pid": 1,
         "process": "a", "focused": False, "minimized": False},
        {"hwnd": 2, "title": "微信", "class": "Qt5", "rect": [], "pid": 2,
         "process": "b", "focused": False, "minimized": False},
    ]
    monkeypatch.setattr(core, "windows", lambda: wins)
    assert core.find_window("微信")["hwnd"] == 2


def test_cli_see_parse():
    args = see.build_parser().parse_args(["--window", "微信", "--no-ocr"])
    assert args.window == "微信" and args.no_ocr is True


def test_cli_hit_parse(monkeypatch):
    called = {}

    def fake(args):
        called["cmd"] = args.cmd
        called["text"] = getattr(args, "text", None)
        return 0

    monkeypatch.setattr(hit, "cmd_find", fake)
    parser_argv = ["find", "发送"]
    assert hit.main(parser_argv) == 0
    assert called == {"cmd": "find", "text": "发送"}
