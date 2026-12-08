"""渠道发现与热插拔。

查找顺序：
1. 内置渠道：msg_mcp/channels/<name>/adapter.py
2. 外部渠道：<runtime>/channels/<name>/adapter.py（运行时根目录，放文件夹即插即用）

adapter.py 需暴露 `CHANNEL`（实例）或 `create()`（返回实例）。
"""

from __future__ import annotations

import importlib
import importlib.util
import os
import sys
from pathlib import Path
from typing import Any

from .types import Channel, ChannelError

_cache: dict[str, Any] = {}


def runtime_root() -> Path | None:
    """agent-runtime 根目录（python/ 的上一级）；非绿色包环境返回 None。"""
    prefix = Path(sys.prefix)
    if prefix.name.lower() == "python" and (prefix.parent / "tools").is_dir():
        return prefix.parent
    return None


def channel_dirs() -> list[Path]:
    dirs = [Path(__file__).parent / "channels"]
    root = runtime_root()
    if root and (root / "channels").is_dir():
        dirs.append(root / "channels")
    return [d for d in dirs if d.is_dir()]


def _load_adapter(name: str, path: Path) -> Channel:
    mod_name = f"msg_channel_{name}"
    spec = importlib.util.spec_from_file_location(mod_name, path / "adapter.py")
    if spec is None or spec.loader is None:
        raise ChannelError(f"渠道 {name} 的 adapter.py 无法加载")
    module = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = module
    spec.loader.exec_module(module)

    obj = getattr(module, "create", None)
    channel = obj() if callable(obj) else getattr(module, "CHANNEL", None)
    if channel is None:
        raise ChannelError(f"渠道 {name} 未暴露 CHANNEL 或 create()")
    if not isinstance(channel, Channel):
        raise ChannelError(f"渠道 {name} 未实现 Channel 协议")
    return channel


def discover(force: bool = False) -> dict[str, Any]:
    """扫描渠道目录，返回 {name: channel}。force=True 时重新加载（热插拔）。"""
    if force:
        _cache.clear()
        for key in [k for k in sys.modules if k.startswith("msg_channel_")]:
            sys.modules.pop(key, None)
    if _cache and not force:
        return dict(_cache)

    found: dict[str, Any] = {}
    for base in channel_dirs():
        for path in sorted(base.iterdir()):
            if not path.is_dir() or not (path / "adapter.py").is_file():
                continue
            try:
                channel = _load_adapter(path.name, path)
                found[channel.name] = channel
            except Exception as exc:  # noqa: BLE001
                found[path.name] = exc
    _cache.update(found)
    return dict(_cache)


def get(name: str) -> Channel:
    channels = discover()
    ch = channels.get(name)
    if ch is None:
        raise ChannelError(f"未知渠道：{name}（可用：{', '.join(sorted(channels))}）")
    if isinstance(ch, Exception):
        raise ChannelError(f"渠道 {name} 加载失败：{ch}")
    return ch


def describe() -> list[dict[str, Any]]:
    """渠道清单（含加载失败的条目）。"""
    out = []
    for name, ch in sorted(discover().items()):
        if isinstance(ch, Exception):
            out.append({"name": name, "loaded": False, "error": str(ch)})
        else:
            out.append({"name": ch.name, "description": ch.description, "loaded": True})
    return out


def call(ch, method: str, *args, dry_run: bool = False, **kwargs):
    """调用渠道方法；支持 dry_run 的渠道才传该参数。"""
    import inspect

    fn = getattr(ch, method)
    if "dry_run" in inspect.signature(fn).parameters:
        return fn(*args, dry_run=dry_run, **kwargs)
    if dry_run:
        raise ChannelError(f"渠道 {ch.name} 不支持 dry_run")
    return fn(*args, **kwargs)
