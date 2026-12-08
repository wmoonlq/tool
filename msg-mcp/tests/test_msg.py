"""msg_mcp 单测：模板匹配、渠道发现、CLI 解析。"""

import importlib.util
import sys

import pytest
from PIL import Image, ImageDraw

from msg_mcp import cli, registry, vision


# ---------------------------------------------------------------- 模板匹配


def _screen_with_block(bg=(30, 30, 30), block=(220, 60, 60), pos=(120, 80), size=(32, 16)):
    img = Image.new("RGB", (240, 160), bg)
    d = ImageDraw.Draw(img)
    x, y = pos
    d.rectangle([x, y, x + size[0] - 1, y + size[1] - 1], fill=block)
    return img


def test_find_all_locates_block():
    screen = _screen_with_block()
    tpl = screen.crop((120, 80, 152, 96))
    hits = vision.find_all(screen, tpl, threshold=0.95)
    assert hits
    best = hits[0]
    assert abs(best["x"] - 120) <= 4
    assert abs(best["y"] - 80) <= 4
    assert best["score"] > 0.95


def test_find_all_no_match():
    screen = Image.new("RGB", (240, 160), (30, 30, 30))
    tpl = Image.new("RGB", (32, 16), (220, 60, 60))
    assert vision.find_all(screen, tpl, threshold=0.9) == []


def test_find_all_multiple_hits_limited():
    img = Image.new("RGB", (240, 160), (30, 30, 30))
    d = ImageDraw.Draw(img)
    for x in (10, 100, 190):
        d.rectangle([x, 40, x + 19, 55], fill=(0, 200, 120))
    tpl = img.crop((10, 40, 30, 56))
    hits = vision.find_all(img, tpl, threshold=0.95, limit=2)
    assert 1 <= len(hits) <= 2


def test_find_all_template_larger_than_screen():
    screen = Image.new("RGB", (50, 50), (0, 0, 0))
    tpl = Image.new("RGB", (100, 100), (255, 255, 255))
    assert vision.find_all(screen, tpl) == []


# ---------------------------------------------------------------- 渠道


def test_builtin_wechat_discovered():
    pytest.importorskip("wechat_mcp")
    rows = registry.describe()
    names = [r["name"] for r in rows]
    assert "wechat" in names
    wechat = next(r for r in rows if r["name"] == "wechat")
    assert wechat["loaded"] is True


def test_get_unknown_channel_raises():
    with pytest.raises(registry.ChannelError):
        registry.get("no-such-channel")


def test_channel_protocol_shape():
    pytest.importorskip("wechat_mcp")
    ch = registry.get("wechat")
    for method in ("status", "send_text", "send_image", "read"):
        assert callable(getattr(ch, method))


# ---------------------------------------------------------------- CLI


def test_cli_parse_send():
    args = cli.build_parser().parse_args(
        ["send", "--channel", "wechat", "--to", "张三", "--text", "hi"]
    )
    assert args.channel == "wechat" and args.to == "张三" and args.text == "hi"


def test_cli_parse_find_defaults():
    args = cli.build_parser().parse_args(["find", "--channel", "wechat", "--name", "search_box"])
    assert args.threshold == 0.9
    assert args.window == ""


def test_cli_parse_json_flag():
    args = cli.build_parser().parse_args(["--json", "channels"])
    assert args.json is True and args.cmd == "channels"
