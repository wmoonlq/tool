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
