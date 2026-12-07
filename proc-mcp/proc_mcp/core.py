"""进程/窗口/端口检测核心（CLI 与 MCP 共用，只读，不杀进程）。"""

from __future__ import annotations

import ctypes
import json
import os
import time
from ctypes import wintypes
from typing import Any

import psutil


class ProcError(RuntimeError):
    """查询失败（进程不存在、端口无主等）。"""


# ---------------------------------------------------------------- 窗口


def _window_titles() -> dict[int, list[str]]:
    """pid -> 可见窗口标题列表。"""
    user32 = ctypes.windll.user32
    titles: dict[int, list[str]] = {}

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def _enum(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length == 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        titles.setdefault(pid.value, []).append(buf.value)
        return True

    user32.EnumWindows(_enum, 0)
    return titles


# ---------------------------------------------------------------- 进程


def _match(query: str, name: str, exe: str, windows: list[str]) -> bool:
    q = (query or "").strip().lower()
    if not q:
        return True
    if q in (name or "").lower():
        return True
    if any(q in w.lower() for w in windows):
        return True
    # 默认只比对 exe 文件名，避免 "WeChat" 命中 ...\wechat-mcp\python.exe 这类路径
    if "\\" in q or "/" in q:
        return q in (exe or "").lower()
    return q in os.path.basename(exe or "").lower()


def _row(proc: psutil.Process, windows: list[str]) -> dict[str, Any]:
    info = proc.info
    mem = info.get("memory_info")
    return {
        "pid": info.get("pid"),
        "name": info.get("name") or "",
        "exe": info.get("exe") or "",
        "memory_mb": round(mem.rss / 1024 / 1024, 1) if mem else None,
        "threads": info.get("num_threads"),
        "started": time.strftime(
            "%Y-%m-%d %H:%M:%S", time.localtime(info.get("create_time") or 0)
        ),
        "windows": windows,
    }


def list_processes(name: str = "", limit: int = 50, sort: str = "memory") -> dict[str, Any]:
    titles = _window_titles()
    rows: list[dict[str, Any]] = []
    for proc in psutil.process_iter(
        ["pid", "name", "exe", "memory_info", "create_time", "num_threads"]
    ):
        try:
            wins = titles.get(proc.info["pid"], [])
            if not _match(name, proc.info.get("name") or "", proc.info.get("exe") or "", wins):
                continue
            rows.append(_row(proc, wins))
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue

    key = {
        "memory": lambda r: r["memory_mb"] or 0,
        "pid": lambda r: r["pid"] or 0,
        "name": lambda r: r["name"].lower(),
        "started": lambda r: r["started"],
    }.get(sort, lambda r: r["memory_mb"] or 0)
    rows.sort(key=key, reverse=(sort != "name"))
    return {"count": len(rows), "processes": rows[: max(1, limit)]}


def check_app(name: str) -> dict[str, Any]:
    """按进程名 / exe 路径 / 窗口标题查应用是否在运行。"""
    name = (name or "").strip()
    if not name:
        raise ProcError("应用名不能为空")
    result = list_processes(name=name, limit=100, sort="memory")
    procs = result["processes"]
    return {
        "query": name,
        "running": bool(procs),
        "count": len(procs),
        "pids": [p["pid"] for p in procs],
        "processes": procs,
    }


def list_apps(limit: int = 50, include_background: bool = False) -> dict[str, Any]:
    """列出当前打开的应用（按可见窗口聚合）。

    Args:
        limit: 最多返回多少条窗口记录。
        include_background: True 时连没有窗口的进程一起列出。
    """
    titles = _window_titles()
    rows: list[dict[str, Any]] = []
    seen: set[tuple[int, str]] = set()

    for pid, wins in titles.items():
        try:
            proc = psutil.Process(pid)
            info = proc.as_dict(attrs=["name", "exe", "memory_info", "create_time"])
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
        mem = info.get("memory_info")
        for title in wins:
            key = (pid, title)
            if key in seen:
                continue
            seen.add(key)
            rows.append(
                {
                    "pid": pid,
                    "name": info.get("name") or "",
                    "title": title,
                    "exe": info.get("exe") or "",
                    "memory_mb": round(mem.rss / 1024 / 1024, 1) if mem else None,
                }
            )

    if include_background:
        for proc in psutil.process_iter(["pid", "name", "exe", "memory_info"]):
            if proc.info["pid"] in titles:
                continue
            mem = proc.info.get("memory_info")
            rows.append(
                {
                    "pid": proc.info["pid"],
                    "name": proc.info.get("name") or "",
                    "title": "",
                    "exe": proc.info.get("exe") or "",
                    "memory_mb": round(mem.rss / 1024 / 1024, 1) if mem else None,
                }
            )

    rows.sort(key=lambda r: r["memory_mb"] or 0, reverse=True)
    return {"count": len(rows), "apps": rows[: max(1, limit)]}


# ---------------------------------------------------------------- 端口


def find_by_port(port: int) -> dict[str, Any]:
    try:
        port = int(port)
    except (TypeError, ValueError):
        raise ProcError(f"端口不合法：{port}") from None
    if not (0 < port < 65536):
        raise ProcError(f"端口超出范围：{port}")

    hits: list[dict[str, Any]] = []
    for conn in psutil.net_connections(kind="inet"):
        if not conn.laddr or conn.laddr.port != port:
            continue
        if conn.pid is None:
            continue
        entry = {
            "pid": conn.pid,
            "status": conn.status,
            "local": f"{conn.laddr.ip}:{conn.laddr.port}",
            "remote": f"{conn.raddr.ip}:{conn.raddr.port}" if conn.raddr else "",
        }
        try:
            proc = psutil.Process(conn.pid)
            entry.update(
                name=proc.name(),
                exe=proc.exe(),
                memory_mb=round(proc.memory_info().rss / 1024 / 1024, 1),
            )
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            entry.update(name="", exe="", memory_mb=None)
        if entry not in hits:
            hits.append(entry)

    return {"port": port, "in_use": bool(hits), "owners": hits}


# ---------------------------------------------------------------- 概览


def system_summary(top: int = 5) -> dict[str, Any]:
    vm = psutil.virtual_memory()
    return {
        "cpu_percent": psutil.cpu_percent(interval=0.3),
        "cpu_count": psutil.cpu_count(logical=True),
        "memory": {
            "total_gb": round(vm.total / 1024**3, 1),
            "used_gb": round(vm.used / 1024**3, 1),
            "percent": vm.percent,
        },
        "process_count": len(psutil.pids()),
        "boot_time": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(psutil.boot_time())),
        "top_memory": list_processes(limit=max(1, top), sort="memory")["processes"],
    }


def dumps(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2)
