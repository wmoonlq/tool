"""Weixin 4.x 渠道：Ctrl+F + OCR 定位，不依赖 UIA 控件。"""

from __future__ import annotations

import os
import time

from msg_mcp.types import ChannelError
from msg_mcp.channels.wechat4 import w4


def _clean_prefix(s: str) -> str:
    """去掉 OCR 在行首误识别的图标字符（0/Q/符号等）。"""
    import re

    return re.sub(r"^[^\u4e00-\u9fff]+", "", s or "")


def _common_prefix(a: str, b: str) -> int:
    n = 0
    for x, y in zip(a, b):
        if x != y:
            break
        n += 1
    return n


def pick_chat_row(lines: list[dict], to: str, min_prefix: int = 3):
    """在会话列表里按前缀匹配（列表宽度有限，名字常被截断）。"""
    target = w4._norm(to)
    best = None
    best_score = 0
    for x in lines:
        score = _common_prefix(target, _clean_prefix(x["norm"]))
        if score >= min_prefix and score > best_score:
            best, best_score = x, score
    return best


def pick_target(lines: list[dict], to: str):
    """从 OCR 行里选目标会话：优先「功能」区，其次最靠下的匹配。"""
    hits = w4.find_lines(lines, to)
    if not hits:
        return None
    func = [x for x in lines if x["norm"] == "功能"]
    if func:
        fy = min(x["y"] for x in func)
        below = [h for h in hits if h["y"] > fy]
        if below:
            hits = below
    return max(hits, key=lambda x: x["y"])


class Wechat4Channel:
    name = "wechat4"
    description = "Weixin 4.x（4.2+；Ctrl+F + 本地 OCR 定位，无 UIA 控件）"

    def window_hint(self) -> str:
        return "微信"

    def _hwnd(self) -> int:
        hwnd = w4.ensure_window()
        if not hwnd:
            raise ChannelError("未找到微信主窗口（Weixin 4.x）")
        return hwnd

    def status(self):
        hwnd = w4.ensure_window()
        return {"ok": bool(hwnd), "hwnd": hwnd, "ocr": w4.has_ocr(), "engine": "wechat4"}

    def _verify_title(self, hwnd: int, to: str) -> bool:
        img, _ = w4.capture(hwnd)
        title = img.crop((int(img.width * 0.35), 0, img.width, int(img.height * 0.10)))
        return w4._norm(to) in w4.ocr_text(title)

    def _open_chat(self, to: str) -> int:
        if not w4.has_ocr():
            raise ChannelError("OCR 不可用（缺 winrt 依赖），无法可靠定位会话")
        hwnd = self._hwnd()
        if not w4.activate(hwnd):
            raise ChannelError("微信窗口无法获得焦点（请先手动点一下微信再重试）")
        hwnd = w4.ensure_window() or hwnd

        # 1) 先在会话列表里按前缀点（窗口窄，名字常被截断）
        img, origin = w4.capture(hwnd)
        lines = w4.ocr(img.crop((0, 0, int(img.width * 0.45), img.height)))
        row = pick_chat_row(lines, to)
        if row is not None:
            w4.click(
                origin[0] + row["x"] + row["w"] // 2,
                origin[1] + row["y"] + row["h"] // 2,
            )
            time.sleep(1.0)
            if self._verify_title(hwnd, to):
                return hwnd

        # 2) 会话列表没有 -> 点搜索图标再输入
        left, top, right, bottom = w4.rect(hwnd)
        w4.click(left + int((right - left) * 0.28), top + int((bottom - top) * 0.088))
        time.sleep(0.6)
        if not w4.is_focused(hwnd):
            raise ChannelError("点击搜索后焦点不在微信，已中止")
        w4.paste_text(to, require_focus=hwnd)
        time.sleep(1.0)

        img, origin = w4.capture(hwnd)
        lines = w4.ocr(img.crop((0, 0, int(img.width * 0.45), img.height)))
        target = pick_chat_row(lines, to) or pick_target(lines, to)
        if target is None:
            raise ChannelError(f"搜索不到会话「{to}」")

        w4.click(
            origin[0] + target["x"] + target["w"] // 2,
            origin[1] + target["y"] + target["h"] // 2,
        )
        time.sleep(1.2)
        if not self._verify_title(hwnd, to):
            raise ChannelError(f"会话校验失败：当前标题不含「{to}」")
        return hwnd

    def _input_point(self, hwnd: int) -> tuple[int, int]:
        left, top, right, bottom = w4.rect(hwnd)
        return left + int((right - left) * 0.62), bottom - int((bottom - top) * 0.10)

    def _focus_input(self, hwnd: int) -> None:
        """点输入框。桌面悬浮窗可能遮挡，换几个点直到焦点回到微信。"""
        left, top, right, bottom = w4.rect(hwnd)
        w, h = right - left, bottom - top
        candidates = [(0.62, 0.90), (0.80, 0.90), (0.90, 0.88), (0.70, 0.86)]
        for rx, ry in candidates:
            w4.click(left + int(w * rx), top + int(h * ry))
            time.sleep(0.35)
            if w4.is_focused(hwnd):
                return
        raise ChannelError("点不到输入框（可能被悬浮窗遮挡），已中止（未发送）")

    def send_text(self, to: str, text: str, at=None, dry_run: bool = False):
        if at:
            raise ChannelError("wechat4 暂不支持 @ 指定成员")
        hwnd = self._open_chat(to)
        if dry_run:
            return {"target": to, "engine": "wechat4", "dry_run": True, "verified": True}
        self._focus_input(hwnd)
        w4.paste_text(text, require_focus=hwnd)
        time.sleep(0.3)
        if not w4.is_focused(hwnd):
            raise ChannelError("发送前焦点丢失，已中止（未发送）")
        w4.send_keys("{Enter}", 0.2)
        time.sleep(1.0)
        return {"target": to, "engine": "wechat4"}

    def send_image(self, to: str, path: str, caption: str = "", dry_run: bool = False):
        hwnd = self._open_chat(to)
        if dry_run:
            return {"target": to, "engine": "wechat4", "dry_run": True, "verified": True}
        self._focus_input(hwnd)
        w4.set_clipboard_files([os.path.abspath(path)])
        w4.send_keys("{Ctrl}v", 0.3)
        time.sleep(1.2)
        if not w4.is_focused(hwnd):
            raise ChannelError("发送前焦点丢失，已中止（未发送）")
        w4.send_keys("{Enter}", 0.2)
        time.sleep(1.0)
        return {"target": to, "engine": "wechat4"}

    def read(self, chat: str = "", limit: int = 10):
        raise ChannelError("wechat4 暂不支持读消息（聊天区 OCR 解析未实现）")


CHANNEL = Wechat4Channel()
