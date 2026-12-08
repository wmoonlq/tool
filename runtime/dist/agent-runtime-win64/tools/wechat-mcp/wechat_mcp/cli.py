"""wechat-mcp 命令行入口。

设计目标：给脚本、定时任务、人类、以及不认识 MCP 的 agent 用。
所有命令都支持 --json，方便机器消费；失败返回非 0 退出码。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Any

from . import core


def _out(data: Any, as_json: bool, render) -> None:
    if as_json:
        print(json.dumps(data, ensure_ascii=False, indent=2))
    else:
        print(render(data))


def _read_text(args) -> str:
    if getattr(args, "text_file", None):
        with open(args.text_file, encoding="utf-8") as fh:
            return fh.read()
    text = getattr(args, "text", None)
    if text == "-" or (text is None and not sys.stdin.isatty()):
        return sys.stdin.read()
    if text is None:
        raise core.WechatError("缺少消息内容：用 --text / --text-file / 管道传入")
    return text


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="wx",
        description="操作本机已登录的 PC 微信（3.9.x）：发消息 / 图片 / 截屏 / 文件",
    )
    p.add_argument("--json", action="store_true", help="输出 JSON")

    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("status", help="连接状态")
    s.set_defaults(func=lambda a: _out(core.status(), a.json, _fmt_status))

    s = sub.add_parser("sessions", help="会话列表")
    s.add_argument("--limit", type=int, default=30)
    s.set_defaults(
        func=lambda a: _out(
            core.sessions(a.limit),
            a.json,
            lambda rows: "\n".join(f"{r['name']}\t{r['unread']}" for r in rows),
        )
    )

    s = sub.add_parser("read", help="读取最近消息")
    s.add_argument("--chat", default="", help="会话名；留空读当前会话")
    s.add_argument("--limit", type=int, default=10)
    s.set_defaults(
        func=lambda a: _out(
            core.read(a.chat, a.limit),
            a.json,
            lambda d: f"[{d['chat']}] "
            + "\n".join(f"{m['type']}\t{m['sender']}\t{m['content']}" for m in d["messages"]),
        )
    )

    s = sub.add_parser("send", help="发文本")
    s.add_argument("--to", required=True, help="好友备注/昵称或群名")
    s.add_argument("--text", help="消息内容；用 - 表示从 stdin 读")
    s.add_argument("--text-file", help="从 UTF-8 文件读取消息")
    s.add_argument("--at", action="append", default=None, help="群里 @ 某人，可重复")
    s.set_defaults(
        func=lambda a: _out(
            core.send_text(a.to, _read_text(a), at=a.at),
            a.json,
            lambda d: f"已发送给「{d['target']}」",
        )
    )

    s = sub.add_parser("image", help="发图片")
    s.add_argument("--to", required=True)
    s.add_argument("--path", required=True, help="本地路径或 http(s) 链接")
    s.add_argument("--caption", default="")
    s.set_defaults(
        func=lambda a: _out(
            core.send_image(a.to, a.path, caption=a.caption),
            a.json,
            lambda d: f"已向「{d['target']}」发送图片：{d['path']}",
        )
    )

    s = sub.add_parser("shot", help="截屏并发送")
    s.add_argument("--to", required=True)
    s.add_argument("--caption", default="")
    s.add_argument("--window", default="", help="只截指定窗口（标题部分匹配）")
    s.add_argument("--primary", action="store_true", help="只截主屏（默认所有屏）")
    s.add_argument("--delay", type=int, default=0, help="延迟 N 秒后截屏")
    s.set_defaults(
        func=lambda a: _out(
            core.send_screenshot(
                a.to,
                caption=a.caption,
                window_title=a.window,
                all_screens=not a.primary,
                delay=a.delay,
            ),
            a.json,
            lambda d: f"已向「{d['target']}」发送截屏：{d['screenshot']}",
        )
    )

    s = sub.add_parser("capture", help="只截屏，不发送")
    s.add_argument("--window", default="")
    s.add_argument("--primary", action="store_true")
    s.set_defaults(
        func=lambda a: _out(
            {"path": core.capture(a.window, not a.primary)},
            a.json,
            lambda d: d["path"],
        )
    )

    s = sub.add_parser("file", help="发文件")
    s.add_argument("--to", required=True)
    s.add_argument("--path", required=True, nargs="+")
    s.set_defaults(
        func=lambda a: _out(
            core.send_file(a.to, a.path),
            a.json,
            lambda d: f"已向「{d['target']}」发送 {len(d['files'])} 个文件",
        )
    )

    return p


def _fmt_status(d: dict) -> str:
    if not d.get("ok"):
        return "ok            : False\n" + (f"error         : {d.get('error')}" if d.get("error") else "")
    return "\n".join(
        [
            f"ok            : {d['ok']}",
            f"window_visible: {d['window_visible']}",
            f"minimized     : {d['window_minimized']}",
            f"current_chat  : {d['current_chat']}",
            f"sessions      : {d['session_count']}",
        ]
    )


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
    except core.WechatError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 3
    except KeyboardInterrupt:
        print("已取消", file=sys.stderr)
        return 130
    except Exception as exc:  # noqa: BLE001
        print(f"未预期错误：{exc.__class__.__name__}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
