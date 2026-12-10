"""微信版本探测：决定自动化走哪条路。"""

from __future__ import annotations

from typing import Any

import psutil
import win32gui

WECHAT39_CLASS = "WeChatMainWndForPC"


def _decide(has39: bool, has4: bool) -> dict[str, Any]:
    if has39 and has4:
        return {
            "running": "both",
            "recommended_channel": "wechat",
            "note": "3.9 与 4.x 同时在运行；优先用 3.9（UIAutomation 稳定）",
        }
    if has39:
        return {
            "running": "3.9",
            "recommended_channel": "wechat",
            "note": "3.9 运行中，UIAutomation 可用",
        }
    if has4:
        return {
            "running": "4.x",
            "recommended_channel": "wechat4",
            "note": "只有 4.x 运行：不暴露 UIA，自动化不稳定；建议切到 3.9 客户端",
        }
    return {"running": None, "recommended_channel": None, "note": "未检测到微信进程或主窗口"}


def detect() -> dict[str, Any]:
    procs: list[dict[str, Any]] = []
    for p in psutil.process_iter(["name", "exe"]):
        name = (p.info.get("name") or "").lower()
        if name in ("wechat.exe", "weixin.exe"):
            procs.append({"name": p.info.get("name"), "pid": p.pid, "exe": p.info.get("exe") or ""})

    classes: list[str] = []

    def _enum(hwnd, _):
        try:
            cls = win32gui.GetClassName(hwnd)
            title = win32gui.GetWindowText(hwnd)
        except Exception:  # noqa: BLE001
            return
        if cls == WECHAT39_CLASS or (cls.startswith("Qt") and title in ("微信", "Weixin")):
            if win32gui.IsWindowVisible(hwnd):
                classes.append(cls)

    win32gui.EnumWindows(_enum, None)

    has39 = any((p["name"] or "").lower() == "wechat.exe" for p in procs) or WECHAT39_CLASS in classes
    has4 = any((p["name"] or "").lower() == "weixin.exe" for p in procs) or any(
        c.startswith("Qt") for c in classes
    )

    decision = _decide(has39, has4)
    return {
        "ok": decision["running"] is not None,
        **decision,
        "window_classes": classes,
        "processes": procs,
    }


def is_stable_version() -> bool:
    return detect()["running"] in ("3.9", "both")
