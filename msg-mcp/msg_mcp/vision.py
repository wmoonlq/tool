"""本地视觉兜底：抓屏 + 模板匹配（不调用任何 LLM）。

用途：UIAutomation 找不到控件时，用用户上传的界面样本做定位。
样本放在 <runtime>/templates/<channel>/<name>.png，同目录可放 <name>.json 覆盖参数。
"""

from __future__ import annotations

import ctypes
import json
import os
import time
from pathlib import Path
from typing import Any

import win32gui
from PIL import Image, ImageChops, ImageGrab, ImageStat

from .types import ChannelError

DEFAULT_THRESHOLD = 0.90
WORK_WIDTH = 900  # 匹配前把截图缩到这个宽度，兼顾速度与精度


# ---------------------------------------------------------------- 模板目录


def templates_root() -> Path:
    from . import registry

    root = registry.runtime_root()
    if root:
        p = root / "templates"
    else:
        p = Path.home() / ".agent-runtime" / "templates"
    p.mkdir(parents=True, exist_ok=True)
    return p


def template_dir(channel: str) -> Path:
    p = templates_root() / channel
    p.mkdir(parents=True, exist_ok=True)
    return p


def list_templates(channel: str) -> list[str]:
    d = template_dir(channel)
    return sorted(p.stem for p in d.glob("*.png"))


# ---------------------------------------------------------------- 抓屏


def _print_window(hwnd: int, width: int, height: int) -> Image.Image | None:
    try:
        import win32ui

        hwnd_dc = win32gui.GetWindowDC(hwnd)
        mfc_dc = win32ui.CreateDCFromHandle(hwnd_dc)
        save_dc = mfc_dc.CreateCompatibleDC()
        bitmap = win32ui.CreateBitmap()
        bitmap.CreateCompatibleBitmap(mfc_dc, width, height)
        save_dc.SelectObject(bitmap)
        ok = win32gui.PrintWindow(hwnd, save_dc.GetSafeHdc(), 2)
        info = bitmap.GetInfo()
        bits = bitmap.GetBitmapBits(True)
        img = Image.frombuffer("RGB", (info["bmWidth"], info["bmHeight"]), bits, "raw", "BGRX", 0, 1)
        win32gui.DeleteObject(bitmap.GetHandle())
        save_dc.DeleteDC()
        mfc_dc.DeleteDC()
        win32gui.ReleaseDC(hwnd, hwnd_dc)
        return img if ok and img.size != (0, 0) else None
    except Exception:  # noqa: BLE001
        return None


def _find_window(title: str) -> int | None:
    hits: list[tuple[int, str, str]] = []

    def _enum(hwnd, _):
        if not win32gui.IsWindowVisible(hwnd):
            return
        text = win32gui.GetWindowText(hwnd)
        if text and title.lower() in text.lower():
            hits.append((hwnd, text, win32gui.GetClassName(hwnd)))

    win32gui.EnumWindows(_enum, None)
    if not hits:
        return None
    # 优先精确同名，其次 Qt 窗口（避免匹配到标题里带“微信”的终端）
    for hwnd, text, _cls in hits:
        if text == title:
            return hwnd
    for hwnd, _text, cls in hits:
        if cls.startswith("Qt"):
            return hwnd
    return hits[0][0]


def capture(window: str = "", all_screens: bool = False) -> tuple[Image.Image, tuple[int, int]]:
    """抓屏，返回 (图像, 左上角屏幕坐标)。"""
    if window.strip():
        hwnd = _find_window(window.strip())
        if not hwnd:
            raise ChannelError(f"未找到标题包含「{window}」的窗口")
        try:
            win32gui.ShowWindow(hwnd, 9)
            win32gui.SetForegroundWindow(hwnd)
        except Exception:  # noqa: BLE001
            pass
        time.sleep(0.4)
        left, top, right, bottom = win32gui.GetWindowRect(hwnd)
        img = _print_window(hwnd, right - left, bottom - top)
        if img is None:
            img = ImageGrab.grab(bbox=(left, top, right, bottom))
        return img, (left, top)

    img = ImageGrab.grab(all_screens=all_screens)
    if all_screens:
        # 多显示器时虚拟屏原点可能为负，这里取主屏原点做近似
        return img, (0, 0)
    return img, (0, 0)


# ---------------------------------------------------------------- 匹配


def _score(a: Image.Image, b: Image.Image) -> float:
    diff = ImageChops.difference(a, b)
    return 1.0 - ImageStat.Stat(diff).mean[0] / 255.0


def _prepare(screen: Image.Image, tpl: Image.Image):
    scale = min(1.0, WORK_WIDTH / screen.width)
    size = (max(1, int(screen.width * scale)), max(1, int(screen.height * scale)))
    s = screen.convert("L").resize(size, Image.BILINEAR)
    t = tpl.convert("L").resize(
        (max(4, int(tpl.width * scale)), max(4, int(tpl.height * scale))), Image.BILINEAR
    )
    return s, t, scale


def find_all(
    screen: Image.Image,
    tpl: Image.Image,
    threshold: float = DEFAULT_THRESHOLD,
    limit: int = 5,
) -> list[dict[str, Any]]:
    s, t, scale = _prepare(screen, tpl)
    tw, th = t.size
    W, H = s.size
    if tw > W or th > H:
        return []

    stride = max(2, min(tw, th) // 8)
    candidates: list[tuple[float, int, int]] = []
    for y in range(0, H - th + 1, stride):
        for x in range(0, W - tw + 1, stride):
            sc = _score(s.crop((x, y, x + tw, y + th)), t)
            if sc >= threshold:
                candidates.append((sc, x, y))
    if not candidates:
        return []

    # 局部细化 + 非极大值抑制
    out: list[dict[str, Any]] = []
    for sc, x, y in sorted(candidates, reverse=True):
        if len(out) >= limit:
            break
        bx, by, bs = x, y, sc
        for ny in range(max(0, y - stride), min(H - th, y + stride) + 1, 2):
            for nx in range(max(0, x - stride), min(W - tw, x + stride) + 1, 2):
                v = _score(s.crop((nx, ny, nx + tw, ny + th)), t)
                if v > bs:
                    bs, bx, by = v, nx, ny
        if bs < threshold:
            continue
        if any(abs(bx - o["x_small"]) < tw / 2 and abs(by - o["y_small"]) < th / 2 for o in out):
            continue
        out.append(
            {
                "score": round(bs, 4),
                "x_small": bx,
                "y_small": by,
                "x": round(bx / scale),
                "y": round(by / scale),
                "width": tpl.width,
                "height": tpl.height,
                "center": (round((bx + tw / 2) / scale), round((by + th / 2) / scale)),
            }
        )
    return out


# ---------------------------------------------------------------- 对外


def find(
    channel: str,
    name: str,
    window: str = "",
    threshold: float | None = None,
) -> dict[str, Any]:
    d = template_dir(channel)
    tpl_path = d / f"{name}.png"
    if not tpl_path.is_file():
        raise ChannelError(
            f"没有样本「{name}」。先调用 ui_capture_sample(channel='{channel}', name='{name}') 上传一张截图。"
        )
    meta = {}
    meta_path = d / f"{name}.json"
    if meta_path.is_file():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            meta = {}

    tpl = Image.open(tpl_path).convert("RGB")
    screen, origin = capture(window or meta.get("window", ""))
    matches = find_all(screen, tpl, threshold or meta.get("threshold", DEFAULT_THRESHOLD))
    for m in matches:
        m["screen_x"] = origin[0] + m["x"]
        m["screen_y"] = origin[1] + m["y"]
        m["screen_center"] = (origin[0] + m["center"][0], origin[1] + m["center"][1])
    return {"channel": channel, "name": name, "found": bool(matches), "matches": matches}


def save_sample(
    channel: str,
    name: str,
    window: str = "",
    region: list[int] | None = None,
) -> dict[str, Any]:
    if not name or "/" in name or "\\" in name:
        raise ChannelError("样本名不能为空且不能包含路径分隔符")
    screen, origin = capture(window)
    crop = screen
    if region:
        if len(region) != 4:
            raise ChannelError("region 需要 [left, top, width, height]")
        left, top, width, height = region
        crop = screen.crop((left, top, left + width, top + height))
    d = template_dir(channel)
    path = d / f"{name}.png"
    crop.save(path, "PNG")
    meta = {"channel": channel, "name": name, "window": window, "region": region}
    (d / f"{name}.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"path": str(path), "size": crop.size, "window_origin": origin}


def click_at(x: int, y: int) -> None:
    ctypes.windll.user32.SetCursorPos(int(x), int(y))
    time.sleep(0.05)
    ctypes.windll.user32.mouse_event(0x0002, 0, 0, 0, 0)  # LEFTDOWN
    ctypes.windll.user32.mouse_event(0x0004, 0, 0, 0, 0)  # LEFTUP


def window_pid(title: str) -> int:
    import win32process

    hwnd = _find_window(title)
    if not hwnd:
        return 0
    try:
        return win32process.GetWindowThreadProcessId(hwnd)[0]
    except Exception:  # noqa: BLE001
        return 0


def activate_window(title: str) -> bool:
    """把匹配标题的窗口置前（Alt 解锁 + SetForegroundWindow）。"""
    import win32api
    import win32con

    hwnd = _find_window(title)
    if not hwnd:
        return False
    if is_foreground(title):
        return True
    try:
        win32gui.ShowWindow(hwnd, 9)
        win32api.keybd_event(win32con.VK_MENU, 0, 0, 0)
        win32api.keybd_event(win32con.VK_MENU, 0, win32con.KEYEVENTF_KEYUP, 0)
        time.sleep(0.08)
        win32gui.SetForegroundWindow(hwnd)
    except Exception:  # noqa: BLE001
        pass
    time.sleep(0.5)
    return is_foreground(title)


def is_foreground(title: str) -> bool:
    """前台窗口是否属于标题匹配的那个应用（含其渲染子进程）。"""
    import psutil
    import win32process

    pid = window_pid(title)
    if not pid:
        return False
    fg = win32gui.GetForegroundWindow()
    if not fg:
        return False
    try:
        fg_pid = win32process.GetWindowThreadProcessId(fg)[0]
    except Exception:  # noqa: BLE001
        return False
    if fg_pid == pid:
        return True
    # 微信 4.x 是多进程，前台可能是它的渲染子进程
    try:
        proc = psutil.Process(fg_pid)
        for _ in range(4):
            proc = proc.parent()
            if proc is None:
                break
            if proc.pid == pid:
                return True
    except Exception:  # noqa: BLE001
        return False
    return False
