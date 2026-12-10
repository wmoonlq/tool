"""飞书渠道：复用本机 lark-cli（bot 身份），不新建应用也能用。"""

from __future__ import annotations

import json
import os
import shutil
import subprocess

from msg_mcp.types import ChannelError


class FeishuChannel:
    name = "feishu"
    description = "飞书（lark-cli，bot 身份；支持文本/图片/读消息）"

    def _run(self, args: list[str], cwd: str | None = None) -> dict:
        exe = shutil.which("lark-cli")
        if not exe:
            raise ChannelError("未找到 lark-cli，请先安装并登录")
        try:
            proc = subprocess.run(
                [exe, *args],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                cwd=cwd,
                timeout=60,
            )
        except subprocess.TimeoutExpired:
            raise ChannelError("lark-cli 超时（60s）") from None
        if proc.returncode != 0:
            raise ChannelError(f"lark-cli 失败：{(proc.stderr or proc.stdout)[:300]}")
        try:
            return json.loads(proc.stdout)
        except json.JSONDecodeError:
            raise ChannelError(f"lark-cli 返回非 JSON：{proc.stdout[:200]}") from None

    def status(self):
        try:
            data = self._run(["im", "+chat-list", "--as", "bot", "--format", "json", "--page-size", "1"])
            return {"ok": bool(data.get("ok")), "identity": "bot", "chats_visible": len(
                (data.get("data") or {}).get("chats") or []
            )}
        except ChannelError as exc:
            return {"ok": False, "error": str(exc)}

    def _resolve(self, to: str) -> str:
        to = (to or "").strip()
        if not to:
            raise ChannelError("会话不能为空")
        if to.startswith("oc_"):
            return to
        data = self._run(["im", "+chat-search", "--query", to, "--as", "bot", "--format", "json"])
        chats = (data.get("data") or {}).get("chats") or []
        exact = [c for c in chats if c.get("name") == to]
        pick = exact[0] if exact else (chats[0] if chats else None)
        if not pick:
            raise ChannelError(f"找不到飞书会话「{to}」")
        return pick["chat_id"]

    def send_text(self, to: str, text: str, at=None):
        if at:
            raise ChannelError("feishu 暂不支持 @ 指定成员")
        chat_id = self._resolve(to)
        data = self._run(
            ["im", "+messages-send", "--chat-id", chat_id, "--as", "bot", "--text", text, "--format", "json"]
        )
        return {
            "target": to,
            "chat_id": chat_id,
            "message_id": (data.get("data") or {}).get("message_id"),
        }

    def send_image(self, to: str, path: str, caption: str = ""):
        if not os.path.isfile(path):
            raise ChannelError(f"图片不存在：{path}")
        chat_id = self._resolve(to)
        folder = os.path.dirname(os.path.abspath(path))
        name = os.path.basename(path)
        self._run(
            ["im", "+messages-send", "--chat-id", chat_id, "--as", "bot", "--image", name, "--format", "json"],
            cwd=folder,
        )
        if caption.strip():
            self.send_text(to, caption)
        return {"target": to, "chat_id": chat_id}

    def read(self, chat: str = "", limit: int = 10):
        if not chat.strip():
            raise ChannelError("feishu 读消息需要指定会话名或 chat_id")
        chat_id = self._resolve(chat)
        data = self._run(
            [
                "im",
                "+chat-messages-list",
                "--chat-id",
                chat_id,
                "--as",
                "bot",
                "--format",
                "json",
                "--page-size",
                str(max(1, min(limit, 50))),
            ]
        )
        items = (data.get("data") or {}).get("items") or []
        messages = [
            {
                "type": i.get("msg_type"),
                "sender": (i.get("sender") or {}).get("id"),
                "content": (i.get("body") or {}).get("content"),
                "create_time": i.get("create_time"),
            }
            for i in items[:limit]
        ]
        return {"chat": chat, "chat_id": chat_id, "count": len(messages), "messages": messages}


CHANNEL = FeishuChannel()
