import { Plugin, usePlugin } from "@opencode/plugin/tui"
import type { Context, PanelInput } from "@opencode/plugin/tui/context"
import type { SessionInfo } from "@opencode/client"
import { ErrorBoundary, Index, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { computeStats, contextInfo, directoryLabel, isActiveSession, normalizeDirectory, shortTime, truncate } from "./logic"
import type { MessageLike, Stats, UsageLike } from "./logic"

const PANEL = "oc-processes.list"
const BOARD_ROUTE = "oc-processes.board"
const MAX_ROWS = 200
const REMOTE_LIMIT = 500
const REMOTE_MS = 5000
const BLINK_MS = 450

const BUSY_ON = "#25D8FF"
const BUSY_OFF = "#0C4A5A"
const IDLE_ON = "#2BFF8F"
const IDLE_OFF = "#0C4A2C"
const SELECTED_BORDER = "#FFD166"
const CTX_WARN = "#FFD166"
const CTX_DANGER = "#FF6B6B"

type SessionExtra = {
  readonly tokens?: UsageLike
  readonly model?: { readonly id?: string; readonly providerID?: string; readonly variant?: string }
}

type ModelLike = {
  readonly id?: string
  readonly modelID?: string
  readonly providerID?: string
  readonly limit?: { readonly context?: number }
}

type Row = {
  readonly session: SessionInfo
  readonly running: boolean
  readonly title: string
  readonly dir: string
  readonly created: string
  readonly updated: string
  readonly turns: number
  readonly context: string
  readonly contextPct: number
  readonly question: string
  readonly current: boolean
  readonly openTab: boolean
}

function ProcessPanel(props: { readonly panel: PanelInput }) {
  const context = usePlugin()
  const theme = context.theme
  const location = context.location ?? context.data.location.default()
  let disposed = false
  const [tick, setTick] = createSignal(0)
  const [blink, setBlink] = createSignal(true)
  const [selectedId, setSelectedId] = createSignal<string | undefined>()
  const [hoverId, setHoverId] = createSignal<string | undefined>()
  // 宫格按行滚动：scrollRow 是当前视口的第一行（不是第一个卡片）。
  const [scrollRow, setScrollRow] = createSignal(0)

  const bump = () => setTick((value) => value + 1)

  // 服务端事件很密集，合并成 150ms 一次的刷新；窗口内的变更由 dirty 标记兜底。
  let pendingBump: ReturnType<typeof setTimeout> | undefined
  let bumpDirty = false
  const scheduleBump = () => {
    bumpDirty = true
    if (pendingBump) return
    pendingBump = setTimeout(() => {
      pendingBump = undefined
      if (!bumpDirty) return
      bumpDirty = false
      bump()
    }, 150)
  }

  // TUI 内存里只有当前工作目录的会话；其他目录的会话从 server API 拉取（不传 directory = 全量）。
  // 每 5 秒轮询一次，running 状态用 session.active() 的全量快照，跨目录也能亮灯。
  const [remote, setRemote] = createSignal<{ readonly list: readonly SessionInfo[]; readonly active: ReadonlySet<string> }>({
    list: [],
    active: new Set<string>(),
  })
  let remoteLoading = false
  let remoteQueued = false
  let remoteWarnAt = 0

  const loadRemote = () => {
    if (disposed) return
    if (remoteLoading) {
      remoteQueued = true
      return
    }
    remoteLoading = true
    let sessionsRequest: Promise<{ readonly data?: readonly SessionInfo[] }>
    try {
      sessionsRequest = context.client.session.list({ limit: REMOTE_LIMIT, order: "desc" })
    } catch (error) {
      remoteLoading = false
      const now = Date.now()
      if (now - remoteWarnAt > 60_000) {
        remoteWarnAt = now
        console.warn("[oc-processes] cross-directory session list unavailable", error)
      }
      return
    }
    const activeRequest = Promise.resolve()
      .then(() => context.client.session.active())
      .catch(() => ({}) as Record<string, { readonly type?: string }>)
    void Promise.all([sessionsRequest, activeRequest])
      .then(([page, active]) => {
        if (disposed) return
        const list = Array.isArray(page?.data) ? page.data : []
        const running = new Set<string>()
        for (const [sessionID, value] of Object.entries(active ?? {})) {
          if ((value as { readonly type?: string })?.type === "running") running.add(sessionID)
        }
        setRemote({ list, active: running })
      })
      .catch((error) => {
        const now = Date.now()
        if (now - remoteWarnAt > 60_000) {
          remoteWarnAt = now
          console.warn("[oc-processes] cross-directory session list unavailable", error)
        }
      })
      .finally(() => {
        remoteLoading = false
        if (remoteQueued && !disposed) {
          remoteQueued = false
          loadRemote()
        }
      })
  }
  void loadRemote()
  const remoteTimer = setInterval(loadRemote, REMOTE_MS)

  // 闪烁灯：450ms 一次；其余耗时数据每秒刷新一次。
  const blinkTimer = setInterval(() => setBlink((value) => !value), BLINK_MS)
  const timer = setInterval(bump, 1000)
  const stopEvents = context.data.listen(scheduleBump)
  onCleanup(() => {
    disposed = true
    clearInterval(blinkTimer)
    clearInterval(timer)
    clearInterval(remoteTimer)
    if (pendingBump) clearTimeout(pendingBump)
    stopEvents()
  })

  const panelWidth = () => {
    const value = props.panel.width
    return typeof value === "number" && Number.isFinite(value) ? value : 100
  }

  const panelHeight = () => {
    const value = (props.panel as PanelInput & { height?: number }).height
    return typeof value === "number" && Number.isFinite(value) ? value : 40
  }

  const cols = createMemo(() => {
    const width = Math.max(22, panelWidth() - 2)
    return Math.max(1, Math.min(4, Math.floor(width / 34)))
  })

  const cellWidth = createMemo(() => {
    const width = Math.max(22, panelWidth() - 2)
    return Math.max(22, Math.floor((width - (cols() - 1)) / cols()))
  })

  // 一屏能放多少行宫格：每张卡片 6 行 + 1 行间距，顶部标题/提示占 5 行。
  const gridRows = createMemo(() => Math.max(1, Math.floor((panelHeight() - 5) / 7)))

  const capacity = createMemo(() => Math.max(1, gridRows() * cols()))

  const models = createMemo<ModelLike[]>(() => {
    tick()
    try {
      return (context.data.location.model.list(location) ?? []) as ModelLike[]
    } catch {
      return []
    }
  })

  const modelMap = createMemo(() => {
    const map = new Map<string, ModelLike>()
    for (const model of models()) {
      if (!model.providerID) continue
      if (model.id) map.set(`${model.providerID}\u0000${model.id}`, model)
      if (model.modelID) map.set(`${model.providerID}\u0000${model.modelID}`, model)
    }
    return map
  })

  // 项目名用于卡片上的目录标签（跨目录时比裸目录名更好认）。
  const projectNames = createMemo(() => {
    tick()
    const map = new Map<string, string>()
    try {
      for (const project of context.data.project.list()) {
        if (project.name) map.set(project.id, project.name)
      }
    } catch {
      // project 数据还没同步好时退回目录名
    }
    return map
  })

  let projectsSynced = false
  const syncProjects = () => {
    if (projectsSynced) return
    projectsSynced = true
    try {
      if (context.data.project.list().length > 0) return
    } catch {
      // 继续尝试 sync
    }
    void context.data.project
      .sync()
      .then(scheduleBump)
      .catch((error) => console.warn("[oc-processes] project list unavailable", error))
  }
  syncProjects()

  const currentDirectory = () => normalizeDirectory(location.directory)

  const isRunning = (sessionID: string): boolean => {
    if (remote().active.has(sessionID)) return true
    try {
      return context.data.session.status(sessionID) === "running"
    } catch {
      return false
    }
  }

  const statsCache = new Map<string, { readonly stamp: string; readonly stats: Stats }>()

  // 会话统计按需计算：只算当前可见的卡片，滚到哪算到哪，避免一次拉几百个会话的消息。
  const statsFor = (session: SessionInfo): Stats => {
    const usage = (session as SessionInfo & SessionExtra).tokens
    let messages: MessageLike[] = []
    try {
      messages = (context.data.session.message.list(session.id) ?? []) as MessageLike[]
    } catch {
      messages = []
    }
    // 缓存键包含消息条数、首尾 id、文本长度与 token，消息被删/压缩/流式更新也能失效。
    const first = messages[0]
    const lastMessage = messages[messages.length - 1]
    const stamp = `${session.time.updated}:${usage?.input ?? 0}:${usage?.output ?? 0}:${usage?.cache?.read ?? 0}:${
      usage?.cache?.write ?? 0
    }:${messages.length}:${first?.id ?? ""}:${lastMessage?.id ?? ""}:${first?.text?.length ?? 0}:${
      lastMessage?.text?.length ?? 0
    }:${lastMessage?.tokens?.input ?? 0}:${lastMessage?.tokens?.cache?.read ?? 0}`
    const cached = statsCache.get(session.id)
    if (cached && cached.stamp === stamp) return cached.stats
    const stats = computeStats(messages)
    statsCache.set(session.id, { stamp, stats })
    return stats
  }

  const openTabs = createMemo(() => {
    tick()
    try {
      const tabs = context.ui.tabs.enabled() ? (context.ui.tabs.list() ?? []) : []
      return new Set(tabs.map((tab) => tab.sessionID))
    } catch {
      return new Set<string>()
    }
  })

  const buildRow = (session: SessionInfo): Row => {
    const currentYear = new Date().getFullYear()
    const running = isRunning(session.id)
    const stats = statsFor(session)
    const modelRef = (session as SessionInfo & SessionExtra).model
    const model =
      modelRef?.providerID && modelRef.id ? modelMap().get(`${modelRef.providerID}\u0000${modelRef.id}`) : undefined
    const limit = model?.limit?.context ?? 0
    const usageInfo = contextInfo(stats.used, limit)
    const dir = directoryLabel(session.location?.directory, currentDirectory(), projectNames().get(session.projectID))

    return {
      session,
      running,
      title: truncate(session.title ?? "(未命名会话)", 80),
      dir,
      created: shortTime(session.time.created, currentYear),
      updated: shortTime(stats.lastAt || session.time.updated, currentYear),
      turns: stats.turns,
      context: usageInfo.text,
      contextPct: usageInfo.pct,
      question: stats.question ? truncate(stats.question, 120) : "",
      current: session.id === props.panel.sessionID,
      openTab: openTabs().has(session.id),
    }
  }

  // 全部候选会话：server 拉到的跨目录列表 + 当前 TUI 内存里的会话，按 id 合并（内存里的更新优先）。
  // 只做过滤 / 排序 / 截断，不碰消息，滚动时成本恒定。
  const sessions = createMemo<SessionInfo[]>(() => {
    tick()
    const now = Date.now()
    const merged = new Map<string, SessionInfo>()
    for (const session of remote().list) merged.set(session.id, session)
    try {
      for (const session of context.data.session.list()) {
        const previous = merged.get(session.id)
        if (!previous || session.time.updated >= previous.time.updated) merged.set(session.id, session)
      }
    } catch (error) {
      console.warn("[oc-processes] local session list unavailable", error)
    }
    return [...merged.values()]
      .filter((session) => isActiveSession(session, now))
      .toSorted((left, right) => right.time.updated - left.time.updated)
      .slice(0, MAX_ROWS)
  })

  const visibleSessions = createMemo(() => {
    const start = scrollRow() * cols()
    return sessions().slice(start, start + capacity())
  })

  const maxScrollRow = createMemo(() => Math.max(0, Math.ceil(sessions().length / cols()) - gridRows()))

  // 窗口变矮 / 会话变少时把滚动位置拉回合法范围。
  createEffect(() => {
    const max = maxScrollRow()
    if (scrollRow() > max) setScrollRow(max)
  })

  // 滚轮按宫格行移动选中项；选中项翻出屏幕时自动跟随，视口随之滚动。
  const scrollIntoView = (index: number) => {
    const row = Math.floor(index / cols())
    const top = scrollRow()
    if (row < top) setScrollRow(row)
    else if (row >= top + gridRows()) setScrollRow(Math.max(0, row - gridRows() + 1))
  }

  const rows = createMemo<Row[]>(() => {
    tick()
    try {
      const list = visibleSessions()
      // 只保留当前可见会话的缓存，避免长时间运行后无限增长。
      const visible = new Set(list.map((session) => session.id))
      for (const key of statsCache.keys()) {
        if (!visible.has(key)) statsCache.delete(key)
      }
      return list.map(buildRow)
    } catch (error) {
      console.warn("[oc-processes] rows computation failed", error)
      statsCache.clear()
      return []
    }
  })

  // 消息同步：只同步当前可见的卡片，并发上限 4，避免把大量请求同时打到本地服务。
  const requested = new Set<string>()
  const failed = new Map<string, number>()
  const retries = new Map<string, number>()
  const queue: string[] = []
  let active = 0
  onCleanup(() => {
    disposed = true
    queue.length = 0
    statsCache.clear()
  })

  const messageSync = (() => {
    const messageData = (
      context.data.session as unknown as {
        message?: { sync?: (sessionID: string) => Promise<unknown> }
      }
    ).message
    if (!messageData || typeof messageData.sync !== "function") return undefined
    return (sessionID: string) => messageData.sync!(sessionID)
  })()

  const pump = () => {
    if (disposed) return
    while (active < 4 && queue.length > 0) {
      const id = queue.shift()!
      if (!messageSync) {
        queue.length = 0
        requested.clear()
        return
      }
      active += 1
      void Promise.resolve()
        .then(() => {
          if (disposed) return
          return messageSync(id)
        })
        .then(() => {
          statsCache.delete(id)
          retries.delete(id)
          failed.delete(id)
          if (!disposed) scheduleBump()
        })
        .catch((error) => {
          console.warn("[oc-processes] message sync failed", id, error)
          const attempt = (retries.get(id) ?? 0) + 1
          if (attempt <= 2 && !disposed) {
            // 保留 requested，避免 effect 重复入队；直接重排一次。
            retries.set(id, attempt)
            queue.push(id)
          } else {
            retries.delete(id)
            requested.delete(id)
            failed.set(id, Date.now())
          }
        })
        .finally(() => {
          active -= 1
          if (!disposed) pump()
        })
    }
  }

  createEffect(() => {
    const list = rows()
    const visible = new Set(list.map((row) => row.session.id))
    for (const id of requested) {
      if (!visible.has(id)) {
        requested.delete(id)
        retries.delete(id)
        failed.delete(id)
      }
    }
    const nowMs = Date.now()
    for (const [id, at] of failed) {
      if (!visible.has(id) || nowMs - at > 60_000) failed.delete(id)
    }
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      if (!visible.has(queue[index])) queue.splice(index, 1)
    }
    for (const row of list) {
      const id = row.session.id
      if (requested.has(id) || failed.has(id)) continue
      requested.add(id)
      queue.push(id)
    }
    pump()
  })

  // 选中项按 session id 跟踪，列表重排时高亮不会跳到别的会话。
  createEffect(() => {
    const list = sessions()
    if (list.length === 0) return
    const id = selectedId()
    if (id && list.some((session) => session.id === id)) return
    setSelectedId(list[0].id)
  })

  // 模型列表为空时同步；失败/为空时按 5s、10s 退避，最多 3 次后放弃。
  let modelsSynced = false
  let modelSyncing = false
  let modelRetryAt = 0
  let modelAttempts = 0
  const scheduleModelRetry = () => {
    modelAttempts += 1
    if (modelAttempts >= 3) {
      modelsSynced = true
      return
    }
    modelRetryAt = Date.now() + Math.min(60_000, 5_000 * 2 ** (modelAttempts - 1))
  }
  createEffect(() => {
    tick()
    if (modelsSynced || modelSyncing) return
    if (Date.now() < modelRetryAt) return
    try {
      const list = context.data.location.model.list(location)
      if (list && list.length > 0) {
        modelsSynced = true
        return
      }
    } catch (error) {
      console.warn("[oc-processes] model list unavailable", error)
    }
    modelSyncing = true
    try {
      const result = context.data.location.model.sync(location)
      if (result && typeof result.then === "function") {
        void result
          .then(() => {
            const models = context.data.location.model.list(location)
            if (models && models.length > 0) {
              modelsSynced = true
              modelAttempts = 0
            } else {
              scheduleModelRetry()
            }
            scheduleBump()
          })
          .catch((error) => {
            console.warn("[oc-processes] model sync failed", error)
            scheduleModelRetry()
          })
          .finally(() => {
            modelSyncing = false
          })
      } else {
        // sync 返回非 Promise 时不代表数据已就绪，稍后重试。
        scheduleModelRetry()
        modelSyncing = false
      }
    } catch (error) {
      console.warn("[oc-processes] model sync unavailable", error)
      modelSyncing = false
      scheduleModelRetry()
    }
  })

  const selectedPos = () => {
    const list = sessions()
    const id = selectedId()
    if (!id) return 0
    const position = list.findIndex((session) => session.id === id)
    return position >= 0 ? position : 0
  }

  // 选中项可能因翻页暂时不在视口里，这时按需临时算一行，保证 i / x / ⏎ 仍作用在它身上。
  const selected = () => {
    const id = selectedId()
    if (!id) return undefined
    const row = rows().find((item) => item.session.id === id)
    if (row) return row
    const session = sessions().find((item) => item.id === id)
    return session ? buildRow(session) : undefined
  }

  const runningCount = () => sessions().reduce((count, session) => (isRunning(session.id) ? count + 1 : count), 0)

  const directoryCount = () =>
    new Set(sessions().map((session) => normalizeDirectory(session.location?.directory))).size

  const move = (delta: number) => {
    const list = sessions()
    if (list.length === 0) return
    const next = Math.max(0, Math.min(list.length - 1, selectedPos() + delta))
    const session = list[next]
    if (!session) return
    setSelectedId(session.id)
    scrollIntoView(next)
  }

  const jump = () => {
    const row = selected()
    if (!row) return
    try {
      // 先关面板：路由模式下 close 会回首页，若放在导航后会覆盖目标会话。
      props.panel.close()
      const focused = context.ui.tabs.enabled() && context.ui.tabs.focus(row.session.id)
      if (!focused) context.ui.router.navigate({ type: "session", sessionID: row.session.id })
    } catch (error) {
      context.ui.toast.show({
        message: `跳转失败：${error instanceof Error ? error.message : String(error)}`,
        variant: "error",
      })
    }
  }

  const interrupt = async () => {
    const row = selected()
    if (!row) return
    if (!row.running) {
      context.ui.toast.show({ message: "这个会话没在跑，无需中断", variant: "info" })
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("中断超时（5s）")), 5000)
      })
      await Promise.race([context.client.session.interrupt({ sessionID: row.session.id }), timeout])
      context.ui.toast.show({ message: `已中断：${row.title}`, variant: "success" })
      loadRemote()
    } catch (error) {
      context.ui.toast.show({
        message: `中断失败：${error instanceof Error ? error.message : String(error)}`,
        variant: "error",
      })
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  const closeTab = () => {
    const row = selected()
    if (!row) return
    try {
      if (!context.ui.tabs.close(row.session.id)) {
        context.ui.toast.show({ message: "这个会话没有开在当前窗口", variant: "warning" })
        return
      }
      context.ui.toast.show({ message: `已关闭标签：${row.title}`, variant: "success" })
    } catch (error) {
      context.ui.toast.show({
        message: `关标签失败：${error instanceof Error ? error.message : String(error)}`,
        variant: "error",
      })
    }
  }

  const offKeymap = context.keymap.layer(() => ({
    mode: "global",
    priority: 20,
    commands: [
      { id: "oc-processes.up", bind: "up", run: () => move(-cols()) },
      { id: "oc-processes.down", bind: "down", run: () => move(cols()) },
      { id: "oc-processes.up-k", bind: "k", run: () => move(-cols()) },
      { id: "oc-processes.down-j", bind: "j", run: () => move(cols()) },
      { id: "oc-processes.left", bind: "left", run: () => move(-1) },
      { id: "oc-processes.right", bind: "right", run: () => move(1) },
      { id: "oc-processes.left-h", bind: "h", run: () => move(-1) },
      { id: "oc-processes.right-l", bind: "l", run: () => move(1) },
      { id: "oc-processes.jump", bind: "return", run: jump },
      { id: "oc-processes.interrupt", bind: "i", run: () => void interrupt() },
      { id: "oc-processes.close-tab", bind: "x", run: closeTab },
      { id: "oc-processes.refresh", bind: "r", run: () => { bump(); loadRemote() } },
      { id: "oc-processes.quit", bind: "q", run: () => props.panel.close() },
      { id: "oc-processes.escape", bind: "escape", run: () => props.panel.close() },
    ],
  }))
  onCleanup(() => {
    if (typeof offKeymap === "function") offKeymap()
  })

  const scrollInfo = () => {
    if (maxScrollRow() === 0) return ""
    const total = sessions().length
    const start = scrollRow() * cols() + 1
    const end = Math.min(total, (scrollRow() + gridRows()) * cols())
    return ` · 显示 ${start}-${end} / ${total}`
  }

  return (
    <box
      flexDirection="column"
      padding={1}
      width="100%"
      height="100%"
      onMouseScroll={(event) => {
        const scroll = event.scroll
        if (!scroll) return
        const steps = Math.max(1, Math.abs(scroll.delta))
        if (scroll.direction === "up") move(-cols() * steps)
        else if (scroll.direction === "down") move(cols() * steps)
        else return
        event.stopPropagation()
      }}
    >
      <text fg={theme.text.base}>
        {`活跃会话（3 天内 · 跨目录） · ${sessions().length} 个 · ${runningCount()} 个在跑 · ${directoryCount()} 个目录 · 共 ${
          context.ui.tabs.enabled() ? (context.ui.tabs.list()?.length ?? 0) : 0
        } 个标签${scrollInfo()}`}
      </text>
      <text fg={theme.text.faint}>
        {"● 蓝=忙  ● 绿=闲  ·  鼠标单击选中 / 再点跳转  ·  滚轮跨行  ·  ↑↓←→ / hjkl 选择   ⏎ 跳转   i 中断   x 关标签   r 刷新   q 关闭"}
      </text>
      <box height={1} />
      <Show
        when={sessions().length > 0}
        fallback={<text fg={theme.text.muted}>最近 3 天没有活跃会话</text>}
      >
        <box flexDirection="row" flexWrap="wrap" gap={1}>
          <Index each={rows()}>
            {(row) => {
              const isSelected = () => row().session.id === selectedId()
              const inner = () => Math.max(10, cellWidth() - 4)
              const title = () => truncate(row().title, Math.max(8, inner() - 2))
              const line2 = () => truncate(`${row().dir} · 建 ${row().created} → ${row().updated}`, inner())
              const line3 = () => truncate(`${row().turns} 轮 · ctx ${row().context}`, inner())
              const line4 = () => truncate(`问：${row().question || "-"}`, inner())
              const dot = () => (blink() ? "●" : "○")
              const dotColor = () => {
                const on = blink()
                if (row().running) return on ? BUSY_ON : BUSY_OFF
                return on ? IDLE_ON : IDLE_OFF
              }
              const ctxColor = () => {
                const pct = row().contextPct
                if (pct >= 80) return CTX_DANGER
                if (pct >= 60) return CTX_WARN
                return theme.text.muted
              }
              const border = () => {
                if (isSelected()) return SELECTED_BORDER
                if (hoverId() === row().session.id) return theme.text.base
                return theme.text.faint
              }

              return (
                <box
                  width={cellWidth()}
                  height={6}
                  paddingLeft={1}
                  paddingRight={1}
                  border
                  borderStyle="rounded"
                  borderColor={border()}
                  backgroundColor={isSelected() ? theme.background.raised.high : theme.background.base}
                  onMouseDown={() => {
                    if (isSelected()) jump()
                    else setSelectedId(row().session.id)
                  }}
                  onMouseOver={() => setHoverId(row().session.id)}
                  onMouseOut={() => setHoverId(undefined)}
                >
                  <box flexDirection="row">
                    <text fg={dotColor()}>{dot()}</text>
                    <text fg={theme.text.base}>{` ${title()}`}</text>
                  </box>
                  <text fg={theme.text.faint}>{line2()}</text>
                  <text fg={ctxColor()}>{line3()}</text>
                  <text fg={theme.text.faint}>{line4()}</text>
                </box>
              )
            }}
          </Index>
        </box>
      </Show>
    </box>
  )
}

export default Plugin.define({
  id: "oc-processes.tui",
  setup(context: Context) {
    const offSlot = context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === PANEL}>
          <ErrorBoundary
            fallback={(error) => (
              <text fg="#FF6B6B">{`oc-processes 面板错误：${error instanceof Error ? error.message : String(error)}`}</text>
            )}
          >
            <ProcessPanel panel={panel} />
          </ErrorBoundary>
        </Show>
      ),
    })

    // 首页没有 session.panel 插槽，用插件路由兜底，让 /procs 随处可开。
    const offBoard = context.ui.router.register({
      name: BOARD_ROUTE,
      render: () => (
        <ProcessPanel
          panel={
            {
              sessionID: "",
              width: process.stdout.columns ?? 100,
              height: process.stdout.rows ?? 40,
              close: () => context.ui.router.navigate({ type: "home" }),
            } as unknown as PanelInput
          }
        />
      ),
    })

    const offKeymap = context.keymap.layer(() => ({
      mode: "global",
      priority: 15,
      commands: [
        {
          id: "oc-processes.open",
          title: "OpenCode: 会话进程面板",
          description: "宫格展示所有已打开的会话：忙/闲闪灯、轮次、上下文占用、最近提问",
          group: "OpenCode",
          palette: true,
          slash: { name: "procs", aliases: ["ps"] },
          run: () => {
            if (context.ui.panel.open(PANEL, { presentation: "fullscreen" })) return
            context.ui.router.navigate({ type: "plugin", name: BOARD_ROUTE })
          },
        },
      ],
    }))

    return () => {
      offSlot()
      offBoard()
      if (typeof offKeymap === "function") offKeymap()
    }
  },
})
