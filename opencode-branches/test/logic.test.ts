import { describe, expect, test } from "bun:test"
import {
  branchParentId,
  branchSessionsSignature,
  buildBranchRows,
  buildForest,
  lightMeta,
  lightMetadata,
  newLightTitle,
  padEndWidth,
  padStartWidth,
  relativeTime,
  resolveRootId,
  rowKindLabel,
  rowPrefix,
  sessionTitle,
  snippet,
  textWidth,
  truncateWidth,
  type BranchSession,
} from "../logic"

function s(id: string, extra: Partial<BranchSession> = {}): BranchSession {
  return { id, title: id, projectID: "p1", time: { created: 100, updated: 100 }, ...extra }
}

describe("buildBranchRows", () => {
  const root = s("root", { title: "主会话", time: { created: 1, updated: 100 } })
  const fork = s("fork", {
    title: "深旁路",
    fork: { sessionID: "root", boundary: { type: "through", messageID: "m4" } },
    time: { created: 20, updated: 90 },
  })
  const nestedFork = s("nested", {
    title: "二层旁路",
    fork: { sessionID: "fork", boundary: { type: "before", messageID: "m2" } },
    time: { created: 30, updated: 80 },
  })
  const light = s("light", {
    title: "旁路 · RRF",
    metadata: { branchline: { v: 1, parent: "root", quote: "RRF 是什么意思" } },
    time: { created: 40, updated: 70 },
  })
  const nestedLight = s("light2", {
    title: "旁路 · k 参数",
    metadata: { branchline: { v: 1, parent: "light", quote: "" } },
    time: { created: 50, updated: 60 },
  })
  const subagent = s("sub", { parentID: "root", title: "subagent" })
  const otherProject = s("other", { title: "其他项目", projectID: "p2" })

  const all = [root, otherProject, fork, nestedFork, light, nestedLight, subagent]

  test("主线根节点在最前，旁路按创建顺序深度优先，排除其他项目与 subagent", () => {
    const rows = buildBranchRows(all, "root")
    expect(rows.map((r) => `${r.session.id}@${r.depth}:${r.kind}`)).toEqual([
      "root@0:main",
      "fork@1:side",
      "nested@2:side",
      "light@1:light",
      "light2@2:light",
    ])
    expect(rows[0]!.anchor).toBe("主分支 · 2 条旁路")
    expect(rows[1]!.anchor).toBe("分叉自「主会话」")
    expect(rows[3]!.anchor).toBe("轻旁路 · 只带所选「RRF 是什么意思」")
    expect(rows[4]!.anchor).toBe("轻旁路 · 不携带历史")
  })

  test("当前会话是旁路 / 轻旁路时仍返回同一棵根树", () => {
    expect(buildBranchRows(all, "fork").map((r) => r.session.id)).toEqual(["root", "fork", "nested", "light", "light2"])
    expect(buildBranchRows(all, "light2").map((r) => r.session.id)).toEqual(["root", "fork", "nested", "light", "light2"])
  })

  test("当前会话找不到 / 空列表时返回空", () => {
    expect(buildBranchRows(all, "missing")).toEqual([])
    expect(buildBranchRows(all, "")).toEqual([])
    expect(buildBranchRows([], "root")).toEqual([])
  })

  test("只有主会话时没有旁路", () => {
    const rows = buildBranchRows([root], "root")
    expect(rows).toHaveLength(1)
    expect(rows[0]!.anchor).toBe("主分支 · 暂无旁路")
  })

  test("buildForest 排除 subagent 并计数；resolveRootId 支持轻旁路嵌套", () => {
    const forest = buildForest(all)
    expect(forest.subagentCount).toBe(1)
    expect(forest.childrenByParent.get("root")!.map((x) => x.id)).toEqual(["fork", "light"])
    expect(resolveRootId("light2", forest.byId)).toBe("root")
    expect(resolveRootId("nested", forest.byId)).toBe("root")
  })
})

describe("行标记 / 文本宽度", () => {
  const rows = buildBranchRows(
    [
      s("r", { title: "主线" }),
      s("f", { fork: { sessionID: "r" } }),
      s("l", { metadata: { branchline: { parent: "r", quote: "" } } }),
    ],
    "r",
  )

  test("rowKindLabel / rowPrefix", () => {
    expect(rows.map(rowKindLabel)).toEqual(["主线", "旁路", "轻旁路"])
    expect(rows.map(rowPrefix)).toEqual(["● ", "├─◆ ", "├─◇ "])
    const deep = buildBranchRows(
      [s("r"), s("f", { fork: { sessionID: "r" } }), s("n", { fork: { sessionID: "f" } })],
      "r",
    )
    expect(rowPrefix(deep[2]!)).toBe("   ├─◆ ")
    const deepLight = buildBranchRows(
      [s("r"), s("l", { metadata: { branchline: { parent: "r", quote: "" } } }), s("n", { metadata: { branchline: { parent: "l", quote: "x" } } })],
      "r",
    )
    expect(rowPrefix(deepLight[2]!)).toBe("   ├─◇ ")
  })

  test("sessionTitle / snippet", () => {
    expect(sessionTitle(undefined)).toBe("未命名会话")
    expect(sessionTitle({ id: "x", title: "   " })).toBe("未命名会话")
    expect(snippet("一二三四五六七八九十", 5)).toBe("一二三四五…")
    expect(snippet("  a   b  ", 10)).toBe("a b")
    expect(snippet("abc")).toBe("abc")
  })

  test("textWidth / truncateWidth / pad", () => {
    expect(textWidth("abc")).toBe(3)
    expect(textWidth("中文")).toBe(4)
    expect(truncateWidth("abcdefgh", 5)).toBe("abcd…")
    expect(truncateWidth("ab", 5)).toBe("ab")
    expect(truncateWidth("ab", 0)).toBe("")
    expect(padEndWidth("ab", 4)).toBe("ab  ")
    expect(padStartWidth("ab", 4)).toBe("  ab")
    expect(padStartWidth("abcdef", 3)).toBe("abcdef")
  })

  test("relativeTime", () => {
    const now = 1_000_000_000_000
    expect(relativeTime(now - 10_000, now)).toBe("刚刚")
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5m")
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3h")
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe("2d")
    expect(relativeTime(undefined, now)).toBe("-")
  })
})

describe("轻旁路 metadata", () => {
  test("lightMeta 解析与容错", () => {
    expect(lightMeta(s("l", { metadata: { branchline: { parent: "p", quote: "q" } } }))).toEqual({ parent: "p", quote: "q" })
    expect(lightMeta(s("l", { metadata: { branchline: { parent: "p" } } }))).toEqual({ parent: "p", quote: "" })
    expect(lightMeta(s("l", { metadata: { branchline: { quote: "q" } } }))).toBeNull()
    expect(lightMeta(s("l"))).toBeNull()
    expect(lightMeta(undefined)).toBeNull()
  })

  test("branchParentId 优先级：fork > 轻旁路 > parentID", () => {
    expect(branchParentId(s("x", { fork: { sessionID: "f" }, parentID: "p" }))).toBe("f")
    expect(branchParentId(s("x", { metadata: { branchline: { parent: "l" } }, parentID: "p" }))).toBe("l")
    expect(branchParentId(s("x", { parentID: "p" }))).toBe("p")
    expect(branchParentId(s("x"))).toBeNull()
  })

  test("newLightTitle / lightMetadata", () => {
    expect(newLightTitle("解释一下 RRF 是什么")).toBe("旁路 · 解释一下 RRF 是什么")
    expect(newLightTitle("   ")).toBe("旁路 · 轻量提问")
    expect(newLightTitle("a".repeat(50))).toBe("旁路 · " + "a".repeat(20) + "…")
    const meta = lightMetadata("ses_parent", "  RRF   fusions  ")
    expect(meta).toEqual({ branchline: { v: 1, parent: "ses_parent", quote: "RRF fusions" } })
  })

  test("branchSessionsSignature 只在树显示相关字段变化时改变", () => {
    const base = [
      s("root", { title: "主线", location: { directory: "C:/p" } }),
      s("fork", { fork: { sessionID: "root", boundary: { type: "through", messageID: "m1" } } }),
    ]
    const sig = branchSessionsSignature(base)
    expect(branchSessionsSignature([...base])).toBe(sig)
    const renamed = [s("root", { title: "改名", location: { directory: "C:/p" } }), base[1]!]
    expect(branchSessionsSignature(renamed)).not.toBe(sig)
    const moved = [s("root", { title: "主线", location: { directory: "C:/p" } }), s("fork", { fork: { sessionID: "root", boundary: { type: "before", messageID: "m1" } } })]
    expect(branchSessionsSignature(moved)).not.toBe(sig)
    const light = [s("root", { title: "主线", location: { directory: "C:/p" } }), s("l", { metadata: { branchline: { parent: "root", quote: "RRF" } } })]
    expect(branchSessionsSignature(light)).not.toBe(branchSessionsSignature([s("root", { title: "主线", location: { directory: "C:/p" } })]))
    // 与树显示无关的字段（如 cost）变化不触发重绘
    const withCost = [{ ...base[0]!, cost: 1 }, base[1]!]
    expect(branchSessionsSignature(withCost)).toBe(sig)
  })
})
