import * as core from "./core.js"

const PAGE_SIZE = 30
const EVENT_TYPES = [
  "session.created",
  "session.forked",
  "session.deleted",
  "session.renamed",
  "session.archived",
  "session.unarchived",
  "session.metadata.updated",
  "session.status",
  "session.idle",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
]

const isDemo = new URLSearchParams(location.search).has("demo")
const esc = core.escapeHtml

const $ = (id) => document.getElementById(id)
const els = {
  loading: $("loading"),
  loadingText: $("loading-text"),
  offline: $("offline"),
  offlineMessage: $("offline-message"),
  offlineRetry: $("offline-retry"),
  app: $("app"),
  projectChip: $("project-chip"),
  connection: $("connection"),
  connectionText: $("connection-text"),
  refreshBtn: $("refresh-btn"),
  rootSelect: $("root-select"),
  rootCount: $("root-count"),
  tree: $("tree"),
  chatHead: $("chat-head"),
  messages: $("messages"),
  selectionPopover: $("selection-popover"),
  selectionForkBtn: $("selection-fork-btn"),
  selectionDeepBtn: $("selection-deep-btn"),
  composer: document.querySelector(".composer"),
  composerTarget: $("composer-target"),
  composerInput: $("composer-input"),
  sendBtn: $("send-btn"),
  toasts: $("toasts"),
}

const state = {
  demo: isDemo,
  info: null,
  projectID: "",
  sessions: new Map(),
  forest: { roots: [], byId: new Map(), childrenByParent: new Map(), subagentCount: 0 },
  rootId: "",
  selectedId: "",
  active: new Set(),
  optimistic: new Map(),
  messages: [],
  olderCursor: null,
  olderLoading: false,
  messagesLoading: false,
  messagesError: "",
  msgLoadToken: 0,
  msgSignature: "",
  htmlCache: new Map(),
  drafts: new Map(),
  sending: new Set(),
  forking: false,
  lightCreating: false,
  anchorCache: new Map(),
  anchorPending: new Set(),
  closeEvents: null,
  activeTimer: null,
  messageTimer: null,
  messagePollBusy: false,
  latestSoonTimer: null,
  treeRefreshTimer: null,
  projectRefreshing: null,
  projectRefreshQueued: false,
  selectionQuote: "",
  booting: false,
  manualRefreshing: false,
  lastMessageCount: 0,
}

// ---------- 客户端：真实 OpenCode / 演示 ----------

function createLiveClient() {
  const base = "/oc/api"
  const enc = encodeURIComponent

  async function request(path, { method = "GET", body, timeout } = {}) {
    let res
    try {
      res = await fetch(base + path, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: timeout ? AbortSignal.timeout(timeout) : undefined,
      })
    } catch {
      throw new Error("无法连接本地 Branchline 服务，请确认终端里的服务还在运行。")
    }
    const text = await res.text()
    let json = null
    if (text) {
      try {
        json = JSON.parse(text)
      } catch {
        json = null
      }
    }
    if (!res.ok) {
      const err = new Error(json?.message || json?.error || `请求失败（${res.status}）`)
      err.status = res.status
      err.code = json?.kind || json?._tag || ""
      throw err
    }
    return json
  }

  return {
    demo: false,

    async info() {
      try {
        const res = await fetch("/healthz", { cache: "no-store" })
        const json = await res.json().catch(() => null)
        return json || { ok: false, error: "本地服务返回异常" }
      } catch {
        return { ok: false, error: "无法连接本地 Branchline 服务，请确认 branchline-server.mjs 还在运行。" }
      }
    },

    async recentSessions(limit = 20) {
      return request(`/session?limit=${limit}&order=desc`)
    },

    async getSession(id) {
      const json = await request(`/session/${enc(id)}`)
      return json?.data ?? null
    },

    async projectSessions(projectID) {
      const seen = new Set()
      const out = []
      let cursor = null
      for (let page = 0; page < 25; page++) {
        const query = cursor
          ? `/session?limit=200&cursor=${enc(cursor)}`
          : `/session?limit=200&order=desc&project=${enc(projectID)}`
        const json = await request(query)
        const items = Array.isArray(json?.data) ? json.data : []
        for (const s of items) {
          if (s?.id && !seen.has(s.id)) {
            seen.add(s.id)
            out.push(s)
          }
        }
        cursor = json?.cursor?.next ?? null
        if (!cursor || !items.length) break
      }
      return out
    },

    async messages(sessionID, { limit, order, cursor } = {}) {
      const params = new URLSearchParams()
      if (limit) params.set("limit", String(limit))
      if (cursor) {
        params.set("cursor", cursor)
      } else if (order) {
        params.set("order", order)
      }
      return request(`/session/${enc(sessionID)}/message?${params.toString()}`)
    },

    async messageById(sessionID, messageID) {
      return request(`/session/${enc(sessionID)}/message/${enc(messageID)}`)
    },

    async active() {
      const json = await request("/session/active")
      return json?.data ?? {}
    },

    async fork(sessionID, before) {
      const json = await request(`/session/${enc(sessionID)}/fork`, {
        method: "POST",
        body: before ? { before } : {},
      })
      return json?.data ?? null
    },

    async createSession({ title, metadata, location } = {}) {
      const body = {}
      if (title) body.title = title
      if (metadata) body.metadata = metadata
      if (location?.directory) body.location = { directory: location.directory }
      const json = await request("/session", { method: "POST", body })
      return json?.data ?? null
    },

    async prompt(sessionID, text) {
      const json = await request(`/session/${enc(sessionID)}/prompt`, {
        method: "POST",
        body: { text },
      })
      return json?.data ?? null
    },

    async rename(sessionID, title) {
      await request(`/session/${enc(sessionID)}`, { method: "PATCH", body: { title } })
    },

    events({ onEvent, onState } = {}) {
      const es = new EventSource("/oc/api/event?types=" + EVENT_TYPES.join(","))
      es.onopen = () => onState?.("open")
      es.onerror = () => onState?.("error")
      es.onmessage = (event) => {
        let payload = null
        try {
          payload = JSON.parse(event.data)
        } catch {
          return
        }
        if (!payload || payload.type === "server.connected") return
        onEvent?.(payload)
      }
      return () => es.close()
    },
  }
}

let client = null

// ---------- 小工具 ----------

function getSelected() {
  return state.forest.byId.get(state.selectedId) ?? null
}

function getRoot() {
  return state.forest.byId.get(state.rootId) ?? null
}

function isRunning(id) {
  if (!id) return false
  if (state.active.has(id)) return true
  const expires = state.optimistic.get(id)
  return !!expires && expires > Date.now()
}

function anchorKey(session) {
  const fork = session?.fork
  if (!fork?.sessionID) return ""
  return `${fork.sessionID}|${fork.boundary?.type ?? ""}|${fork.boundary?.messageID ?? ""}`
}

function rebuildForest() {
  state.forest = core.buildForest([...state.sessions.values()])
}

function truncateText(text, max) {
  const value = String(text ?? "")
  if (value.length <= max) return value
  return value.slice(0, max) + "\n…（已截断）"
}

function setConnection(kind, text) {
  els.connection.className = `conn conn-${kind}`
  els.connectionText.textContent = text
}

function positionToasts() {
  const rect = els.messages?.getBoundingClientRect?.()
  if (!rect || rect.width < 10 || rect.height < 10) return
  els.toasts.style.left = `${Math.round(rect.left + rect.width / 2)}px`
  els.toasts.style.bottom = `${Math.round(window.innerHeight - rect.bottom + 16)}px`
  els.toasts.style.top = "auto"
  els.toasts.style.width = `${Math.round(Math.max(200, Math.min(rect.width - 32, 560)))}px`
}

function toast(message, variant = "info", duration = 3200) {
  positionToasts()
  const el = document.createElement("div")
  el.className = "toast" + (variant === "success" || variant === "error" ? ` ${variant}` : "")
  el.textContent = message
  els.toasts.appendChild(el)
  while (els.toasts.children.length > 4) els.toasts.firstElementChild?.remove()
  requestAnimationFrame(() => el.classList.add("show"))
  setTimeout(() => {
    el.classList.remove("show")
    setTimeout(() => el.remove(), 260)
  }, duration)
}

function persistUrl() {
  if (state.demo) return
  const url = new URL(location.href)
  url.searchParams.delete("demo")
  if (state.rootId) url.searchParams.set("root", state.rootId)
  else url.searchParams.delete("root")
  if (state.selectedId && state.selectedId !== state.rootId) url.searchParams.set("session", state.selectedId)
  else url.searchParams.delete("session")
  history.replaceState(null, "", url)
}

function updateProjectChip() {
  const root = getRoot()
  const dir = core.sessionProjectDirectory(root) || core.sessionProjectDirectory(getSelected())
  if (!dir) {
    els.projectChip.classList.add("hidden")
    return
  }
  els.projectChip.classList.remove("hidden")
  els.projectChip.textContent = dir
  els.projectChip.title = `项目目录：${dir}`
}

// ---------- 启动 / 离线 ----------

function showLoading(text = "正在连接 OpenCode 后台服务…") {
  els.loadingText.textContent = text
  els.offline.classList.add("hidden")
  els.app.classList.add("hidden")
  els.loading.classList.remove("hidden")
}

function showOffline(err) {
  els.loading.classList.add("hidden")
  els.app.classList.add("hidden")
  els.offline.classList.remove("hidden")
  els.offlineMessage.textContent = err?.message || "无法连接 OpenCode 后台服务。"
  els.offlineRetry.disabled = false
  els.offlineRetry.textContent = "重试连接"
  if (state.demo) {
    // 演示模式理论上不会走到这里；保留兜底
  } else {
    setConnection("warn", "离线")
  }
}

function showApp() {
  els.loading.classList.add("hidden")
  els.offline.classList.add("hidden")
  els.app.classList.remove("hidden")
  if (state.demo) {
    setConnection("demo", "演示模式 · 内存数据")
  } else {
    setConnection("open", state.info?.version ? `OpenCode v${state.info.version}` : "OpenCode 已连接")
  }
}

async function gatherInitialData() {
  const params = new URLSearchParams(location.search)
  let preferredSession = params.get("session")
  const preferredRoot = params.get("root")
  if (!preferredSession && preferredRoot) preferredSession = preferredRoot

  let target = null
  if (preferredSession) {
    try {
      target = await client.getSession(preferredSession)
    } catch {
      target = null
    }
  }

  if (!target) {
    const recent = await client.recentSessions(20)
    let candidate = recent?.data?.[0] ?? null
    if (!candidate) throw new Error("还没有任何会话。先在 OpenCode 里聊一句，再回来刷新。")

    let cur = candidate
    const seen = new Set()
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      const parentId = core.branchParentId(cur)
      if (!parentId) break
      let parent = state.sessions.get(parentId)
      if (!parent) {
        try {
          parent = await client.getSession(parentId)
        } catch {
          parent = null
        }
      }
      if (!parent) break
      cur = parent
    }
    target = cur
  }

  if (!target) throw new Error("无法确定主会话")
  const projectID = target.projectID
  if (!projectID) throw new Error("会话缺少 projectID，无法加载项目分支")

  const list = await client.projectSessions(projectID)
  if (!list.some((s) => s.id === target.id)) list.push(target)
  return { target, projectID, list, preferredRoot }
}

function applyInitialData({ target, projectID, list, preferredRoot }) {
  state.projectID = projectID
  state.sessions = new Map(list.filter((s) => s?.id).map((s) => [s.id, s]))
  rebuildForest()

  let rootId = preferredRoot && state.forest.byId.has(preferredRoot) ? preferredRoot : core.resolveRootId(target.id, state.forest.byId)
  if (!state.forest.byId.has(rootId)) {
    rootId = state.forest.roots[0]?.id || target.id
  }
  state.rootId = rootId
  state.selectedId = state.forest.byId.has(target.id) ? target.id : rootId

  updateProjectChip()
  renderRootSelect()
  renderTree()
  renderHeader()
  syncComposer({ loadDraft: true })
  renderMessages()
  persistUrl()
}

async function boot() {
  if (state.booting) return
  state.booting = true
  showLoading(state.demo ? "正在准备演示数据…" : "正在连接 OpenCode 后台服务…")
  try {
    const info = await client.info()
    if (!info?.ok) throw new Error(info?.error || "OpenCode 后台服务不可用")
    state.info = info
    const initial = await gatherInitialData()
    applyInitialData(initial)
    showApp()
    connectEvents()
    scheduleActivePoll(0)
    await loadMessagesForSelected({ initial: true })
    state.booting = false
  } catch (err) {
    state.booting = false
    showOffline(err)
  }
}

// ---------- 会话树 / 标题栏 ----------

function renderRootSelect() {
  const roots = state.forest.roots
  els.rootCount.textContent = roots.length ? `${roots.length} 个` : ""
  if (!roots.length) {
    els.rootSelect.innerHTML = `<option value="">（暂无主会话）</option>`
    els.rootSelect.disabled = true
    return
  }
  els.rootSelect.disabled = false
  els.rootSelect.innerHTML = roots
    .map(
      (root) =>
        `<option value="${esc(root.id)}">${esc(core.snippet(core.sessionTitle(root), 44))}</option>`,
    )
    .join("")
  if (state.forest.byId.has(state.rootId)) els.rootSelect.value = state.rootId
}

function nodeMetaHtml(session) {
  const running = isRunning(session.id)
  const rel = core.formatRelativeTime(session.time?.updated ?? session.time?.created)
  return `<span class="node-meta">
    <span class="node-status"><i class="node-status-dot"></i><span class="node-status-text">${running ? "运行中" : "空闲"}</span></span>
    <span class="sep">·</span>
    <span class="node-time">${esc(rel)}</span>
  </span>`
}

function renderTree() {
  const forest = state.forest
  const root = forest.byId.get(state.rootId)
  if (!root) {
    els.tree.innerHTML = `<div class="tree-empty">暂无会话</div>`
    return
  }

  const branches = core.flattenBranches(root.id, forest.childrenByParent)
  const directChildren = forest.childrenByParent.get(root.id) ?? []
  const rootCurrent = root.id === state.selectedId
  const rootRunning = isRunning(root.id)
  const rootAnchor = branches.length
    ? `主分支 · ${directChildren.length} 条旁路${branches.length > directChildren.length ? `（共 ${branches.length} 个旁路节点）` : ""}`
    : "主分支 · 暂无旁路"

  const branchNodeHtml = (session, depth) => {
    const kids = forest.childrenByParent.get(session.id) ?? []
    const current = session.id === state.selectedId
    const running = isRunning(session.id)
    const title = core.sessionTitle(session)
    const key = anchorKey(session)
    const light = !session.fork?.sessionID ? core.lightBranchMeta(session) : null
    const parentId = core.branchParentId(session)
    const parent = parentId ? forest.byId.get(parentId) : null
    const fallback = light
      ? light.quote
        ? `轻旁路 · 只带所选「${core.snippet(light.quote, 22)}」`
        : "轻旁路 · 不携带历史"
      : parentId
        ? `分叉自「${core.snippet(parent ? core.sessionTitle(parent) : "主会话", 18)}」`
        : "旁路分支"
    const anchor = light ? fallback : (state.anchorCache.get(key) ?? fallback)

    return `<div class="branch-wrap">
      <button class="node side${current ? " current" : ""}${running ? " running" : ""}" type="button" data-session-id="${esc(session.id)}"${current ? ' aria-current="true"' : ""} title="${esc(title)}">
        <span class="node-rail" aria-hidden="true"><span class="dot-side"></span></span>
        <span class="node-body">
          <span class="node-row1">
            <span class="tag tag-side${light ? " tag-lite" : ""}">${light ? "轻旁路" : "旁路"}</span>
            ${depth > 1 ? `<span class="tag tag-depth">${depth} 层</span>` : ""}
            <span class="node-title">${esc(title)}</span>
            ${current ? `<span class="current-mark">当前</span>` : ""}
          </span>
          ${nodeMetaHtml(session)}
          <span class="node-anchor" data-anchor-key="${esc(key)}" data-anchor-for="${esc(session.id)}">↳ ${esc(anchor)}</span>
        </span>
      </button>
      ${kids.length ? `<div class="children">${kids.map((kid) => branchNodeHtml(kid, depth + 1)).join("")}</div>` : ""}
    </div>`
  }

  const hint = !branches.length
    ? `<div class="tree-hint">还没有旁路分支。点右侧「从此开旁路」，或划选 AI 回复里的一段话，选择「轻旁路（只带所选）」或「深旁路（带上下文）」；旁路里的对话不会写入主分支上下文。</div>`
    : ""

  els.tree.innerHTML = `<div class="tree-root">
    <button class="node root${rootCurrent ? " current" : ""}${rootRunning ? " running" : ""}" type="button" data-session-id="${esc(root.id)}"${rootCurrent ? ' aria-current="true"' : ""} title="${esc(core.sessionTitle(root))}">
      <span class="node-rail" aria-hidden="true"><span class="dot-main"></span></span>
      <span class="node-body">
        <span class="node-row1">
          <span class="tag tag-main">主线</span>
          <span class="node-title">${esc(core.sessionTitle(root))}</span>
          ${rootCurrent ? `<span class="current-mark">当前</span>` : ""}
        </span>
        ${nodeMetaHtml(root)}
        <span class="node-anchor root-note">${esc(rootAnchor)}</span>
      </span>
    </button>
    ${branches.length ? `<div class="children">${directChildren.map((child) => branchNodeHtml(child, 1)).join("")}</div>` : hint}
  </div>`

  hydrateAnchors(branches.map((b) => b.session))
}

function hydrateAnchors(branches) {
  for (const session of branches) {
    const fork = session?.fork
    const key = anchorKey(session)
    if (!key || !fork?.sessionID || !fork.boundary?.messageID) continue
    if (state.anchorCache.has(key) || state.anchorPending.has(key)) continue
    state.anchorPending.add(key)
    const parent = state.forest.byId.get(fork.sessionID)
    const fallback = `分叉自「${core.snippet(parent ? core.sessionTitle(parent) : "主会话", 18)}」`

    client
      .messageById(fork.sessionID, fork.boundary.messageID)
      .then((json) => {
        const message = json?.data
        const preview = core.messagePreview(message, 26)
        if (!preview) {
          if (message?.type === "idle") {
            return fork.boundary.type === "before" ? "在上一回合结束前分叉" : "接在会话末尾分叉（完整历史）"
          }
          return fallback
        }
        return fork.boundary.type === "before" ? `在「${preview}」之前分叉` : `接在「${preview}」之后分叉`
      })
      .catch(() => fallback)
      .then((label) => {
        state.anchorPending.delete(key)
        state.anchorCache.set(key, label)
        for (const el of document.querySelectorAll("[data-anchor-for]")) {
          if (el.getAttribute("data-anchor-for") === session.id) el.textContent = "↳ " + label
        }
      })
  }
}

function updateTreeStatuses() {
  for (const node of els.tree.querySelectorAll(".node[data-session-id]")) {
    const id = node.getAttribute("data-session-id")
    const running = isRunning(id)
    node.classList.toggle("running", running)
    const text = node.querySelector(".node-status-text")
    if (text) text.textContent = running ? "运行中" : "空闲"
  }
}

function isForkDisabled() {
  if (state.forking || state.lightCreating || state.messagesLoading) return true
  if (!state.messagesError && state.messages.length === 0) return true
  return false
}

function forkButtonTitle(disabled) {
  return disabled
    ? "当前会话还没有消息，先发一句再开旁路"
    : "以当前会话为起点创建旁路分支（复制当前历史，不影响主分支；长会话首轮更慢/更贵，可划选文字用轻旁路）"
}

const ICON_BACK = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M9.5 3.5 5 8l4.5 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`
const ICON_BRANCH = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 3v10M5 7c0 3 4 2.4 6 4.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="5" cy="3" r="1.6" fill="currentColor"/><circle cx="11" cy="12" r="1.6" fill="currentColor"/></svg>`

function renderHeader() {
  const session = getSelected()
  if (!session) {
    els.chatHead.innerHTML = ""
    return
  }
  const side = state.selectedId !== state.rootId
  const depth = core.branchDepth(session, state.forest.byId)
  const running = isRunning(session.id)
  const title = core.sessionTitle(session)
  const lightMeta = !session.fork?.sessionID ? core.lightBranchMeta(session) : null
  const isLight = !!lightMeta
  const parentId = core.branchParentId(session)
  const parent = parentId ? state.forest.byId.get(parentId) : null
  const model = core.formatModelLabel(session.model)
  const tokens = session.tokens ?? {}
  const tokenTotal = (Number(tokens.input) || 0) + (Number(tokens.output) || 0)
  const cost = core.formatCost(session.cost)
  const updated = core.formatRelativeTime(session.time?.updated ?? session.time?.created)
  const forkDisabled = isForkDisabled()

  els.chatHead.innerHTML = `<div class="chat-title-row">
    <div class="chat-badges">
      <span class="badge-${side ? "side" : "main"}">${side ? (isLight ? "轻旁路分支" : "旁路分支") : "主分支"}</span>
      ${side && depth > 1 ? `<span class="badge-depth">第 ${depth} 层</span>` : ""}
    </div>
    <h1 class="chat-title">${esc(title)}</h1>
    <span class="status-pill${running ? " running" : ""}"><span class="status-dot"></span><span class="status-text">${running ? "运行中" : "空闲"}</span></span>
    <div class="chat-actions">
      ${side ? `<button class="btn btn-outline-main btn-sm" type="button" data-action="back-root" title="返回主分支">${ICON_BACK}回主分支</button>` : ""}
      <button class="btn btn-side btn-sm" type="button" data-action="light-fork-now" title="轻旁路：新建独立会话，不携带当前历史（快、省 token；适合查术语/小问题），不会影响主分支">${ICON_BRANCH}轻旁路</button>
      <button class="btn btn-outline-side btn-sm" type="button" data-action="fork-now"${forkDisabled ? " disabled" : ""} title="${esc(forkButtonTitle(forkDisabled))}">${ICON_BRANCH}从此开旁路</button>
    </div>
  </div>
  <div class="chat-meta">
    ${model ? `<span class="meta-item">${esc(model)}</span><span class="meta-sep">·</span>` : ""}
    ${tokenTotal ? `<span class="meta-item">${esc(core.formatNumber(tokenTotal))} tokens</span><span class="meta-sep">·</span>` : ""}
    ${cost ? `<span class="meta-item">${esc(cost)}</span><span class="meta-sep">·</span>` : ""}
    <span class="meta-item">更新于 ${esc(updated)}</span>
    ${isLight ? `<span class="meta-item">${lightMeta.quote ? "仅引用片段 · 不带完整历史" : "不携带历史 · 独立会话"}</span>` : ""}
    ${side && parentId ? `<span class="meta-item meta-fork-origin" title="${isLight ? "轻旁路来源" : "Fork 来源"}">${isLight ? "来自" : "分叉自"}「${esc(core.snippet(parent ? core.sessionTitle(parent) : "主会话", 26))}」</span>` : ""}
    <span class="meta-item meta-mono" title="会话 ID">${esc(core.snippet(session.id, 26))}</span>
  </div>`

  document.title = `${title} · Branchline`
}

function syncHeaderState() {
  const session = getSelected()
  if (!session) return
  const running = isRunning(session.id)
  const pill = els.chatHead.querySelector(".status-pill")
  if (pill) {
    pill.classList.toggle("running", running)
    const text = pill.querySelector(".status-text")
    if (text) text.textContent = running ? "运行中" : "空闲"
  }
  const forkBtn = els.chatHead.querySelector('[data-action="fork-now"]')
  if (forkBtn) {
    const disabled = isForkDisabled()
    forkBtn.disabled = disabled
    forkBtn.title = forkButtonTitle(disabled)
  }
  const lightBtn = els.chatHead.querySelector('[data-action="light-fork-now"]')
  if (lightBtn) lightBtn.disabled = state.forking || state.lightCreating
  updateTreeStatuses()
  renderComposerTarget()
}

// ---------- 消息 ----------

function renderComposerTarget() {
  const session = getSelected()
  if (!session) {
    els.composerTarget.innerHTML = ""
    return
  }
  const side = state.selectedId !== state.rootId
  const running = isRunning(session.id)
  const lightMeta = !session.fork?.sessionID ? core.lightBranchMeta(session) : null
  els.composer.classList.toggle("side", side)
  els.composerTarget.innerHTML = `<span class="target-dot"></span><span>发送到 <strong>${side ? (lightMeta ? "轻旁路" : "旁路分支") : "主分支"}</strong></span><span class="target-title">· ${esc(core.snippet(core.sessionTitle(session), 28))}</span>${
    running ? `<span class="composer-running"><span class="mini-dot"></span>回复中…</span>` : ""
  }`
}

function autoGrowInput() {
  els.composerInput.style.height = "auto"
  els.composerInput.style.height = Math.min(els.composerInput.scrollHeight, 200) + "px"
}

function updateSendButton() {
  const sid = state.selectedId
  const sending = state.sending.has(sid)
  const hasText = !!els.composerInput.value.trim()
  els.sendBtn.disabled = !hasText || sending || !sid
  els.sendBtn.textContent = sending ? "发送中…" : "发送"
}

function syncComposer({ loadDraft = false } = {}) {
  const session = getSelected()
  if (!session) {
    els.composerInput.disabled = true
    els.composerInput.value = ""
    els.sendBtn.disabled = true
    return
  }
  const side = state.selectedId !== state.rootId
  els.composerInput.disabled = false
  if (loadDraft) {
    els.composerInput.value = state.drafts.get(session.id) ?? ""
  }
  els.composerInput.placeholder = side
    ? "在旁路里追问…（不会写入主分支上下文）"
    : "在主分支输入消息…"
  renderComposerTarget()
  updateSendButton()
  autoGrowInput()
}

function focusComposerEnd() {
  if (els.composerInput.disabled) return
  els.composerInput.focus()
  const len = els.composerInput.value.length
  try {
    els.composerInput.setSelectionRange(len, len)
  } catch {}
  autoGrowInput()
}

function renderMessages({ toBottom = false, preserveTop = false } = {}) {
  const box = els.messages
  if (state.messagesLoading && !state.messages.length) {
    box.innerHTML = `<div class="msg-skeleton" aria-label="正在加载消息">
      <div class="sk-card"><div class="sk-line w40"></div><div class="sk-line w90"></div><div class="sk-line w70"></div></div>
      <div class="sk-card"><div class="sk-line w40"></div><div class="sk-line w90"></div><div class="sk-line w90"></div><div class="sk-line w70"></div></div>
      <div class="sk-card"><div class="sk-line w40"></div><div class="sk-line w70"></div></div>
    </div>`
    return
  }

  if (state.messagesError && !state.messages.length) {
    box.innerHTML = `<div class="messages-empty">
      <div class="empty-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M12 8v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="16.5" r="1" fill="currentColor"/><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.6"/></svg></div>
      <h3>加载消息失败</h3>
      <p>${esc(state.messagesError)}</p>
      <button class="btn btn-sm" type="button" data-action="retry-messages">重试</button>
    </div>`
    return
  }

  const side = state.selectedId !== state.rootId
  if (!state.messages.length) {
    box.innerHTML = `<div class="messages-empty">
      <div class="empty-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M6 5.5h12a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 18 15.5H9l-4.5 3v-11A1.5 1.5 0 0 1 6 5.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></div>
      <h3>还没有消息</h3>
      <p>${side ? "这是一条空旁路分支。在下方输入问题，或回主分支继续。" : "在下方输入第一条消息，开始主分支对话；聊几句后可以从这里开旁路分支。"}</p>
    </div>`
    return
  }

  const prevTop = box.scrollTop
  const prevHeight = box.scrollHeight
  const nearBottom = prevHeight - prevTop - box.clientHeight < 120
  const stick = toBottom || (!preserveTop && nearBottom)

  const parts = []
  if (state.olderCursor) {
    parts.push(`<div class="load-older"><button class="btn btn-ghost btn-sm" type="button" data-action="load-older"${state.olderLoading ? " disabled" : ""}>${
      state.olderLoading ? `<span class="spinner" aria-hidden="true"></span>加载中…` : "加载更早消息"
    }</button></div>`)
  }
  for (const message of state.messages) {
    const html = renderMessage(message)
    if (html) parts.push(html)
  }
  box.innerHTML = parts.join("")

  if (stick) box.scrollTop = box.scrollHeight
  else if (preserveTop) box.scrollTop = prevTop + (box.scrollHeight - prevHeight)
  else box.scrollTop = prevTop
}

function messageHtml(message) {
  if (!message) return ""

  if (message.type === "user") {
    const text = String(message.text ?? "")
    return `<article class="msg user" data-message-id="${esc(message.id)}" data-role="user">
      <div class="avatar avatar-user" aria-hidden="true">你</div>
      <div class="msg-body">
        <div class="msg-bubble">${esc(text)}</div>
        <div class="msg-meta">
          <span class="msg-time">${esc(core.formatClockTime(message.time?.created))}</span>
          <span class="msg-actions">
            <button class="msg-action" type="button" data-action="fork-before" data-msg-id="${esc(message.id)}" title="在这条消息之前创建旁路分支，从这个提问重新出发">↳ 从此前分叉</button>
          </span>
        </div>
      </div>
    </article>`
  }

  if (message.type === "idle") {
    const outcomeLabels = { succeeded: "已完成", failed: "失败", interrupted: "已中断" }
    const label = outcomeLabels[message.outcome] || ""
    return `<div class="turn-end" role="separator"><span>回合结束${label ? ` · ${label}` : ""}</span></div>`
  }

  if (message.type !== "assistant") return ""

  const content = Array.isArray(message.content) ? message.content : []
  const blocks = []
  let hasText = false

  for (const item of content) {
    if (!item) continue
    if (item.type === "text") {
      const text = String(item.text ?? "")
      if (!text.trim()) continue
      hasText = true
      blocks.push(`<div class="rich">${core.renderMarkdown(text)}</div>`)
    } else if (item.type === "reasoning") {
      const text = String(item.text ?? "")
      if (!text.trim()) continue
      blocks.push(`<details class="detail-block detail-reasoning">
        <summary><span class="detail-label">思考过程</span><span class="detail-hint">${esc(core.formatNumber(text.length))} 字</span></summary>
        <div class="detail-body plain">${esc(text)}</div>
      </details>`)
    } else if (item.type === "tool") {
      const status = item.state?.status ?? "other"
      const statusClass =
        status === "completed" ? "completed" : status === "running" ? "running" : status === "error" || status === "failed" ? "error" : "other"
      const statusLabel =
        status === "completed" ? "完成" : status === "running" ? "执行中" : status === "error" || status === "failed" ? "出错" : status
      const bodyParts = []
      if (item.state?.input !== undefined) {
        const inputText = core.safeJsonStringify(item.state.input, 2)
        if (inputText.trim()) {
          bodyParts.push(`<div class="tool-section"><span class="tool-label">调用参数</span><pre class="tool-pre">${esc(truncateText(inputText, 2200))}</pre></div>`)
        }
      }
      if (item.state?.content !== undefined && item.state?.content !== null) {
        const raw = item.state.content
        const outputText = typeof raw === "string" ? raw : core.safeJsonStringify(raw, 2)
        if (outputText.trim()) {
          bodyParts.push(`<div class="tool-section"><span class="tool-label">返回</span><pre class="tool-pre">${esc(truncateText(outputText, 2200))}</pre></div>`)
        }
      }
      blocks.push(`<details class="detail-block detail-tool">
        <summary><span class="detail-label">工具</span><span class="tool-name">${esc(item.name || "tool")}</span><span class="tool-status ${statusClass}">${esc(statusLabel)}</span></summary>
        ${bodyParts.length ? `<div class="detail-body">${bodyParts.join("")}</div>` : ""}
      </details>`)
    }
  }

  if (!blocks.length) return ""

  const side = state.selectedId !== state.rootId
  const actions = []
  if (hasText) {
    actions.push(`<button class="msg-action" type="button" data-action="copy" data-msg-id="${esc(message.id)}" title="复制这条回复的纯文本">复制</button>`)
    if (side) {
      actions.push(`<button class="msg-action" type="button" data-action="bring-back" data-msg-id="${esc(message.id)}" title="把这条回复作为草稿填入主分支输入框（不会自动发送）">↩ 带回主分支</button>`)
    }
  }

  return `<article class="msg assistant" data-message-id="${esc(message.id)}" data-role="assistant">
    <div class="avatar avatar-ai" aria-hidden="true">AI</div>
    <div class="msg-body">
      <div class="msg-head"><span class="msg-name">AI</span><span class="msg-time">${esc(core.formatClockTime(message.time?.created))}</span></div>
      <div class="msg-content">${blocks.join("")}</div>
      ${actions.length ? `<div class="msg-actions">${actions.join("")}</div>` : ""}
    </div>
  </article>`
}

function renderMessage(message) {
  const version = core.messagesSignature([message])
  const cached = state.htmlCache.get(message.id)
  if (cached && cached.v === version) return cached.h
  const html = messageHtml(message)
  if (state.htmlCache.size > 160) state.htmlCache.clear()
  state.htmlCache.set(message.id, { v: version, h: html })
  return html
}

// ---------- 选择会话 / 加载消息 ----------

async function selectSession(id, opts = {}) {
  if (!id || !state.forest.byId.has(id)) return
  if (id === state.selectedId && !opts.force) return

  state.selectedId = id
  let rootId = core.resolveRootId(id, state.forest.byId)
  if (!state.forest.byId.has(rootId)) rootId = state.rootId || state.forest.roots[0]?.id || id
  state.rootId = rootId

  persistUrl()
  renderRootSelect()
  renderTree()
  renderHeader()
  syncComposer({ loadDraft: true })
  hideSelectionPopover()
  stopMessagePoll()
  scheduleActivePoll(40)

  await loadMessagesForSelected({ initial: true })
  if (opts.focusComposer) focusComposerEnd()
}

async function loadMessagesForSelected() {
  const sid = state.selectedId
  if (!sid) return
  const token = ++state.msgLoadToken
  state.messages = []
  state.olderCursor = null
  state.olderLoading = false
  state.messagesError = ""
  state.msgSignature = ""
  state.htmlCache.clear()
  state.lastMessageCount = 0
  state.messagesLoading = true
  stopMessagePoll()
  renderMessages()
  syncHeaderState()
  syncComposer()

  try {
    const resp = await client.messages(sid, { limit: PAGE_SIZE, order: "desc" })
    if (token !== state.msgLoadToken || state.selectedId !== sid) return
    const list = Array.isArray(resp?.data) ? resp.data : []
    const asc = list.slice().reverse()
    state.messages = asc
    state.messagesLoading = false
    state.olderCursor = list.length >= PAGE_SIZE ? (resp?.cursor?.next ?? null) : null
    state.msgSignature = core.messagesSignature(asc)
    state.lastMessageCount = asc.length
    renderMessages({ toBottom: true })
    syncHeaderState()
    if (isRunning(sid)) startMessagePoll()
  } catch (err) {
    if (token !== state.msgLoadToken || state.selectedId !== sid) return
    state.messagesLoading = false
    state.messagesError = err?.message || "加载消息失败"
    renderMessages()
    syncHeaderState()
  }
}

async function loadOlderMessages() {
  const sid = state.selectedId
  if (!sid || !state.olderCursor || state.olderLoading) return
  const token = state.msgLoadToken
  state.olderLoading = true
  updateOlderButton()

  try {
    const resp = await client.messages(sid, { limit: PAGE_SIZE, cursor: state.olderCursor })
    if (token !== state.msgLoadToken || state.selectedId !== sid) return
    const items = Array.isArray(resp?.data) ? resp.data : []
    state.olderLoading = false
    state.olderCursor = items.length >= PAGE_SIZE ? (resp?.cursor?.next ?? null) : null
    if (items.length) {
      const before = state.messages.length
      state.messages = core.mergeOlder(state.messages, items)
      if (state.messages.length !== before) {
        state.msgSignature = core.messagesSignature(state.messages)
        renderMessages({ preserveTop: true })
        return
      }
    }
    renderMessages()
  } catch (err) {
    if (token !== state.msgLoadToken) return
    state.olderLoading = false
    toast(err?.message || "加载更早消息失败", "error")
    renderMessages()
  }
}

function updateOlderButton() {
  const btn = els.messages.querySelector('[data-action="load-older"]')
  if (!btn) return
  btn.disabled = state.olderLoading
  btn.innerHTML = state.olderLoading ? `<span class="spinner" aria-hidden="true"></span>加载中…` : "加载更早消息"
}

function stopMessagePoll() {
  if (state.messageTimer) {
    clearTimeout(state.messageTimer)
    state.messageTimer = null
  }
}

function startMessagePoll() {
  if (state.messageTimer) return
  const tick = async () => {
    state.messageTimer = null
    const sid = state.selectedId
    if (!sid || !isRunning(sid)) return
    if (!document.hidden) await fetchLatestSelectedMessages()
    if (state.selectedId === sid && isRunning(sid)) {
      state.messageTimer = setTimeout(tick, state.demo ? 650 : 900)
    }
  }
  state.messageTimer = setTimeout(tick, 300)
}

async function fetchLatestSelectedMessages() {
  if (state.messagePollBusy || state.messagesLoading) return
  const sid = state.selectedId
  const token = state.msgLoadToken
  if (!sid) return
  state.messagePollBusy = true
  try {
    const resp = await client.messages(sid, { limit: PAGE_SIZE, order: "desc" })
    if (state.selectedId !== sid || state.msgLoadToken !== token || state.messagesLoading) return
    const asc = Array.isArray(resp?.data) ? resp.data.slice().reverse() : []
    if (!asc.length && state.messages.length) return
    const merged = core.mergeMessages(state.messages, asc)
    const sig = core.messagesSignature(merged)
    if (sig !== state.msgSignature) {
      state.messages = merged
      state.msgSignature = sig
      if (state.messagesError) state.messagesError = ""
      if (!state.olderCursor && asc.length >= PAGE_SIZE) state.olderCursor = resp?.cursor?.next ?? null
      renderMessages()
      syncHeaderState()
    }
    if (state.messages.length !== state.lastMessageCount) {
      state.lastMessageCount = state.messages.length
      syncHeaderState()
    }
  } catch {
    // 轮询失败静默忽略，下一轮或 SSE 会纠正
  } finally {
    state.messagePollBusy = false
  }
}

function fetchLatestSelectedSoon(delay = 100) {
  clearTimeout(state.latestSoonTimer)
  state.latestSoonTimer = setTimeout(() => {
    state.latestSoonTimer = null
    if (state.selectedId && isRunning(state.selectedId)) startMessagePoll()
    fetchLatestSelectedMessages()
  }, delay)
}

// ---------- 活跃状态 ----------

async function refreshActiveNow() {
  let map = {}
  try {
    map = (await client.active()) ?? {}
  } catch {
    return
  }
  const next = new Set(Object.keys(map))
  const prev = state.active
  const changed = new Set()
  for (const id of new Set([...prev, ...next])) {
    if (prev.has(id) !== next.has(id)) changed.add(id)
  }
  const now = Date.now()
  for (const [id, expires] of state.optimistic) {
    if (expires <= now && !next.has(id)) {
      state.optimistic.delete(id)
      changed.add(id)
    }
  }
  state.active = next
  if (!changed.size) return

  const selected = state.selectedId
  if (selected && changed.has(selected)) {
    if (isRunning(selected)) startMessagePoll()
    else fetchLatestSelectedSoon(60)
  }
  syncHeaderState()
}

function scheduleActivePoll(delay) {
  clearTimeout(state.activeTimer)
  const anyOptimistic = [...state.optimistic.values()].some((expires) => expires > Date.now())
  const selectedBusy = !!state.selectedId && isRunning(state.selectedId)
  const nextDelay = delay ?? (selectedBusy || anyOptimistic ? (state.demo ? 700 : 1200) : 5000)
  state.activeTimer = setTimeout(async () => {
    state.activeTimer = null
    if (!document.hidden) {
      await refreshActiveNow()
      if (state.selectedId && isRunning(state.selectedId)) startMessagePoll()
    }
    scheduleActivePoll()
  }, nextDelay)
}

// ---------- 发送 / 分叉 / 带回 ----------

async function sendMessage() {
  const sid = state.selectedId
  if (!sid) return
  const text = els.composerInput.value.trim()
  if (!text || state.sending.has(sid)) return

  state.sending.add(sid)
  updateSendButton()
  try {
    await client.prompt(sid, text)
    state.drafts.set(sid, "")
    if (state.selectedId === sid) {
      els.composerInput.value = ""
      autoGrowInput()
      updateSendButton()
    }
    state.optimistic.set(sid, Date.now() + 5000)
    if (!state.active.has(sid)) state.active.add(sid)
    if (state.selectedId === sid) {
      startMessagePoll()
      syncHeaderState()
    }
    scheduleActivePoll(250)
    maybeAutoRenameBranch(sid, text)
  } catch (err) {
    toast(err?.message || "发送失败", "error")
  } finally {
    state.sending.delete(sid)
    if (state.selectedId === sid) updateSendButton()
  }
}

function maybeAutoRenameBranch(sessionId, text) {
  const session = state.sessions.get(sessionId)
  if (!session?.fork) return
  const title = core.sessionTitle(session)
  if (!/\(\s*fork\s*#\d+\s*\)\s*$/i.test(title)) return
  const newTitle = core.snippet(String(text).replace(/\s+/g, " "), 26)
  if (!newTitle) return
  session.title = newTitle
  renderRootSelect()
  renderTree()
  if (state.selectedId === sessionId) renderHeader()
  client
    .rename(sessionId, newTitle)
    .then(() => scheduleTreeRefresh(150))
    .catch(() => {})
}

async function createFork({ before, quote } = {}) {
  if (state.forking) return
  const srcId = state.selectedId
  const src = getSelected()
  if (!srcId || !src) return
  if (!state.messagesLoading && state.messages.length === 0) {
    toast("当前会话还没有消息，先在主分支聊一句再开旁路", "info")
    return
  }

  state.forking = true
  syncHeaderState()
  try {
    const rawQuote = quote ? String(quote) : ""
    const child = await client.fork(srcId, before ? before : undefined)
    if (!child?.id) throw new Error("创建旁路失败：服务没有返回新会话")

    state.sessions.set(child.id, child)
    rebuildForest()
    let rootId = core.resolveRootId(child.id, state.forest.byId)
    if (!state.forest.byId.has(rootId)) rootId = core.resolveRootId(srcId, state.forest.byId)
    if (!state.forest.byId.has(rootId)) rootId = srcId
    state.rootId = rootId
    state.selectedId = child.id
    state.drafts.set(child.id, rawQuote ? core.buildQuotePrompt(rawQuote) : "")

    hideSelectionPopover()
    stopMessagePoll()
    persistUrl()
    renderRootSelect()
    renderTree()
    renderHeader()
    syncComposer({ loadDraft: true })
    await loadMessagesForSelected({ initial: true })
    if (state.selectedId === child.id) focusComposerEnd()
    scheduleTreeRefresh(200)

    if (rawQuote) toast("已开旁路并填好问题，可以修改后发送", "success")
    else if (before) toast("已创建旁路：从这条消息之前重新出发", "success")
    else toast("已开旁路分支，可在这里继续追问；不会影响主分支", "success")
  } catch (err) {
    const empty = err?.code === "empty_session" || /empty session/i.test(err?.message || "")
    toast(empty ? "当前会话还没有消息，先在主分支聊一句再开旁路" : err?.message || "创建旁路失败", "error")
  } finally {
    state.forking = false
    syncHeaderState()
    updateSendButton()
  }
}

async function createLightFork(quote) {
  if (state.lightCreating || state.forking) return
  const raw = String(quote || state.selectionQuote || "").trim()
  const srcId = state.selectedId
  const src = getSelected()
  hideSelectionPopover()
  try {
    window.getSelection()?.removeAllRanges?.()
  } catch {}
  if (!srcId || !src) return

  state.lightCreating = true
  syncHeaderState()
  try {
    const flat = raw.replace(/\s+/g, " ").trim()
    const title = flat ? `旁路 · ${core.snippet(flat, 20)}` : "旁路 · 轻量提问"
    const metadata = {
      branchline: {
        v: 1,
        parent: srcId,
        quote: flat ? core.snippet(flat, 200) : "",
      },
    }
    const location = src.location?.directory ? { directory: src.location.directory } : undefined
    const created = await client.createSession({ title, metadata, location })
    if (!created?.id) throw new Error("创建轻旁路失败：服务没有返回新会话")
    const session = {
      ...created,
      metadata: { ...(created.metadata ?? {}), branchline: metadata.branchline },
    }
    state.sessions.set(session.id, session)
    rebuildForest()
    let rootId = core.resolveRootId(session.id, state.forest.byId)
    if (!state.forest.byId.has(rootId)) rootId = core.resolveRootId(srcId, state.forest.byId)
    if (!state.forest.byId.has(rootId)) rootId = srcId
    state.rootId = rootId
    state.selectedId = session.id
    state.drafts.set(session.id, raw ? core.buildQuotePrompt(raw) : "")

    stopMessagePoll()
    persistUrl()
    renderRootSelect()
    renderTree()
    renderHeader()
    syncComposer({ loadDraft: true })
    await loadMessagesForSelected({ initial: true })
    if (state.selectedId === session.id) focusComposerEnd()
    scheduleTreeRefresh(200)
    toast(raw ? "已开轻旁路（只带所选片段），问题已填好，可修改后发送" : "已开轻旁路（不携带历史），直接输入你的问题", "success")
  } catch (err) {
    toast(err?.message || "创建轻旁路失败", "error")
  } finally {
    state.lightCreating = false
    syncHeaderState()
    updateSendButton()
  }
}

async function bringBackToRoot(msgId) {
  const message = state.messages.find((m) => m.id === msgId)
  const text = core.messageText(message)
  if (!text) return
  const rootId = state.rootId
  if (!rootId || rootId === state.selectedId) return
  const draft = core.buildBringBackDraft(text)
  const existing = (state.drafts.get(rootId) ?? "").trim()
  state.drafts.set(rootId, existing ? existing + "\n\n" + draft : draft)
  await selectSession(rootId, { force: true, focusComposer: true })
  toast("已把旁路结论填入主分支输入框（尚未发送）", "success")
}

async function copyMessageText(msgId) {
  const message = state.messages.find((m) => m.id === msgId)
  const text = core.messageText(message)
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    toast("已复制", "success", 1800)
  } catch {
    try {
      const ta = document.createElement("textarea")
      ta.value = text
      ta.style.position = "fixed"
      ta.style.opacity = "0"
      document.body.appendChild(ta)
      ta.select()
      document.execCommand("copy")
      ta.remove()
      toast("已复制", "success", 1800)
    } catch {
      toast("复制失败，请手动选择文本复制", "error")
    }
  }
}

// ---------- 划词浮层 ----------

function showSelectionPopover(selection, range) {
  state.selectionQuote = selection.toString().trim().slice(0, 1200)
  els.selectionPopover.classList.remove("hidden")
  const pop = els.selectionPopover.getBoundingClientRect()
  const rects = range.getClientRects()
  const last = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect()
  const first = rects.length ? rects[0] : last
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
  const centerX = last.left + Math.min(Math.max(last.width / 2, 20), 120)
  const left = clamp(centerX - pop.width / 2, 8, window.innerWidth - pop.width - 8)
  const minTop = Math.max(8, els.messages.getBoundingClientRect().top + 6)
  let top = first.top - pop.height - 8
  if (top < minTop) top = last.bottom + 8
  top = clamp(top, minTop, window.innerHeight - pop.height - 8)
  els.selectionPopover.style.left = `${Math.round(left)}px`
  els.selectionPopover.style.top = `${Math.round(top)}px`
}

function hideSelectionPopover() {
  els.selectionPopover.classList.add("hidden")
  state.selectionQuote = ""
}

function maybeShowSelectionPopover() {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    hideSelectionPopover()
    return
  }
  const quote = selection.toString().trim()
  if (quote.length < 2) {
    hideSelectionPopover()
    return
  }
  const range = selection.getRangeAt(0)
  const startNode = range.startContainer?.nodeType === 1 ? range.startContainer : range.startContainer?.parentElement
  const endNode = range.endContainer?.nodeType === 1 ? range.endContainer : range.endContainer?.parentElement
  if (!startNode || !endNode) {
    hideSelectionPopover()
    return
  }
  const msg = startNode.closest?.(".msg.assistant")
  if (!msg || !els.messages.contains(msg)) {
    hideSelectionPopover()
    return
  }
  if (!endNode.closest?.(".msg.assistant")) {
    hideSelectionPopover()
    return
  }
  showSelectionPopover(selection, range)
}

async function forkWithQuote(quote) {
  const captured = String(quote || state.selectionQuote || "").trim()
  hideSelectionPopover()
  try {
    window.getSelection()?.removeAllRanges?.()
  } catch {}
  if (!captured) return
  await createFork({ quote: captured })
}

// ---------- SSE 与刷新 ----------

function scheduleTreeRefresh(delay = 350) {
  clearTimeout(state.treeRefreshTimer)
  state.treeRefreshTimer = setTimeout(() => {
    state.treeRefreshTimer = null
    refreshProjectSessions({ silent: true })
  }, delay)
}

async function refreshProjectSessions({ silent = true } = {}) {
  if (!state.projectID) return
  if (state.projectRefreshing) {
    state.projectRefreshQueued = true
    return state.projectRefreshing
  }
  const task = (async () => {
    try {
      const list = await client.projectSessions(state.projectID)
      if (!Array.isArray(list) || !list.length) return
      state.sessions = new Map(list.filter((s) => s?.id).map((s) => [s.id, s]))
      rebuildForest()

      let selectionLost = false
      if (!state.forest.byId.has(state.rootId)) {
        let nextRoot = core.resolveRootId(state.selectedId, state.forest.byId)
        if (!state.forest.byId.has(nextRoot)) nextRoot = state.forest.roots[0]?.id ?? ""
        state.rootId = nextRoot
      }
      if (!state.forest.byId.has(state.selectedId)) {
        state.selectedId = state.rootId
        if (!state.forest.byId.has(state.selectedId) && state.forest.roots[0]) {
          state.rootId = state.forest.roots[0].id
          state.selectedId = state.rootId
        }
        selectionLost = true
      }

      updateProjectChip()
      renderRootSelect()
      renderTree()
      renderHeader()
      if (selectionLost) {
        syncComposer({ loadDraft: true })
        persistUrl()
        stopMessagePoll()
        await loadMessagesForSelected({ initial: true })
      } else {
        syncComposer()
        syncHeaderState()
      }
    } catch (err) {
      if (!silent) toast(err?.message || "刷新会话列表失败", "error")
    }
  })()
  state.projectRefreshing = task
  await task
  state.projectRefreshing = null
  if (state.projectRefreshQueued) {
    state.projectRefreshQueued = false
    scheduleTreeRefresh(120)
  }
}

function handleEvent(evt) {
  const type = evt?.type
  const data = evt?.data ?? {}
  const sid = data.sessionID || data.sessionId || null
  if (!type) return

  if (type === "session.renamed" && sid && typeof data.title === "string") {
    const session = state.sessions.get(sid)
    if (session) {
      session.title = data.title
      renderRootSelect()
      renderTree()
      if (sid === state.selectedId) renderHeader()
    }
    return
  }

  if (
    type === "session.created" ||
    type === "session.forked" ||
    type === "session.deleted" ||
    type === "session.archived" ||
    type === "session.unarchived" ||
    type === "session.metadata.updated"
  ) {
    scheduleTreeRefresh(350)
    return
  }

  if (type === "session.execution.started" && sid) {
    state.optimistic.set(sid, Date.now() + 4000)
    if (!state.active.has(sid)) state.active.add(sid)
    if (sid === state.selectedId) startMessagePoll()
    syncHeaderState()
    scheduleActivePoll(300)
    return
  }

  if (
    (type === "session.execution.succeeded" ||
      type === "session.execution.failed" ||
      type === "session.execution.interrupted" ||
      type === "session.idle") &&
    sid
  ) {
    state.optimistic.delete(sid)
    if (sid === state.selectedId) fetchLatestSelectedSoon(120)
    scheduleActivePoll(150)
    syncHeaderState()
    return
  }

  if (type === "session.status") {
    scheduleActivePoll(120)
  }
}

function connectEvents() {
  if (state.closeEvents) {
    try {
      state.closeEvents()
    } catch {}
    state.closeEvents = null
  }
  state.closeEvents = client.events({
    onEvent: handleEvent,
    onState: (status) => {
      if (state.demo) return
      if (status === "open") {
        setConnection("open", state.info?.version ? `OpenCode v${state.info.version}` : "OpenCode 已连接")
      } else if (status === "error") {
        setConnection("warn", "事件流重连中…")
      }
    },
  })
}

async function manualRefresh() {
  if (state.manualRefreshing) return
  state.manualRefreshing = true
  els.refreshBtn.disabled = true
  try {
    await refreshProjectSessions({ silent: false })
    await refreshActiveNow()
    if (state.selectedId && !state.messagesLoading) {
      await fetchLatestSelectedMessages()
      renderMessages({ toBottom: false })
    }
    syncHeaderState()
  } finally {
    state.manualRefreshing = false
    els.refreshBtn.disabled = false
  }
}

// ---------- 事件绑定 ----------

function bindEvents() {
  els.offlineRetry.addEventListener("click", () => {
    els.offlineRetry.disabled = true
    els.offlineRetry.textContent = "正在重试…"
    boot()
  })

  els.refreshBtn.addEventListener("click", manualRefresh)

  els.rootSelect.addEventListener("change", () => {
    const id = els.rootSelect.value
    if (id && id !== state.selectedId) selectSession(id)
  })

  els.tree.addEventListener("click", (event) => {
    const node = event.target.closest?.(".node[data-session-id]")
    if (!node) return
    selectSession(node.getAttribute("data-session-id"))
  })

  els.chatHead.addEventListener("click", (event) => {
    const btn = event.target.closest?.("[data-action]")
    if (!btn || btn.disabled) return
    const action = btn.dataset.action
    if (action === "back-root") {
      if (state.rootId) selectSession(state.rootId, { focusComposer: true })
    } else if (action === "fork-now") {
      createFork()
    } else if (action === "light-fork-now") {
      createLightFork("")
    }
  })

  els.messages.addEventListener("click", (event) => {
    const btn = event.target.closest?.("[data-action]")
    if (!btn || btn.disabled) return
    const action = btn.dataset.action
    const msgId = btn.dataset.msgId
    if (action === "load-older") loadOlderMessages()
    else if (action === "retry-messages") loadMessagesForSelected({ initial: true })
    else if (action === "fork-before" && msgId) createFork({ before: msgId })
    else if (action === "copy" && msgId) copyMessageText(msgId)
    else if (action === "bring-back" && msgId) bringBackToRoot(msgId)
  })

  els.messages.addEventListener("mouseup", (event) => {
    if (els.selectionPopover.contains(event.target)) return
    requestAnimationFrame(() => maybeShowSelectionPopover())
  })

  els.messages.addEventListener("keyup", (event) => {
    if (event.shiftKey) maybeShowSelectionPopover()
  })

  els.messages.addEventListener("scroll", hideSelectionPopover, { passive: true })
  window.addEventListener("resize", () => {
    hideSelectionPopover()
    positionToasts()
  })

  document.addEventListener("mousedown", (event) => {
    if (!els.selectionPopover.contains(event.target)) hideSelectionPopover()
  })

  els.selectionPopover.addEventListener("mousedown", (event) => {
    event.preventDefault()
  })
  els.selectionForkBtn.addEventListener("click", () => {
    createLightFork(state.selectionQuote)
  })
  els.selectionDeepBtn.addEventListener("click", () => {
    forkWithQuote(state.selectionQuote)
  })

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideSelectionPopover()
  })

  els.composerInput.addEventListener("input", () => {
    const sid = state.selectedId
    if (sid) state.drafts.set(sid, els.composerInput.value)
    updateSendButton()
    autoGrowInput()
  })

  els.composerInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      sendMessage()
    }
  })

  els.sendBtn.addEventListener("click", sendMessage)

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !els.app.classList.contains("hidden")) {
      refreshActiveNow()
      if (state.selectedId && isRunning(state.selectedId)) startMessagePoll()
    }
  })
}

// ---------- 启动 ----------

async function init() {
  if (isDemo) {
    const mod = await import("./demo.js")
    client = mod.createDemoClient()
  } else {
    client = createLiveClient()
  }
  bindEvents()
  await boot()
}

init()
