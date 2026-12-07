"""wechat-mcp：把本机 PC 微信（3.9.x）包装成 CLI 和 MCP 工具。

入口：
- CLI:   python -m wechat_mcp.cli  /  wx
- MCP:   python -m wechat_mcp.server
"""

import warnings

# wxauto 3.9 里有几处正则字符串未转义，Python 3.12+ 首次导入会打 SyntaxWarning
warnings.filterwarnings("ignore", category=SyntaxWarning)

__version__ = "0.1.0"
