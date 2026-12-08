"""Weixin 4.x 的底层自动化：窗口/键盘/剪贴板/OCR。

4.x 不暴露 UIA 控件树，所以不用控件，走「键盘输入 + 截图 OCR 定位」。
"""

from __future__ import annotations

import asyncio
import ctypes
import os
import re
import time
from typing import Any

import pyperclip
import win32gui
from PIL import ImageGrab

try:  # 可选：没有 winrt 时 OCR 不可用，只是不能校验/定位
    from winrt.windows.graphics.imaging import BitmapDecoder
    from winrt.windows.media.ocr import OcrEngine
    from winrt.windows.storage.streams import DataWriter, InMemoryRandomAccessStream

    _HAS_OCR = True
except Exception:  # noqa: BLE001
    _HAS_OCR = False

try:
    from uiautomation import SendKeys
except Exception:  # noqa: BLE001
    try:
        from wxauto.uiautomation import SendKeys
    except Exception:  # noqa: BLE001

        def SendKeys(keys, waitTime=0):  # type: ignore[misc]
            raise RuntimeError("uiautomation 不可用，无法发送按键")


WINDOW_TITLE = "微信"
WINDOW_CLASS_PREFIX = "Qt"

_engine = None

try:  # 坐标要按物理像素，避免 DPI 虚拟化导致点击偏移
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:  # noqa: BLE001
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:  # noqa: BLE001
        pass


def has_ocr() -> bool:
    return _HAS_OCR


# ---------------------------------------------------------------- 窗口


def find_all() -> list[int]:
    hits: list[int] = []

    def _enum(hwnd, _):
        cls = win32gui.GetClassName(hwnd)
        title = win32gui.GetWindowText(hwnd)
        if cls.startswith(WINDOW_CLASS_PREFIX) and title in (WINDOW_TITLE, "Weixin"):
            hits.append(hwnd)

    win32gui.EnumWindows(_enum, None)
    return hits


def find_window() -> int | None:
    for hwnd in find_all():
        if win32gui.IsWindowVisible(hwnd):
            return hwnd
    return None


def ensure_window() -> int | None:
    """返回可见主窗口；若在托盘/最小化，先恢复再返回。"""
    hwnd = find_window()
    if hwnd:
        if win32gui.IsIconic(hwnd):
            win32gui.ShowWindow(hwnd, 9)
            time.sleep(0.4)
        return hwnd
    for cand in find_all():
        try:
            win32gui.ShowWindow(cand, 9)
        except Exception:  # noqa: BLE001
            continue
        time.sleep(0.5)
        if win32gui.IsWindowVisible(cand):
            return cand
    return None


def focus(hwnd: int) -> bool:
    win32gui.ShowWindow(hwnd, 9)
    try:
        win32gui.SetForegroundWindow(hwnd)
    except Exception:  # noqa: BLE001
        pass
    time.sleep(0.4)
    return win32gui.GetForegroundWindow() == hwnd


def rect(hwnd: int) -> tuple[int, int, int, int]:
    return win32gui.GetWindowRect(hwnd)


def capture(hwnd: int):
    """截窗口，返回 (image, origin)。空白/错位时重试。"""
    r = rect(hwnd)
    img = None
    for _ in range(3):
        img = ImageGrab.grab(bbox=r, all_screens=True)
        if _not_blank(img):
            break
        time.sleep(0.3)
        hwnd = ensure_window() or hwnd
        r = rect(hwnd)
    return img, (r[0], r[1])


def _not_blank(img) -> bool:
    try:
        extrema = img.convert("L").getextrema()
        return extrema[1] - extrema[0] > 20
    except Exception:  # noqa: BLE001
        return True


# ---------------------------------------------------------------- 键盘


def send_keys(keys: str, wait: float = 0.2) -> None:
    SendKeys(keys, waitTime=wait)


def paste_text(text: str) -> None:
    pyperclip.copy(text)
    time.sleep(0.1)
    send_keys("{Ctrl}v", 0.2)


def click(x: int, y: int) -> None:
    ctypes.windll.user32.SetCursorPos(int(x), int(y))
    time.sleep(0.08)
    ctypes.windll.user32.mouse_event(0x0002, 0, 0, 0, 0)
    ctypes.windll.user32.mouse_event(0x0004, 0, 0, 0, 0)


def set_clipboard_files(paths: list[str]) -> None:
    """CF_HDROP 剪贴板（粘贴文件）。"""
    import win32clipboard

    files = ("\0".join(paths)).replace("/", "\\")
    data = files.encode("U16")[2:] + b"\0\0"
    meta = b"\x14\x00\x00\x00" + b"\x00" * 16 + b"\x01\x00\x00\x00" + b"\x00" * 4
    for _ in range(50):
        try:
            win32clipboard.OpenClipboard()
            win32clipboard.EmptyClipboard()
            win32clipboard.SetClipboardData(win32clipboard.CF_HDROP, meta + data)
            break
        except Exception:  # noqa: BLE001
            time.sleep(0.05)
        finally:
            try:
                win32clipboard.CloseClipboard()
            except Exception:  # noqa: BLE001
                pass


# ---------------------------------------------------------------- OCR


def _norm(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def ocr(img) -> list[dict[str, Any]]:
    """返回 [{text, norm, x, y, w, h}]（按行），坐标为图片像素。"""
    if not _HAS_OCR:
        return []
    return asyncio.run(_ocr(img))


async def _ocr(img) -> list[dict[str, Any]]:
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
    out = []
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
                "norm": _norm(line.text),
                "x": int(left),
                "y": int(top),
                "w": int(right - left),
                "h": int(bottom - top),
            }
        )
    return out


def find_lines(lines: list[dict[str, Any]], target: str) -> list[dict[str, Any]]:
    """归一化后按整行包含匹配。"""
    t = _norm(target)
    return [x for x in lines if t and t in x["norm"]]


def ocr_text(img) -> str:
    return "".join(x["norm"] for x in ocr(img))
