"""wechat4 adapter 的纯逻辑单测（不碰真实窗口）。"""

import pytest

from msg_mcp.channels.wechat4 import w4
from msg_mcp.channels.wechat4.adapter import Wechat4Channel, pick_target


def line(text, y, x=20, w=100, h=20):
    return {"text": text, "norm": w4._norm(text), "x": x, "y": y, "w": w, "h": h}


def test_norm_removes_spaces():
    assert w4._norm("文 件 传 输 助 手") == "文件传输助手"


def test_find_lines_contains_match():
    lines = [line("文 件 传 输 助 手", 100), line("别 的", 200)]
    assert len(w4.find_lines(lines, "文件传输助手")) == 1


def test_pick_target_prefers_function_section():
    lines = [
        line("搜 索 网 络 结 果", 50),
        line("文 件 传 输 助 手", 80),   # 网络结果
        line("功 能", 300),
        line("文 件 传 输 助 手", 340),  # 联系人
    ]
    target = pick_target(lines, "文件传输助手")
    assert target is not None
    assert target["y"] == 340


def test_pick_target_without_function_section():
    lines = [line("文 件 传 输 助 手", 80)]
    target = pick_target(lines, "文件传输助手")
    assert target is not None and target["y"] == 80


def test_pick_target_not_found():
    assert pick_target([line("别 的", 10)], "文件传输助手") is None


def test_input_point_is_inside_window(monkeypatch):
    monkeypatch.setattr(w4, "rect", lambda hwnd: (1000, 100, 2000, 800))
    x, y = Wechat4Channel()._input_point(123)
    assert 1000 < x < 2000
    assert 100 < y < 800
