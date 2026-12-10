"""核心：窗口枚举、抓屏、OCR、焦点守卫、点击/输入。"""

from __future__ import annotations

import asyncio
import ctypes
import importlib
import os
import re
import time
from typing import Any

import win32gui
import win32process
from PIL import Image, ImageGrab

try:  # DPI 感知：否则坐标会被虚拟化
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:  # noqa: BLE001
    pass

try:
    from winrt.windows.graphics.imaging import BitmapDecoder
    from winrt.windows.media.ocr import OcrEngine
    from winrt.windows.storage.streams import DataWriter, InMemoryRandomAccessStream

    HAS_OCR = True
except Exception:  # noqa: BLE001
    HAS_OCR = False

_engine = None


class DeskError(RuntimeError):
    pass


# ---------------------------------------------------------------- 窗口


def _proc_name(pid: int) -> str:
    try:
        import psutil

        return psutil.Process(pid).name()
    except Exception:  # noqa: BLE001
        return ""


def windows(only_visible: bool = True) -> list[dict[str, Any]]:
    fg = win32gui.GetForegroundWindow()
    out: list[dict[str, Any]] = []

    def _enum(hwnd, _):
        if only_visible and not win32gui.IsWindowVisible(hwnd):
            return
        title = win32gui.GetWindowText(hwnd)
        if not title.strip():
            return
        try:
            pid = win32process.GetWindowThreadProcessId(hwnd)[0]
        except Exception:  # noqa: BLE001
            pid = 0
        out.append(
            {
                "hwnd": hwnd,
                "title": title,
                "class": win32gui.GetClassName(hwnd),
                "rect": list(win32gui.GetWindowRect(hwnd)),
                "pid": pid,
                "process": _proc_name(pid),
                "focused": hwnd == fg,
                "minimized": bool(win32gui.IsIconic(hwnd)),
            }
        )

    win32gui.EnumWindows(_enum, None)
    return out


def find_window(title: str) -> dict[str, Any] | None:
    cands = [w for w in windows() if title.lower() in w["title"].lower()]
    if not cands:
        return None
    # 排除托盘/辅助小窗（237x39 这类）
    big = [
        w
        for w in cands
        if (w["rect"][2] - w["rect"][0]) >= 200 and (w["rect"][3] - w["rect"][1]) >= 100
    ]
    if big:
        cands = big
    for w in cands:
        if w["title"] == title:
            return w
    for w in cands:
        if w["class"].startswith("Qt"):
            return w
    return max(cands, key=lambda w: (w["rect"][2] - w["rect"][0]) * (w["rect"][3] - w["rect"][1]))


def foreground_window() -> dict[str, Any] | None:
    hwnd = win32gui.GetForegroundWindow()
    if not hwnd:
        return None
    for w in windows():
        if w["hwnd"] == hwnd:
            return w
    return None


def is_foreground(win: dict[str, Any]) -> bool:
    fg = foreground_window()
    if not fg:
        return False
    if fg["hwnd"] == win["hwnd"]:
        return True
    if fg["pid"] and win["pid"] and fg["pid"] == win["pid"]:
        return True
    if fg["pid"] and win["pid"]:
        try:
            import psutil

            proc = psutil.Process(fg["pid"])
            for _ in range(4):
                proc = proc.parent()
                if proc is None:
                    break
                if proc.pid == win["pid"]:
                    return True
        except Exception:  # noqa: BLE001
            pass
    if fg.get("process") and win.get("process"):
        return fg["process"].lower() == win["process"].lower()
    return False


# ---------------------------------------------------------------- 抓屏


def _print_window(hwnd: int, width: int, height: int):
    """抓被遮挡窗口（PrintWindow），失败返回 None。"""
    try:
        import win32ui

        hwnd_dc = win32gui.GetWindowDC(hwnd)
        mfc = win32ui.CreateDCFromHandle(hwnd_dc)
        dc = mfc.CreateCompatibleDC()
        bmp = win32ui.CreateBitmap()
        bmp.CreateCompatibleBitmap(mfc, width, height)
        dc.SelectObject(bmp)
        ok = ctypes.windll.user32.PrintWindow(hwnd, dc.GetSafeHdc(), 2)
        info = bmp.GetInfo()
        bits = bmp.GetBitmapBits(True)
        img = Image.frombuffer("RGB", (info["bmWidth"], info["bmHeight"]), bits, "raw", "BGRX", 0, 1)
        win32gui.DeleteObject(bmp.GetHandle())
        dc.DeleteDC()
        mfc.DeleteDC()
        win32gui.ReleaseDC(hwnd, hwnd_dc)
        if not ok or img.size == (0, 0):
            return None
        extrema = img.convert("L").getextrema()
        return img if extrema[1] - extrema[0] > 10 else None
    except Exception:  # noqa: BLE001
        return None


def capture(window: str = "") -> tuple[Any, tuple[int, int]]:
    if window.strip():
        win = find_window(window.strip())
        if not win:
            raise DeskError(f"未找到标题包含「{window}」的窗口")
        left, top, right, bottom = win["rect"]
        width, height = right - left, bottom - top
        img = _print_window(win["hwnd"], width, height)
        if img is None:
            try:
                win32gui.ShowWindow(win["hwnd"], 9)
            except Exception:  # noqa: BLE001
                pass
            time.sleep(0.3)
            img = ImageGrab.grab(bbox=(left, top, right, bottom), all_screens=True)
        return img, (left, top)
    return ImageGrab.grab(all_screens=True), (0, 0)


# ---------------------------------------------------------------- OCR


def norm(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


async def _ocr_async(img) -> list[dict[str, Any]]:
    global _engine

    import io

    buf = io.BytesIO()
    img.save(buf, "PNG")
    stream = InMemoryRandomAccessStream()
    writer = DataWriter(stream.get_output_stream_at(0))
    writer.write_bytes(buf.getvalue())
    await writer.store_async()
    await writer.flush_async()
    stream.seek(0)

    decoder = await BitmapDecoder.create_async(stream)
    bitmap = await decoder.get_software_bitmap_async()
    if _engine is None:
        _engine = OcrEngine.try_create_from_user_profile_languages()
    if _engine is None:
        return []
    result = await _engine.recognize_async(bitmap)

    out: list[dict[str, Any]] = []
    for line in result.lines:
        rects = [w.bounding_rect for w in line.words]
        if not rects:
            continue
        left = min(r.x for r in rects)
        top = min(r.y for r in rects)
        right = max(r.x + r.width for r in rects)
        bottom = max(r.y + r.height for r in rects)
        out.append(
            {
                "text": line.text,
                "norm": norm(line.text),
                "x": int(left),
                "y": int(top),
                "w": int(right - left),
                "h": int(bottom - top),
            }
        )
    return out


def ocr(img) -> list[dict[str, Any]]:
    if not HAS_OCR:
        return []
    return asyncio.run(_ocr_async(img))


def snapshot(
    window: str = "",
    with_ocr: bool = True,
    screenshot_path: str = "",
    crop: list[int] | None = None,
    scale: int = 1,
) -> dict[str, Any]:
    img, origin = capture(window)
    ox, oy = origin
    if crop:
        left, top, width, height = crop
        img = img.crop((left, top, left + width, top + height))
        ox += left
        oy += top
    if scale and scale > 1:
        img = img.resize((img.width * scale, img.height * scale), Image.LANCZOS)

    data: dict[str, Any] = {
        "screen": {"size": list(img.size), "origin": [ox, oy], "scale": scale},
        "focused": (foreground_window() or {}).get("title"),
        "windows": [
            {k: w[k] for k in ("title", "class", "rect", "pid", "process", "focused", "minimized")}
            for w in windows()
        ],
        "ocr_available": HAS_OCR,
    }
    if with_ocr:
        lines = ocr(img)
        for line in lines:
            line["screen_x"] = ox + line["x"] // scale
            line["screen_y"] = oy + line["y"] // scale
        data["text"] = lines
    if screenshot_path:
        img.save(screenshot_path, "PNG")
        data["screenshot"] = os.path.abspath(screenshot_path)
    return data


# ---------------------------------------------------------------- 文字匹配


def _common(a: str, b: str) -> int:
    n = 0
    for x, y in zip(a, b):
        if x != y:
            break
        n += 1
    return n


def find_text(lines: list[dict[str, Any]], query: str, limit: int = 5) -> list[dict[str, Any]]:
    q = norm(query)
    if not q:
        return []
    scored = []
    for line in lines:
        n = line["norm"]
        if not n:
            continue
        if n == q:
            score = 100
        elif q in n:
            score = 85
        elif n in q:
            score = 70
        else:
            score = int(_common(q, n) / max(1, len(q)) * 40)
        if score >= 40:
            scored.append({**line, "score": score})
    scored.sort(key=lambda x: (-x["score"], x["y"], x["x"]))
    return scored[:limit]


# ---------------------------------------------------------------- 操作


def click_at(x: int, y: int) -> None:
    ctypes.windll.user32.SetCursorPos(int(x), int(y))
    time.sleep(0.06)
    ctypes.windll.user32.mouse_event(0x0002, 0, 0, 0, 0)
    ctypes.windll.user32.mouse_event(0x0004, 0, 0, 0, 0)


def _send_keys(keys: str, wait: float = 0.2) -> None:
    try:
        ctypes.windll.ole32.CoInitializeEx(None, 0x2)
    except Exception:  # noqa: BLE001
        pass
    uia = importlib.import_module("uiautomation")
    uia.SendKeys(keys, waitTime=wait)


def type_text(win: dict[str, Any], text: str, submit: bool = False) -> None:
    if not is_foreground(win):
        raise DeskError(f"「{win['title']}」不在前台，拒绝输入")
    import pyperclip

    pyperclip.copy(text)
    time.sleep(0.12)
    if not is_foreground(win):
        raise DeskError("粘贴前焦点丢失，已中止")
    _send_keys("{Ctrl}v", 0.2)
    if submit:
        _send_keys("{Enter}", 0.2)
