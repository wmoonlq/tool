import { Plugin, usePlugin } from "@opencode/plugin/tui"
import type { Context, PanelInput } from "@opencode/plugin/tui/context"
import { ErrorBoundary, Index, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { ensureBranchlineWeb } from "./web"
import {
  branchSessionsSignature,
  buildBranchRows,
  lightMetadata,
  newLightTitle,
  padEndWidth,
  padStartWidth,
  relativeTime,
  rowKindLabel,
  rowPrefix,
  sessionTitle,
  snippet,
  truncateWidth,
  type BranchRow,
  type BranchSession,
} from "./logic"

const PANEL = "opencode-branches.tree"
// 面板打开期间只做低频刷新；列表未变化时不触发任何 signal 更新（避免 TUI 重绘）。
const REFRESH_MS = 5000
const CLOCK_MS = 30_000
const COLORS = {
  main: "#4FD1C5",
  side: "#F0B06B",
  light: "#F6C177",
  running: "#5EE08A",
  selected: "#FFD166",
}

// 面板关闭后保留上次的选中与会话滚动位置；重新打开 /branches 回到原处。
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
  const [busy, setBusy] = createSignal(false)
  const [selectedId, setSelectedId] = createSignal<string | undefined>(view.selectedId)
  const [scrollTop, setScrollTop] = createSignal(view.scrollTop)
  const [hoverId, setHoverId] = createSignal<string | undefined>()
  const [asking, setAsking] = createSignal(false)
  const [question, setQuestion] = createSignal("")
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

  const totalWidth = () => Math.max(40, panelWidth() - 2)
  const listHeight = () => Math.max(3, panelHeight() - 5 - (asking() ? 1 : 0))
  const showDetails = () => panelHeight() >= 10

  const maxDepth = createMemo(() => rows().reduce((max, row) => Math.max(max, row.depth), 0))
  const prefixW = createMemo(() => Math.max(2, maxDepth() >= 1 ? Math.min(19, 4 + (maxDepth() - 1) * 3) : 2))
  const tagW = 7
  const layout = createMemo(() => ({
    total: totalWidth(),
    prefix: prefixW(),
    tag: tagW,
    title: Math.max(10, totalWidth() - prefixW() - tagW - 18),
  }))

  const visibleRows = createMemo(() => rows().slice(scrollTop(), scrollTop() + listHeight()))

  const rootRow = createMemo(() => rows().find((row) => row.depth === 0))
  const runningCount = () => rows().filter((row) => active().has(row.session.id)).length

  const directoryLabel = () => {
    const dir = rootRow()?.session.location?.directory
    if (!dir) return ""
    const parts = dir.replace(/[\\/]+$/g, "").split(/[\\/]/)
    return parts.slice(-2).join("/")
  }

  const headerRight = () => {
    const parts: string[] = []
    if (directoryLabel()) parts.push(directoryLabel())
    parts.push(`${rows().length} 个节点`)
    if (busy()) parts.push("创建中…")
    else if (loading()) parts.push("加载中…")
    return parts.join(" · ")
  }

  const headerLine = () => {
    const root = rootRow()
    return `主会话：${root ? sessionTitle(root.session) : currentId() || "-"} · ${runningCount()} 运行中`
  }

  const detailLine = () => {
    if (error() && rows().length === 0) return `刷新失败：${error()} · r 重试 · o 打开网页版`
    const row = selectedRow()
    if (!row) return loaded() ? "当前项目没有可展示的分支 · o 打开网页版" : "加载分支路线…"
    const session = row.session
    const age = relativeTime(session.time?.updated ?? session.time?.created, now())
    const running = active().has(session.id) ? " · 运行中" : ""
    const depth = row.depth > 1 ? ` · 第${row.depth}层` : ""
    return `${rowKindLabel(row)}${depth} · ${sessionTitle(session)}${running} · ${row.anchor} · 更新 ${age}`
  }

  const footer = () => {
    if (asking()) return "输入问题 · ⏎ 发送轻旁路提问 · Esc 取消"
    if (rows().length === 0) return "Esc 关闭 · r 刷新 · o 打开 Branchline 网页版"
    return "↑↓/jk 选择 · ⏎ 切换会话 · n 轻旁路提问 · o 网页版 · r 刷新 · Esc 关闭"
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

  const startAsk = () => {
    if (busy()) return
    setQuestion("")
    setAsking(true)
  }

  const cancelAsk = () => {
    setAsking(false)
    setQuestion("")
  }

  const submitAsk = () => {
    if (!asking() || busy()) return
    const text = question().trim()
    cancelAsk()
    if (!text) {
      context.ui.toast.show({ message: "问题不能为空", variant: "info" })
      return
    }
    void createLight(text)
  }

  const createLight = async (text: string) => {
    if (busy()) return
    const parent = selectedRow()?.session
    if (!parent?.id) {
      context.ui.toast.show({ message: "没有选中父会话，无法创建轻旁路", variant: "warning" })
      return
    }

    setBusy(true)
    try {
      const payload: Record<string, unknown> = {
        title: newLightTitle(text),
        metadata: lightMetadata(parent.id, ""),
      }
      if (parent.location?.directory) payload.location = { directory: parent.location.directory }
      const createdResponse = await context.client.session.create(payload as never)
      const raw = createdResponse as unknown as { readonly id?: string; readonly data?: { readonly id?: string } }
      const created: BranchSession | undefined =
        typeof raw?.id === "string"
          ? (createdResponse as unknown as BranchSession)
          : raw?.data && typeof raw.data.id === "string"
            ? (raw.data as BranchSession)
            : undefined
      if (!created?.id) throw new Error("OpenCode 没有返回新会话")

      let sent = true
      try {
        await context.client.session.prompt({ sessionID: created.id, text } as never)
      } catch (err) {
        sent = false
        context.ui.toast.show({
          message: `轻旁路已创建，但发送失败：${errorMessage(err)}（可在新会话里重发）`,
          variant: "warning",
        })
      }
      if (sent) {
        context.ui.toast.show({ message: `已开轻旁路并发送：${snippet(text, 24)}`, variant: "success" })
      }
      jump(created)
    } catch (err) {
      context.ui.toast.show({ message: `创建轻旁路失败：${errorMessage(err)}`, variant: "error" })
    } finally {
      if (!disposed) setBusy(false)
    }
  }

  const openWeb = async () => {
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

  const offKeymap = context.keymap.layer(() => {
    if (asking()) {
      return {
        mode: "global",
        priority: 30,
        commands: [
          { id: "opencode-branches.panel.ask-submit", bind: "return", run: submitAsk },
          { id: "opencode-branches.panel.ask-cancel", bind: "escape", run: cancelAsk },
        ],
      }
    }
    return {
      mode: "global",
      priority: 30,
      commands: [
        { id: "opencode-branches.panel.up", bind: "up", run: () => move(-1) },
        { id: "opencode-branches.panel.down", bind: "down", run: () => move(1) },
        { id: "opencode-branches.panel.up-k", bind: "k", run: () => move(-1) },
        { id: "opencode-branches.panel.down-j", bind: "j", run: () => move(1) },
        {
          id: "opencode-branches.panel.jump",
          bind: "return",
          run: () => {
            const row = selectedRow()
            if (row) jump(row.session)
          },
        },
        { id: "opencode-branches.panel.light", bind: "n", run: startAsk },
        { id: "opencode-branches.panel.web", bind: "o", run: () => void openWeb() },
        {
          id: "opencode-branches.panel.refresh",
          bind: "r",
          run: () => {
            load()
            context.ui.toast.show({ message: "已刷新分支路线", variant: "info" })
          },
        },
        { id: "opencode-branches.panel.close", bind: "escape", run: () => props.panel.close() },
        { id: "opencode-branches.panel.quit-q", bind: "q", run: () => props.panel.close() },
        { id: "opencode-branches.panel.quit-b", bind: "b", run: () => props.panel.close() },
      ],
    }
  })

  onCleanup(() => {
    disposed = true
    clearInterval(timer)
    clearInterval(clockTimer)
    if (typeof offKeymap === "function") offKeymap()
  })

  const rowAccent = (row: BranchRow) => (row.depth === 0 ? COLORS.main : row.kind === "light" ? COLORS.light : COLORS.side)
  const selectedRowId = () => selectedRow()?.session.id

  return (
    <box flexDirection="column" width="100%" height="100%" paddingLeft={1} paddingRight={1}>
      <box flexDirection="row" justifyContent="space-between" width="100%">
        <text fg={theme.text.base}>Branchline · 分支路线</text>
        <text fg={theme.text.faint}>{truncateWidth(headerRight(), Math.max(10, layout().total - 24))}</text>
      </box>
      <text fg={theme.text.muted}>{truncateWidth(headerLine(), layout().total)}</text>

      <Show when={asking()}>
        <box flexDirection="row" width="100%">
          <text fg={theme.text.muted}>轻旁路提问 </text>
          <input
            flexGrow={1}
            placeholder="例：解释一下 RRF 是什么（不携带历史）"
            placeholderColor={theme.text.faint}
            backgroundColor={theme.background.base}
            textColor={theme.text.base}
            focusedBackgroundColor={theme.background.base}
            focusedTextColor={theme.text.base}
            onInput={(value) => setQuestion(value)}
            onSubmit={() => submitAsk()}
            ref={(renderable) => {
              setTimeout(() => {
                if (renderable && !renderable.isDestroyed) renderable.focus()
              }, 1)
            }}
          />
        </box>
      </Show>

      <box flexDirection="column" width="100%" flexGrow={1}>
        <Show
          when={visibleRows().length > 0}
          fallback={
            <text fg={theme.text.muted}>
              {loading() && !loaded()
                ? "加载分支路线…"
                : error()
                  ? `读取会话失败：${error()}`
                  : "没有可展示的会话；可在项目会话里输入 /branches，或按 o 打开网页版"}
            </text>
          }
        >
          <Index each={visibleRows()}>
            {(entry) => {
              const row = () => entry()
              const selected = () => row().session.id === selectedRowId()
              const hovered = () => hoverId() === row().session.id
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
                  onMouseOver={() => setHoverId(row().session.id)}
                  onMouseOut={() => setHoverId((value) => (value === row().session.id ? undefined : value))}
                >
                  <text fg={selected() ? COLORS.selected : theme.text.faint}>
                    {selected() ? "▸ " : hovered() ? "› " : "  "}
                  </text>
                  <text fg={rowAccent(row())}>{padEndWidth(rowPrefix(row()), layout().prefix)}</text>
                  <text> </text>
                  <text fg={rowAccent(row())}>{padEndWidth(rowKindLabel(row()), layout().tag)}</text>
                  <text> </text>
                  <text fg={theme.text.base}>
                    {padEndWidth(truncateWidth(sessionTitle(row().session), layout().title), layout().title)}
                  </text>
                  <text> </text>
                  <text fg={running() ? COLORS.running : theme.text.faint}>
                    {padEndWidth(running() ? "运行中" : "空闲", 6)}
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
        <text fg={error() ? "#FF6B6B" : theme.text.muted}>{truncateWidth(detailLine(), layout().total)}</text>
      </Show>
      <text fg={theme.text.faint}>{truncateWidth(footer(), layout().total)}</text>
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
          description: "查看主线/旁路树，切换真实会话、开轻旁路提问或打开 Web 图形界面",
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
          description: "启动本地 Branchline 服务并在浏览器打开分支路线图形页面",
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
