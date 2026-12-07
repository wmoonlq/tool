"""proc MCP Server：把本机进程/窗口/端口检测暴露成 MCP 工具（只读）。"""

from __future__ import annotations

from mcp.server.mcpserver import MCPServer

try:
    from . import core
except ImportError:  # 直接 python server.py
    import core  # type: ignore[no-redef]

server = MCPServer(
    "proc",
    version="0.1.0",
    instructions=(
        "查询本机进程、窗口标题和端口占用（只读，不提供结束进程）。"
        "适合回答：某应用是否在运行、谁占了某个端口、当前哪些进程最占内存。"
    ),
)


@server.tool()
def list_processes(name: str = "", limit: int = 50, sort: str = "memory") -> str:
    """列出进程（可按名称/exe/窗口标题过滤）。

    Args:
        name: 过滤关键字，不区分大小写；同时匹配进程名、exe 路径和窗口标题。
        limit: 最多返回条数（默认 50）。
        sort: memory / pid / name / started，默认按内存倒序。
    """
    return core.dumps(core.list_processes(name, limit, sort))


@server.tool()
def list_apps(limit: int = 50, include_background: bool = False) -> str:
    """列出当前打开的应用（按可见窗口聚合，带窗口标题和内存占用）。

    Args:
        limit: 最多返回多少条记录（默认 50）。
        include_background: 是否包含没有窗口的后台进程（默认 False）。
    """
    return core.dumps(core.list_apps(limit, include_background))


@server.tool()
def check_app(name: str) -> str:
    """检查某个应用是否在运行（按进程名、exe 或窗口标题匹配）。

    Args:
        name: 应用名，例如 "WeChat"、"chrome"、"微信"。
    """
    return core.dumps(core.check_app(name))


@server.tool()
def find_by_port(port: int) -> str:
    """查询端口被哪个进程占用。

    Args:
        port: 端口号，例如 8080。
    """
    return core.dumps(core.find_by_port(port))


@server.tool()
def system_summary(top: int = 5) -> str:
    """系统概览：CPU、内存、进程数、开机时间、最占内存的进程。

    Args:
        top: 返回最占内存的进程数量（默认 5）。
    """
    return core.dumps(core.system_summary(top))


def main() -> None:
    server.run()


if __name__ == "__main__":
    main()
