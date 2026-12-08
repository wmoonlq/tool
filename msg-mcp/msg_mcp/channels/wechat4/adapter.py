"""Weixin 4.x 渠道：Ctrl+F + OCR 定位，不依赖 UIA 控件。"""

from __future__ import annotations

import os
import time

from msg_mcp.types import ChannelError
from msg_mcp.channels.wechat4 import w4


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

    def _hwnd(self) -> int:
        hwnd = w4.ensure_window()
        if not hwnd:
            raise ChannelError("未找到微信主窗口（Weixin 4.x）")
        return hwnd

    def status(self):
        hwnd = w4.ensure_window()
        return {"ok": bool(hwnd), "hwnd": hwnd, "ocr": w4.has_ocr(), "engine": "wechat4"}

    def _open_chat(self, to: str) -> int:
        if not w4.has_ocr():
            raise ChannelError("OCR 不可用（缺 winrt 依赖），无法可靠定位会话")
        hwnd = self._hwnd()
        if not w4.focus(hwnd):
            raise ChannelError("微信窗口无法置前（可能被系统锁定），请先手动点一下微信")
        hwnd = w4.ensure_window() or hwnd  # 恢复后句柄可能变化

        w4.send_keys("{Esc}", 0.3)
        w4.send_keys("{Ctrl}f", 0.5)
        w4.paste_text(to)
        time.sleep(1.0)

        img, origin = w4.capture(hwnd)
        panel = img.crop((0, 0, int(img.width * 0.32), img.height))
        lines = w4.ocr(panel)
        target = pick_target(lines, to)
        if target is None:
            raise ChannelError(f"搜索不到会话「{to}」")

        w4.click(
            origin[0] + target["x"] + target["w"] // 2,
            origin[1] + target["y"] + target["h"] // 2,
        )
        time.sleep(1.2)

        # 校验标题：右侧面板顶部
        img, _ = w4.capture(hwnd)
        title = img.crop((int(img.width * 0.33), 0, img.width, int(img.height * 0.10)))
        norm = w4.ocr_text(title)
        if w4._norm(to) not in norm:
            raise ChannelError(f"会话校验失败：当前标题不含「{to}」")
        return hwnd

    def _input_point(self, hwnd: int) -> tuple[int, int]:
        left, top, right, bottom = w4.rect(hwnd)
        return left + int((right - left) * 0.62), bottom - int((bottom - top) * 0.10)

    def send_text(self, to: str, text: str, at=None):
        if at:
            raise ChannelError("wechat4 暂不支持 @ 指定成员")
        hwnd = self._open_chat(to)
        x, y = self._input_point(hwnd)
        w4.click(x, y)
        time.sleep(0.3)
        w4.paste_text(text)
        time.sleep(0.3)
        w4.send_keys("{Enter}", 0.2)
        time.sleep(1.0)
        return {"target": to, "engine": "wechat4"}

    def send_image(self, to: str, path: str, caption: str = ""):
        hwnd = self._open_chat(to)
        x, y = self._input_point(hwnd)
        w4.click(x, y)
        time.sleep(0.3)
        w4.set_clipboard_files([os.path.abspath(path)])
        w4.send_keys("{Ctrl}v", 0.3)
        time.sleep(1.2)
        w4.send_keys("{Enter}", 0.2)
        time.sleep(1.0)
        return {"target": to, "engine": "wechat4"}

    def read(self, chat: str = "", limit: int = 10):
        raise ChannelError("wechat4 暂不支持读消息（聊天区 OCR 解析未实现）")


CHANNEL = Wechat4Channel()
