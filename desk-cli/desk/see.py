"""see：一次调用看清桌面（窗口 + 文字坐标 + 截图）。"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import time

from . import core


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="see", description="桌面态势感知：窗口、OCR 文本坐标、截图")
    p.add_argument("--window", default="", help="只看指定窗口（标题包含）")
    p.add_argument("--no-ocr", action="store_true", help="跳过 OCR（更快）")
    p.add_argument("--screenshot", default="", help="截图保存路径；默认存到临时目录")
    p.add_argument("--no-screenshot", action="store_true", help="不保存截图")
    p.add_argument("--pretty", action="store_true", help="人类可读输出")
    p.add_argument("--crop", default="", help="裁剪区域 left,top,width,height（放大看细节）")
    p.add_argument("--scale", type=int, default=1, help="裁剪后放大倍数（配合 --crop）")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass

    path = ""
    if not args.no_screenshot:
        folder = os.path.join(tempfile.gettempdir(), "desk")
        os.makedirs(folder, exist_ok=True)
        path = args.screenshot or os.path.join(folder, f"see_{int(time.time())}.png")

    crop = None
    if args.crop:
        parts = [int(x) for x in args.crop.split(",")]
        if len(parts) != 4:
            print("--crop 需要 left,top,width,height", file=sys.stderr)
            return 3
        crop = parts

    try:
        data = core.snapshot(
            args.window,
            with_ocr=not args.no_ocr,
            screenshot_path=path,
            crop=crop,
            scale=max(1, args.scale),
        )
    except core.DeskError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 3

    if args.pretty:
        print(f"窗口 {len(data['windows'])} 个，当前焦点：{data.get('focused')}")
        for w in data["windows"][:15]:
            mark = "*" if w["focused"] else " "
            print(f" {mark} {w['title'][:48]:<48} {w['process']:<16} {w['rect']}")
        if data.get("screenshot"):
            print(f"截图：{data['screenshot']}")
        print(f"OCR 文本 {len(data.get('text', []))} 行")
    else:
        print(json.dumps(data, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
