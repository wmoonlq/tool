"""proc 命令行入口。"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any

from . import core


def _out(data: Any, as_json: bool, render) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2) if as_json else render(data))


def _fmt_row(p: dict) -> str:
    return f"{p['pid']:>7}  {p['memory_mb']:>8} MB  {p['name'][:30]:<30}  {(p['windows'][0] if p['windows'] else '')[:50]}"


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="proc", description="检测本机进程 / 窗口 / 端口占用（只读）")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("list", help="列出进程")
    s.add_argument("--name", default="", help="按进程名/exe/窗口标题过滤")
    s.add_argument("--limit", type=int, default=50)
    s.add_argument("--sort", default="memory", choices=["memory", "pid", "name", "started"])
    s.set_defaults(
        func=lambda a: _out(
            core.list_processes(a.name, a.limit, a.sort),
            a.json,
            lambda d: f"共 {d['count']} 个\n"
            + "\n".join(_fmt_row(x) for x in d["processes"]),
        )
    )

    s = sub.add_parser("apps", help="列出当前打开的应用（按可见窗口）")
    s.add_argument("--limit", type=int, default=50)
    s.add_argument("--all", action="store_true", dest="include_background", help="包含无窗口的后台进程")
    s.set_defaults(
        func=lambda a: _out(
            core.list_apps(a.limit, a.include_background),
            a.json,
            lambda d: f"共 {d['count']} 个窗口\n"
            + "\n".join(
                f"{x['pid']:>7}  {x['memory_mb'] or 0:>8} MB  {x['name'][:24]:<24}  {x['title'][:60]}"
                for x in d["apps"]
            ),
        )
    )

    s = sub.add_parser("check", help="应用是否在运行")
    s.add_argument("name")
    s.set_defaults(
        func=lambda a: _out(
            core.check_app(a.name),
            a.json,
            lambda d: f"{'运行中' if d['running'] else '未运行'}"
            f"（{d['count']} 个进程：{d['pids']}）",
        )
    )

    s = sub.add_parser("port", help="端口被谁占用")
    s.add_argument("port", type=int)
    s.set_defaults(
        func=lambda a: _out(
            core.find_by_port(a.port),
            a.json,
            lambda d: (
                f"端口 {d['port']} 被占用："
                + ", ".join(f"{o['name']}(pid {o['pid']})" for o in d["owners"])
                if d["in_use"]
                else f"端口 {d['port']} 空闲"
            ),
        )
    )

    s = sub.add_parser("summary", help="系统概览")
    s.add_argument("--top", type=int, default=5)
    s.set_defaults(
        func=lambda a: _out(
            core.system_summary(a.top),
            a.json,
            lambda d: f"CPU {d['cpu_percent']}% / {d['cpu_count']} 核\n"
            f"内存 {d['memory']['used_gb']}/{d['memory']['total_gb']} GB ({d['memory']['percent']}%)\n"
            f"进程 {d['process_count']} 个，开机 {d['boot_time']}",
        )
    )
    return p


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
    except core.ProcError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 3
    except KeyboardInterrupt:
        return 130
    except Exception as exc:  # noqa: BLE001
        print(f"未预期错误：{exc.__class__.__name__}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
