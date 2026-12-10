"""名称匹配：规范化、别名、拼音式首字母、相似度与歧义判定。"""

from __future__ import annotations

import difflib
import json
import os
import re
import unicodedata
from pathlib import Path
from typing import Any

# 常见应用的中英文别名（双向生效）
BUILTIN_ALIASES: dict[str, list[str]] = {
    "微信": ["wechat", "weixin", "wx"],
    "企业微信": ["wecom", "wxwork", "企微", "qywx"],
    "记事本": ["notepad"],
    "计算器": ["calc", "calculator"],
    "画图": ["mspaint", "paint"],
    "命令提示符": ["cmd", "command prompt"],
    "任务管理器": ["taskmgr", "task manager"],
    "控制面板": ["control panel", "control"],
    "文件资源管理器": ["explorer", "文件管理器"],
    "设置": ["settings"],
    "截图工具": ["snipping tool", "snip"],
    "终端": ["terminal", "windows terminal", "wt"],
    "浏览器": ["browser"],
}

ALIAS_PATH = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "app-launcher" / "aliases.json"


def _load_aliases() -> dict[str, list[str]]:
    aliases = {k: list(v) for k, v in BUILTIN_ALIASES.items()}
    try:
        if ALIAS_PATH.is_file():
            user = json.loads(ALIAS_PATH.read_text(encoding="utf-8"))
            for k, v in user.items():
                aliases.setdefault(k, [])
                aliases[k].extend([x for x in v if x not in aliases[k]])
    except Exception:  # noqa: BLE001
        pass
    return aliases


def norm(text: str) -> str:
    text = unicodedata.normalize("NFKC", text or "").lower()
    return re.sub(r"[\s\-_.·,，。()（）\[\]【】]+", "", text)


def initials(text: str) -> str:
    """英文单词首字母（Visual Studio Code -> vsc）。"""
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    return "".join(w[0] for w in words if w)


def _variants(name: str, aliases: dict[str, list[str]]) -> list[str]:
    out = [name]
    for key, vals in aliases.items():
        if norm(key) == norm(name) or name in vals:
            out.extend([key, *vals])
    return [x for x in dict.fromkeys(out) if x]


def score(query: str, name: str, aliases: dict[str, list[str]]) -> int:
    q = norm(query)
    if not q:
        return 0
    best = 0
    for variant in _variants(name, aliases):
        n = norm(variant)
        if not n:
            continue
        if q == n:
            return 100
        if n.startswith(q):
            best = max(best, 90)
        elif q in n:
            best = max(best, 80)
        if initials(variant) == q:
            best = max(best, 85)
        ratio = difflib.SequenceMatcher(None, q, n).ratio()
        best = max(best, int(ratio * 75))
    return best


def search(query: str, apps: list[dict[str, Any]], limit: int = 5) -> list[dict[str, Any]]:
    aliases = _load_aliases()
    scored = []
    for app in apps:
        s = score(query, app["name"], aliases)
        if s >= 45:
            scored.append({**app, "score": s})
    scored.sort(key=lambda x: (-x["score"], x["name"].lower()))
    return scored[:limit]


def decide(query: str, matches: list[dict[str, Any]]) -> dict[str, Any]:
    """能确定就直接开；模糊就返回 candidates，让 agent 反问用户。"""
    if not matches:
        return {"action": "ask", "reason": "no_match", "candidates": []}
    best = matches[0]
    second = matches[1] if len(matches) > 1 else None
    if best["score"] < 85:
        return {"action": "ask", "reason": "low_confidence", "candidates": matches}
    if second and best["score"] - second["score"] < 10:
        return {"action": "ask", "reason": "ambiguous", "candidates": matches}
    return {"action": "launch", "target": best}
