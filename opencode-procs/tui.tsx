import { Plugin, usePlugin } from "@opencode/plugin/tui"
import type { Context, PanelInput } from "@opencode/plugin/tui/context"
import type { SessionInfo } from "@opencode/client"
import { ErrorBoundary, Index, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import {
  computeStats,
  contextBar,
  contextInfo,
  directoryLabel,
  isActiveSession,
  nextSort,
  normalizeDirectory,
  padEndWidth,
  padStartWidth,
  relativeTime,
  shortTime,
  sortLabel,
  truncateWidth,
} from "./logic"
import type { MessageLike, SortKey, Stats, UsageLike } from "./logic"

const PANEL = "oc-processes.list"
const BOARD_ROUTE = "oc-processes.board"
const MAX_ROWS = 200
const REMOTE_LIMIT = 500
const REMOTE_MS = 5000
const BLINK_MS = 450
const CONFIRM_MS = 4000

const BUSY_ON = "#25D8FF"
const BUSY_OFF = "#0C4A5A"
const IDLE_DIM = "#2A7A50"
const SELECTED = "#FFD166"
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
  readonly created: number
  readonly updated: number
  readonly turns: number
  readonly used: number
  readonly limit: number
  readonly ctxText: string
  readonly ctxPct: number
  readonly bar: string
  readonly question: string
  readonly model: string
  readonly current: boolean
  readonly openTab: boolean
  readonly age: string
}

type SessionItem = { readonly kind: "session"; readonly session: SessionInfo }
type GroupItem = { readonly kind: "group"; readonly key: string; readonly label: string; readonly count: number }
type Item = SessionItem | GroupItem
type ViewItem = GroupItem | { readonly kind: "row"; readonly row: Row }

type Layout = {
  readonly total: number
  readonly titleW: number
  readonly dirW: number
  readonly ctxW: number
  readonly barW: number
  readonly flagsW: number
  readonly showDir: boolean
  readonly showFlags: boolean
}

// 面板关闭后保留视图状态：重新打开 /ps 回到上次的选中项、滚动位置和筛选。
const view = {
  sort: "updated" as SortKey,
  query: "",
  runningOnly: false,
  currentDirOnly: false,
  selectedId: undefined as string | undefined,
  scrollTop: 0,
}

function ProcessPanel(props: { readonly panel: PanelInput }) {
  const context = usePlugin()
  const theme = context.theme
  const location = context.location ?? context.data.location.default()
  let disposed = false

  const [tick, setTick] = createSignal(0)
  const [blink, setBlink] = createSignal(true)
  const [sort, setSort] = createSignal<SortKey>(view.sort)
  const [query, setQuery] = createSignal(view.query)
  const [runningOnly, setRunningOnly] = createSignal(view.runningOnly)
  const [currentDirOnly, setCurrentDirOnly] = createSignal(view.currentDirOnly)
  const [searching, setSearching] = createSignal(false)
  const [selectedId, setSelectedId] = createSignal<string | undefined>(view.selectedId)
  const [hoverId, setHoverId] = createSignal<string | undefined>()
  const [scrollTop, setScrollTop] = createSignal(view.scrollTop)
  const [confirming, setConfirming] = createSignal<string | undefined>()
  const [syncing, setSyncing] = createSignal(false)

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
    setSyncing(true)
    let sessionsRequest: Promise<{ readonly data?: readonly SessionInfo[] }>
    try {
      sessionsRequest = context.client.session.list({ limit: REMOTE_LIMIT, order: "desc" })
    } catch (error) {
      remoteLoading = false
      setSyncing(false)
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
        if (!disposed) setSyncing(false)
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

  createEffect(() => {
    view.sort = sort()
    view.query = query()
    view.runningOnly = runningOnly()
    view.currentDirOnly = currentDirOnly()
  })

  createEffect(() => {
    const id = selectedId()
    if (id) view.selectedId = id
    view.scrollTop = scrollTop()
  })

  const panelWidth = () => {
    const value = props.panel.width
    return typeof value === "number" && Number.isFinite(value) ? value : 100
  }

  const panelHeight = () => {
    const value = (props.panel as PanelInput & { height?: number }).height
    if (typeof value === "number" && Number.isFinite(value)) return value
    const rows = process.stdout.rows
    return typeof rows === "number" && rows > 16 ? rows - 6 : 34
  }

  const showDetails = () => panelHeight() >= 14

  // 一屏能放多少行会话：顶部标题 1 + 表头 1 + 底部详情 2 + 帮助 1，再留 1 行余量。
  const listHeight = () => {
    const chrome = 4 + (searching() ? 1 : 0) + (showDetails() ? 2 : 0)
    return Math.max(3, panelHeight() - chrome)
  }

  const layout = createMemo<Layout>(() => {
    const total = Math.max(32, panelWidth() - 2)
    const showDir = total >= 58
    const showFlags = total >= 48
    const dirW = showDir ? Math.min(18, Math.max(10, Math.floor(total * 0.16))) : 0
    const barW = total >= 52 ? 5 : 0
    const ctxW = barW > 0 ? barW + 6 : 5
    const flagsW = showFlags ? 3 : 0
    const dirCol = showDir ? dirW + 1 : 0
    const titleW = Math.max(10, total - (4 + 5 + ctxW + 6 + flagsW) - dirCol)
    return { total, titleW, dirW, ctxW, barW, flagsW, showDir, showFlags }
  })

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

  // 项目名用于列表里的目录标签（跨目录时比裸目录名更好认）。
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

  const dirLabel = (session: SessionInfo): string =>
    directoryLabel(session.location?.directory, currentDirectory(), projectNames().get(session.projectID))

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

  const rowFor = (session: SessionInfo): Row => {
    tick()
    const now = Date.now()
    const stats = statsFor(session)
    const extra = session as SessionInfo & SessionExtra
    const modelRef = extra.model
    const model =
      modelRef?.providerID && modelRef.id ? modelMap().get(`${modelRef.providerID}\u0000${modelRef.id}`) : undefined
    const limit = model?.limit?.context ?? 0
    const tokens = extra.tokens
    const fallback = (tokens?.input ?? 0) + (tokens?.cache?.read ?? 0) + (tokens?.cache?.write ?? 0)
    const used = stats.used || fallback
    const usageInfo = contextInfo(used, limit)
    const bar = contextBar(usageInfo.pct, layout().barW || 5).bar

    return {
      session,
      running: isRunning(session.id),
      title: session.title ?? "(未命名会话)",
      dir: dirLabel(session),
      created: session.time.created,
      updated: session.time.updated,
      turns: stats.turns,
      used,
      limit,
      ctxText: usageInfo.text,
      ctxPct: usageInfo.pct,
      bar,
      question: stats.question ?? "",
      model: modelRef?.id ?? "",
      current: Boolean(props.panel.sessionID) && session.id === props.panel.sessionID,
      openTab: openTabs().has(session.id),
      age: relativeTime(stats.lastAt || session.time.updated, now),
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

  const matches = (session: SessionInfo): boolean => {
    if (runningOnly() && !isRunning(session.id)) return false
    if (currentDirOnly() && normalizeDirectory(session.location?.directory) !== currentDirectory()) return false
    const needle = query().trim().toLowerCase()
    if (!needle) return true
    const haystack = `${session.title ?? ""} ${session.location?.directory ?? ""} ${
      projectNames().get(session.projectID) ?? ""
    }`.toLowerCase()
    return haystack.includes(needle)
  }

  const filtered = createMemo(() => {
    tick()
    const list = sessions().filter(matches)
    if (sort() === "created") return list.toSorted((left, right) => right.time.created - left.time.created)
    if (sort() === "status")
      return list.toSorted(
        (left, right) =>
          (isRunning(left.id) ? 0 : 1) - (isRunning(right.id) ? 0 : 1) || right.time.updated - left.time.updated,
      )
    if (sort() === "dir")
      return list.toSorted(
        (left, right) =>
          dirLabel(left).localeCompare(dirLabel(right), "zh") || right.time.updated - left.time.updated,
      )
    return list.toSorted((left, right) => right.time.updated - left.time.updated)
  })

  const items = createMemo<Item[]>(() => {
    const list = filtered()
    if (sort() !== "dir") return list.map((session) => ({ kind: "session", session }))
    const groups = new Map<string, { readonly label: string; readonly sessions: SessionInfo[] }>()
    for (const session of list) {
      const key = normalizeDirectory(session.location?.directory) || "?"
      const existing = groups.get(key)
      if (existing) existing.sessions.push(session)
      else groups.set(key, { label: dirLabel(session), sessions: [session] })
    }
    const ordered = [...groups.entries()].toSorted(([leftKey, left], [rightKey, right]) => {
      if (leftKey === currentDirectory()) return -1
      if (rightKey === currentDirectory()) return 1
      return left.label.localeCompare(right.label, "zh")
    })
    return ordered.flatMap(([key, group]) => [
      { kind: "group", key, label: group.label, count: group.sessions.length } as GroupItem,
      ...group.sessions.map((session) => ({ kind: "session", session }) as SessionItem),
    ])
  })

  // 选中项按 session id 跟踪，列表重排时高亮不会跳到别的会话。
  createEffect(() => {
    const list = filtered()
    if (list.length === 0) return
    const id = selectedId()
    if (id && list.some((session) => session.id === id)) return
    setSelectedId(list[0].id)
  })

  // 窗口变矮 / 会话变少时把滚动位置拉回合法范围。
  createEffect(() => {
    const max = Math.max(0, items().length - listHeight())
    if (scrollTop() > max) setScrollTop(max)
  })

  // 选中项翻出屏幕时自动跟随，视口随之滚动。
  createEffect(() => {
    const id = selectedId()
    if (!id) return
    const index = items().findIndex((item) => item.kind === "session" && item.session.id === id)
    if (index < 0) return
    const top = scrollTop()
    const height = listHeight()
    if (index < top) setScrollTop(index)
    else if (index >= top + height) setScrollTop(Math.max(0, index - height + 1))
  })

  const visibleItems = createMemo(() => items().slice(scrollTop(), scrollTop() + listHeight()))

  const viewItems = createMemo<ViewItem[]>(() => {
    tick()
    return visibleItems().map((item) => (item.kind === "group" ? item : { kind: "row", row: rowFor(item.session) }))
  })

  const visibleSessions = createMemo(() =>
    viewItems()
      .filter((item): item is Extract<ViewItem, { kind: "row" }> => item.kind === "row")
      .map((item) => item.row.session),
  )

  // 消息同步：只同步当前可见的会话，并发上限 4，避免把大量请求同时打到本地服务。
  const requested = new Set<string>()
  const failed = new Map<string, number>()
  const retries = new Map<string, number>()
  const queue: string[] = []
  let active = 0
  onCleanup(() => {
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
    const list = visibleSessions()
    const visible = new Set(list.map((session) => session.id))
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
    for (const session of list) {
      const id = session.id
      if (requested.has(id) || failed.has(id)) continue
      requested.add(id)
      queue.push(id)
    }
    pump()
  })

  // 只保留当前可见会话的缓存，避免长时间运行后无限增长。
  createEffect(() => {
    const visible = new Set(visibleSessions().map((session) => session.id))
    for (const key of statsCache.keys()) {
      if (!visible.has(key)) statsCache.delete(key)
    }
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

  const selectedRow = createMemo<Row | undefined>(() => {
    tick()
    const id = selectedId()
    if (!id) return undefined
    const session = sessions().find((item) => item.id === id)
    return session ? rowFor(session) : undefined
  })

  const move = (delta: number) => {
    const list = items()
    let index = list.findIndex((item) => item.kind === "session" && item.session.id === selectedId())
    if (index < 0) index = list.findIndex((item) => item.kind === "session")
    if (index < 0) return
    const step = delta > 0 ? 1 : -1
    let next = index
    for (let count = 0; count < Math.abs(delta); count += 1) {
      let candidate = next + step
      while (candidate >= 0 && candidate < list.length && list[candidate]!.kind !== "session") candidate += step
      if (candidate < 0 || candidate >= list.length) break
      next = candidate
    }
    const item = list[next]
    if (item?.kind !== "session") return
    setSelectedId(item.session.id)
    setConfirming(undefined)
  }

  const jump = (row: Row) => {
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

  const interrupt = async (row: Row) => {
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

  let confirmTimer: ReturnType<typeof setTimeout> | undefined
  const closeTab = (row: Row, confirmed = false) => {
    if (!row.openTab) {
      context.ui.toast.show({ message: "这个会话没有开在当前窗口", variant: "warning" })
      return
    }
    if (!confirmed) {
      setConfirming(row.session.id)
      if (confirmTimer) clearTimeout(confirmTimer)
      confirmTimer = setTimeout(() => setConfirming(undefined), CONFIRM_MS)
      return
    }
    setConfirming(undefined)
    if (confirmTimer) clearTimeout(confirmTimer)
    try {
      if (!context.ui.tabs.close(row.session.id)) {
        context.ui.toast.show({ message: "这个会话没有开在当前窗口", variant: "warning" })
        return
      }
      context.ui.toast.show({ message: `已关闭标签：${row.title}`, variant: "success" })
      bump()
    } catch (error) {
      context.ui.toast.show({
        message: `关标签失败：${error instanceof Error ? error.message : String(error)}`,
        variant: "error",
      })
    }
  }
  onCleanup(() => {
    if (confirmTimer) clearTimeout(confirmTimer)
  })

  const startSearch = () => {
    setQuery("")
    setSearching(true)
  }

  const finishSearch = () => setSearching(false)

  const cancelSearch = () => {
    setQuery("")
    setSearching(false)
  }

  const clearFilters = () => {
    setQuery("")
    setRunningOnly(false)
    setCurrentDirOnly(false)
    setSearching(false)
  }

  const cycleSort = () => {
    setSort((value) => nextSort(value))
    setScrollTop(0)
    setConfirming(undefined)
  }

  const refresh = () => {
    requested.clear()
    failed.clear()
    statsCache.clear()
    bump()
    loadRemote()
  }

  const closePanel = () => props.panel.close()

  // 先取消确认态，再返回上一级，避免误关标签后直接退出面板。
  const back = () => {
    if (confirming()) {
      setConfirming(undefined)
      return
    }
    closePanel()
  }

  const offKeymap = context.keymap.layer(() => {
    if (searching()) {
      return {
        mode: "global",
        priority: 30,
        commands: [
          { id: "oc-processes.search-commit", bind: "return", run: finishSearch },
          { id: "oc-processes.search-cancel", bind: "escape", run: cancelSearch },
        ],
      }
    }
    return {
      mode: "global",
      priority: 30,
      commands: [
        { id: "oc-processes.up", bind: "up", run: () => move(-1) },
        { id: "oc-processes.down", bind: "down", run: () => move(1) },
        { id: "oc-processes.up-k", bind: "k", run: () => move(-1) },
        { id: "oc-processes.down-j", bind: "j", run: () => move(1) },
        { id: "oc-processes.page-up", bind: "ctrl+u", run: () => move(-listHeight()) },
        { id: "oc-processes.page-down", bind: "ctrl+d", run: () => move(listHeight()) },
        {
          id: "oc-processes.jump",
          bind: "return",
          run: () => {
            const row = selectedRow()
            if (row) jump(row)
          },
        },
        {
          id: "oc-processes.interrupt",
          bind: "i",
          run: () => {
            const row = selectedRow()
            if (row) void interrupt(row)
          },
        },
        {
          id: "oc-processes.close-tab",
          bind: "x",
          run: () => {
            const row = selectedRow()
            if (row) closeTab(row, confirming() === row.session.id)
          },
        },
        { id: "oc-processes.search", bind: "/", run: startSearch },
        { id: "oc-processes.sort", bind: "s", run: cycleSort },
        { id: "oc-processes.running", bind: "f", run: () => setRunningOnly((value) => !value) },
        { id: "oc-processes.directory", bind: "d", run: () => setCurrentDirOnly((value) => !value) },
        { id: "oc-processes.clear", bind: "a", run: clearFilters },
        { id: "oc-processes.refresh", bind: "r", run: refresh },
        { id: "oc-processes.back", bind: "b", run: back },
        { id: "oc-processes.quit", bind: "q", run: back },
        { id: "oc-processes.escape", bind: "escape", run: back },
      ],
    }
  })
  onCleanup(() => {
    if (typeof offKeymap === "function") offKeymap()
  })

  const filteredCount = () => filtered().length
  const totalCount = () => sessions().length
  const runningCount = () => filtered().reduce((count, session) => (isRunning(session.id) ? count + 1 : count), 0)
  const directoryCount = () =>
    new Set(filtered().map((session) => normalizeDirectory(session.location?.directory))).size

  const filterChips = () => {
    const chips: string[] = []
    if (runningOnly()) chips.push("运行中")
    if (currentDirOnly()) chips.push("本目录")
    if (query()) chips.push(`搜索 ${query()}`)
    return chips.length > 0 ? chips.join(" · ") : ""
  }

  const headerLeft = () => {
    const counts =
      filterChips().length > 0
        ? `${filteredCount()}/${totalCount()} 会话`
        : `${totalCount()} 会话`
    return `${counts} · ${runningCount()} 在跑 · ${directoryCount()} 个目录`
  }

  const headerRight = () => {
    const chips = filterChips()
    const status = `排序 ${sortLabel(sort())}`
    const loading = syncing() ? " · 同步中" : ""
    return chips ? `${chips} · ${status}${loading}` : `${status}${loading}`
  }

  const groupText = (item: GroupItem) => truncateWidth(`▾ ${item.label} · ${item.count}`, layout().total)

  const detailMeta = () => {
    const row = selectedRow()
    if (!row) return "没有选中的会话"
    const dir = row.session.location?.directory ?? "未知目录"
    const model = row.model ? ` · ${row.model}` : ""
    const updated = shortTime(row.updated, new Date().getFullYear())
    return `目录 ${dir}${model} · ${row.turns} 轮 · ctx ${row.ctxText} · 更新 ${row.age}（${updated}）`
  }

  const detailQuestion = () => {
    const row = selectedRow()
    if (!row) return "用 ↑↓ / jk 选择，⏎ 打开，Esc 返回"
    return row.question ? `问 ${row.question}` : "问 -"
  }

  const footer = () => {
    if (searching()) return "输入关键词过滤标题 / 目录 · ⏎ 应用 · Esc 取消"
    const row = selectedRow()
    if (row && confirming() === row.session.id) return `再按一次 x 确认关闭「${row.title}」 · Esc 取消`
    if (filteredCount() === 0) return "没有匹配的会话 · a 清除筛选 · r 刷新 · Esc 返回"
    const hints = ["Esc 返回", "⏎ 打开", "i 中断", "x 关标签", "/ 搜索", "s 排序", "f 运行中", "d 本目录", "r 刷新"]
    if (filterChips()) hints.push("a 清除")
    return hints.join(" · ")
  }

  const rowColor = (row: Row) => {
    if (row.running) return blink() ? BUSY_ON : BUSY_OFF
    return IDLE_DIM
  }

  const ctxColor = (row: Row) => {
    if (row.ctxPct >= 80) return CTX_DANGER
    if (row.ctxPct >= 60) return CTX_WARN
    return theme.text.muted
  }

  const ctxCell = (row: Row) => {
    const pct = padStartWidth(`${row.ctxPct}%`, 4)
    return layout().barW > 0 ? `${row.bar} ${pct} ` : `${pct} `
  }

  const headerWidths = () => {
    const right = Math.min(30, Math.max(12, Math.floor(layout().total * 0.35)))
    return { right, left: Math.max(10, layout().total - right - 1) }
  }

  return (
    <box
      flexDirection="column"
      paddingLeft={1}
      paddingRight={1}
      width="100%"
      height="100%"
      onMouseScroll={(event) => {
        const scroll = event.scroll
        if (!scroll) return
        const steps = Math.max(1, Math.abs(scroll.delta))
        if (scroll.direction === "up") move(-steps)
        else if (scroll.direction === "down") move(steps)
        else return
        event.stopPropagation()
      }}
    >
      <box flexDirection="row" justifyContent="space-between" width="100%">
        <text fg={theme.text.base}>{truncateWidth(headerLeft(), headerWidths().left)}</text>
        <text fg={theme.text.faint}>{truncateWidth(headerRight(), headerWidths().right)}</text>
      </box>

      <Show when={searching()}>
        <box flexDirection="row" width="100%">
          <text fg={theme.text.muted}>搜索 </text>
          <input
            flexGrow={1}
            placeholder="标题 / 目录关键词"
            placeholderColor={theme.text.faint}
            backgroundColor={theme.background.base}
            textColor={theme.text.base}
            focusedBackgroundColor={theme.background.base}
            focusedTextColor={theme.text.base}
            onInput={(value) => setQuery(value)}
            onSubmit={() => finishSearch()}
            ref={(renderable) => {
              setTimeout(() => {
                if (renderable && !renderable.isDestroyed) renderable.focus()
              }, 1)
            }}
          />
        </box>
      </Show>

      <box flexDirection="row" width={layout().total}>
        <text fg={theme.text.faint}>{padEndWidth("", 4)}</text>
        <text fg={theme.text.faint}>{padEndWidth("会话", layout().titleW)}</text>
        <Show when={layout().showDir}>
          <text fg={theme.text.faint}>{padEndWidth("目录", layout().dirW + 1)}</text>
        </Show>
        <text fg={theme.text.faint}>{padStartWidth("轮次", 4)} </text>
        <text fg={theme.text.faint}>
          {padEndWidth(layout().barW > 0 ? "上下文" : "ctx", layout().ctxW)}
        </text>
        <text fg={theme.text.faint}>{padStartWidth("更新", 5)} </text>
        <Show when={layout().showFlags}>
          <text fg={theme.text.faint}>{padEndWidth("★▣", layout().flagsW)}</text>
        </Show>
      </box>

      <box flexDirection="column" width="100%" height={listHeight()} flexGrow={1}>
        <Show
          when={viewItems().length > 0}
          fallback={
            <text fg={theme.text.muted}>
              {filteredCount() === 0 && totalCount() > 0
                ? "没有符合筛选条件的会话 · a 清除筛选"
                : "最近 3 天没有活跃会话 · r 刷新"}
            </text>
          }
        >
          <Index each={viewItems()}>
            {(entry) => {
              const row = () => (entry() as Extract<ViewItem, { kind: "row" }>).row
              const selected = () => entry().kind === "row" && row().session.id === selectedId()
              const hovered = () => entry().kind === "row" && hoverId() === row().session.id
              return (
                <Show
                  when={entry().kind === "row"}
                  fallback={
                    <text fg={theme.text.muted}>{groupText(entry() as GroupItem)}</text>
                  }
                >
                  <box
                    flexDirection="row"
                    width={layout().total}
                    height={1}
                    backgroundColor={selected() ? theme.background.raised.high : theme.background.base}
                    onMouseDown={() => {
                      if (entry().kind !== "row") return
                      if (selected()) jump(row())
                      else {
                        setSelectedId(row().session.id)
                        setConfirming(undefined)
                      }
                    }}
                    onMouseOver={() => {
                      if (entry().kind !== "row") return
                      setHoverId(row().session.id)
                    }}
                    onMouseOut={() => {
                      if (entry().kind !== "row") return
                      setHoverId((value) => (value === row().session.id ? undefined : value))
                    }}
                  >
                    <text fg={selected() ? SELECTED : theme.text.faint}>
                      {`${selected() ? "▸" : hovered() ? "›" : " "} `}
                    </text>
                    <text fg={rowColor(row())}>{"●"}</text>
                    <text> </text>
                    <text fg={theme.text.base}>
                      {padEndWidth(truncateWidth(row().title, Math.max(4, layout().titleW - 1)), layout().titleW)}
                    </text>
                    <Show when={layout().showDir}>
                      <text fg={theme.text.faint}>
                        {padEndWidth(truncateWidth(row().dir, Math.max(4, layout().dirW - 1)), layout().dirW) + " "}
                      </text>
                    </Show>
                    <text fg={theme.text.muted}>{padStartWidth(String(row().turns), 4)} </text>
                    <text fg={ctxColor(row())}>{ctxCell(row())}</text>
                    <text fg={theme.text.faint}>{padStartWidth(row().age, 5)} </text>
                    <Show when={layout().showFlags}>
                      <text fg={theme.text.base}>
                        {padEndWidth(`${row().current ? "★" : " "}${row().openTab ? "▣" : " "}`, layout().flagsW)}
                      </text>
                    </Show>
                  </box>
                </Show>
              )
            }}
          </Index>
        </Show>
      </box>

      <Show when={showDetails()}>
        <text fg={theme.text.muted}>{truncateWidth(detailMeta(), layout().total)}</text>
        <text fg={theme.text.faint}>{truncateWidth(detailQuestion(), layout().total)}</text>
      </Show>

      <text fg={confirming() ? CTX_WARN : theme.text.faint}>
        {truncateWidth(footer(), Math.max(20, layout().total))}
      </text>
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
              height: typeof process.stdout.rows === "number" ? Math.max(20, process.stdout.rows - 6) : 34,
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
          description: "单行列表展示所有活跃会话：状态、轮次、上下文占用、最近提问",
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
