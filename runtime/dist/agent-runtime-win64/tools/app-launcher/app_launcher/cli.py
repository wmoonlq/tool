"""app 命令行：索引、搜索、启动本机应用。"""

from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Any

from . import index, match


def _out(data: Any, as_json: bool, render) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2) if as_json else render(data))


def _fmt(app: dict) -> str:
    return f"{app['name']}  [{app.get('score', '-')}]  {app['path']}"


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="app", description="按名称启动本机应用（模糊匹配，模糊时反问）")
    p.add_argument("--json", action="store_true")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("index", help="重建索引").set_defaults(func=_cmd_index)

    s = sub.add_parser("list", help="列出索引中的应用")
    s.add_argument("--limit", type=int, default=50)
    s.set_defaults(func=_cmd_list)

    s = sub.add_parser("search", help="只搜索，不启动")
    s.add_argument("query")
    s.add_argument("--limit", type=int, default=5)
    s.set_defaults(func=_cmd_search)

    s = sub.add_parser("open", help="启动应用（模糊时返回候选，不启动）")
    s.add_argument("query")
    s.add_argument("--force", metavar="NAME", help="指定候选的完整名称，跳过确认")
    s.add_argument("--dry-run", action="store_true", help="只显示将要启动什么")
    s.set_defaults(func=_cmd_open)

    return p


def _cmd_index(a):
    data = index.build()
    _out(data, a.json, lambda d: f"索引完成：{d['count']} 个应用")


def _cmd_list(a):
    apps = index.load()["apps"][: max(1, a.limit)]
    _out(apps, a.json, lambda rows: "\n".join(f"{x['name']}  {x['path']}" for x in rows))


def _cmd_search(a):
    apps = index.load()["apps"]
    rows = match.search(a.query, apps, a.limit)
    _out(rows, a.json, lambda rs: "\n".join(_fmt(x) for x in rs) or "没有匹配")


def _cmd_open(a):
    apps = index.load()["apps"]
    rows = match.search(a.query, apps, 5)

    if a.force:
        chosen = next((x for x in rows if x["name"] == a.force), None)
        if not chosen:
            chosen = next((x for x in apps if x["name"] == a.force), None)
        if not chosen:
            raise SystemExit(f"索引里没有「{a.force}」")
        decision = {"action": "launch", "target": chosen}
    else:
        decision = match.decide(a.query, rows)

    if decision["action"] != "launch":
        payload = {
            "need_confirm": True,
            "reason": decision["reason"],
            "query": a.query,
            "candidates": decision["candidates"],
        }
        _out(
            payload,
            a.json,
            lambda d: "需要确认，候选：\n"
            + "\n".join(f"  - {x['name']}  ({x['score']}分)  {x['path']}" for x in d["candidates"]),
        )
        return 2

    target = decision["target"]
    if a.dry_run:
        _out({"would_launch": target}, a.json, lambda d: f"[dry-run] 将启动：{d['would_launch']['name']}")
        return 0

    os.startfile(target["path"])  # noqa: S606 - 只启动索引内的 exe
    _out(
        {"launched": target},
        a.json,
        lambda d: f"已启动：{d['launched']['name']}（{d['launched']['path']}）",
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8")
            sys.stderr.reconfigure(encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass
    args = build_parser().parse_args(argv)
    try:
        return args.func(args) or 0
    except SystemExit as exc:
        print(exc, file=sys.stderr)
        return 3
    except Exception as exc:  # noqa: BLE001
        print(f"错误：{exc}", file=sys.stderr)
        return 3


if __name__ == "__main__":
    sys.exit(main())
