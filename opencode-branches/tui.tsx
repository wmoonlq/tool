import { Plugin, usePlugin } from "@opencode/plugin/tui"
import type { Context, PanelInput } from "@opencode/plugin/tui/context"
import { ErrorBoundary, Index, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { ensureBranchlineWeb } from "./web"
import {
  branchSessionsSignature,
  buildBranchRows,
  padEndWidth,
  padStartWidth,
  relativeTime,
  rowPrefix,
  sessionTitle,
  truncateWidth,
  type BranchRow,
  type BranchSession,
} from "./logic"

const PANEL = "opencode-branches.tree"
// 面板打开期间低频刷新；数据未变化时不触发任何 signal 更新（避免无意义重绘）。
const REFRESH_MS = 5000
const CLOCK_MS = 30_000
const RUNNING_COLOR = "#5EE08A"

// 面板关闭后保留上次的选中与滚动位置；重新打开 /branches 回到原处。
const view = {
  selectedId: undefined as string | undefined,
  scrollTop: 0,
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function openBranchlineWebWithToast(context: Context) {
  context.ui.toast.show({ message: "正在打开 Branchline 网页版…", variant: "info" })
  const res = await ensureBranchlineWeb()
  if (res.ok) {
    context.ui.toast.show({
      message: res.started ? `已启动并打开 Branchline：${res.url}` : `已打开 Branchline：${res.url}`,
      variant: "success",
    })
  } else {
    context.ui.toast.show({ message: res.error || "打开 Branchline 失败", variant: "error" })
  }
}

function BranchPanel(props: { readonly panel: PanelInput }) {
  const context = usePlugin()
  const theme = context.theme
  let disposed = false

  const [sessions, setSessions] = createSignal<readonly BranchSession[]>([])
  const [active, setActive] = createSignal<ReadonlySet<string>>(new Set())
  const [loaded, setLoaded] = createSignal(false)
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal("")
  const [selectedId, setSelectedId] = createSignal<string | undefined>(view.selectedId)
  const [scrollTop, setScrollTop] = createSignal(view.scrollTop)
  const [now, setNow] = createSignal(Date.now())

  let inflight = false
  let queued = false
  let lastListSig = ""
  let lastActiveSig = ""

  const currentId = () => props.panel.sessionID ?? ""

  const load = () => {
    if (disposed) return
    if (inflight) {
      queued = true
      return
    }
    inflight = true
    Promise.resolve()
      .then(() => context.client.session.list({ limit: 500, order: "desc" }))
      .then((page) => {
        const raw = page as unknown as { data?: BranchSession[] } | BranchSession[]
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []
        return Promise.resolve()
          .then(() => context.client.session.active())
          .catch(() => ({} as Record<string, { readonly type?: string }>))
          .then((act) => ({ list, act }))
      })
      .then(({ list, act }) => {
        if (disposed) return
        const sid = currentId()
        let next = list
        if (sid && !next.some((session) => session.id === sid)) {
          let local: BranchSession | undefined
          try {
            local = context.data.session.get(sid) as unknown as BranchSession | undefined
          } catch {}
          if (local?.id) next = [local, ...next]
        }
        const running = new Set<string>()
        for (const [id, value] of Object.entries(act ?? {})) {
          if ((value as { readonly type?: string } | undefined)?.type === "running") running.add(id)
        }
        const listSig = branchSessionsSignature(next)
        if (listSig !== lastListSig) {
          lastListSig = listSig
          setSessions(next)
        }
        const activeSig = [...running].sort().join("\u0001")
        if (activeSig !== lastActiveSig) {
          lastActiveSig = activeSig
          setActive(running)
        }
        setError("")
        setLoaded(true)
      })
      .catch((err) => {
        if (disposed) return
        setError(errorMessage(err))
        setLoaded(true)
      })
      .finally(() => {
        inflight = false
        if (!disposed) setLoading(false)
        if (queued && !disposed) {
          queued = false
          load()
        }
      })
  }

  load()
  const timer = setInterval(load, REFRESH_MS)
  const clockTimer = setInterval(() => setNow(Date.now()), CLOCK_MS)

  const rows = createMemo<readonly BranchRow[]>(() => buildBranchRows(sessions(), currentId()))

  const selectedRow = createMemo<BranchRow | undefined>(() => {
    const list = rows()
    if (!list.length) return undefined
    const wanted = selectedId()
    if (wanted) {
      const hit = list.find((row) => row.session.id === wanted)
      if (hit) return hit
    }
    return list.find((row) => row.session.id === currentId()) ?? list[0]
  })

  const panelWidth = () => {
    const value = props.panel.width
    return typeof value === "number" && Number.isFinite(value) ? value : 100
  }

  const panelHeight = () => {
    const value = (props.panel as PanelInput & { readonly height?: number }).height
    if (typeof value === "number" && Number.isFinite(value)) return value
    const rows = process.stdout.rows
    return typeof rows === "number" && rows > 16 ? rows - 6 : 34
  }

  const totalWidth = () => Math.max(36, panelWidth() - 2)
  const listHeight = () => Math.max(3, panelHeight() - 4)
  const showDetails = () => panelHeight() >= 9

  const maxDepth = createMemo(() => rows().reduce((max, row) => Math.max(max, row.depth), 0))
  const prefixW = createMemo(() => Math.max(2, maxDepth() >= 1 ? Math.min(19, 4 + (maxDepth() - 1) * 3) : 2))
  const layout = createMemo(() => ({
    total: totalWidth(),
    prefix: prefixW(),
    title: Math.max(10, totalWidth() - prefixW() - 17),
  }))

  const visibleRows = createMemo(() => rows().slice(scrollTop(), scrollTop() + listHeight()))
  const runningCount = () => rows().filter((row) => active().has(row.session.id)).length

  const headerRight = () => {
    const parts: string[] = []
    if (rows().length > 0) parts.push(`${rows().length} 个会话`)
    if (runningCount() > 0) parts.push(`${runningCount()} 运行中`)
    if (loading()) parts.push("加载中…")
    return parts.join(" · ")
  }

  const detailLine = () => {
    if (!selectedRow()) return loaded() ? "暂无分支" : "加载分支路线…"
    if (error()) return `刷新失败：${error()}`
    const row = selectedRow()!
    const session = row.session
    const age = relativeTime(session.time?.updated ?? session.time?.created, now())
    const depth = row.depth > 1 ? ` · 第${row.depth}层` : ""
    if (row.kind === "main") {
      return `主线 · ${row.anchor.replace(/^主分支 · /, "")} · 更新 ${age}`
    }
    if (row.kind === "light") {
      return `轻旁路${depth} · ${row.anchor.replace(/^轻旁路 · /, "")} · 更新 ${age}`
    }
    return `旁路${depth} · ${row.anchor} · 更新 ${age}`
  }

  // 保持选中行（或当前会话）在可视区域内。
  createEffect(() => {
    const list = rows()
    const id = selectedRow()?.session.id
    if (!id || !list.length) return
    const index = list.findIndex((row) => row.session.id === id)
    if (index < 0) return
    const top = scrollTop()
    const height = listHeight()
    if (index < top || index >= top + height) {
      const next = Math.max(0, Math.min(index, Math.max(0, list.length - height)))
      if (next !== top) {
        setScrollTop(next)
        view.scrollTop = next
      }
    }
  })

  const move = (delta: number) => {
    const list = rows()
    if (!list.length) return
    const activeId = selectedRow()?.session.id
    let index = list.findIndex((row) => row.session.id === activeId)
    if (index < 0) index = 0
    const next = Math.max(0, Math.min(list.length - 1, index + delta))
    const row = list[next]
    if (!row) return
    setSelectedId(row.session.id)
    view.selectedId = row.session.id
    const top = scrollTop()
    const height = listHeight()
    let nextTop = top
    if (next < top) nextTop = next
    else if (next >= top + height) nextTop = next - height + 1
    nextTop = Math.max(0, Math.min(nextTop, Math.max(0, list.length - height)))
    setScrollTop(nextTop)
    view.scrollTop = nextTop
  }

  const jump = (session: BranchSession) => {
    try {
      // 先关面板：关面板后再导航，避免覆盖目标会话。
      props.panel.close()
      const focused = context.ui.tabs.enabled() && context.ui.tabs.focus(session.id)
      if (!focused) context.ui.router.navigate({ type: "session", sessionID: session.id })
    } catch (err) {
      context.ui.toast.show({ message: `跳转失败：${errorMessage(err)}`, variant: "error" })
    }
  }

  // 只绑定最基础的导航键，避免与 OpenCode 快捷键冲突。
  const offKeymap = context.keymap.layer(() => ({
    mode: "global",
    priority: 30,
    commands: [
      { id: "opencode-branches.panel.up", bind: "up", run: () => move(-1) },
      { id: "opencode-branches.panel.down", bind: "down", run: () => move(1) },
      {
        id: "opencode-branches.panel.jump",
        bind: "return",
        run: () => {
          const row = selectedRow()
          if (row) jump(row.session)
        },
      },
      { id: "opencode-branches.panel.close", bind: "escape", run: () => props.panel.close() },
    ],
  }))

  onCleanup(() => {
    disposed = true
    clearInterval(timer)
    clearInterval(clockTimer)
    if (typeof offKeymap === "function") offKeymap()
  })

  const selectedRowId = () => selectedRow()?.session.id

  return (
    <box flexDirection="column" width="100%" height="100%" paddingLeft={1} paddingRight={1}>
      <box flexDirection="row" justifyContent="space-between" width="100%">
        <text fg={theme.text.base}>分支路线</text>
        <text fg={theme.text.faint}>{truncateWidth(headerRight(), Math.max(10, layout().total - 12))}</text>
      </box>

      <box flexDirection="column" width="100%" flexGrow={1}>
        <Show
          when={visibleRows().length > 0}
          fallback={
            <text fg={theme.text.muted}>
              {loading() && !loaded() ? "加载中…" : error() ? "读取会话失败" : "暂无分支"}
            </text>
          }
        >
          <Index each={visibleRows()}>
            {(entry) => {
              const row = () => entry()
              const selected = () => row().session.id === selectedRowId()
              const running = () => active().has(row().session.id)
              const age = () => relativeTime(row().session.time?.updated ?? row().session.time?.created, now())
              return (
                <box
                  flexDirection="row"
                  width={layout().total}
                  height={1}
                  backgroundColor={selected() ? theme.background.raised.high : theme.background.base}
                  onMouseDown={() => {
                    if (selected()) jump(row().session)
                    else {
                      setSelectedId(row().session.id)
                      view.selectedId = row().session.id
                    }
                  }}
                >
                  <text fg={selected() ? theme.text.base : theme.text.faint}>{selected() ? "▸ " : "  "}</text>
                  <text fg={selected() ? theme.text.base : theme.text.muted}>
                    {padEndWidth(rowPrefix(row()), layout().prefix)}
                  </text>
                  <text> </text>
                  <text fg={theme.text.base}>
                    {padEndWidth(truncateWidth(sessionTitle(row().session), layout().title), layout().title)}
                  </text>
                  <text> </text>
                  <text fg={running() ? RUNNING_COLOR : theme.text.faint}>
                    {padEndWidth(running() ? "运行中" : "", 6)}
                  </text>
                  <text> </text>
                  <text fg={theme.text.faint}>{padStartWidth(age(), 6)}</text>
                </box>
              )
            }}
          </Index>
        </Show>
      </box>

      <Show when={showDetails()}>
        <text fg={error() && rows().length === 0 ? "#FF6B6B" : theme.text.faint}>
          {truncateWidth(detailLine(), layout().total)}
        </text>
      </Show>
      <text fg={theme.text.faint}>
        {truncateWidth(rows().length > 0 ? "↑↓ 选择 · ⏎ 切换 · Esc 关闭" : "Esc 关闭", layout().total)}
      </text>
    </box>
  )
}

export default Plugin.define({
  id: "opencode-branches.tui",
  setup(context: Context) {
    const offSlot = context.ui.slot({
      append: "session.panel",
      render: (panel) => (
        <Show when={panel.name === PANEL}>
          <ErrorBoundary
            fallback={(error) => (
              <text fg="#FF6B6B">{`opencode-branches 面板错误：${errorMessage(error)}`}</text>
            )}
          >
            <BranchPanel panel={panel} />
          </ErrorBoundary>
        </Show>
      ),
    })

    const offCommands = context.keymap.layer(() => ({
      mode: "global",
      priority: 15,
      commands: [
        {
          id: "opencode-branches.open",
          title: "OpenCode: 分支路线（Branchline）",
          description: "查看主线/旁路分支并切换会话",
          group: "OpenCode",
          palette: true,
          slash: { name: "branches", aliases: ["branch"] },
          run: () => {
            if (context.ui.panel.open(PANEL, { presentation: "fullscreen" })) return
            void openBranchlineWebWithToast(context)
          },
        },
        {
          id: "opencode-branches.web",
          title: "OpenCode: 打开 Branchline 网页版",
          description: "启动本地 Branchline 服务并在浏览器打开图形页面",
          group: "OpenCode",
          palette: true,
          slash: { name: "branchline" },
          run: () => {
            void openBranchlineWebWithToast(context)
          },
        },
      ],
    }))

    return () => {
      offSlot()
      if (typeof offCommands === "function") offCommands()
    }
  },
})
