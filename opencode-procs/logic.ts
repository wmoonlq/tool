export const ACTIVE_MS = 3 * 24 * 60 * 60 * 1000

export type UsageLike = {
  readonly input?: number
  readonly output?: number
  readonly reasoning?: number
  readonly cache?: { readonly read?: number; readonly write?: number }
}

export type MessageLike = {
  readonly id?: string
  readonly type?: string
  readonly text?: string
  readonly tokens?: UsageLike
  readonly time?: { readonly created?: number }
}

export type Stats = {
  readonly turns: number
  readonly question: string
  readonly used: number
  readonly lastAt: number
}

export type SessionActivity = {
  readonly parentID?: string | null
  readonly time: { readonly updated: number; readonly archived?: number | null }
}

const MAX_PCT = 999
// 999_999/1000 = 999.999，四舍五入会显示成 1000.0k；到 999_950 直接切到 M。
const K_LIMIT = 999_950

/** 活跃会话：顶层会话（非子 agent）+ 未归档 + 最近 3 天内有更新。 */
export function isActiveSession(session: SessionActivity, now: number): boolean {
  if (session.parentID != null) return false
  if (session.time.archived != null) return false
  const delta = now - session.time.updated
  return delta >= 0 && delta < ACTIVE_MS
}

/** 统一目录写法：斜杠归一、去掉尾部斜杠、Windows 下大小写不敏感。 */
export function normalizeDirectory(value: string | undefined | null): string {
  return (value ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
}

/**
 * 卡片上的目录标签：当前工作目录显示“本目录”，其他目录优先用项目名，
 * 没有项目名时取路径最后两段，避免同名目录（如两个 Project）分不清。
 */
export function directoryLabel(
  directory: string | undefined | null,
  current: string | undefined | null,
  project?: string | undefined,
): string {
  const dir = normalizeDirectory(directory)
  if (!dir) return "未知目录"
  if (dir === normalizeDirectory(current)) return "本目录"
  const name = project?.trim()
  if (name) return name
  const raw = (directory ?? "").replace(/\\/g, "/").replace(/\/+$/, "")
  const parts = raw.split("/")
  return parts.slice(-2).join("/")
}

export function truncate(value: string, max: number): string {
  const text = value.replace(/\s+/g, " ").trim()
  if (max <= 1) return ""
  // 按码点截断，避免把 emoji 的代理对切开。
  const chars = Array.from(text)
  if (chars.length <= max) return text
  return `${chars.slice(0, max - 1).join("")}…`
}

/** 单个码点在终端里的显示宽度（中日韩 / emoji 占 2 列）。 */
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

/** 字符串在终端里的显示宽度，中文按 2 列算。 */
export function textWidth(value: string): number {
  let width = 0
  for (const char of value) width += charWidth(char.codePointAt(0) ?? 0)
  return width
}

/** 按显示宽度截断（不是码点数），超出时补一个省略号。 */
export function truncateWidth(value: string, max: number): string {
  const text = value.replace(/\s+/g, " ").trim()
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

/** 用空格补到指定显示宽度（右侧补）。 */
export function padEndWidth(value: string, width: number): string {
  const pad = width - textWidth(value)
  return pad > 0 ? value + " ".repeat(pad) : value
}

/** 用空格补到指定显示宽度（左侧补，适合数字右对齐）。 */
export function padStartWidth(value: string, width: number): string {
  const pad = width - textWidth(value)
  return pad > 0 ? " ".repeat(pad) + value : value
}

/** 相对时间：刚刚 / 5m / 3h / 2d / 12-11。 */
export function relativeTime(ms: number, now: number): string {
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

/** 上下文占用条：filled / empty 两段，宽度固定。 */
export function contextBar(pct: number, width: number): { readonly bar: string; readonly filled: number } {
  const safeWidth = Math.max(1, Math.floor(width))
  const safePct = Math.max(0, Math.min(MAX_PCT, pct))
  const filled = Math.max(0, Math.min(safeWidth, Math.round((safePct / 100) * safeWidth)))
  return { bar: "█".repeat(filled) + "░".repeat(safeWidth - filled), filled }
}

export type SortKey = "updated" | "created" | "dir" | "status"

export const SORT_CYCLE: readonly SortKey[] = ["updated", "created", "dir", "status"]

const SORT_LABELS: Record<SortKey, string> = {
  updated: "更新时间",
  created: "创建时间",
  dir: "目录",
  status: "运行优先",
}

export function sortLabel(key: SortKey): string {
  return SORT_LABELS[key]
}

export function nextSort(key: SortKey): SortKey {
  const index = SORT_CYCLE.indexOf(key)
  return SORT_CYCLE[(index + 1) % SORT_CYCLE.length]!
}

export function formatTokens(value: number): string {
  if (!value || value < 0) return "0"
  if (value < 1000) return String(Math.round(value))
  // 以“显示值”决定单位，避免 999_999 显示成 1000.0k。
  if (value < K_LIMIT) return `${(value / 1000).toFixed(1)}k`
  return `${(value / 1_000_000).toFixed(2)}M`
}

export function contextInfo(used: number, limit: number): { readonly text: string; readonly pct: number } {
  if (used <= 0) return { text: "-", pct: 0 }
  if (limit <= 0) return { text: formatTokens(used), pct: 0 }
  // 允许显示超过 100% 的上下文溢出，上限 999% 防止异常值撑爆格子。
  const pct = Math.min(MAX_PCT, Math.round((used / limit) * 100))
  return { text: `${formatTokens(used)}/${formatTokens(limit)} ${pct}%`, pct }
}

export function computeStats(messages: MessageLike[]): Stats {
  let turns = 0
  let question = ""
  let questionAt = -1
  let used = 0
  let usageAt = -1
  let lastAt = 0
  for (const message of messages) {
    const created = message.time?.created
    if (created != null && created > lastAt) lastAt = created
    if (message.type === "user") {
      turns += 1
      if (message.text) {
        // 没有时间戳时按消息数组顺序取最后一条，有时间戳时取时间最大的一条。
        if (created == null) {
          question = message.text
        } else if (created >= questionAt) {
          question = message.text
          questionAt = created
        }
      }
    }
    if (message.type === "assistant" && message.tokens) {
      // 上下文占用 = 最近一次请求的 prompt token（input + cache），不含 output/reasoning。
      const tokens =
        (message.tokens.input ?? 0) + (message.tokens.cache?.read ?? 0) + (message.tokens.cache?.write ?? 0)
      if (created == null) {
        used = tokens
      } else if (created >= usageAt) {
        used = tokens
        usageAt = created
      }
    }
  }
  return { turns, question, used, lastAt }
}

export function shortTime(ms: number, currentYear: number): string {
  if (!ms) return "-"
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, "0")
  const day = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (date.getFullYear() === currentYear) return `${day} ${clock}`
  return `${String(date.getFullYear()).slice(2)}-${day} ${clock}`
}
