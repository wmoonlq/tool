"""建立本机应用索引（快捷方式 + 注册表），缓存为 JSON。"""

from __future__ import annotations

import json
import os
import winreg
from pathlib import Path
from typing import Any


def cache_path() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "app-launcher"
    base.mkdir(parents=True, exist_ok=True)
    return base / "index.json"


def _shortcut_dirs() -> list[Path]:
    dirs = [
        Path(os.environ.get("ProgramData", r"C:\ProgramData"))
        / "Microsoft/Windows/Start Menu/Programs",
        Path(os.environ.get("APPDATA", "")) / "Microsoft/Windows/Start Menu/Programs",
        Path(os.environ.get("USERPROFILE", "")) / "Desktop",
        Path(os.environ.get("PUBLIC", r"C:\Users\Public")) / "Desktop",
    ]
    return [d for d in dirs if d.is_dir()]


def _shortcuts() -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    try:
        import win32com.client

        shell = win32com.client.Dispatch("WScript.Shell")
    except Exception:  # noqa: BLE001
        return items

    for base in _shortcut_dirs():
        for lnk in base.rglob("*.lnk"):
            try:
                sc = shell.CreateShortCut(str(lnk))
                target = (sc.TargetPath or "").strip()
                if not target.lower().endswith(".exe") or not os.path.isfile(target):
                    continue
                items.append({"name": lnk.stem, "path": target, "source": "shortcut"})
            except Exception:  # noqa: BLE001
                continue
    return items


def _exe_from_icon(icon: str) -> str:
    if not icon:
        return ""
    candidate = icon.split(",")[0].strip().strip('"')
    return candidate if candidate.lower().endswith(".exe") and os.path.isfile(candidate) else ""


def _registry() -> list[dict[str, Any]]:
    keys = [
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
        (
            winreg.HKEY_LOCAL_MACHINE,
            r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
        ),
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
    ]
    items: list[dict[str, Any]] = []
    for hive, sub in keys:
        try:
            root = winreg.OpenKey(hive, sub)
        except OSError:
            continue
        count = winreg.QueryInfoKey(root)[0]
        for i in range(count):
            try:
                sub_name = winreg.EnumKey(root, i)
                key = winreg.OpenKey(root, sub_name)
                display = str(winreg.QueryValueEx(key, "DisplayName")[0]).strip()
                try:
                    icon = str(winreg.QueryValueEx(key, "DisplayIcon")[0])
                except OSError:
                    icon = ""
                exe = _exe_from_icon(icon)
                if display and exe:
                    items.append({"name": display, "path": exe, "source": "registry"})
            except Exception:  # noqa: BLE001
                continue
    return items


def _is_uninstaller(item: dict[str, Any]) -> bool:
    name = (item.get("name") or "").strip().lower()
    exe = os.path.basename(item.get("path") or "").lower()
    return (
        name.startswith(("卸载", "uninstall", "remove"))
        or exe.startswith(("uninstall", "unins", "setup"))
    )


def build() -> dict[str, Any]:
    """扫描并写入索引，返回统计信息。"""
    merged: dict[str, dict[str, Any]] = {}
    for item in _shortcuts() + _registry():
        if _is_uninstaller(item):
            continue
        key = os.path.normcase(os.path.abspath(item["path"]))
        if key in merged:
            # 快捷方式名字更贴近用户习惯，优先保留
            if item["source"] == "shortcut" and merged[key]["source"] != "shortcut":
                merged[key] = item
            continue
        merged[key] = item

    apps = sorted(merged.values(), key=lambda x: x["name"].lower())
    payload = {"count": len(apps), "apps": apps}
    cache_path().write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    return payload


def load() -> dict[str, Any]:
    path = cache_path()
    if not path.is_file():
        return build()
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return build()
