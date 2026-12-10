"""微信自动化核心（CLI 与 MCP 共用）。

- 只有本模块直接接触 wxauto / UIAutomation
- 进程内 threading 锁 + 跨进程文件锁，保证同一时间只有一个调用在驱动微信
- 所有 wxauto 的 print 都被吞掉（调试时设 WECHAT_DEBUG=1 转到 stderr）
"""

from __future__ import annotations

import io
import json
import msvcrt
import os
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from typing import Any

import win32gui

WECHAT_CLASS = "WeChatMainWndForPC"
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp"}


class WechatError(RuntimeError):
    """微信自动化失败（连接、找不到会话、发送未确认等）。"""


_lock = threading.RLock()
_wx: Any = None


# ---------------------------------------------------------------- 基础设施


@contextmanager
def _quiet():
    """吞掉 wxauto 的 print，避免污染 MCP 的 stdout；WECHAT_DEBUG=1 时转 stderr。"""
    old = sys.stdout
    sink = sys.stderr if os.environ.get("WECHAT_DEBUG") else io.StringIO()
    sys.stdout = sink
    try:
        yield
    finally:
        sys.stdout = old


class _FileLock:
    """跨进程互斥：CLI 与 MCP 可能同时调用，UI 自动化不能并发。"""

    def __init__(self, timeout: float = 90.0):
        folder = os.path.join(tempfile.gettempdir(), "wechat-mcp")
        os.makedirs(folder, exist_ok=True)
        self.path = os.path.join(folder, "wechat.lock")
        self.timeout = timeout
        self._fh = None

    def __enter__(self):
        self._fh = open(self.path, "a+b")
        self._fh.seek(0)
        deadline = time.time() + self.timeout
        while True:
            try:
                msvcrt.locking(self._fh.fileno(), msvcrt.LK_NBLCK, 1)
                return self
            except OSError:
                if time.time() > deadline:
                    self._fh.close()
                    raise WechatError(
                        "微信自动化忙碌：等待锁超时（有另一个 CLI/MCP 调用正在操作微信）"
                    ) from None
                time.sleep(0.2)

    def __exit__(self, *exc):
        try:
            msvcrt.locking(self._fh.fileno(), msvcrt.LK_UNLCK, 1)
        finally:
            self._fh.close()
        return False


def _co_init() -> None:
    """按线程初始化 COM（MCP 的工具调用可能跑在子线程）。"""
    try:
        import ctypes

        ctypes.windll.ole32.CoInitializeEx(None, 0x2)  # APARTMENTTHREADED
    except Exception:  # noqa: BLE001
        pass


@contextmanager
def operation(timeout: float = 90.0):
    _co_init()
    with _lock:
        with _FileLock(timeout):
            yield


def _get_wx():
    global _wx
    if _wx is not None:
        return _wx
    try:
        from wxauto import WeChat

        with _quiet():
            _wx = WeChat()
        return _wx
    except Exception as exc:  # noqa: BLE001
        _wx = None
        raise WechatError(
            "无法连接微信客户端。请确认：1) PC 微信已启动并登录；"
            "2) 微信窗口没有被最小化到托盘（右键托盘图标可恢复）；"
            f"3) 微信版本为 3.9.x。原始错误：{str(exc) or exc.__class__.__name__}"
        ) from exc


def _reset():
    global _wx
    _wx = None


def _hwnd() -> int | None:
    return win32gui.FindWindow(WECHAT_CLASS, None) or None


def _current_chat(wx) -> str | None:
    try:
        return wx.CurrentChat()
    except Exception:  # noqa: BLE001
        return None


def _wait_chat(wx, who: str, timeout: float = 5.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if _current_chat(wx) == who:
            return True
        time.sleep(0.25)
    return False


# ---------------------------------------------------------------- 会话操作


def _close_search_window() -> None:
    """关掉 3.9.12 的「搜聊天记录」独立窗口（FTSMsgSearchWnd），否则会话列表被覆盖。"""
    hwnd = win32gui.FindWindow("FTSMsgSearchWnd", None)
    if not hwnd:
        return
    try:
        import win32con

        win32gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
        time.sleep(0.6)
    except Exception:  # noqa: BLE001
        pass


def _clear_search(wx) -> None:
    try:
        wx.B_Search.SendKeys("{Ctrl}a", waitTime=0.1)
        wx.B_Search.SendKeys("{Delete}", waitTime=0.1)
        wx.UiaAPI.SendKeys("{Esc}")
    except Exception:  # noqa: BLE001
        pass


def _vision():
    """懒加载 msg_mcp.vision（避免与渠道包循环导入）；未安装时返回 None。"""
    try:
        from msg_mcp import vision  # noqa: PLC0415

        return vision
    except Exception:  # noqa: BLE001
        return None


def _control_rect(control) -> tuple[int, int, int, int] | None:
    try:
        r = control.BoundingRectangle
        return (r.left, r.top, r.right - r.left, r.bottom - r.top)
    except Exception:  # noqa: BLE001
        return None


def _save_sample_from_screen(name: str, rect) -> None:
    """UIA 正常时顺手存一张样本，供以后 UIA 失效时兜底（只存一次）。"""
    v = _vision()
    if not v or not rect or rect[2] < 8 or rect[3] < 8:
        return
    try:
        d = v.template_dir("wechat")
        path = d / f"{name}.png"
        if path.exists():
            return
        img, origin = v.capture("")
        x, y = rect[0] - origin[0], rect[1] - origin[1]
        crop = img.crop((x, y, x + rect[2], y + rect[3]))
        crop.save(path, "PNG")
    except Exception:  # noqa: BLE001
        pass


def _vision_click(name: str, window: str = "微信") -> bool:
    v = _vision()
    if not v:
        return False
    try:
        r = v.find("wechat", name, window, 0.9)
        if not r.get("found"):
            return False
        x, y = r["matches"][0]["screen_center"]
        v.click_at(x, y)
        return True
    except Exception:  # noqa: BLE001
        return False


def _search_open(wx, who: str) -> bool:
    """用左上角「搜索」框定位并打开会话（主路径）。"""
    try:
        if not wx.B_Search.Exists(0.5):
            # UIA 找不到搜索框 -> 本地样本兜底（不联网、不调 LLM）
            if not _vision_click("search_box"):
                return False
            wx.UiaAPI.SendKeys("{Ctrl}a", waitTime=0.1)
            wx.UiaAPI.SendKeys(who, waitTime=1.2)
            time.sleep(0.7)
            item = wx.SessionBox.ListItemControl(Name=who)
            if not item.Exists(3):
                return False
            item.Click(simulateMove=False)
            return _wait_chat(wx, who, 6)

        _save_sample_from_screen("search_box", _control_rect(wx.B_Search))
        wx.B_Search.Click(simulateMove=False)
        wx.B_Search.SendKeys("{Ctrl}a", waitTime=0.1)
        wx.B_Search.SendKeys(who, waitTime=1.2)
        time.sleep(0.6)
        item = wx.SessionBox.ListItemControl(Name=who)
        if not item.Exists(3):
            return False
        item.Click(simulateMove=False)
        return _wait_chat(wx, who, 6)
    except Exception:  # noqa: BLE001
        return False


def _open_chat(wx, who: str) -> str:
    who = (who or "").strip()
    if not who:
        raise WechatError("联系人/群名不能为空")

    wx._show()  # noqa: SLF001 - 恢复并置前窗口
    _close_search_window()
    try:
        wx.SwitchToChat()  # 确保停在聊天页，否则左上角搜索框不是会话搜索
    except Exception:  # noqa: BLE001
        pass

    if _current_chat(wx) == who:
        return who

    # 主路径：左上角搜索框（明确指定收件人时优先搜索，避免同名/列表顺序问题）
    if _search_open(wx, who):
        _clear_search(wx)
        return who
    _clear_search(wx)

    # 兜底：会话列表里已存在时直接点击
    try:
        sessions = wx.GetSessionList(True)
    except Exception:  # noqa: BLE001
        sessions = {}
    if who in sessions:
        wx.SessionBox.ListItemControl(Name=who).Click(simulateMove=False)
        if _wait_chat(wx, who, 3):
            return who

    raise WechatError(
        f"未找到会话「{who}」。请确认备注名/群名完全一致，"
        "或先在微信里手动打开一次该聊天。"
    )


def _recent(wx, limit: int) -> list[dict[str, Any]]:
    msgs = wx.GetAllMessage() or []
    out = []
    for m in msgs[-limit:]:
        item = {
            "type": getattr(m, "type", type(m).__name__),
            "sender": getattr(m, "sender", ""),
            "content": getattr(m, "content", ""),
        }
        t = getattr(m, "time", None)
        if t is not None:
            item["time"] = str(t)
        out.append(item)
    return out


def _confirm_text(wx, expect: str, timeout: float = 6.0) -> tuple[bool, str]:
    deadline = time.time() + timeout
    last = ""
    while time.time() < deadline:
        msgs = wx.GetAllMessage() or []
        if msgs:
            last = str(getattr(msgs[-1], "content", "") or "")
            if expect.strip() and expect.strip() in last:
                return True, last
        time.sleep(0.4)
    return False, last


def _confirm_image(wx, timeout: float = 8.0) -> tuple[bool, str]:
    deadline = time.time() + timeout
    last = ""
    while time.time() < deadline:
        msgs = wx.GetAllMessage() or []
        if msgs:
            last = str(getattr(msgs[-1], "content", "") or "")
            if last.startswith("[图片]"):
                return True, last
        time.sleep(0.4)
    return False, last


# ---------------------------------------------------------------- 公共能力


def status() -> dict[str, Any]:
    try:
        with operation():
            wx = _get_wx()
            with _quiet():
                hwnd = _hwnd()
                sessions = list(wx.GetSessionList().keys())
                return {
                    "ok": True,
                    "window_visible": bool(hwnd and win32gui.IsWindowVisible(hwnd)),
                    "window_minimized": bool(hwnd and win32gui.IsIconic(hwnd)),
                    "current_chat": _current_chat(wx),
                    "session_count": len(sessions),
                    "sessions": sessions[:20],
                }
    except WechatError as exc:
        return {"ok": False, "error": str(exc)}


def sessions(limit: int = 30) -> list[dict[str, Any]]:
    with operation():
        wx = _get_wx()
        with _quiet():
            items = list(wx.GetSessionList().items())[: max(1, limit)]
        return [{"name": n, "unread": c} for n, c in items]


def read(contact: str = "", limit: int = 10) -> dict[str, Any]:
    with operation():
        wx = _get_wx()
        with _quiet():
            if (contact or "").strip():
                _open_chat(wx, contact)
            chat = _current_chat(wx)
            msgs = _recent(wx, max(1, min(limit, 100)))
        return {"chat": chat, "count": len(msgs), "messages": msgs}


def send_text(contact: str, message: str, at: list[str] | None = None) -> dict[str, Any]:
    if not message or not message.strip():
        raise WechatError("消息内容不能为空")
    with operation():
        wx = _get_wx()
        try:
            with _quiet():
                target = _open_chat(wx, contact)
                wx.SendMsg(message, at=at)
                ok, last = _confirm_text(wx, message)
        except WechatError:
            _reset()
            raise
        except Exception as exc:  # noqa: BLE001
            _reset()
            raise WechatError(f"发送失败：{exc}") from exc
        if not ok:
            raise WechatError(
                f"消息可能未发出：目标会话「{target}」，最后一条消息是 {last!r}。请到微信确认。"
            )
        return {"target": target, "message": message}


def send_image(contact: str, image: str, caption: str = "") -> dict[str, Any]:
    path = _resolve_image(image)
    with operation():
        wx = _get_wx()
        try:
            with _quiet():
                target = _open_chat(wx, contact)
                from wxauto.utils import SetClipboardFiles

                edit = wx.ChatBox.EditControl(searchDepth=10)
                edit.Click(simulateMove=False)
                time.sleep(0.3)
                SetClipboardFiles([path])
                time.sleep(0.2)
                edit.SendKeys("{Ctrl}v")
                time.sleep(1.2)
                edit.SendKeys("{Enter}")
                time.sleep(1.0)
                ok, last = _confirm_image(wx)
                if caption.strip():
                    wx.SendMsg(caption)
        except WechatError:
            _reset()
            raise
        except Exception as exc:  # noqa: BLE001
            _reset()
            raise WechatError(f"发送图片失败：{exc}") from exc
        if not ok:
            raise WechatError(
                f"图片可能未发出：目标「{target}」，最后一条消息 {last!r}。请到微信确认。"
            )
        return {"target": target, "path": path, "caption": caption}


def send_file(contact: str, files: str | list[str]) -> dict[str, Any]:
    paths = [files] if isinstance(files, str) else list(files)
    paths = [os.path.abspath(p) for p in paths]
    missing = [p for p in paths if not os.path.isfile(p)]
    if missing:
        raise WechatError(f"文件不存在：{missing}")
    with operation():
        wx = _get_wx()
        try:
            with _quiet():
                target = _open_chat(wx, contact)
                wx.SendFiles(paths if len(paths) > 1 else paths[0])
                time.sleep(1.0)
                msgs = wx.GetAllMessage() or []
                last = str(getattr(msgs[-1], "content", "") or "") if msgs else ""
        except WechatError:
            _reset()
            raise
        except Exception as exc:  # noqa: BLE001
            _reset()
            raise WechatError(f"发送文件失败：{exc}") from exc
        return {"target": target, "files": paths, "last_message": last}


def capture(window_title: str = "", all_screens: bool = True) -> str:
    """截屏返回 png 路径（不发送）。"""
    return _capture(window_title, all_screens)


def send_screenshot(
    contact: str,
    caption: str = "",
    window_title: str = "",
    all_screens: bool = True,
    delay: int = 0,
) -> dict[str, Any]:
    if delay and delay > 0:
        time.sleep(min(delay, 30))
    path = _capture(window_title, all_screens)
    result = send_image(contact, path, caption)
    result["screenshot"] = path
    return result


# ---------------------------------------------------------------- 图片/截图


def _resolve_image(source: str) -> str:
    source = (source or "").strip().strip('"')
    if not source:
        raise WechatError("图片路径不能为空")
    if source.lower().startswith(("http://", "https://")):
        import urllib.request
        import uuid

        req = urllib.request.Request(source, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            ctype = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            data = resp.read(30 * 1024 * 1024)
        ext = os.path.splitext(source.split("?")[0])[1].lower()
        if ext not in IMAGE_EXTS:
            ext = {
                "image/png": ".png",
                "image/jpeg": ".jpg",
                "image/gif": ".gif",
                "image/bmp": ".bmp",
                "image/webp": ".webp",
            }.get(ctype, ".png")
        folder = _temp_dir()
        path = os.path.join(folder, f"dl_{uuid.uuid4().hex}{ext}")
        with open(path, "wb") as fh:
            fh.write(data)
        return path

    path = os.path.abspath(source)
    if not os.path.isfile(path):
        raise WechatError(f"图片不存在：{path}")
    if os.path.splitext(path)[1].lower() not in IMAGE_EXTS:
        raise WechatError(
            f"不支持的图片格式：{path}（支持 {'/'.join(sorted(IMAGE_EXTS))}）"
        )
    return path


def _temp_dir() -> str:
    folder = os.path.join(tempfile.gettempdir(), "wechat-mcp")
    os.makedirs(folder, exist_ok=True)
    return folder


def _capture(window_title: str = "", all_screens: bool = True) -> str:
    import uuid

    from PIL import ImageGrab

    path = os.path.join(
        _temp_dir(), f"shot_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}.png"
    )

    if (window_title or "").strip():
        hwnd = _find_window(window_title.strip())
        try:
            win32gui.ShowWindow(hwnd, 9)  # SW_RESTORE
            win32gui.SetForegroundWindow(hwnd)
        except Exception:  # noqa: BLE001
            pass
        time.sleep(0.5)
        left, top, right, bottom = win32gui.GetWindowRect(hwnd)
        img = _print_window(hwnd, right - left, bottom - top)
        if img is None:
            img = ImageGrab.grab(bbox=(left, top, right, bottom))
    else:
        img = ImageGrab.grab(all_screens=all_screens)

    img.save(path, "PNG")
    return path


def _find_window(title: str) -> int:
    matches: list[tuple[int, str]] = []

    def _enum(hwnd, _):
        if not win32gui.IsWindowVisible(hwnd):
            return
        text = win32gui.GetWindowText(hwnd)
        if text and title.lower() in text.lower():
            matches.append((hwnd, text))

    win32gui.EnumWindows(_enum, None)
    if not matches:
        raise WechatError(f"未找到标题包含「{title}」的窗口")
    return matches[0][0]


def _print_window(hwnd: int, width: int, height: int):
    try:
        import win32ui
        from PIL import Image

        hwnd_dc = win32gui.GetWindowDC(hwnd)
        mfc_dc = win32ui.CreateDCFromHandle(hwnd_dc)
        save_dc = mfc_dc.CreateCompatibleDC()
        bitmap = win32ui.CreateBitmap()
        bitmap.CreateCompatibleBitmap(mfc_dc, width, height)
        save_dc.SelectObject(bitmap)
        ok = win32gui.PrintWindow(hwnd, save_dc.GetSafeHdc(), 2)
        bmpinfo = bitmap.GetInfo()
        bmpstr = bitmap.GetBitmapBits(True)
        img = Image.frombuffer(
            "RGB", (bmpinfo["bmWidth"], bmpinfo["bmHeight"]), bmpstr, "raw", "BGRX", 0, 1
        )
        win32gui.DeleteObject(bitmap.GetHandle())
        save_dc.DeleteDC()
        mfc_dc.DeleteDC()
        win32gui.ReleaseDC(hwnd, hwnd_dc)
        if not ok or img.size == (0, 0):
            return None
        return img
    except Exception:  # noqa: BLE001
        return None


def dumps(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2)
