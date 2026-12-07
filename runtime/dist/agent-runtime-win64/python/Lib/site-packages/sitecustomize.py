"""共享运行时启动钩子：把 <root>\\tools\\* 加进 sys.path。

目录结构：
    agent-runtime\
      python\            <- 本文件在 python\Lib\site-packages\ 下
      tools\
        wechat-mcp\wechat_mcp\
        proc-mcp\proc_mcp\

这样所有工具共用一个 python.exe，各自 `-m <pkg>.server` 即可。
"""

import os
import sys

_here = os.path.dirname(os.path.abspath(__file__))          # ...\python\Lib\site-packages
_prefix = os.path.dirname(os.path.dirname(_here))           # ...\python
_tools = os.path.join(os.path.dirname(_prefix), "tools")    # ...\tools

try:
    for _name in sorted(os.listdir(_tools)):
        _path = os.path.join(_tools, _name)
        if os.path.isdir(_path) and _path not in sys.path:
            sys.path.append(_path)
except OSError:
    pass
