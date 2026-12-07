"""proc_mcp 核心单测。"""

import os
import socket
import sys

import pytest

from proc_mcp import cli, core


def test_match_empty_query_always_true():
    assert core._match("", "chrome.exe", "C:/x/chrome.exe", [])


def test_match_name_exe_and_title():
    assert core._match("chrome", "chrome.exe", "", [])
    assert core._match("CHROME", "x.exe", "C:/Program Files/Chrome/chrome.exe", [])
    assert core._match("微信", "WeChat.exe", "", ["微信"])
    assert not core._match("notepad", "chrome.exe", "", ["微信"])


def test_match_ignores_directory_name():
    # 只比对 exe 文件名，别把 ...\wechat-mcp\python.exe 算成微信
    assert not core._match(
        "wechat", "python.exe", r"C:\Users\x\AppData\Local\wechat-mcp\runtime\python.exe", []
    )
    assert core._match("wechat", "WeChat.exe", r"D:\Wechat\WeChat.exe", [])


def test_match_full_path_when_query_has_separator():
    assert core._match(r"D:\wechat", "WeChat.exe", r"D:\Wechat\WeChat.exe", [])
    assert not core._match(r"E:\wechat", "WeChat.exe", r"D:\Wechat\WeChat.exe", [])


def test_list_processes_has_shape_and_limit():
    data = core.list_processes(limit=3)
    assert data["count"] >= 3
    assert len(data["processes"]) == 3
    first = data["processes"][0]
    assert {"pid", "name", "memory_mb", "windows"} <= set(first)


def test_list_processes_sort_by_pid():
    data = core.list_processes(limit=5, sort="pid")
    pids = [p["pid"] for p in data["processes"]]
    assert pids == sorted(pids, reverse=True)


def test_check_app_finds_current_python():
    name = os.path.basename(sys.executable)
    data = core.check_app(name)
    assert data["running"] is True
    assert os.getpid() in data["pids"]


def test_check_app_empty_raises():
    with pytest.raises(core.ProcError, match="不能为空"):
        core.check_app("  ")


def test_check_app_not_running():
    data = core.check_app("definitely-not-a-process-zz9")
    assert data["running"] is False
    assert data["pids"] == []


def test_find_by_port_finds_our_socket():
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(1)
    port = sock.getsockname()[1]
    try:
        data = core.find_by_port(port)
        assert data["in_use"] is True
        assert os.getpid() in [o["pid"] for o in data["owners"]]
    finally:
        sock.close()


def test_find_by_port_invalid():
    with pytest.raises(core.ProcError):
        core.find_by_port(70000)
    with pytest.raises(core.ProcError):
        core.find_by_port("abc")


def test_system_summary_shape():
    data = core.system_summary(top=2)
    assert data["cpu_count"] >= 1
    assert data["memory"]["total_gb"] > 0
    assert len(data["top_memory"]) == 2


def test_cli_parse_list():
    args = cli.build_parser().parse_args(["list", "--name", "chrome", "--limit", "10"])
    assert args.cmd == "list"
    assert args.name == "chrome"
    assert args.limit == 10
    assert args.sort == "memory"


def test_list_apps_shape():
    data = core.list_apps(limit=5)
    assert isinstance(data["apps"], list)
    for app in data["apps"]:
        assert {"pid", "name", "title", "memory_mb"} <= set(app)


def test_list_apps_includes_background():
    data = core.list_apps(limit=10, include_background=True)
    assert data["count"] >= 1
    assert all("title" in a for a in data["apps"])


def test_list_apps_sorted_by_memory():
    data = core.list_apps(limit=10)
    mem = [a["memory_mb"] or 0 for a in data["apps"]]
    assert mem == sorted(mem, reverse=True)


def test_cli_parse_apps():
    args = cli.build_parser().parse_args(["apps", "--limit", "8", "--all"])
    assert args.cmd == "apps"
    assert args.limit == 8
    assert args.include_background is True


def test_cli_parse_check():
    args = cli.build_parser().parse_args(["check", "WeChat"])
    assert args.cmd == "check" and args.name == "WeChat"


def test_cli_parse_port():
    args = cli.build_parser().parse_args(["--json", "port", "8080"])
    assert args.json is True and args.port == 8080
