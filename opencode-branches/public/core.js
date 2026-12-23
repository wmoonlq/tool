/**
 * Branchline 纯函数核心（无 DOM、无网络依赖）：
 * 会话树构建、消息窗口合并、Markdown 安全渲染、格式化与草稿生成。
 * 浏览器里由 app.js 导入；单测直接导入 core.js。
 */

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function inlineEmphasis(escaped) {
  return escaped
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_\n]+)__/g, "<strong>$1</strong>")
    .replace(/~~([^~\n]+)~~/g, "<del>$1</del>")
    .replace(
      /\[([^\]\n]+)\]\((https?:\/\/[^\s<>()]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
    )
}

/** 行内 Markdown：先保护行内代码，再转义全部文本并处理加粗/删除线/链接，最后还原代码 */
export function renderInlineMarkdown(raw) {
  const text = String(raw ?? "")
  const codes = []
  let escaped = ""
  let i = 0
  while (i < text.length) {
    const tick = text.indexOf("`", i)
    if (tick === -1) {
      escaped += escapeHtml(text.slice(i))
      break
    }
    if (tick > i) escaped += escapeHtml(text.slice(i, tick))
    const end = text.indexOf("`", tick + 1)
    if (end === -1) {
      escaped += escapeHtml(text.slice(tick))
      break
    }
    const code = text.slice(tick + 1, end)
    if (!code || code.includes("\n")) {
      escaped += escapeHtml(text.slice(tick, end + 1))
      i = end + 1
      continue
    }
    escaped += `\u0000C${codes.length}\u0000`
    codes.push(code)
    i = end + 1
  }
  const withEmphasis = inlineEmphasis(escaped)
  return withEmphasis.replace(/\u0000C(\d+)\u0000/g, (_, index) => `<code>${escapeHtml(codes[Number(index)] ?? "")}</code>`)
}

function splitTableRow(line) {
  let s = String(line).trim()
  if (s.startsWith("|")) s = s.slice(1)
  if (s.endsWith("|")) s = s.slice(0, -1)
  return s.split("|").map((cell) => cell.trim())
}

function isTableSeparator(line) {
  const cells = splitTableRow(line)
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell))
}

/**
 * 安全渲染常用 Markdown 子集：
 * 标题、段落、换行、列表、引用、分割线、表格、围栏代码块、行内代码/加粗/链接。
 * 所有原始文本都会先做 HTML 转义，避免 XSS。
 */
export function renderMarkdown(raw) {
  const src = String(raw ?? "").replace(/\r\n?/g, "\n")
  const lines = src.split("\n")
  const html = []
  let para = []
  let list = null

  const flushPara = () => {
    if (!para.length) return
    html.push(`<p>${para.map((line) => renderInlineMarkdown(line)).join("<br>")}</p>`)
    para = []
  }
  const flushList = () => {
    if (!list) return
    const tag = list.ordered ? "ol" : "ul"
    html.push(`<${tag}>${list.items.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join("")}</${tag}>`)
    list = null
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    const fence = line.match(/^\s*```\s*([\w.+#-]*)\s*$/)
    if (fence) {
      flushPara()
      flushList()
      const code = []
      i++
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        code.push(lines[i])
        i++
      }
      const lang = fence[1] || ""
      const cls = lang ? ` class="lang-${escapeHtml(lang)}"` : ""
      html.push(`<pre class="md-code"><code${cls}>${escapeHtml(code.join("\n"))}</code></pre>`)
      continue
    }

    if (!line.trim()) {
      flushPara()
      flushList()
      continue
    }

    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) {
      flushPara()
      flushList()
      const level = heading[1].length
      html.push(`<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`)
      continue
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushPara()
      flushList()
      html.push("<hr>")
      continue
    }

    if (/^\s*>/.test(line)) {
      flushPara()
      flushList()
      const quoted = []
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ""))
        i++
      }
      i--
      html.push(`<blockquote>${quoted.map((q) => renderInlineMarkdown(q)).join("<br>")}</blockquote>`)
      continue
    }

    const listMatch = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/)
    if (listMatch) {
      flushPara()
      const ordered = /\d/.test(listMatch[2])
      if (!list || list.ordered !== ordered) {
        flushList()
        list = { ordered, items: [] }
      }
      list.items.push(listMatch[3])
      continue
    }

    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      flushPara()
      flushList()
      const header = splitTableRow(line)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]))
        i++
      }
      i--
      const headHtml = header.map((cell) => `<th>${renderInlineMarkdown(cell)}</th>`).join("")
      const rowsHtml = rows
        .map(
          (row) =>
            `<tr>${header
              .map((_, index) => `<td>${renderInlineMarkdown(row[index] ?? "")}</td>`)
              .join("")}</tr>`,
        )
        .join("")
      html.push(
        `<div class="md-table-wrap"><table><thead><tr>${headHtml}</tr></thead><tbody>${rowsHtml}</tbody></table></div>`,
      )
      continue
    }

    para.push(line)
  }

  flushPara()
  flushList()
  return html.join("")
}

/** 会话的纯文本回复（user.text / assistant 的 text 内容块） */
export function messageText(message) {
  if (!message) return ""
  if (message.type === "user") return String(message.text ?? "")
  if (message.type === "assistant") {
    return (message.content ?? [])
      .filter((c) => c?.type === "text")
      .map((c) => String(c.text ?? ""))
      .join("\n\n")
      .trim()
  }
  return ""
}

export function snippet(text, maxLen = 32) {
  const flat = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
  if (flat.length <= maxLen) return flat
  return flat.slice(0, maxLen).trimEnd() + "…"
}

export function messagePreview(message, maxLen = 32) {
  let text = messageText(message)
  if (!text && message?.type === "assistant") {
    const content = message.content ?? []
    const tool = content.find((c) => c?.type === "tool")
    if (tool?.name) text = `工具 ${tool.name}`
    else if (content.some((c) => c?.type === "reasoning")) text = "思考过程"
  }
  return snippet(text, maxLen)
}

export function sessionTitle(session) {
  const title = String(session?.title ?? "").trim()
  return title || "未命名会话"
}

export function sessionProjectDirectory(session) {
  return String(session?.location?.directory ?? session?.location?.worktree ?? "").trim()
}

/**
 * 轻旁路（light branch）：不 fork 完整历史，而是新建独立会话并在 metadata.branchline 里
 * 记录父会话与引用片段。原生 fork 没有 parentID 但有 fork.sessionID；轻旁路两者都没有。
 */
export function lightBranchMeta(session) {
  const meta = session?.metadata?.branchline
  if (!meta || typeof meta !== "object") return null
  if (typeof meta.parent !== "string" || !meta.parent) return null
  return {
    parent: meta.parent,
    quote: typeof meta.quote === "string" ? meta.quote : "",
  }
}

/** 统一取“旁路父会话”：原生 fork、轻旁路 metadata、或非 fork 子会话的 parentID */
export function branchParentId(session) {
  if (!session) return null
  if (session.fork?.sessionID) return session.fork.sessionID
  const light = lightBranchMeta(session)
  if (light) return light.parent
  if (session.parentID) return session.parentID
  return null
}

/**
 * 从同一项目的会话列表构建分支森林：
 * - 原生 fork 子会话挂在 fork.sessionID 下（V2 fork 没有 parentID）
 * - 轻旁路会话挂在 metadata.branchline.parent 下
 * - 非 fork/非轻旁路的 parentID 子会话是 subagent，不进入主线/旁路树，仅计数
 * - 其余无父节点的是主分支根会话
 */
export function buildForest(sessions) {
  const list = Array.isArray(sessions) ? sessions.filter((s) => s && s.id) : []
  const byId = new Map()
  const childrenByParent = new Map()
  const roots = []
  let subagentCount = 0

  for (const session of list) byId.set(session.id, session)
  for (const session of list) {
    const parentId = session.fork?.sessionID || lightBranchMeta(session)?.parent || null
    if (parentId) {
      if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, [])
      childrenByParent.get(parentId).push(session)
    } else if (session.parentID) {
      subagentCount++
    } else {
      roots.push(session)
    }
  }

  roots.sort(
    (a, b) => (b.time?.updated ?? b.time?.created ?? 0) - (a.time?.updated ?? a.time?.created ?? 0),
  )
  for (const children of childrenByParent.values()) {
    children.sort((a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0))
  }

  return { roots, byId, childrenByParent, subagentCount }
}

/** 沿 fork.sessionID / 轻旁路 metadata.parent / parentID 爬到主分支根会话 */
export function resolveRootId(sessionId, byId) {
  const seen = new Set()
  let current = byId?.get?.(sessionId) ?? null
  let lastId = sessionId
  while (current) {
    if (seen.has(current.id)) return current.id
    seen.add(current.id)
    lastId = current.id
    const parentId = branchParentId(current)
    if (!parentId) return current.id
    const parent = byId.get(parentId)
    if (!parent) return parentId
    current = parent
  }
  return lastId
}

/** 旁路层级：主分支 0，直接旁路 1，旁路的旁路 2…（带环保护） */
export function branchDepth(session, byId) {
  let depth = 0
  let current = session
  const seen = new Set()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    const parentId = branchParentId(current)
    if (!parentId) break
    depth++
    current = byId?.get?.(parentId) ?? null
  }
  return depth
}

/** 深度优先展开 root 下的全部旁路（防环） */
export function flattenBranches(rootId, childrenByParent) {
  const out = []
  const seen = new Set([rootId])
  const walk = (parentId, depth) => {
    const children = childrenByParent?.get?.(parentId) ?? []
    for (const child of children) {
      if (!child?.id || seen.has(child.id)) continue
      seen.add(child.id)
      out.push({ session: child, depth })
      walk(child.id, depth + 1)
    }
  }
  walk(rootId, 1)
  return out
}

/** 轮询消息时判断“最新窗口”有没有变化（避免无变化重绘） */
export function messagesSignature(messages) {
  const parts = []
  for (const message of messages ?? []) {
    if (!message) continue
    if (message.type === "user") {
      parts.push(`u:${message.id}:${message.text?.length ?? 0}`)
    } else if (message.type === "assistant") {
      let sig = `a:${message.id}:${message.time?.completed ?? ""}:${message.time?.streamed ?? ""}`
      for (const content of message.content ?? []) {
        if (content?.type === "text" || content?.type === "reasoning") {
          sig += `|${content.type}:${content.text?.length ?? 0}`
        } else if (content?.type === "tool") {
          const contentLen =
            typeof content.state?.content === "string"
              ? content.state.content.length
              : Array.isArray(content.state?.content)
                ? content.state.content.length
                : 0
          sig += `|tool:${content.name ?? ""}:${content.state?.status ?? ""}:${contentLen}`
        } else {
          sig += `|${content?.type ?? "?"}`
        }
      }
      parts.push(sig)
    } else {
      parts.push(`${message.type}:${message.id ?? ""}:${message.time?.created ?? ""}`)
    }
  }
  return parts.join(";")
}

/**
 * 把最新一页（asc 顺序）合并进已有消息（asc）：
 * 保留用户“加载更早”的历史前缀，同时用最新窗口替换/追加后半段。
 */
export function mergeMessages(existing, latestAsc) {
  const current = Array.isArray(existing) ? existing : []
  const latest = Array.isArray(latestAsc) ? latestAsc : []
  if (!latest.length) return current.slice()
  if (!current.length) return latest.slice()

  const latestIds = new Set(latest.map((m) => m.id))
  let firstOverlap = -1
  for (let i = 0; i < current.length; i++) {
    if (latestIds.has(current[i].id)) {
      firstOverlap = i
      break
    }
  }
  if (firstOverlap >= 0) return current.slice(0, firstOverlap).concat(latest)

  const existingIds = new Set(current.map((m) => m.id))
  const fresh = latest.filter((m) => !existingIds.has(m.id))
  if (!fresh.length) return current.slice()

  const lastExisting = current[current.length - 1]?.time?.created ?? 0
  const firstFresh = latest[0]?.time?.created ?? 0
  if (firstFresh >= lastExisting) return current.concat(latest)
  return latest.slice()
}

/** 把更早一页（desc 顺序）合并到已有消息前面（自动转 asc 并去重） */
export function mergeOlder(existing, olderDesc) {
  const current = Array.isArray(existing) ? existing : []
  const olderAsc = Array.isArray(olderDesc) ? olderDesc.slice().reverse() : []
  if (!olderAsc.length) return current.slice()
  const existingIds = new Set(current.map((m) => m.id))
  return olderAsc.filter((m) => !existingIds.has(m.id)).concat(current)
}

export function formatNumber(value) {
  const n = Number(value ?? 0)
  if (!Number.isFinite(n)) return "0"
  const abs = Math.abs(n)
  if (abs >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, "")}B`
  if (abs >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`
  if (abs >= 1e4) return `${Math.round(n / 1e3)}k`
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}k`
  return String(Math.round(n))
}

export function formatCost(cost) {
  const n = Number(cost ?? 0)
  if (!Number.isFinite(n) || n <= 0) return ""
  if (n < 0.01) return "<$0.01"
  if (n < 0.1) return `$${n.toFixed(3)}`
  return `$${n.toFixed(2)}`
}

export function formatRelativeTime(timestamp, now = Date.now()) {
  if (!timestamp) return ""
  const diff = now - Number(timestamp)
  if (!Number.isFinite(diff) || diff < 60_000) return "刚刚"
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days} 天前`
  const d = new Date(Number(timestamp))
  const mm = String(d.getMonth() + 1).padStart(2, "0")
  const dd = String(d.getDate()).padStart(2, "0")
  const hh = String(d.getHours()).padStart(2, "0")
  const mi = String(d.getMinutes()).padStart(2, "0")
  return `${mm}-${dd} ${hh}:${mi}`
}

export function formatClockTime(timestamp) {
  if (!timestamp) return ""
  const d = new Date(Number(timestamp))
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}

export function formatModelLabel(model) {
  if (!model) return ""
  const id = model.id || model.modelID || ""
  const provider = model.providerID || ""
  if (provider && id) return `${provider}/${id}${model.variant ? ` · ${model.variant}` : ""}`
  return id || provider || ""
}

/** 选中片段作为旁路提问时的默认草稿（用户可改后再发） */
export function buildQuotePrompt(quote) {
  const cleaned = String(quote ?? "").trim()
  if (!cleaned) return ""
  const clipped = cleaned.length > 1400 ? cleaned.slice(0, 1400) + "…" : cleaned
  const quoted = clipped
    .split("\n")
    .map((line) => "> " + line)
    .join("\n")
  return `关于下面这段内容，我想弄明白其中的意思（请结合上下文解释，不要修改任何文件）：\n\n${quoted}\n\n`
}

/** 把旁路结论填回主分支输入框时的草稿（不自动发送） */
export function buildBringBackDraft(text) {
  const cleaned = String(text ?? "").trim()
  if (!cleaned) return ""
  return `以下是我在旁路分支里得到的结论，请结合主任务参考：\n\n${cleaned}\n`
}

export function safeJsonStringify(value, space = 2) {
  try {
    const text = JSON.stringify(value, null, space)
    return text === undefined ? String(value ?? "") : text
  } catch {
    return String(value ?? "")
  }
}
