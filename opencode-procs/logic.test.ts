import { describe, expect, test } from "bun:test"
import {
  ACTIVE_MS,
  computeStats,
  contextBar,
  contextInfo,
  directoryLabel,
  formatTokens,
  isActiveSession,
  nextSort,
  normalizeDirectory,
  padEndWidth,
  padStartWidth,
  relativeTime,
  shortTime,
  sortLabel,
  textWidth,
  truncate,
  truncateWidth,
} from "./logic"

const now = new Date(2026, 10, 30, 12, 0, 0).getTime()

describe("isActiveSession", () => {
  test("keeps top-level, unarchived sessions updated within 3 days", () => {
    expect(isActiveSession({ parentID: undefined, time: { updated: now - 1000 } }, now)).toBe(true)
    expect(isActiveSession({ parentID: null, time: { updated: now - 1000 } }, now)).toBe(true)
  })

  test("rejects subagent sessions", () => {
    expect(isActiveSession({ parentID: "ses_parent", time: { updated: now } }, now)).toBe(false)
  })

  test("rejects archived sessions", () => {
    expect(isActiveSession({ time: { updated: now, archived: now } }, now)).toBe(false)
    expect(isActiveSession({ time: { updated: now, archived: null } }, now)).toBe(true)
  })

  test("3-day boundary", () => {
    expect(isActiveSession({ time: { updated: now - ACTIVE_MS + 1 } }, now)).toBe(true)
    expect(isActiveSession({ time: { updated: now - ACTIVE_MS } }, now)).toBe(false)
    expect(isActiveSession({ time: { updated: now - 4 * 24 * 60 * 60 * 1000 } }, now)).toBe(false)
  })

  test("future timestamps are not active", () => {
    expect(isActiveSession({ time: { updated: now + 1000 } }, now)).toBe(false)
  })
})

describe("computeStats", () => {
  test("counts user turns, latest question, latest assistant usage and last activity", () => {
    const stats = computeStats([
      { id: "m1", type: "user", text: "  first   question ", time: { created: 1000 } },
      { id: "m2", type: "assistant", tokens: { input: 100, cache: { read: 50, write: 10 } }, time: { created: 2000 } },
      { id: "m3", type: "user", text: "second question", time: { created: 3000 } },
      { id: "m4", type: "assistant", tokens: { input: 200, cache: { read: 100, write: 0 } }, time: { created: 4000 } },
      { id: "m5", type: "idle", time: { created: 5000 } },
    ])
    expect(stats.turns).toBe(2)
    expect(stats.question).toBe("second question")
    expect(stats.used).toBe(300)
    expect(stats.lastAt).toBe(5000)
  })

  test("handles empty and token-less messages", () => {
    expect(computeStats([])).toEqual({ turns: 0, question: "", used: 0, lastAt: 0 })
    const stats = computeStats([{ type: "assistant", time: { created: 10 } }])
    expect(stats.used).toBe(0)
    expect(stats.lastAt).toBe(10)
  })

  test("picks latest by time even when messages are out of order", () => {
    const stats = computeStats([
      { type: "assistant", tokens: { input: 999 }, time: { created: 3000 } },
      { type: "user", text: "older", time: { created: 1000 } },
      { type: "user", text: "newer", time: { created: 2000 } },
      { type: "assistant", tokens: { input: 1 }, time: { created: 500 } },
    ])
    expect(stats.turns).toBe(2)
    expect(stats.question).toBe("newer")
    expect(stats.used).toBe(999)
  })

  test("messages without timestamps fall back to array order", () => {
    const stats = computeStats([
      { type: "user", text: "untimed first" },
      { type: "assistant", tokens: { input: 10 } },
      { type: "user", text: "timed", time: { created: 100 } },
      { type: "assistant", tokens: { input: 20 }, time: { created: 200 } },
    ])
    expect(stats.question).toBe("timed")
    expect(stats.used).toBe(20)
    expect(stats.lastAt).toBe(200)
    expect(computeStats([{ type: "user", text: "a" }, { type: "user", text: "b" }]).question).toBe("b")
  })

  test("equal timestamps: later array entry wins ties", () => {
    const stats = computeStats([
      { type: "user", text: "first", time: { created: 100 } },
      { type: "user", text: "second", time: { created: 100 } },
      { type: "assistant", tokens: { input: 1 }, time: { created: 100 } },
      { type: "assistant", tokens: { input: 2 }, time: { created: 100 } },
    ])
    expect(stats.question).toBe("second")
    expect(stats.used).toBe(2)
  })
})

describe("contextInfo", () => {
  test("formats usage with and without a model limit", () => {
    expect(contextInfo(0, 1000)).toEqual({ text: "-", pct: 0 })
    expect(contextInfo(500, 0)).toEqual({ text: "500", pct: 0 })
    expect(contextInfo(500, 1000)).toEqual({ text: "500/1.0k 50%", pct: 50 })
    expect(contextInfo(166288, 1_000_000)).toEqual({ text: "166.3k/1.00M 17%", pct: 17 })
  })

  test("caps percentage at 999", () => {
    expect(contextInfo(100_000, 100).pct).toBe(999)
    expect(contextInfo(150, 100)).toEqual({ text: "150/100 150%", pct: 150 })
  })
})

describe("formatTokens", () => {
  test("formats thousands and millions", () => {
    expect(formatTokens(0)).toBe("0")
    expect(formatTokens(999)).toBe("999")
    expect(formatTokens(1500)).toBe("1.5k")
    expect(formatTokens(999_949)).toBe("999.9k")
    expect(formatTokens(999_999)).toBe("1.00M")
    expect(formatTokens(1_500_000)).toBe("1.50M")
    expect(formatTokens(-1)).toBe("0")
  })
})

describe("shortTime", () => {
  test("same year uses MM-DD HH:mm", () => {
    expect(shortTime(new Date(2026, 10, 30, 9, 5).getTime(), 2026)).toBe("11-30 09:05")
  })

  test("other year prefixes YY", () => {
    expect(shortTime(new Date(2025, 0, 2, 3, 4).getTime(), 2026)).toBe("25-01-02 03:04")
  })

  test("missing time is a dash", () => {
    expect(shortTime(0, 2026)).toBe("-")
  })
})

describe("truncate", () => {
  test("collapses whitespace and ellipsizes", () => {
    expect(truncate("  a   b  ", 10)).toBe("a b")
    expect(truncate("abcdef", 4)).toBe("abc…")
    expect(truncate("abc", 3)).toBe("abc")
    expect(truncate("abc", 1)).toBe("")
  })

  test("does not split surrogate pairs", () => {
    expect(truncate("😀😀😀😀", 3)).toBe("😀😀…")
    expect(truncate("😀😀😀", 3)).toBe("😀😀😀")
  })
})

describe("normalizeDirectory", () => {
  test("normalizes slashes, trailing separators and case", () => {
    expect(normalizeDirectory("E:\\AICoding\\tool\\")).toBe("e:/aicoding/tool")
    expect(normalizeDirectory("e:/aicoding/tool")).toBe("e:/aicoding/tool")
    expect(normalizeDirectory(undefined)).toBe("")
    expect(normalizeDirectory(null)).toBe("")
  })
})

describe("directoryLabel", () => {
  test("marks the current directory", () => {
    expect(directoryLabel("E:\\AICoding\\tool", "e:/aicoding/tool", "tool")).toBe("本目录")
  })

  test("uses the project name for other directories", () => {
    expect(directoryLabel("E:/nft/NFTurbo_Server", "C:/Users/wlq", "NFTurbo_Server")).toBe("NFTurbo_Server")
  })

  test("falls back to the last two path segments", () => {
    expect(directoryLabel("E:/holis/LLMentor/agent", "C:/Users/wlq")).toBe("LLMentor/agent")
    expect(directoryLabel("E:/Project", "C:/Users/wlq")).toBe("E:/Project")
  })

  test("handles a missing directory", () => {
    expect(directoryLabel(undefined, "C:/Users/wlq")).toBe("未知目录")
  })
})

describe("textWidth", () => {
  test("counts CJK as two columns and ASCII as one", () => {
    expect(textWidth("abc")).toBe(3)
    expect(textWidth("中文")).toBe(4)
    expect(textWidth("a中b")).toBe(4)
    expect(textWidth("")).toBe(0)
    expect(textWidth("😀")).toBe(2)
  })
})

describe("truncateWidth", () => {
  test("truncates by display columns", () => {
    expect(truncateWidth("中文中文", 5)).toBe("中文…")
    expect(truncateWidth("abc", 5)).toBe("abc")
    expect(truncateWidth("abcdef", 4)).toBe("abc…")
    expect(truncateWidth("abcdef", 0)).toBe("")
  })

  test("does not split surrogate pairs", () => {
    expect(truncateWidth("😀😀😀", 5)).toBe("😀😀…")
    expect(truncateWidth("😀😀", 4)).toBe("😀😀")
  })
})

describe("pad helpers", () => {
  test("padEndWidth accounts for wide characters", () => {
    expect(padEndWidth("中", 4)).toBe("中  ")
    expect(padEndWidth("abcd", 3)).toBe("abcd")
  })

  test("padStartWidth right-aligns numbers", () => {
    expect(padStartWidth("7", 3)).toBe("  7")
    expect(padStartWidth("1234", 3)).toBe("1234")
  })
})

describe("relativeTime", () => {
  test("formats recent deltas", () => {
    expect(relativeTime(now - 10_000, now)).toBe("刚刚")
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5m")
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3h")
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe("2d")
  })

  test("falls back to a date and tolerates clock skew", () => {
    expect(relativeTime(new Date(2026, 10, 1, 9, 0).getTime(), now)).toBe("11-01")
    expect(relativeTime(now + 60_000, now)).toBe("刚刚")
    expect(relativeTime(0, now)).toBe("-")
  })
})

describe("contextBar", () => {
  test("fills proportionally and clamps", () => {
    expect(contextBar(0, 5)).toEqual({ bar: "░░░░░", filled: 0 })
    expect(contextBar(40, 5)).toEqual({ bar: "██░░░", filled: 2 })
    expect(contextBar(100, 5)).toEqual({ bar: "█████", filled: 5 })
    expect(contextBar(250, 5)).toEqual({ bar: "█████", filled: 5 })
    expect(contextBar(-10, 5).filled).toBe(0)
  })
})

describe("sort cycle", () => {
  test("cycles through all keys", () => {
    expect(nextSort("updated")).toBe("created")
    expect(nextSort("created")).toBe("dir")
    expect(nextSort("dir")).toBe("status")
    expect(nextSort("status")).toBe("updated")
    expect(sortLabel("updated")).toBe("更新时间")
    expect(sortLabel("status")).toBe("运行优先")
  })
})
