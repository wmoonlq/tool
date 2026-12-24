/**
 * Branchline TUI 插件纯函数核心：分支树（主线 / 旁路 / 轻旁路）、文本宽度与格式化。
 * 不依赖 OpenCode 运行时，可直接用 bun test 单测。
 */

export type BranchBoundary = {
  readonly type?: string
  readonly messageID?: string
}

export type BranchSession = {
  readonly id: string
  readonly title?: string
  readonly projectID?: string
  readonly parentID?: string
  readonly fork?: { readonly sessionID?: string; readonly boundary?: BranchBoundary }
  readonly metadata?: {
    readonly branchline?: { readonly parent?: string; readonly quote?: string; readonly v?: number }
  }
  readonly time?: { readonly created?: number; readonly updated?: number }
  readonly location?: { readonly directory?: string }
  readonly agent?: string
  readonly model?: unknown
  readonly cost?: number
  readonly tokens?: unknown
}

export type BranchKind = "main" | "side" | "light"

export type BranchRow = {
  readonly session: BranchSession
  readonly depth: number
  readonly kind: BranchKind
  readonly parentID?: string
  readonly parentTitle?: string
  readonly anchor: string
}

export type BranchForest = {
  readonly roots: readonly BranchSession[]
  readonly byId: ReadonlyMap<string, BranchSession>
  readonly childrenByParent: ReadonlyMap<string, readonly BranchSession[]>
  readonly subagentCount: number
}

export function sessionTitle(session: BranchSession | undefined | null): string {
  const title = String(session?.title ?? "").trim()
  return title || "未命名会话"
}

export function snippet(value: unknown, max = 26): string {
  const flat = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
  if (max <= 0) return ""
  if (flat.length <= max) return flat
  return flat.slice(0, max).trimEnd() + "…"
}

export function lightMeta(session: BranchSession | undefined | null): { readonly parent: string; readonly quote: string } | null {
  const meta = session?.metadata?.branchline
  if (!meta || typeof meta !== "object") return null
  if (typeof meta.parent !== "string" || !meta.parent) return null
  return { parent: meta.parent, quote: typeof meta.quote === "string" ? meta.quote : "" }
}

/** 旁路父会话：原生 fork / 轻旁路 metadata / 普通 parentID */
export function branchParentId(session: BranchSession | undefined | null): string | null {
  if (!session) return null
  if (session.fork?.sessionID) return session.fork.sessionID
  const light = lightMeta(session)
  if (light) return light.parent
  return session.parentID ?? null
}

export function buildForest(sessions: readonly BranchSession[]): BranchForest {
  const list = sessions.filter((session) => session && session.id)
  const byId = new Map<string, BranchSession>()
  const childrenByParent = new Map<string, BranchSession[]>()
  const roots: BranchSession[] = []
  let subagentCount = 0

  for (const session of list) byId.set(session.id, session)
  for (const session of list) {
    const parentId = session.fork?.sessionID || lightMeta(session)?.parent || null
    if (parentId) {
      if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, [])
      childrenByParent.get(parentId)!.push(session)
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

export function resolveRootId(sessionId: string, byId: ReadonlyMap<string, BranchSession>): string {
  const seen = new Set<string>()
  let current = byId.get(sessionId) ?? null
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

/** 当前会话所在项目的分支树（先序：主线 + 旁路）。 */
export function buildBranchRows(
  sessions: readonly BranchSession[],
  currentSessionId: string,
): readonly BranchRow[] {
  if (!currentSessionId) return []
  const current = sessions.find((session) => session.id === currentSessionId)
  if (!current) return []

  const projectID = current.projectID
  const sameProject = sessions.filter(
    (session) => session && session.id && (!projectID || !session.projectID || session.projectID === projectID),
  )
  const forest = buildForest(sameProject)
  if (!forest.byId.has(current.id)) forest.byId.set(current.id, current)

  const rootId = resolveRootId(current.id, forest.byId)
  const root = forest.byId.get(rootId) ?? current
  const rows: BranchRow[] = []

  const directChildren = forest.childrenByParent.get(root.id) ?? []
  rows.push({
    session: root,
    depth: 0,
    kind: "main",
    anchor: directChildren.length > 0 ? `主分支 · ${directChildren.length} 条旁路` : "主分支 · 暂无旁路",
  })

  const seen = new Set<string>([root.id])
  const walk = (parentId: string, depth: number) => {
    for (const child of forest.childrenByParent.get(parentId) ?? []) {
      if (!child?.id || seen.has(child.id)) continue
      seen.add(child.id)
      const light = !child.fork?.sessionID ? lightMeta(child) : null
      const kind: BranchKind = light ? "light" : "side"
      const parent = forest.byId.get(parentId)
      const anchor = light
        ? light.quote
          ? `轻旁路 · 只带所选「${snippet(light.quote, 22)}」`
          : "轻旁路 · 不携带历史"
        : `分叉自「${snippet(parent ? sessionTitle(parent) : "主会话", 20)}」`
      rows.push({
        session: child,
        depth,
        kind,
        parentID: parentId,
        parentTitle: parent ? sessionTitle(parent) : undefined,
        anchor,
      })
      walk(child.id, depth + 1)
    }
  }
  walk(root.id, 1)
  return rows
}

/** 树形前缀：主线 ●；旁路 ├─◆（多层缩进）；轻旁路 ├─◇。 */
export function rowPrefix(row: BranchRow): string {
  if (row.depth <= 0) return "● "
  const glyph = row.kind === "light" ? "◇" : "◆"
  return "   ".repeat(row.depth - 1) + "├─" + glyph + " "
}

export function rowKindLabel(row: BranchRow): string {
  if (row.depth === 0 || row.kind === "main") return "主线"
  return row.kind === "light" ? "轻旁路" : "旁路"
}

export function newLightTitle(question: string): string {
  return `旁路 · ${snippet(question, 20) || "轻量提问"}`
}

export function lightMetadata(parentId: string, quote = ""): { readonly branchline: { readonly v: number; readonly parent: string; readonly quote: string } } {
  return { branchline: { v: 1, parent: parentId, quote: snippet(quote, 200) } }
}

/** 列表内容签名：轮询结果未变化时跳过 signal 更新，避免 TUI 无意义重绘。 */
export function branchSessionsSignature(sessions: readonly BranchSession[]): string {
  return sessions
    .map((session) =>
      [
        session.id,
        session.projectID ?? "",
        session.title ?? "",
        session.time?.created ?? "",
        session.time?.updated ?? "",
        session.fork?.sessionID ?? "",
        session.fork?.boundary?.type ?? "",
        session.fork?.boundary?.messageID ?? "",
        session.parentID ?? "",
        session.metadata?.branchline?.parent ?? "",
        session.metadata?.branchline?.quote ?? "",
        session.location?.directory ?? "",
      ].join("\u0001"),
    )
    .join("\u0002")
}

// ---------- 终端显示宽度（中日韩 / emoji 占 2 列） ----------

export function charWidth(code: number): number {
  if (!Number.isFinite(code) || code <= 0) return 0
  if (code < 32 || (code >= 0x7f && code < 0xa0)) return 0
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0x303e) ||
    (code >= 0x3041 && code <= 0x33ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xa000 && code <= 0xa4cf) ||
    (code >= 0xa960 && code <= 0xa97f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1f64f) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) {
    return 2
  }
  return 1
}

export function textWidth(value: string): number {
  let width = 0
  for (const char of value) width += charWidth(char.codePointAt(0) ?? 0)
  return width
}

export function truncateWidth(value: string, max: number): string {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
  if (max <= 0) return ""
  if (textWidth(text) <= max) return text
  if (max <= 1) return max === 1 ? "…" : ""
  let width = 0
  let result = ""
  for (const char of text) {
    const next = charWidth(char.codePointAt(0) ?? 0)
    if (width + next > max - 1) break
    result += char
    width += next
  }
  return `${result}…`
}

export function padEndWidth(value: string, width: number): string {
  const pad = width - textWidth(value)
  return pad > 0 ? value + " ".repeat(pad) : value
}

export function padStartWidth(value: string, width: number): string {
  const pad = width - textWidth(value)
  return pad > 0 ? " ".repeat(pad) + value : value
}

export function relativeTime(ms: number | undefined, now: number): string {
  if (!ms) return "-"
  const diff = Math.max(0, now - ms)
  if (diff < 60_000) return "刚刚"
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d`
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
