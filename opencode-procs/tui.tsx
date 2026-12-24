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
const REMOTE_LIMIT = MAX_ROWS
const REMOTE_MS = 60000
const REMOTE_EVENT_MS = 3000
const REMOTE_FRESH_MS = 1000
const STATS_USER_LIMIT = 100
const STATS_RETRY_MS = 30000
const STATS_DEBOUNCE_MS = 80
const STATS_CACHE_LIMIT = 600
const CLOCK_MS = 15000
const BLINK_MS = 450
const CONFIRM_MS = 4000

// 宫格：每张卡片 6 行（上下边框 + 4 行内容）、卡片间距 1 行，最小卡片宽度约 34 列、最多 4 列。
const CARD_H = 6
const CARD_GAP = 1
const CARD_MIN_W = 34
const MAX_COLS = 4

// 这些事件会改变跨目录会话列表（新增 / 删除 / 改名 / 归档 / 移动 / 执行状态），
// 收到后合并刷新一次远端列表，避免固定轮询。
// 注意：usage.updated / inbox.* 等高频事件不触发全量列表刷新（交给定时兜底），否则面板
// 打开时服务端会反复查询跨目录会话、并把所有目录的 location services 一直保活。
const REMOTE_EVENT_TYPES = new Set([
  "server.connected",
  "session.created",
  "session.deleted",
  "session.renamed",
  "session.archived",
  "session.unarchived",
  "session.moved",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.step.ended",
  "session.compaction.ended",
])

// 流式输出事件非常密集（每个 token / 工具输入片段都会触发），但不会改变面板里展示的会话指标，
// 直接忽略，避免面板打开时每 150ms 全量重算一遍。
const isNoisyEvent = (type: string | undefined): boolean => {
  if (!type) return false
  return type.endsWith(".delta") || type === "session.tool.progress" || type === "session.step.streamed"
}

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
  readonly lastAt: number
  readonly turns: number | undefined
  readonly used: number
  readonly limit: number
  readonly ctxText: string
  readonly ctxPct: number
  readonly bar: string
  readonly question: string
  readonly model: string
  readonly current: boolean
  readonly openTab: boolean
}

type DirEntry = {
  readonly key: string
  readonly label: string
  readonly count: number
  readonly running: number
}

type Pane = "dirs" | "sessions"

type Layout = {
  readonly total: number
  readonly split: boolean
  readonly sideW: number
  readonly mainW: number
  readonly cols: number
  readonly cardW: number
  readonly innerW: number
  readonly barW: number
  readonly gridH: number
  readonly gridRows: number
  readonly capacity: number
}

// 面板关闭后保留视图状态：重新打开 /ps 回到上次的选中项、目录、焦点、宫格滚动位置和筛选。
const view = {
  sort: "updated" as SortKey,
  query: "",
  runningOnly: false,
  dirKey: "",
  pane: "sessions" as Pane,
  selectedId: undefined as string | undefined,
  scrollRow: 0,
  dirScrollTop: 0,
}

type StatsEntry = { readonly stamp: string; readonly stats: Stats }
type StatsFailure = { readonly stamp: string; readonly at: number }
type RemoteState = { readonly list: readonly SessionInfo[]; readonly active: ReadonlySet<string> }

// 跨面板 / 重开复用缓存：重新打开 /ps 时直接命中内存缓存，不再重复请求统计和列表。
const statsCache = new Map<string, StatsEntry>()
const statsInflight = new Map<string, string>()
const statsFailed = new Map<string, StatsFailure>()
const [statsRevision, setStatsRevision] = createSignal(0)
let remoteCache: RemoteState = { list: [], active: new Set<string>() }
let remoteFetchedAt = 0
let statsWarnAt = 0

function sessionStamp(session: SessionInfo): string {
  const usage = (session as SessionInfo & SessionExtra).tokens
  return `${session.time.updated}:${usage?.input ?? 0}:${usage?.output ?? 0}:${usage?.cache?.read ?? 0}:${
    usage?.cache?.write ?? 0
  }`
}

function putStats(sessionID: string, stamp: string, stats: Stats) {
  statsCache.delete(sessionID)
  statsCache.set(sessionID, { stamp, stats })
  // Map 保持插入顺序，超限时淘汰最久未使用的条目。
  while (statsCache.size > STATS_CACHE_LIMIT) {
    const oldest = statsCache.keys().next().value
    if (oldest === undefined) break
    statsCache.delete(oldest)
  }
  setStatsRevision((value) => value + 1)
}

function ProcessPanel(props: { readonly panel: PanelInput }) {
  const context = usePlugin()
  const theme = context.theme
  const location = context.location ?? context.data.location.default()
  let disposed = false

  const [clock, setClock] = createSignal(Date.now())
  const [blink, setBlink] = createSignal(false)
  const [sort, setSort] = createSignal<SortKey>(view.sort)
  const [query, setQuery] = createSignal(view.query)
  const [runningOnly, setRunningOnly] = createSignal(view.runningOnly)
  const [dirKey, setDirKey] = createSignal(view.dirKey)
  const [pane, setPane] = createSignal<Pane>(view.pane)
  const [searching, setSearching] = createSignal(false)
  const [selectedId, setSelectedId] = createSignal<string | undefined>(view.selectedId)
  const [hoverId, setHoverId] = createSignal<string | undefined>()
  const [hoverDir, setHoverDir] = createSignal<string | undefined>()
  const [scrollRow, setScrollRow] = createSignal(Math.max(0, view.scrollRow || 0))
  const [dirScrollTop, setDirScrollTop] = createSignal(Math.max(0, view.dirScrollTop || 0))
  const [rootHeight, setRootHeight] = createSignal(0)
  const [confirming, setConfirming] = createSignal<string | undefined>()
  const [syncing, setSyncing] = createSignal(false)

  // TUI 内存里只有当前工作目录的会话；其他目录的会话从 server API 拉取（不传 directory = 全量）。
  // 只拉顶层未归档会话（服务端过滤），事件到来时合并刷新一次，空闲 60 秒兜底；重开面板先用上次缓存。
  const [remote, setRemote] = createSignal<RemoteState>(remoteCache)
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
      sessionsRequest = context.client.session.list({
        limit: REMOTE_LIMIT,
        order: "desc",
        parentID: null,
        archived: false,
      })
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
        const list = Array.isArray(page?.data) ? page.data : []
        const running = new Set<string>()
        for (const [sessionID, value] of Object.entries(active ?? {})) {
          if ((value as { readonly type?: string })?.type === "running") running.add(sessionID)
        }
        remoteCache = { list, active: running }
        remoteFetchedAt = Date.now()
        if (!disposed) setRemote(remoteCache)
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
  if (Date.now() - remoteFetchedAt > REMOTE_FRESH_MS) void loadRemote()
  const remoteTimer = setInterval(loadRemote, REMOTE_MS)
  // 相对时间按 15 秒粗粒度刷新，不再每秒重算整个列表。
  const clockTimer = setInterval(() => setClock(Date.now()), CLOCK_MS)

  let remoteSoon: ReturnType<typeof setTimeout> | undefined
  let remoteDirty = false
  const scheduleRemoteRefresh = (event: { readonly details?: { readonly type?: string } }) => {
    const type = event?.details?.type
    if (!type || !REMOTE_EVENT_TYPES.has(type)) return
    remoteDirty = true
    if (remoteSoon) return
    remoteSoon = setTimeout(() => {
      remoteSoon = undefined
      if (disposed || !remoteDirty) return
      remoteDirty = false
      loadRemote()
    }, REMOTE_EVENT_MS)
  }

  const stopEvents = context.data.listen((event) => {
    if (isNoisyEvent(event?.details?.type)) return
    scheduleRemoteRefresh(event)
  })
  onCleanup(() => {
    disposed = true
    clearInterval(clockTimer)
    clearInterval(remoteTimer)
    if (remoteSoon) clearTimeout(remoteSoon)
    remoteDirty = false
    stopEvents()
  })

  createEffect(() => {
    view.sort = sort()
    view.query = query()
    view.runningOnly = runningOnly()
    view.dirKey = dirKey()
    view.pane = pane()
    view.scrollRow = scrollRow()
    view.dirScrollTop = dirScrollTop()
  })

  createEffect(() => {
    const id = selectedId()
    if (id) view.selectedId = id
  })

  const panelWidth = () => {
    const value = props.panel.width
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 100
  }

  const panelHeight = () => {
    const measured = rootHeight()
    if (measured > 0) return measured
    const value = (props.panel as PanelInput & { height?: number }).height
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value
    const rows = process.stdout.rows
    return typeof rows === "number" && rows > 16 ? rows - 6 : 34
  }

  const showDetails = () => panelHeight() >= 14

  // 左侧目录栏 + 右侧宫格布局：目录栏在中宽以上终端常驻；右侧列数 / 卡片宽度按剩余宽度自适应。
  const layout = createMemo<Layout>(() => {
    const total = Math.max(24, panelWidth() - 2)
    const split = total >= 56
    const sideW = split ? Math.max(16, Math.min(24, Math.floor(total * 0.2))) : 0
    const mainW = split ? Math.max(24, total - sideW - 2) : total
    const cols = Math.max(1, Math.min(MAX_COLS, Math.floor((mainW + CARD_GAP) / (CARD_MIN_W + CARD_GAP))))
    const cardW = Math.max(20, Math.floor((mainW - CARD_GAP * (cols - 1)) / cols))
    const innerW = Math.max(10, cardW - 4)
    const barW = innerW >= 34 ? 8 : innerW >= 24 ? 5 : 3
    const chrome = 1 + (searching() ? 1 : 0) + (showDetails() ? 2 : 0) + 1
    const gridH = Math.max(CARD_H, panelHeight() - chrome)
    const gridRows = Math.max(1, Math.floor((gridH + CARD_GAP) / (CARD_H + CARD_GAP)))
    return { total, split, sideW, mainW, cols, cardW, innerW, barW, gridH, gridRows, capacity: gridRows * cols }
  })

  // TUI 连接后已按 location 同步模型列表；这里只读缓存，不再主动发 /api/model 请求。
  const models = createMemo<ModelLike[]>(() => {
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
  // TUI 的 data 层在连接 / project.updated 时已同步项目列表，这里只读缓存，
  // 不再调用 project.sync()（该接口带 location 中间件，会触发不必要的位置加载）。
  const projectNames = createMemo(() => {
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

  const currentDirectory = () => normalizeDirectory(location.directory)

  const dirLabel = (session: SessionInfo): string =>
    directoryLabel(session.location?.directory, currentDirectory(), projectNames().get(session.projectID))

  // 只展示已经拉取过统计的卡片；未拉取的显示 "-"，选中时再按需加载。
  const statsFor = (session: SessionInfo): Stats | undefined => {
    statsRevision()
    return statsCache.get(session.id)?.stats
  }

  const openTabs = createMemo(() => {
    try {
      const tabs = context.ui.tabs.enabled() ? (context.ui.tabs.list() ?? []) : []
      return new Set(tabs.map((tab) => tab.sessionID))
    } catch {
      return new Set<string>()
    }
  })

  const rowFor = (session: SessionInfo): Row => {
    const stats = statsFor(session)
    const extra = session as SessionInfo & SessionExtra
    const modelRef = extra.model
    const model =
      modelRef?.providerID && modelRef.id ? modelMap().get(`${modelRef.providerID}\u0000${modelRef.id}`) : undefined
    const limit = model?.limit?.context ?? 0
    // 上下文占用只取最近一次 assistant 的 prompt token；session.tokens 是累计用量，
    // 拿它当兜底会把长会话显示成 999% 爆表，统计未加载完时先显示 "-"。
    const used = stats?.used ?? 0
    const usageInfo = contextInfo(used, limit)
    const bar = contextBar(usageInfo.pct, layout().barW).bar

    return {
      session,
      running: runningSet().has(session.id),
      title: session.title ?? "(未命名会话)",
      dir: dirLabel(session),
      created: session.time.created,
      updated: session.time.updated,
      lastAt: stats?.lastAt || session.time.updated,
      turns: stats?.turns,
      used,
      limit,
      ctxText: usageInfo.text,
      ctxPct: usageInfo.pct,
      bar,
      question: stats?.question ?? "",
      model: modelRef?.id ?? "",
      current: Boolean(props.panel.sessionID) && session.id === props.panel.sessionID,
      openTab: openTabs().has(session.id),
    }
  }

  // 全部候选会话：server 拉到的跨目录列表 + 当前 TUI 内存里的会话，按 id 合并（内存里的更新优先）。
  // 只做过滤 / 排序 / 截断，不碰消息；只在数据或 15 秒时钟变化时重算。
  const sessions = createMemo<SessionInfo[]>(() => {
    const now = clock()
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

  // 运行中会话集合一次算好，后续筛选 / 目录统计 / 排序 / 卡片渲染都只做 O(1) 查表。
  const runningSet = createMemo(() => {
    const set = new Set<string>()
    const active = remote().active
    for (const session of sessions()) {
      if (active.has(session.id)) {
        set.add(session.id)
        continue
      }
      try {
        if (context.data.session.status(session.id) === "running") set.add(session.id)
      } catch {
        // 本地 store 尚未加载时当作空闲
      }
    }
    return set
  })

  const isRunning = (sessionID: string): boolean => runningSet().has(sessionID)

  // 闪烁只影响“运行中”卡片的指示灯；没有任何运行中会话时彻底停掉 450ms 定时器。
  let blinkTimer: ReturnType<typeof setInterval> | undefined
  createEffect(() => {
    if (runningSet().size === 0) {
      if (blinkTimer) {
        clearInterval(blinkTimer)
        blinkTimer = undefined
      }
      setBlink(false)
      return
    }
    if (blinkTimer) return
    setBlink(true)
    blinkTimer = setInterval(() => setBlink((value) => !value), BLINK_MS)
  })
  onCleanup(() => {
    if (blinkTimer) clearInterval(blinkTimer)
  })

  const matches = (session: SessionInfo): boolean => {
    if (runningOnly() && !isRunning(session.id)) return false
    const needle = query().trim().toLowerCase()
    if (!needle) return true
    const haystack = `${session.title ?? ""} ${session.location?.directory ?? ""} ${
      projectNames().get(session.projectID) ?? ""
    }`.toLowerCase()
    return haystack.includes(needle)
  }

  // 全局筛选（不含目录选择）：目录统计和宫格都基于它。
  const scoped = createMemo(() => sessions().filter(matches))

  const dirOf = (session: SessionInfo): string => normalizeDirectory(session.location?.directory) || "?"

  const inDir = (session: SessionInfo): boolean => {
    const key = dirKey()
    if (!key) return true
    return dirOf(session) === key
  }

  // 目录切换顺序：全部 / 本目录 / 其他目录（按最近活跃排序），带上各目录的会话数与运行中数量。
  const dirEntries = createMemo<DirEntry[]>(() => {
    const list = scoped()
    const current = currentDirectory()
    const runningIds = runningSet()
    const groups = new Map<string, { label: string; count: number; running: number; updated: number }>()
    let running = 0
    for (const session of list) {
      const key = dirOf(session)
      const isRun = runningIds.has(session.id)
      if (isRun) running += 1
      const existing = groups.get(key)
      if (existing) {
        existing.count += 1
        if (isRun) existing.running += 1
        if (session.time.updated > existing.updated) existing.updated = session.time.updated
      } else {
        groups.set(key, {
          label: dirLabel(session),
          count: 1,
          running: isRun ? 1 : 0,
          updated: session.time.updated,
        })
      }
    }
    const entries: DirEntry[] = [{ key: "", label: "全部", count: list.length, running }]
    const here = groups.get(current)
    if (here) {
      entries.push({ key: current, label: "本目录", count: here.count, running: here.running })
      groups.delete(current)
    }
    const rest = [...groups.entries()].toSorted(([, left], [, right]) => right.updated - left.updated)
    for (const [key, group] of rest) {
      entries.push({ key, label: group.label, count: group.count, running: group.running })
    }
    return entries
  })

  const selectedDir = createMemo(() => dirEntries().find((entry) => entry.key === dirKey()) ?? dirEntries()[0])

  const filtered = createMemo(() => {
    const list = scoped().filter(inDir)
    if (sort() === "created") return list.toSorted((left, right) => right.time.created - left.time.created)
    if (sort() === "status") {
      const ids = runningSet()
      return list.toSorted(
        (left, right) =>
          (ids.has(left.id) ? 0 : 1) - (ids.has(right.id) ? 0 : 1) || right.time.updated - left.time.updated,
      )
    }
    if (sort() === "dir")
      return list.toSorted(
        (left, right) =>
          dirLabel(left).localeCompare(dirLabel(right), "zh") || right.time.updated - left.time.updated,
      )
    return list.toSorted((left, right) => right.time.updated - left.time.updated)
  })

  // 选中的目录不存在时回到「全部」（例如搜索把当前目录筛掉了）。
  createEffect(() => {
    const key = dirKey()
    if (!key) return
    if (dirEntries().some((entry) => entry.key === key)) return
    setDirKey("")
  })

  // 目录切换后从第一行宫格开始看（首次打开保留上次的滚动位置）。
  let lastDirKey = dirKey()
  createEffect(() => {
    const key = dirKey()
    if (key === lastDirKey) return
    lastDirKey = key
    setScrollRow(0)
    setConfirming(undefined)
  })

  // 选中项按 session id 跟踪，列表重排时高亮不会跳到别的会话。
  createEffect(() => {
    const list = filtered()
    if (list.length === 0) return
    const id = selectedId()
    if (id && list.some((session) => session.id === id)) return
    setSelectedId(list[0].id)
  })

  // 窗口变矮 / 会话变少时把宫格滚动位置拉回合法范围。
  createEffect(() => {
    const totalRows = Math.ceil(filtered().length / layout().cols)
    const max = Math.max(0, totalRows - layout().gridRows)
    if (scrollRow() > max) setScrollRow(max)
  })

  // 选中项翻出屏幕时自动跟随，视口按宫格行滚动。
  createEffect(() => {
    const id = selectedId()
    if (!id) return
    const index = filtered().findIndex((session) => session.id === id)
    if (index < 0) return
    const row = Math.floor(index / layout().cols)
    const top = scrollRow()
    const height = layout().gridRows
    if (row < top) setScrollRow(row)
    else if (row >= top + height) setScrollRow(Math.max(0, row - height + 1))
  })

  const visibleSessions = createMemo(() => {
    const start = scrollRow() * layout().cols
    return filtered().slice(start, start + layout().capacity)
  })

  const visibleRows = createMemo<Row[]>(() => visibleSessions().map((session) => rowFor(session)))

  // 左侧目录栏可视行数：标题占 1 行，其余给目录条目。
  const dirRows = () => Math.max(1, layout().gridH - 1)

  // 窗口变矮 / 目录变少时把目录栏滚动位置拉回合法范围。
  createEffect(() => {
    const max = Math.max(0, dirEntries().length - dirRows())
    if (dirScrollTop() > max) setDirScrollTop(max)
  })

  // 选中的目录翻出屏幕时自动跟随。
  createEffect(() => {
    const index = dirEntries().findIndex((entry) => entry.key === dirKey())
    if (index < 0) return
    const top = dirScrollTop()
    const height = dirRows()
    if (index < top) setDirScrollTop(index)
    else if (index >= top + height) setDirScrollTop(Math.max(0, index - height + 1))
  })

  const visibleDirs = createMemo(() => dirEntries().slice(dirScrollTop(), dirScrollTop() + dirRows()))

  const selectedSession = createMemo(() => {
    const id = selectedId()
    if (!id) return undefined
    return filtered().find((item) => item.id === id)
  })

  const requestStats = (session: SessionInfo) => {
    const stamp = sessionStamp(session)
    if (statsCache.get(session.id)?.stamp === stamp) return
    if (statsInflight.get(session.id) === stamp) return
    const failed = statsFailed.get(session.id)
    if (failed) {
      if (failed.stamp === stamp && Date.now() - failed.at < STATS_RETRY_MS) return
      if (failed.stamp !== stamp) statsFailed.delete(session.id)
    }
    statsInflight.set(session.id, stamp)
    void Promise.resolve()
      .then(() =>
        Promise.all([
          context.client.message.list({ sessionID: session.id, type: "user", limit: STATS_USER_LIMIT, order: "desc" }),
          context.client.message.list({ sessionID: session.id, type: "assistant", limit: 1, order: "desc" }),
        ]),
      )
      .then(([users, assistants]) => {
        const rows = [
          ...((users as unknown as { readonly data?: readonly MessageLike[] } | undefined)?.data ?? []),
          ...((assistants as unknown as { readonly data?: readonly MessageLike[] } | undefined)?.data ?? []),
        ]
        putStats(session.id, stamp, computeStats(rows))
        statsFailed.delete(session.id)
      })
      .catch((error) => {
        statsFailed.set(session.id, { stamp, at: Date.now() })
        while (statsFailed.size > 200) {
          const oldest = statsFailed.keys().next().value
          if (oldest === undefined) break
          statsFailed.delete(oldest)
        }
        const now = Date.now()
        if (now - statsWarnAt > 60_000) {
          statsWarnAt = now
          console.warn("[oc-processes] session stats unavailable", error)
        }
      })
      .finally(() => {
        if (statsInflight.get(session.id) === stamp) statsInflight.delete(session.id)
      })
  }

  // 统计按需加载：只为当前选中的卡片拉取（80ms 防抖，快速移动不会排队请求）；
  // 其他卡片命中内存缓存，重开面板直接复用缓存，不再一次为整屏会话打几十个请求。
  let statsTimer: ReturnType<typeof setTimeout> | undefined
  createEffect(() => {
    const session = selectedSession()
    statsRevision()
    if (statsTimer) {
      clearTimeout(statsTimer)
      statsTimer = undefined
    }
    if (!session) return
    const stamp = sessionStamp(session)
    if (statsCache.get(session.id)?.stamp === stamp) return
    if (statsInflight.get(session.id) === stamp) return
    const failed = statsFailed.get(session.id)
    if (failed && failed.stamp === stamp && Date.now() - failed.at < STATS_RETRY_MS) return
    statsTimer = setTimeout(() => {
      statsTimer = undefined
      if (!disposed) requestStats(session)
    }, STATS_DEBOUNCE_MS)
  })
  onCleanup(() => {
    if (statsTimer) clearTimeout(statsTimer)
  })

  const selectedRow = createMemo<Row | undefined>(() => {
    const session = selectedSession()
    return session ? rowFor(session) : undefined
  })

  // 宫格内按线性索引移动选中项：↑↓ 跨一列数（换行），←→ 移动一格。
  const move = (delta: number) => {
    const list = filtered()
    if (list.length === 0) return
    const current = list.findIndex((session) => session.id === selectedId())
    const from = current < 0 ? 0 : current
    const next = Math.max(0, Math.min(list.length - 1, from + delta))
    if (next === from && current >= 0) return
    setSelectedId(list[next]!.id)
    setConfirming(undefined)
  }

  const moveDir = (delta: number) => {
    const list = dirEntries()
    if (list.length === 0) return
    let index = list.findIndex((entry) => entry.key === dirKey())
    if (index < 0) index = 0
    const next = Math.max(0, Math.min(list.length - 1, index + delta))
    if (next === index) return
    setDirKey(list[next]!.key)
    setConfirming(undefined)
  }

  // ←→ / Tab 在左侧目录栏和右侧宫格之间切换；↑↓ 只移动当前聚焦的那一栏。
  const focusPane = (next: Pane) => {
    setPane(next)
    setConfirming(undefined)
  }

  const togglePane = () => {
    if (!layout().split) return
    focusPane(pane() === "dirs" ? "sessions" : "dirs")
  }

  const dirsFocused = () => layout().split && pane() === "dirs"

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
    setScrollRow(0)
    focusPane("sessions")
    setSearching(true)
  }

  const finishSearch = () => setSearching(false)

  const cancelSearch = () => {
    setQuery("")
    setScrollRow(0)
    setSearching(false)
  }

  const clearFilters = () => {
    setQuery("")
    setRunningOnly(false)
    setDirKey("")
    setSearching(false)
    setScrollRow(0)
    setConfirming(undefined)
  }

  // d：在 全部 → 本目录 → 其他目录 之间循环切换。
  const cycleDir = () => {
    const list = dirEntries()
    if (list.length <= 1) return
    const index = list.findIndex((entry) => entry.key === dirKey())
    const next = list[(index + 1) % list.length] ?? list[0]
    if (!next) return
    setDirKey(next.key)
    focusPane("dirs")
  }

  const cycleSort = () => {
    setSort((value) => nextSort(value))
    setScrollRow(0)
    setConfirming(undefined)
  }

  const refresh = () => {
    statsCache.clear()
    statsFailed.clear()
    setStatsRevision((value) => value + 1)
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
    const step = layout().cols
    const page = layout().capacity
    return {
      mode: "global",
      priority: 30,
      commands: [
        { id: "oc-processes.up", bind: "up", run: () => (dirsFocused() ? moveDir(-1) : move(-step)) },
        { id: "oc-processes.down", bind: "down", run: () => (dirsFocused() ? moveDir(1) : move(step)) },
        { id: "oc-processes.up-k", bind: "k", run: () => (dirsFocused() ? moveDir(-1) : move(-step)) },
        { id: "oc-processes.down-j", bind: "j", run: () => (dirsFocused() ? moveDir(1) : move(step)) },
        {
          id: "oc-processes.left",
          bind: "left",
          run: () => {
            if (dirsFocused()) return
            move(-1)
          },
        },
        {
          id: "oc-processes.right",
          bind: "right",
          run: () => {
            if (dirsFocused()) {
              focusPane("sessions")
              return
            }
            move(1)
          },
        },
        {
          id: "oc-processes.left-h",
          bind: "h",
          run: () => {
            if (dirsFocused()) return
            move(-1)
          },
        },
        {
          id: "oc-processes.right-l",
          bind: "l",
          run: () => {
            if (dirsFocused()) {
              focusPane("sessions")
              return
            }
            move(1)
          },
        },
        { id: "oc-processes.pane-toggle", bind: "tab", run: togglePane },
        {
          id: "oc-processes.page-up",
          bind: "ctrl+u",
          run: () => (dirsFocused() ? moveDir(-dirRows()) : move(-page)),
        },
        {
          id: "oc-processes.page-down",
          bind: "ctrl+d",
          run: () => (dirsFocused() ? moveDir(dirRows()) : move(page)),
        },
        {
          id: "oc-processes.jump",
          bind: "return",
          run: () => {
            if (dirsFocused()) {
              focusPane("sessions")
              return
            }
            const row = selectedRow()
            if (row) jump(row)
          },
        },
        {
          id: "oc-processes.interrupt",
          bind: "i",
          run: () => {
            if (dirsFocused()) return
            const row = selectedRow()
            if (row) void interrupt(row)
          },
        },
        {
          id: "oc-processes.close-tab",
          bind: "x",
          run: () => {
            if (dirsFocused()) return
            const row = selectedRow()
            if (row) closeTab(row, confirming() === row.session.id)
          },
        },
        { id: "oc-processes.search", bind: "/", run: startSearch },
        { id: "oc-processes.sort", bind: "s", run: cycleSort },
        {
          id: "oc-processes.running",
          bind: "f",
          run: () => {
            setRunningOnly((value) => !value)
            setScrollRow(0)
          },
        },
        { id: "oc-processes.directory", bind: "d", run: cycleDir },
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
  const directoryCount = () => new Set(scoped().map((session) => dirOf(session))).size

  const filterChips = () => {
    const chips: string[] = []
    if (runningOnly()) chips.push("运行中")
    if (query()) chips.push(`搜索 ${query()}`)
    if (dirKey() && !layout().split) chips.push(`目录 ${selectedDir()?.label ?? "?"}`)
    return chips.length > 0 ? chips.join(" · ") : ""
  }

  const rangeInfo = () => {
    const total = filteredCount()
    if (total === 0) return ""
    const start = scrollRow() * layout().cols + 1
    const end = Math.min(total, (scrollRow() + layout().gridRows) * layout().cols)
    return ` · ${start}-${end}/${total}`
  }

  const headerLeft = () => {
    const counts =
      filterChips().length > 0 || dirKey()
        ? `${filteredCount()}/${totalCount()} 会话`
        : `${totalCount()} 会话`
    return `${counts}${rangeInfo()} · ${runningCount()} 在跑 · ${directoryCount()} 个目录`
  }

  const headerRight = () => {
    const chips = filterChips()
    const status = `排序 ${sortLabel(sort())}`
    const loading = syncing() ? " · 同步中" : ""
    return chips ? `${chips} · ${status}${loading}` : `${status}${loading}`
  }

  const headerWidths = () => {
    const right = Math.min(30, Math.max(12, Math.floor(layout().total * 0.35)))
    return { right, left: Math.max(10, layout().total - right - 1) }
  }

  const sidebarLabelW = () => Math.max(4, layout().sideW - 6)

  const dividerLines = () => Array.from({ length: layout().gridH }, (_, index) => index)

  const detailMeta = () => {
    const row = selectedRow()
    if (!row) return "没有选中的会话"
    const dir = row.session.location?.directory ?? "未知目录"
    const model = row.model ? ` · ${row.model}` : ""
    const now = clock()
    const updated = shortTime(row.updated, new Date(now).getFullYear())
    const age = relativeTime(row.lastAt || row.updated, now)
    const turns = row.turns === undefined ? "-" : String(row.turns)
    return `目录 ${dir}${model} · ${turns} 轮 · ctx ${row.ctxText} · 更新 ${age}（${updated}）`
  }

  const detailQuestion = () => {
    const row = selectedRow()
    if (!row) return "方向键选择，⏎ 打开，Esc 返回"
    return row.question ? `问 ${row.question}` : "问 -"
  }

  const footer = () => {
    if (searching()) return "输入关键词过滤标题 / 目录 · ⏎ 应用 · Esc 取消"
    const row = selectedRow()
    if (row && confirming() === row.session.id) return `再按一次 x 确认关闭「${row.title}」 · Esc 取消`
    if (dirsFocused())
      return "↑↓ 选择目录 · ⏎/→ 进入会话 · Tab 切换栏 · / 搜索 · s 排序 · f 运行中 · d 切目录 · r 刷新 · Esc 返回"
    if (filteredCount() === 0) return "没有匹配的会话 · a 清除筛选 · r 刷新 · Esc 返回"
    const hints = ["Esc 返回", "↑↓←→ 选择"]
    if (layout().split) hints.push("Tab 目录")
    hints.push("⏎ 打开", "i 中断", "x 关标签", "/ 搜索", "s 排序", "f 运行中", "d 切目录")
    if (filterChips()) hints.push("a 清除")
    hints.push("r 刷新")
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

  // 单张会话卡片：边框高亮 = 选中 / 悬停；未加载统计时轮次显示 `-`、上下文显示 `ctx -`。
  const sessionCard = (row: () => Row) => {
    const selected = () => row().session.id === selectedId()
    const active = () => selected() && (pane() === "sessions" || !layout().split)
    const hovered = () => hoverId() === row().session.id
    const borderColor = () => (active() ? SELECTED : hovered() ? theme.text.base : theme.text.faint)
    const titleW = () => Math.max(4, layout().innerW - 4)
    const meta = () =>
      truncateWidth(
        `${row().dir} · ${row().turns === undefined ? "轮次 -" : `${row().turns} 轮`} · ${relativeTime(
          row().lastAt || row().updated,
          clock(),
        )}`,
        layout().innerW,
      )
    const hasCtx = () => row().turns !== undefined && row().used > 0
    const ctxLine = () => {
      if (!hasCtx()) return truncateWidth("ctx -", layout().innerW)
      // 模型上限未知时 pct 为 0，直接展示已用 token 数，避免显示成 0%。
      if (row().ctxPct <= 0) return truncateWidth(`ctx ${row().ctxText}`, layout().innerW)
      const bar = contextBar(row().ctxPct, layout().barW).bar
      return truncateWidth(`ctx ${bar} ${padStartWidth(`${row().ctxPct}%`, 4)}`, layout().innerW)
    }
    const questionLine = () => truncateWidth(`问 ${row().question || "-"}`, layout().innerW)

    return (
      <box
        width={layout().cardW}
        height={CARD_H}
        flexDirection="column"
        paddingLeft={1}
        paddingRight={1}
        border
        borderStyle="rounded"
        borderColor={borderColor()}
        backgroundColor={active() ? theme.background.raised.high : theme.background.base}
        onMouseDown={() => {
          if (selected()) jump(row())
          else {
            setSelectedId(row().session.id)
            focusPane("sessions")
            setConfirming(undefined)
          }
        }}
        onMouseOver={() => setHoverId(row().session.id)}
        onMouseOut={() => setHoverId((value) => (value === row().session.id ? undefined : value))}
      >
        <box flexDirection="row" height={1}>
          <text fg={rowColor(row())}>●</text>
          <text fg={theme.text.base}>
            {` ${padEndWidth(truncateWidth(row().title, titleW()), titleW())}`}
          </text>
          <text fg={row().current || row().openTab ? theme.text.base : theme.text.faint}>
            {`${row().current ? "★" : " "}${row().openTab ? "▣" : " "}`}
          </text>
        </box>
        <text fg={theme.text.muted}>{meta()}</text>
        <text fg={hasCtx() ? ctxColor(row()) : theme.text.faint}>{ctxLine()}</text>
        <text fg={theme.text.faint}>{questionLine()}</text>
      </box>
    )
  }

  const emptyText = () =>
    filteredCount() === 0 && totalCount() > 0 ? "没有符合筛选条件的会话 · a 清除筛选" : "最近 3 天没有活跃会话 · r 刷新"

  return (
    <box
      flexDirection="column"
      paddingLeft={1}
      paddingRight={1}
      width="100%"
      height="100%"
      onSizeChange={function () {
        const height = (this as { height?: number } | undefined)?.height
        if (typeof height === "number" && height > 0 && height !== rootHeight()) setRootHeight(height)
      }}
      onMouseScroll={(event) => {
        const scroll = event.scroll
        if (!scroll) return
        const steps = Math.max(1, Math.abs(scroll.delta))
        if (scroll.direction === "up") move(-layout().cols * steps)
        else if (scroll.direction === "down") move(layout().cols * steps)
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
            onInput={(value) => {
              setQuery(value)
              setScrollRow(0)
            }}
            onSubmit={() => finishSearch()}
            ref={(renderable) => {
              setTimeout(() => {
                if (renderable && !renderable.isDestroyed) renderable.focus()
              }, 1)
            }}
          />
        </box>
      </Show>

      <Show
        when={layout().split}
        fallback={
          <box flexDirection="column" width="100%" flexGrow={1} minHeight={0}>
            <Show when={visibleRows().length > 0} fallback={<text fg={theme.text.muted}>{emptyText()}</text>}>
              <box flexDirection="row" flexWrap="wrap" gap={CARD_GAP} width="100%">
                <Index each={visibleRows()}>{(row) => sessionCard(row)}</Index>
              </box>
            </Show>
          </box>
        }
      >
        <box flexDirection="row" width={layout().total} height={layout().gridH}>
          {/* 左侧目录栏：全部 / 本目录 / 其他目录 */}
          <box
            flexDirection="column"
            width={layout().sideW}
            height="100%"
            onMouseScroll={(event) => {
              const scroll = event.scroll
              if (!scroll) return
              const steps = Math.max(1, Math.abs(scroll.delta))
              if (scroll.direction === "up") moveDir(-steps)
              else if (scroll.direction === "down") moveDir(steps)
              else return
              focusPane("dirs")
              event.stopPropagation()
            }}
          >
            <text fg={pane() === "dirs" ? theme.text.base : theme.text.faint}>
              {truncateWidth(`目录 · ${Math.max(0, dirEntries().length - 1)}`, layout().sideW)}
            </text>
            <Index each={visibleDirs()}>
              {(entry) => {
                const selected = () => dirKey() === entry().key
                const active = () => selected() && pane() === "dirs"
                const hovered = () => hoverDir() === entry().key
                return (
                  <box
                    flexDirection="row"
                    width={layout().sideW}
                    height={1}
                    backgroundColor={active() ? theme.background.raised.high : theme.background.base}
                    onMouseDown={() => {
                      if (!selected()) setDirKey(entry().key)
                      focusPane("dirs")
                    }}
                    onMouseOver={() => setHoverDir(entry().key)}
                    onMouseOut={() => setHoverDir((value) => (value === entry().key ? undefined : value))}
                  >
                    <text fg={active() ? SELECTED : selected() ? theme.text.muted : theme.text.faint}>
                      {`${active() ? "▸" : selected() ? "·" : hovered() ? "›" : " "} `}
                    </text>
                    <text fg={active() ? SELECTED : theme.text.base}>
                      {padEndWidth(truncateWidth(entry().label, sidebarLabelW()), sidebarLabelW())}
                    </text>
                    <text fg={entry().running > 0 ? BUSY_ON : theme.text.muted}>
                      {padStartWidth(String(entry().count), 4)}
                    </text>
                  </box>
                )
              }}
            </Index>
          </box>

          {/* 分隔线 */}
          <box flexDirection="column" width={1} height="100%">
            <Index each={dividerLines()}>{() => <text fg={theme.text.faint}>│</text>}</Index>
          </box>

          {/* 右侧宫格 */}
          <box
            flexDirection="column"
            width={layout().mainW + 1}
            height="100%"
            paddingLeft={1}
            onMouseScroll={(event) => {
              const scroll = event.scroll
              if (!scroll) return
              const steps = Math.max(1, Math.abs(scroll.delta))
              if (scroll.direction === "up") move(-layout().cols * steps)
              else if (scroll.direction === "down") move(layout().cols * steps)
              else return
              focusPane("sessions")
              event.stopPropagation()
            }}
          >
            <Show
              when={visibleRows().length > 0}
              fallback={<text fg={theme.text.muted}>{truncateWidth(emptyText(), layout().mainW)}</text>}
            >
              <box flexDirection="row" flexWrap="wrap" gap={CARD_GAP} width={layout().mainW}>
                <Index each={visibleRows()}>{(row) => sessionCard(row)}</Index>
              </box>
            </Show>
          </box>
        </box>
      </Show>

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
          description: "左侧目录栏 + 宫格展示所有活跃会话：状态、轮次、上下文占用、最近提问",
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
