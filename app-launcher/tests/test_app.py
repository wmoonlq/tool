"""app_launcher 单测。"""

from app_launcher import cli, match


def test_norm_and_initials():
    assert match.norm("Visual Studio Code") == "visualstudiocode"
    assert match.initials("Visual Studio Code") == "vsc"
    assert match.norm("微信 WeChat") == "微信wechat"


def test_score_exact_and_prefix():
    apps = {}
    assert match.score("微信", "微信", apps) == 100
    assert match.score("微信", "微信开发者工具", apps) == 90


def test_score_alias():
    assert match.score("wechat", "微信", match._load_aliases()) >= 95


def test_decide_high_confidence_launches():
    rows = [{"name": "微信", "path": "x", "score": 100}]
    d = match.decide("微信", rows)
    assert d["action"] == "launch"


def test_decide_ambiguous_asks():
    rows = [
        {"name": "微信", "path": "a", "score": 90},
        {"name": "微信开发者工具", "path": "b", "score": 88},
    ]
    d = match.decide("微信", rows)
    assert d["action"] == "ask"
    assert d["reason"] == "ambiguous"


def test_decide_low_confidence_asks():
    rows = [{"name": "微信", "path": "a", "score": 60}]
    d = match.decide("那个东西", rows)
    assert d["action"] == "ask"
    assert d["reason"] == "low_confidence"


def test_decide_no_match_asks():
    d = match.decide("zzz", [])
    assert d["action"] == "ask" and d["reason"] == "no_match"


def test_cli_parse_open():
    args = cli.build_parser().parse_args(["open", "微信", "--dry-run"])
    assert args.cmd == "open" and args.query == "微信" and args.dry_run is True


def test_cli_parse_search_json():
    args = cli.build_parser().parse_args(["--json", "search", "企微"])
    assert args.json is True and args.query == "企微"
