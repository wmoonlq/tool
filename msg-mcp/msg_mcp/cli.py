"""msg 命令行：统一调度各聊天渠道。"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
from typing import Any

from . import registry, vision


def _out(data: Any, as_json: bool, render) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2) if as_json else render(data))


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="msg", description="统一调度可热插拔的聊天渠道")
    p.add_argument("--json", action="store_true")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("channels", help="列出渠道").set_defaults(
        func=lambda a: _out(
            registry.describe(),
            a.json,
            lambda rows: "\n".join(
                f"{r['name']:<10} {r['description'] if r.get('loaded') else '加载失败: ' + r.get('error', '')}"
                for r in rows
            ),
        )
    )

    sub.add_parser("reload", help="重新扫描渠道（热插拔）").set_defaults(
        func=lambda a: _out(
            (registry.discover(force=True), registry.describe())[1],
            a.json,
            lambda rows: "\n".join(r["name"] for r in rows),
        )
    )

    sub.add_parser("version", help="检测微信版本与推荐渠道").set_defaults(
        func=lambda a: _out(
            __import__("msg_mcp.wechat_version", fromlist=["detect"]).detect(),
            a.json,
            lambda d: f"{d['running']} → {d['recommended_channel']}\n{d['note']}",
        )
    )

    s = sub.add_parser("status", help="渠道状态")
    s.add_argument("--channel", required=True)
    s.set_defaults(
        func=lambda a: _out(registry.get(a.channel).status(), a.json, lambda d: json.dumps(d, ensure_ascii=False))
    )

    s = sub.add_parser("send", help="发文本")
    s.add_argument("--channel", required=True)
    s.add_argument("--to", required=True)
    s.add_argument("--text")
    s.add_argument("--text-file")
    s.add_argument("--at", action="append")
    s.add_argument("--dry-run", action="store_true", help="只定位校验，不输入")
    s.set_defaults(func=_cmd_send)

    s = sub.add_parser("image", help="发图片")
    s.add_argument("--channel", required=True)
    s.add_argument("--to", required=True)
    s.add_argument("--path", required=True)
    s.add_argument("--caption", default="")
    s.add_argument("--dry-run", action="store_true")
    s.set_defaults(func=_cmd_image)

    s = sub.add_parser("shot", help="截屏并发送")
    s.add_argument("--channel", required=True)
    s.add_argument("--to", required=True)
    s.add_argument("--caption", default="")
    s.add_argument("--window", default="")
    s.set_defaults(func=_cmd_shot)

    s = sub.add_parser("read", help="读消息")
    s.add_argument("--channel", required=True)
    s.add_argument("--chat", default="")
    s.add_argument("--limit", type=int, default=10)
    s.set_defaults(func=_cmd_read)

    s = sub.add_parser("sample", help="上传界面样本")
    s.add_argument("--channel", required=True)
    s.add_argument("--name", required=True)
    s.add_argument("--window", default="")
    s.add_argument("--region", default="", help="left,top,width,height")
    s.set_defaults(func=_cmd_sample)

    s = sub.add_parser("find", help="查找界面样本")
    s.add_argument("--channel", required=True)
    s.add_argument("--name", required=True)
    s.add_argument("--window", default="")
    s.add_argument("--threshold", type=float, default=0.9)
    s.set_defaults(func=_cmd_find)

    s = sub.add_parser("click", help="查找并点击样本")
    s.add_argument("--channel", required=True)
    s.add_argument("--name", required=True)
    s.add_argument("--window", default="")
    s.add_argument("--threshold", type=float, default=0.9)
    s.set_defaults(func=_cmd_click)

    return p


def _text(args) -> str:
    if args.text_file:
        return open(args.text_file, encoding="utf-8").read()
    if args.text == "-" or (args.text is None and not sys.stdin.isatty()):
        return sys.stdin.read()
    if args.text is None:
        raise SystemExit("缺少 --text / --text-file / 管道输入")
    return args.text


def _cmd_send(a):
    r = registry.call(
        registry.get(a.channel), "send_text", a.to, _text(a), at=a.at, dry_run=a.dry_run
    )
    if isinstance(r, dict) and r.get("dry_run"):
        _out(r, a.json, lambda d: f"dry-run：已定位「{d.get('target', a.to)}」并通过校验（未输入）")
        return
    _out(r, a.json, lambda d: f"已发送给「{d.get('target', a.to)}」")


def _cmd_image(a):
    r = registry.call(
        registry.get(a.channel),
        "send_image",
        a.to,
        a.path,
        caption=a.caption,
        dry_run=a.dry_run,
    )
    if isinstance(r, dict) and r.get("dry_run"):
        _out(r, a.json, lambda d: f"dry-run：已定位「{d.get('target', a.to)}」（未发送）")
        return
    _out(r, a.json, lambda d: f"已发送图片给「{d.get('target', a.to)}」")


def _cmd_shot(a):
    ch = registry.get(a.channel)
    hint = a.window or getattr(ch, "window_hint", lambda: "")()
    img, _ = vision.capture(hint)
    path = os.path.join(tempfile.gettempdir(), "msg-mcp", "shot.png")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, "PNG")
    r = ch.send_image(a.to, path, caption=a.caption)
    _out(r, a.json, lambda d: f"已发送截屏给「{d.get('target', a.to)}」")


def _cmd_read(a):
    _out(registry.get(a.channel).read(a.chat, a.limit), a.json, lambda d: json.dumps(d, ensure_ascii=False))


def _cmd_sample(a):
    region = [int(x) for x in a.region.split(",")] if a.region else None
    _out(vision.save_sample(a.channel, a.name, a.window, region), a.json, lambda d: d["path"])


def _cmd_find(a):
    _out(vision.find(a.channel, a.name, a.window, a.threshold), a.json,
         lambda d: json.dumps(d, ensure_ascii=False))


def _cmd_click(a):
    r = vision.find(a.channel, a.name, a.window, a.threshold)
    if not r["found"]:
        raise SystemExit(f"未找到「{a.name}」")
    x, y = r["matches"][0]["screen_center"]
    vision.click_at(x, y)
    _out({"clicked": True, "at": [x, y], "score": r["matches"][0]["score"]}, a.json,
         lambda d: f"已点击 {d['at']}，分数 {d['score']}")


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8")
            sys.stderr.reconfigure(encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass
    args = build_parser().parse_args(argv)
    try:
        args.func(args)
        return 0
    except Exception as exc:  # noqa: BLE001
        print(f"错误：{exc}", file=sys.stderr)
        return 3


if __name__ == "__main__":
    sys.exit(main())
