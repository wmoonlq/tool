/**
 * 供 TUI 插件调用的本地 Web 启动器：
 *  - 检测 http://127.0.0.1:4318 是否已有 Branchline 服务；
 *  - 没有则后台启动同目录的 start.cmd / start.sh（--no-open），等待健康检查；
 *  - 再用系统默认浏览器打开页面。
 * 不依赖 @opencode/plugin，可在普通 Node/Bun 中单测。
 */
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const BRANCHLINE_PORT = 4318
export const BRANCHLINE_URL = `http://127.0.0.1:${BRANCHLINE_PORT}/`

export type SpawnSpec = {
  readonly command: string
  readonly args: readonly string[]
  readonly options: {
    readonly cwd?: string
    readonly detached: boolean
    readonly stdio: "ignore"
    readonly windowsHide?: boolean
    readonly shell?: boolean
  }
}

export type EnsureResult = {
  readonly ok: boolean
  readonly url: string
  readonly started: boolean
  readonly error?: string
}

export function defaultPluginDir(): string {
  if (process.env.OPENCODE_BRANCHES_DIR) return process.env.OPENCODE_BRANCHES_DIR
  try {
    return path.dirname(fileURLToPath(import.meta.url))
  } catch {
    return process.cwd()
  }
}

export function branchlineUrl(port = BRANCHLINE_PORT): string {
  return `http://127.0.0.1:${port}/`
}

export function launchSpec(platform: NodeJS.Platform, pluginDir: string): SpawnSpec {
  if (platform === "win32") {
    const script = path.win32.join(pluginDir, "start.cmd")
    return {
      command: script,
      args: ["--no-open"],
      options: { cwd: pluginDir, detached: true, stdio: "ignore", windowsHide: true, shell: true },
    }
  }
  const script = path.posix.join(pluginDir, "start.sh")
  return {
    command: "sh",
    args: [script, "--no-open"],
    options: { cwd: pluginDir, detached: true, stdio: "ignore" },
  }
}

export function openUrlSpec(platform: NodeJS.Platform, url: string): SpawnSpec {
  if (platform === "win32") {
    return {
      command: `start "" "${url}"`,
      args: [],
      options: { detached: true, stdio: "ignore", windowsHide: true, shell: true },
    }
  }
  if (platform === "darwin") {
    return { command: "open", args: [url], options: { detached: true, stdio: "ignore" } }
  }
  return { command: "xdg-open", args: [url], options: { detached: true, stdio: "ignore" } }
}

export function spawnDetached(spec: SpawnSpec): boolean {
  try {
    const child = spawn(spec.command, [...spec.args], spec.options as Parameters<typeof spawn>[2])
    child.on("error", () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

export async function isBranchlineUp(url = BRANCHLINE_URL, timeoutMs = 600): Promise<boolean> {
  try {
    const target = new URL("/healthz", url)
    const res = await fetch(target, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return false
    const data = (await res.json().catch(() => null)) as { ok?: unknown } | null
    return !!data && typeof data.ok === "boolean"
  } catch {
    return false
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function ensureBranchlineWeb(
  options: {
    readonly pluginDir?: string
    readonly platform?: NodeJS.Platform
    readonly url?: string
    readonly open?: boolean
    readonly waitMs?: number
    readonly start?: boolean
  } = {},
): Promise<EnsureResult> {
  const pluginDir = options.pluginDir || defaultPluginDir()
  const platform = options.platform || process.platform
  const url = options.url || branchlineUrl()
  let started = false

  if (!(await isBranchlineUp(url))) {
    const script = path.join(pluginDir, platform === "win32" ? "start.cmd" : "start.sh")
    if (!fs.existsSync(script)) {
      return { ok: false, url, started, error: `找不到 Branchline 启动脚本：${script}` }
    }
    if (options.start !== false) spawnDetached(launchSpec(platform, pluginDir))
    started = true
    const deadline = Date.now() + (options.waitMs ?? 4500)
    while (Date.now() < deadline) {
      await sleep(180)
      if (await isBranchlineUp(url, 500)) break
    }
    if (!(await isBranchlineUp(url, 500))) {
      return {
        ok: false,
        url,
        started,
        error: "Branchline 本地服务启动失败；可在终端运行 opencode-branches/start.cmd 查看原因",
      }
    }
  }

  if (options.open !== false) spawnDetached(openUrlSpec(platform, url))
  return { ok: true, url, started }
}
