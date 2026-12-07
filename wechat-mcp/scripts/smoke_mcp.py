"""以 MCP 客户端方式启动 wechat_mcp.server，逐个调用工具做端到端验证。

用法（在已装依赖的 Python 下运行）：
  python scripts/smoke_mcp.py --python C:\path\to\runtime\python.exe
  python scripts/smoke_mcp.py --python ... --send --image --shot --bogus
"""

import argparse
import asyncio
import os
import tempfile
from pathlib import Path

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent


def show(label, result):
    print(f"\n===== {label} =====")
    for c in result.content:
        text = getattr(c, "text", None)
        print(text if text is not None else c)


def make_test_image() -> str:
    from PIL import Image, ImageDraw

    path = os.path.join(tempfile.gettempdir(), "wechat-mcp", "smoke.png")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img = Image.new("RGB", (480, 240), (28, 28, 32))
    d = ImageDraw.Draw(img)
    d.rectangle([16, 16, 463, 223], outline=(0, 200, 120), width=4)
    d.text((40, 110), "wechat-mcp smoke test", fill=(240, 240, 240))
    img.save(path)
    return path


async def run(py: str, to: str, flags: argparse.Namespace):
    params = StdioServerParameters(command=py, args=["-m", "wechat_mcp.server"], cwd=str(ROOT))
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            tools = await session.list_tools()
            print("tools:", [t.name for t in tools.tools])

            show("status", await session.call_tool("wechat_status", {}))
            show("sessions", await session.call_tool("list_sessions", {"limit": 5}))
            show("read", await session.call_tool("read_messages", {"limit": 3}))

            if flags.send:
                show(
                    "send",
                    await session.call_tool(
                        "send_message", {"contact": to, "message": "wechat-mcp smoke ✅"}
                    ),
                )

            if flags.image:
                r = await session.call_tool(
                    "send_image",
                    {
                        "contact": to,
                        "image_path": make_test_image(),
                        "caption": "wechat-mcp image smoke",
                    },
                )
                print("\n===== send_image is_error:", r.is_error, "=====")
                for c in r.content:
                    print(getattr(c, "text", c))

            if flags.shot:
                r = await session.call_tool(
                    "send_screenshot", {"contact": to, "caption": "wechat-mcp screenshot smoke"}
                )
                print("\n===== send_screenshot is_error:", r.is_error, "=====")
                for c in r.content:
                    print(getattr(c, "text", c))

            if flags.bogus:
                r = await session.call_tool(
                    "send_message",
                    {"contact": "definitely-not-a-contact-zx9", "message": "should not send"},
                )
                print("\n===== bogus is_error:", r.is_error, "=====")
                for c in r.content:
                    print(getattr(c, "text", c))

            show("read_after", await session.call_tool("read_messages", {"limit": 4}))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--python", required=True, help="运行 MCP server 的 python.exe 路径")
    ap.add_argument("--to", default="文件传输助手", help="测试消息目标")
    ap.add_argument("--send", action="store_true")
    ap.add_argument("--image", action="store_true")
    ap.add_argument("--shot", action="store_true")
    ap.add_argument("--bogus", action="store_true")
    flags = ap.parse_args()
    asyncio.run(run(flags.python, flags.to, flags))


if __name__ == "__main__":
    main()
