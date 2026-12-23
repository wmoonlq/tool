import { describe, expect, test } from "bun:test"
import * as core from "../public/core.js"

function session(id, extra = {}) {
  return {
    id,
    title: id,
    time: { created: 100, updated: 100 },
    ...extra,
  }
}

describe("buildForest", () => {
  test("主分支根会话按更新时间倒序，fork 挂到 fork.sessionID 下，subagent 不进树", () => {
    const sessions = [
      session("root-old", { time: { created: 1, updated: 10 } }),
      session("root-new", { time: { created: 2, updated: 20 } }),
      session("fork-1", {
        fork: { sessionID: "root-old", boundary: { type: "through", messageID: "m1" } },
        time: { created: 15, updated: 15 },
      }),
      session("fork-2", {
        fork: { sessionID: "fork-1", boundary: { type: "before", messageID: "m2" } },
        time: { created: 16, updated: 16 },
      }),
      session("subagent", { parentID: "root-new", time: { created: 21, updated: 21 } }),
      session("fork-later", {
        fork: { sessionID: "root-old", boundary: { type: "before", messageID: "m3" } },
        time: { created: 30, updated: 30 },
      }),
    ]
    const forest = core.buildForest(sessions)
    expect(forest.roots.map((s) => s.id)).toEqual(["root-new", "root-old"])
    expect(forest.subagentCount).toBe(1)
    expect(forest.childrenByParent.get("root-old").map((s) => s.id)).toEqual(["fork-1", "fork-later"])
    expect(forest.childrenByParent.get("fork-1").map((s) => s.id)).toEqual(["fork-2"])
    expect(forest.childrenByParent.get("root-new")).toBeUndefined()
    expect(forest.byId.has("subagent")).toBe(true)
  })

  test("flattenBranches 深度优先并防环", () => {
    const forest = core.buildForest([
      session("root"),
      session("a", { fork: { sessionID: "root", boundary: { type: "through", messageID: "m" } } }),
      session("a1", { fork: { sessionID: "a", boundary: { type: "through", messageID: "m" } } }),
      session("b", { fork: { sessionID: "root", boundary: { type: "through", messageID: "m" } } }),
    ])
    const flat = core.flattenBranches("root", forest.childrenByParent)
    expect(flat.map((x) => `${x.session.id}@${x.depth}`)).toEqual(["a@1", "a1@2", "b@1"])

    const cyclic = new Map()
    const x = { id: "x" }
    const y = { id: "y" }
    cyclic.set("x", [y])
    cyclic.set("y", [x])
    expect(core.flattenBranches("x", cyclic).map((v) => v.session.id)).toEqual(["y"])
  })
})

describe("轻旁路（metadata.branchline）", () => {
  const light = session("light1", {
    title: "旁路 · RRF",
    metadata: { branchline: { v: 1, parent: "root", quote: "RRF" } },
    time: { created: 15, updated: 15 },
  })
  const nested = session("light2", {
    metadata: { branchline: { v: 1, parent: "light1", quote: "k 参数" } },
    time: { created: 16, updated: 16 },
  })

  test("lightBranchMeta / branchParentId", () => {
    expect(core.lightBranchMeta(light)).toEqual({ parent: "root", quote: "RRF" })
    expect(core.lightBranchMeta(session("plain"))).toBeNull()
    expect(core.branchParentId(light)).toBe("root")
    expect(core.branchParentId(nested)).toBe("light1")
    expect(core.branchParentId(session("fork", { fork: { sessionID: "x" } }))).toBe("x")
    expect(core.branchParentId(session("sub", { parentID: "root" }))).toBe("root")
  })

  test("buildForest 把轻旁路挂到父会话下，且不会当成主分支根", () => {
    const forest = core.buildForest([session("root"), light, nested])
    expect(forest.roots.map((s) => s.id)).toEqual(["root"])
    expect(forest.childrenByParent.get("root").map((s) => s.id)).toEqual(["light1"])
    expect(forest.childrenByParent.get("light1").map((s) => s.id)).toEqual(["light2"])
    expect(forest.subagentCount).toBe(0)
  })

  test("resolveRootId / branchDepth 支持轻旁路嵌套", () => {
    const byId = new Map([session("root"), light, nested].map((s) => [s.id, s]))
    expect(core.resolveRootId("light2", byId)).toBe("root")
    expect(core.resolveRootId("light1", byId)).toBe("root")
    expect(core.branchDepth(byId.get("light1"), byId)).toBe(1)
    expect(core.branchDepth(byId.get("light2"), byId)).toBe(2)
    const flat = core.flattenBranches("root", core.buildForest([...byId.values()]).childrenByParent)
    expect(flat.map((x) => `${x.session.id}@${x.depth}`)).toEqual(["light1@1", "light2@2"])
  })
})

describe("resolveRootId / branchDepth", () => {
  const byId = new Map(
    [
      session("root"),
      session("root1", { fork: { sessionID: "root", boundary: {} } }),
      session("root2", { fork: { sessionID: "root1", boundary: {} } }),
      session("sub", { parentID: "root" }),
      session("sub2", { parentID: "sub" }),
    ].map((s) => [s.id, s]),
  )

  test("沿着 fork/parentID 爬到根", () => {
    expect(core.resolveRootId("root", byId)).toBe("root")
    expect(core.resolveRootId("root1", byId)).toBe("root")
    expect(core.resolveRootId("root2", byId)).toBe("root")
    expect(core.resolveRootId("sub2", byId)).toBe("root")
    expect(core.resolveRootId("missing", byId)).toBe("missing")
    const ghost = new Map([["fork-without-parent", session("f", { fork: { sessionID: "ghost" } })]])
    expect(core.resolveRootId("fork-without-parent", ghost)).toBe("ghost")
  })

  test("层级：主分支 0，直接 fork 1，嵌套 2", () => {
    expect(core.branchDepth(byId.get("root"), byId)).toBe(0)
    expect(core.branchDepth(byId.get("root1"), byId)).toBe(1)
    expect(core.branchDepth(byId.get("root2"), byId)).toBe(2)
  })
})

function msg(id, created, text) {
  return { id, time: { created }, type: "user", text }
}

function assistant(id, created, text, completed) {
  return {
    id,
    time: { created, ...(completed ? { completed } : {}) },
    type: "assistant",
    content: [{ type: "text", text }],
  }
}

describe("消息合并", () => {
  test("mergeMessages 保留已加载的更早历史，并替换最新窗口", () => {
    const existing = [msg("1", 1, "a"), msg("2", 2, "bb"), msg("3", 3, "ccc"), msg("4", 4, "dddd")]
    const latest = [msg("3", 3, "ccc"), msg("4", 4, "dddd"), msg("5", 5, "e")]
    expect(core.mergeMessages(existing, latest).map((m) => m.id)).toEqual(["1", "2", "3", "4", "5"])
  })

  test("mergeMessages 在无交集时按时间追加或替换", () => {
    const existing = [msg("1", 1, "a")]
    expect(core.mergeMessages(existing, [msg("2", 2, "b")]).map((m) => m.id)).toEqual(["1", "2"])
    // 新窗口整体比已有更早（例如切换/回滚场景）：替换为新窗口
    expect(core.mergeMessages([msg("9", 9, "z")], [msg("2", 2, "b")]).map((m) => m.id)).toEqual(["2"])
    expect(core.mergeMessages([], [msg("2", 2, "b")])).toHaveLength(1)
    expect(core.mergeMessages(existing, [])).toHaveLength(1)
  })

  test("mergeOlder 把 desc 的更早一页转为 asc 并去重后放在前面", () => {
    const existing = [msg("3", 3, "c"), msg("4", 4, "d")]
    const olderDesc = [msg("2", 2, "b"), msg("1", 1, "a"), msg("3", 3, "c")]
    expect(core.mergeOlder(existing, olderDesc).map((m) => m.id)).toEqual(["1", "2", "3", "4"])
  })

  test("messagesSignature 在文本增长或完成时间变化时改变", () => {
    const a = assistant("a1", 10, "hello")
    const b = assistant("a1", 10, "hello world")
    const c = assistant("a1", 10, "hello world", 20)
    expect(core.messagesSignature([a])).not.toBe(core.messagesSignature([b]))
    expect(core.messagesSignature([b])).not.toBe(core.messagesSignature([c]))
    expect(core.messagesSignature([c])).toBe(core.messagesSignature([{ ...c }]))
  })
})

describe("Markdown 安全渲染", () => {
  test("转义原始 HTML / script", () => {
    const html = core.renderMarkdown('<script>alert("x")</script>\n\n普通 **加粗**')
    expect(html).not.toContain("<script>")
    expect(html).toContain("&lt;script&gt;")
    expect(html).toContain("<strong>加粗</strong>")
  })

  test("标题、列表、引用、分割线、行内代码与链接", () => {
    const html = core.renderMarkdown(
      ["## 标题", "", "- 一", "- **二** 和 `code`", "", "> 引用", "", "---", "", "[https://example.com](https://example.com/a?b=1&c=2)"].join("\n"),
    )
    expect(html).toContain("<h2>标题</h2>")
    expect(html).toContain("<ul><li>一</li><li><strong>二</strong> 和 <code>code</code></li></ul>")
    expect(html).toContain("<blockquote>引用</blockquote>")
    expect(html).toContain("<hr>")
    expect(html).toContain('href="https://example.com/a?b=1&amp;c=2"')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  test("拒绝 javascript: 链接", () => {
    const html = core.renderMarkdown("[click](javascript:alert(1))")
    expect(html).not.toContain('href="javascript:')
    expect(html).toContain("[click](javascript:alert(1))")
  })

  test("加粗可以跨过行内代码", () => {
    const html = core.renderMarkdown("**注意 `note.md`：不影响**")
    expect(html).toBe("<p><strong>注意 <code>note.md</code>：不影响</strong></p>")
    expect(html).not.toContain("**")
  })

  test("围栏代码块保留原始文本并转义", () => {
    const src = ["```text", "score = 1 / (k + rank)", "<b>raw</b>", "```"].join("\n")
    const html = core.renderMarkdown(src)
    expect(html).toContain('<pre class="md-code"><code class="lang-text">')
    expect(html).toContain("&lt;b&gt;raw&lt;/b&gt;")
    expect(html).toContain("score = 1 / (k + rank)")
  })

  test("表格渲染", () => {
    const src = ["| 维度 | A | B |", "| --- | --- | --- |", "| 成本 | 高 | 低 |"].join("\n")
    const html = core.renderMarkdown(src)
    expect(html).toContain("<table><thead><tr><th>维度</th><th>A</th><th>B</th></tr></thead>")
    expect(html).toContain("<tbody><tr><td>成本</td><td>高</td><td>低</td></tr></tbody>")
  })

  test("空文本与畸形输入不抛错", () => {
    expect(core.renderMarkdown("")).toBe("")
    expect(() => core.renderMarkdown("```\n未闭合代码块")).not.toThrow()
    expect(core.renderMarkdown("```\n<b>x</b>")).toContain("&lt;b&gt;x&lt;/b&gt;")
    expect(core.renderMarkdown("单个 ` 反引号")).toContain("`")
  })
})

describe("纯函数辅助", () => {
  test("messageText / messagePreview", () => {
    expect(core.messageText(msg("u", 1, "你好"))).toBe("你好")
    expect(core.messageText(assistant("a", 1, "回答"))).toBe("回答")
    const toolOnly = {
      id: "t",
      type: "assistant",
      content: [{ type: "tool", name: "read", state: { status: "completed" } }],
    }
    expect(core.messageText(toolOnly)).toBe("")
    expect(core.messagePreview(toolOnly)).toBe("工具 read")
    expect(core.messagePreview(assistant("a", 1, "一二三四五六七八九十"))).toBe("一二三四五六七八九十")
    expect(core.snippet("一二三四五六七八九十", 5)).toBe("一二三四五…")
  })

  test("格式化", () => {
    expect(core.formatNumber(999)).toBe("999")
    expect(core.formatNumber(1500)).toBe("1.5k")
    expect(core.formatNumber(38600)).toBe("39k")
    expect(core.formatNumber(1_500_000)).toBe("1.5M")
    expect(core.formatCost(0)).toBe("")
    expect(core.formatCost(0.004)).toBe("<$0.01")
    expect(core.formatCost(0.086)).toBe("$0.086")
    expect(core.formatCost(1.236)).toBe("$1.24")
    expect(core.formatRelativeTime(1000, 1000)).toBe("刚刚")
    expect(core.formatRelativeTime(1000, 1000 + 5 * 60_000)).toBe("5 分钟前")
    expect(core.formatRelativeTime(1000, 1000 + 3 * 3600_000)).toBe("3 小时前")
    expect(core.formatRelativeTime(1000, 1000 + 2 * 86400_000)).toBe("2 天前")
  })

  test("旁路草稿构建", () => {
    const prompt = core.buildQuotePrompt("第一行\n第二行")
    expect(prompt).toContain("> 第一行\n> 第二行")
    expect(prompt.length).toBeGreaterThan(20)
    expect(core.buildQuotePrompt("   ")).toBe("")
    expect(core.buildBringBackDraft("结论")).toContain("结论")
    expect(core.buildBringBackDraft("  ")).toBe("")
  })
})
