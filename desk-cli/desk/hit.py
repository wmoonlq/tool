"""hit：按屏幕上的文字定位/点击/输入（跨应用，不依赖控件树）。"""

from __future__ import annotations

import argparse
import json
import sys
import time

from . import core


def _lines(window: str) -> tuple[list[dict], tuple[int, int]]:
    img, origin = core.capture(window)
    return core.ocr(img), origin


def _with_screen_coords(matches: list[dict], origin: tuple[int, int]) -> list[dict]:
    for m in matches:
        m["screen_center"] = [origin[0] + m["x"] + m["w"] // 2, origin[1] + m["y"] + m["h"] // 2]
    return matches


def cmd_find(args) -> int:
    try:
        lines, origin = _lines(args.window)
    except core.DeskError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 3
    matches = _with_screen_coords(core.find_text(lines, args.text, args.limit), origin)
    payload = {"query": args.text, "found": bool(matches), "matches": matches}
    print(json.dumps(payload, ensure_ascii=False, indent=1) if args.json else
          ("\n".join(f"{m['score']:>4}  {m['text']}  @{m['screen_center']}" for m in matches) or "未找到"))
    return 0 if matches else 2


def cmd_click(args) -> int:
    if not args.confirm:
        print("坐标点击是危险操作：确认后加 --confirm", file=sys.stderr)
        return 2
    try:
        lines, origin = _lines(args.window)
    except core.DeskError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 3
    matches = _with_screen_coords(core.find_text(lines, args.text, args.limit), origin)
    if not matches:
        print(f"未找到「{args.text}」，不会盲点", file=sys.stderr)
        return 2
    target = matches[min(args.index, len(matches) - 1)]
    x, y = target["screen_center"]
    core.click_at(x, y)
    print(json.dumps({"clicked": True, "text": target["text"], "at": [x, y], "score": target["score"]},
                     ensure_ascii=False))
    return 0


def cmd_click_at(args) -> int:
    if not args.confirm:
        print("坐标点击是危险操作：确认后加 --confirm", file=sys.stderr)
        return 2
    core.click_at(args.x, args.y)
    print(json.dumps({"clicked": True, "at": [args.x, args.y]}, ensure_ascii=False))
    return 0


def cmd_type(args) -> int:
    win = core.find_window(args.window)
    if not win:
        print(f"未找到窗口「{args.window}」", file=sys.stderr)
        return 3
    try:
        core.type_text(win, args.text, submit=args.submit)
    except core.DeskError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 3
    print(json.dumps({"typed": True, "window": win["title"], "length": len(args.text)}, ensure_ascii=False))
    return 0


def cmd_key(args) -> int:
    win = core.find_window(args.window)
    if not win:
        print(f"未找到窗口「{args.window}」", file=sys.stderr)
        return 3
    if not core.is_foreground(win):
        print(f"「{win['title']}」不在前台，拒绝发送按键", file=sys.stderr)
        return 3
    core._send_keys(args.keys)  # noqa: SLF001
    print(json.dumps({"sent": args.keys, "window": win["title"]}, ensure_ascii=False))
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="hit", description="按屏幕文字定位、点击、输入")
    p.add_argument("--window", default="", help="在指定窗口内查找（标题包含）")
    p.add_argument("--json", action="store_true")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("find", help="查找文字，返回坐标")
    s.add_argument("text")
    s.add_argument("--limit", type=int, default=5)
    s.set_defaults(func=cmd_find)

    s = sub.add_parser("click", help="查找文字并点击")
    s.add_argument("text")
    s.add_argument("--limit", type=int, default=5)
    s.add_argument("--index", type=int, default=0, help="多个匹配时点第几个")
    s.add_argument("--confirm", action="store_true", help="必须显式确认")
    s.set_defaults(func=cmd_click)

    s = sub.add_parser("click-at", help="按屏幕绝对坐标点击（看图后决定坐标）")
    s.add_argument("x", type=int)
    s.add_argument("y", type=int)
    s.add_argument("--confirm", action="store_true", help="必须显式确认")
    s.set_defaults(func=cmd_click_at)

    s = sub.add_parser("type", help="向指定窗口输入文本")
    s.add_argument("text")
    s.add_argument("--window", required=True)
    s.add_argument("--submit", action="store_true", help="输入后回车")
    s.set_defaults(func=cmd_type)

    s = sub.add_parser("key", help="向指定窗口发送按键")
    s.add_argument("keys")
    s.add_argument("--window", required=True)
    s.set_defaults(func=cmd_key)

    args = p.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8")
            sys.stderr.reconfigure(encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
