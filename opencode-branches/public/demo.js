/**
 * 演示模式：内置一份假数据和内存 API（实现与真实 client 相同的接口）。
 * 用于 `?demo=1` 在不需要 OpenCode 的情况下体验完整界面与交互；不会发起任何真实请求。
 */

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function makeError(message, status = 400, code = "") {
  const err = new Error(message)
  err.status = status
  if (code) err.code = code
  return err
}

const MODEL = { providerID: "demo", id: "demo-model" }
const MIN = 60_000

export function createDemoClient() {
  const base = Date.now()
  const sessions = new Map()
  const messages = new Map()
  const activeMap = new Map()
  let listener = null
  let stateListener = null
  let sessionSeq = 0
  let messageSeq = 0
  let forkSeq = 0

  function emit(type, data) {
    if (!listener) return
    try {
      listener({ type, data })
    } catch {
      // ignore
    }
  }

  function nextMessageId() {
    return `msg_demo_${++messageSeq}`
  }

  function msgUser(id, created, text) {
    return { id, time: { created }, type: "user", text, files: [], agents: [] }
  }

  function msgAssistant(id, created, content, completed = true) {
    return {
      id,
      time: { created, ...(completed ? { completed: created + 3200 } : {}) },
      type: "assistant",
      agent: "build",
      model: MODEL,
      content,
    }
  }

  // ---------- 演示会话 ----------
  sessions.set("demo-root", {
    id: "demo-root",
    projectID: "demo-project",
    agent: "build",
    model: MODEL,
    cost: 0.086,
    tokens: { input: 38600, output: 5210, reasoning: 1200, cache: { read: 0, write: 0 } },
    outcome: "succeeded",
    title: "搭建团队知识库：方案对比",
    location: { directory: "C:\\demo\\ops-kb" },
    time: { created: base - 32 * MIN, updated: base - 6 * MIN, idle: base - 6 * MIN },
  })

  sessions.set("demo-b1", {
    id: "demo-b1",
    projectID: "demo-project",
    agent: "build",
    model: MODEL,
    cost: 0.012,
    tokens: { input: 18200, output: 930, reasoning: 150, cache: { read: 0, write: 0 } },
    outcome: "succeeded",
    title: "解释：RRF 融合有什么用？",
    location: { directory: "C:\\demo\\ops-kb" },
    fork: { sessionID: "demo-root", boundary: { type: "through", messageID: "demo-m4" } },
    time: { created: base - 11 * MIN, updated: base - 5 * MIN, idle: base - 5 * MIN },
  })

  sessions.set("demo-b2", {
    id: "demo-b2",
    projectID: "demo-project",
    agent: "build",
    model: MODEL,
    cost: 0.008,
    tokens: { input: 12400, output: 610, reasoning: 90, cache: { read: 0, write: 0 } },
    outcome: "succeeded",
    title: "如果只用长上下文会怎样？",
    location: { directory: "C:\\demo\\ops-kb" },
    fork: { sessionID: "demo-root", boundary: { type: "before", messageID: "demo-m3" } },
    time: { created: base - 19 * MIN, updated: base - 14 * MIN, idle: base - 14 * MIN },
  })

  sessions.set("demo-b1-1", {
    id: "demo-b1-1",
    projectID: "demo-project",
    agent: "build",
    model: MODEL,
    cost: 0.005,
    tokens: { input: 8600, output: 340, reasoning: 60, cache: { read: 0, write: 0 } },
    outcome: "succeeded",
    title: "RRF 里的 k 参数怎么取？",
    location: { directory: "C:\\demo\\ops-kb" },
    fork: { sessionID: "demo-b1", boundary: { type: "through", messageID: "demo-b1-a1" } },
    time: { created: base - 3 * MIN, updated: base - 1 * MIN, idle: base - 1 * MIN },
  })

  // ---------- 演示消息 ----------
  const rootUser1 = msgUser(
    "demo-m1",
    base - 32 * MIN,
    "我们在选团队知识库方案，大约 2000 篇内部文档。现在纠结是只用长上下文窗口，还是上 RAG + 向量检索？帮我对比一下。",
  )

  const rootAssistant1 = msgAssistant("demo-m2", base - 32 * MIN + 8000, [
    {
      type: "reasoning",
      text: "先按文档规模、单次成本、可追溯性和更新方式四个维度对比，再给出适合 2000 篇文档的组合方案。",
      time: { created: base - 32 * MIN + 2000, completed: base - 32 * MIN + 6500 },
    },
    {
      type: "tool",
      id: "call_demo_1",
      name: "search_docs",
      executed: true,
      state: {
        status: "completed",
        input: { query: "RAG 长上下文 2000 篇文档 对比" },
        content: "检索到 3 篇内部评测记录（演示数据）",
      },
    },
    {
      type: "text",
      text: [
        "## 结论先行",
        "2000 篇文档不建议把所有内容塞进上下文，**RAG + 混合检索** 更稳；长上下文适合“少量文档、一次性通读”的任务。",
        "",
        "| 维度 | 长上下文 | RAG + 向量检索 |",
        "| --- | --- | --- |",
        "| 单次成本 | 高，随文档量线性上涨 | 低，只带 Top-K 片段 |",
        "| 可追溯性 | 弱 | 强，可附引用 |",
        "| 知识更新 | 每次重新塞入 | 增量入库 |",
        "| 回答稳定性 | 文档多时容易漏重点 | 检索命中后更聚焦 |",
        "",
        "### 推荐的检索组合",
        "- 稀疏检索（BM25）负责关键词与人名、编号",
        "- 稠密向量检索负责语义相近的表达",
        "- 用 **RRF** 合并两路召回结果，再接一个 rerank 模型",
        "- 关键结论要求带引用片段，方便核对",
      ].join("\n"),
    },
  ])

  const rootUser2 = msgUser(
    "demo-m3",
    base - 22 * MIN,
    "检索质量怎么评估？有没有一套能落地的指标？",
  )

  const rootAssistant2 = msgAssistant("demo-m4", base - 22 * MIN + 6500, [
    {
      type: "text",
      text: [
        "## 一套够用的评估顺序",
        "1. **先建 80～120 条带答案的评测集**：从真实提问里抽样，标出标准文档片段。",
        "2. **检索层看 Recall@10 / MRR@10**：正确片段有没有被召回、排得靠不靠前。",
        "3. **生成层看忠实度与引用正确率**：回答是否只依据引用片段，引用是否对得上原文。",
        "",
        "> 小技巧：先用 50 条问题跑一版基线，再逐项调整切块大小、Top-K 和 rerank 模型。",
        "",
        "评测集建议每次版本发布前重跑一次，避免调参“只对某几个问题有效”。",
      ].join("\n"),
    },
  ])

  messages.set("demo-root", [rootUser1, rootAssistant1, rootUser2, rootAssistant2])

  const b1User = msgUser(
    "demo-b1-u1",
    base - 11 * MIN + 5000,
    "等一下——上面说的 RRF 是什么？它在我们的方案里具体起什么作用？",
  )
  const b1Assistant = msgAssistant(
    "demo-b1-a1",
    base - 11 * MIN + 12000,
    [
      {
        type: "text",
        text: [
          "**RRF（Reciprocal Rank Fusion，倒数排名融合）** 是把多路检索结果合并成一个排序的方法：",
          "",
          "```text",
          "score(doc) = Σ  1 / (k + rank_i(doc))",
          "```",
          "",
          "- `rank_i`：文档在第 i 路检索里的名次（从 1 开始）",
          "- `k`：平滑常数，常用 60",
          "",
          "在你的知识库方案里，它负责把 **BM25 的关键词召回** 和 **向量语义召回** 合并：两路都靠前的文档得分最高，而且不需要再手动调两路分数怎么加权。",
        ].join("\n"),
      },
    ],
  )
  messages.set("demo-b1", [clone(rootUser1), clone(rootAssistant1), clone(rootUser2), clone(rootAssistant2), b1User, b1Assistant])

  const b11User = msgUser("demo-b1-1-u1", base - 3 * MIN + 3000, "RRF 里的 k 参数一般怎么取？")
  const b11Assistant = msgAssistant("demo-b1-1-a1", base - 3 * MIN + 9000, [
    {
      type: "text",
      text: [
        "常用 `k = 60`（原论文的默认值），它主要影响“名次差异”的敏感度：",
        "",
        "- `k` 越小：头部名次的影响越大",
        "- `k` 越大：各名次得分更平均",
        "",
        "工程上直接先用 60 做基线，再用你们的评测集试 `20 / 60 / 100` 即可。",
      ].join("\n"),
    },
  ])
  messages.set("demo-b1-1", [
    clone(rootUser1),
    clone(rootAssistant1),
    clone(rootUser2),
    clone(rootAssistant2),
    clone(b1User),
    clone(b1Assistant),
    b11User,
    b11Assistant,
  ])

  const b2User = msgUser(
    "demo-b2-u1",
    base - 19 * MIN + 4000,
    "如果偏要用长上下文，什么情况下可行？",
  )
  const b2Assistant = msgAssistant("demo-b2-a1", base - 19 * MIN + 10500, [
    {
      type: "text",
      text: [
        "如果满足下面几条，长上下文也可以作为过渡方案：",
        "",
        "1. 文档总量可控（例如 20 篇以内）",
        "2. 问题频率不高，不需要毫秒级响应",
        "3. 能接受每次请求都带较长的上下文成本",
        "",
        "否则还是建议按前面说的**混合检索路线**走。",
      ].join("\n"),
    },
  ])
  messages.set("demo-b2", [clone(rootUser1), clone(rootAssistant1), b2User, b2Assistant])

  // ---------- 演示 API ----------
  function findSession(id) {
    const session = sessions.get(id)
    if (!session) throw makeError("会话不存在", 404)
    return session
  }

  function demoReply(text) {
    const cleaned = String(text ?? "")
      .replace(/\s+/g, " ")
      .trim()
    const excerpt = cleaned.length > 64 ? cleaned.slice(0, 64) + "…" : cleaned
    return [
      "（演示模式）这是针对你的旁路提问生成的模拟回复：",
      "",
      "> " + excerpt,
      "",
      "在真实模式里，这里会调用 OpenCode 当前会话配置的模型，并结合 fork 下来的上文回答。",
      "",
      "- 这段回答只写进当前旁路分支",
      "- 主分支的消息和上下文保持干净",
      "- 左侧树会即时显示各分支的运行状态",
    ].join("\n")
  }

  return {
    demo: true,

    async info() {
      return { ok: true, version: "2.1.1-demo", demo: true, pid: null }
    },

    async recentSessions(limit = 20) {
      const list = [...sessions.values()]
        .sort((a, b) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0))
        .slice(0, limit)
        .map(clone)
      return { data: list, cursor: {} }
    },

    async getSession(id) {
      return clone(findSession(id))
    },

    async projectSessions(_projectID) {
      return [...sessions.values()].map(clone)
    },

    async messages(sessionID, { limit, order } = {}) {
      let list = clone(messages.get(sessionID) ?? [])
      if (order === "desc") list = list.reverse()
      if (limit) list = list.slice(0, Number(limit))
      return { data: list, cursor: {} }
    },

    async messageById(sessionID, messageID) {
      const found = (messages.get(sessionID) ?? []).find((m) => m.id === messageID)
      if (!found) throw makeError("消息不存在", 404)
      return { data: clone(found) }
    },

    async active() {
      const out = {}
      for (const [id, value] of activeMap) out[id] = clone(value)
      return out
    },

    async createSession({ title, metadata, location } = {}) {
      const id = `demo-b-${++sessionSeq}`
      const session = {
        id,
        projectID: "demo-project",
        agent: "build",
        model: clone(MODEL),
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        title: title || "未命名会话",
        location: clone(location || { directory: "C:\\demo\\ops-kb" }),
        time: { created: Date.now(), updated: Date.now() },
        ...(metadata ? { metadata: clone(metadata) } : {}),
      }
      sessions.set(id, session)
      messages.set(id, [])
      setTimeout(() => emit("session.created", { sessionID: id }), 20)
      return clone(session)
    },

    async fork(sessionID, before) {
      const src = findSession(sessionID)
      const srcMsgs = messages.get(sessionID) ?? []
      if (!srcMsgs.length) throw makeError("Cannot fork empty session", 400, "empty_session")

      let copied
      let boundary
      if (before) {
        const index = srcMsgs.findIndex((m) => m.id === before)
        if (index < 0) throw makeError("要分叉的消息不存在", 404)
        copied = srcMsgs.slice(0, index)
        boundary = { type: "before", messageID: before }
      } else {
        copied = srcMsgs.slice()
        boundary = { type: "through", messageID: copied[copied.length - 1].id }
      }

      const id = `demo-b-${++sessionSeq}`
      forkSeq++
      const title = `${src.title ?? "未命名会话"} (fork #${forkSeq})`
      const child = {
        id,
        projectID: src.projectID,
        agent: src.agent,
        model: clone(src.model),
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        title,
        location: clone(src.location),
        fork: { sessionID, boundary },
        time: { created: Date.now(), updated: Date.now() },
      }
      sessions.set(id, child)
      messages.set(id, clone(copied))
      setTimeout(() => emit("session.forked", { sessionID: id, parentID: sessionID, boundary }), 20)
      return clone(child)
    },

    async prompt(sessionID, text) {
      const session = findSession(sessionID)
      const list = messages.get(sessionID)
      if (!list) throw makeError("会话不存在", 404)
      const clean = String(text ?? "").trim()
      if (!clean) throw makeError("消息不能为空", 400)

      const now = Date.now()
      const userMessageId = nextMessageId()
      list.push(msgUser(userMessageId, now, clean))
      session.time = { ...(session.time ?? {}), updated: now }
      activeMap.set(sessionID, { type: "running" })
      setTimeout(() => emit("session.execution.started", { sessionID }), 0)

      setTimeout(() => {
        if (!messages.has(sessionID)) return
        const assistantId = nextMessageId()
        list.push(
          msgAssistant(
            assistantId,
            Date.now(),
            [{ type: "text", text: demoReply(clean) }],
            true,
          ),
        )
        session.cost = (session.cost ?? 0) + 0.002
        const tokens = session.tokens ?? { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
        tokens.input = (tokens.input ?? 0) + 420
        tokens.output = (tokens.output ?? 0) + 96
        session.tokens = tokens
        session.time = { ...(session.time ?? {}), updated: Date.now() }
      }, 850)

      setTimeout(() => {
        activeMap.delete(sessionID)
        emit("session.execution.succeeded", { sessionID })
      }, 1100)

      return {
        id: userMessageId,
        sessionID,
        time: { created: now },
        type: "user",
        payload: { text: clean },
        delivery: "steer",
      }
    },

    async rename(sessionID, title) {
      const session = findSession(sessionID)
      session.title = String(title ?? "").trim() || session.title
      session.time = { ...(session.time ?? {}), updated: Date.now() }
      emit("session.renamed", { sessionID, title: session.title })
    },

    events({ onEvent, onState } = {}) {
      listener = onEvent ?? null
      stateListener = onState ?? null
      setTimeout(() => stateListener?.("open"), 0)
      return () => {
        listener = null
        stateListener = null
      }
    },
  }
}
