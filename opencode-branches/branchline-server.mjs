#!/usr/bin/env node
/**
 * Branchline — OpenCode 分支路线可视化
 *
 * 零依赖本地服务：
 *   - 托管 public/ 下的静态页面
 *   - 把 /oc/api/* 反向代理到本机 OpenCode 后台服务（自动读取 service.json 的地址与密码）
 *
 * 可用 Node.js 18+ 或 Bun 运行：node branchline-server.mjs / bun branchline-server.mjs
 */
import http from "node:http"
import fs from "node:fs"
import fsp from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { fileURLToPath, pathToFileURL } from "node:url"
import { spawn } from "node:child_process"
import { once } from "node:events"

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.join(ROOT, "public")
const SERVICE_FILE =
  process.env.OPENCODE_SERVICE_FILE ||
  path.join(os.homedir(), ".local", "state", "opencode", "service.json")
const DEFAULT_PORT = 4318
const DEFAULT_HOST = "127.0.0.1"
const MAX_BODY_BYTES = 20 * 1024 * 1024
const VERSION = "0.1.0"

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".md": "text/plain; charset=utf-8",
}

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'",
}

let serviceCache = { key: "", value: null }

function readService(force = false) {
  const envUrl = process.env.OPENCODE_SERVER_URL || process.env.OPENCODE_URL || ""
  const envPass = process.env.OPENCODE_SERVER_PASSWORD || process.env.OPENCODE_PASSWORD || ""
  const envUser = process.env.OPENCODE_SERVER_USERNAME || ""

  let fileValue = null
  try {
    const stat = fs.statSync(SERVICE_FILE)
    const key = `${SERVICE_FILE}:${stat.mtimeMs}`
    if (!force && serviceCache.key === key) {
      fileValue = serviceCache.value
    } else {
      const raw = JSON.parse(fs.readFileSync(SERVICE_FILE, "utf8"))
      if (raw && raw.url) {
        fileValue = {
          url: String(raw.url),
          password: raw.password == null ? "" : String(raw.password),
          pid: raw.pid ?? null,
          version: raw.version ?? null,
        }
      }
      serviceCache = { key, value: fileValue }
    }
  } catch {
    fileValue = null
  }

  const url = (envUrl || fileValue?.url || "").replace(/\/+$/, "")
  if (!url) return null
  return {
    url,
    username: envUser || "opencode",
    password: envPass || fileValue?.password || "",
    pid: fileValue?.pid ?? null,
    version: fileValue?.version ?? null,
  }
}

function authHeader(svc) {
  if (!svc.password) return undefined
  return "Basic " + Buffer.from(`${svc.username}:${svc.password}`).toString("base64")
}

function buildUpstreamHeaders(svc, req) {
  const headers = {}
  if (req.headers["content-type"]) headers["content-type"] = req.headers["content-type"]
  if (req.headers.accept) headers.accept = req.headers.accept
  const auth = authHeader(svc)
  if (auth) headers.authorization = auth
  return headers
}

function errorWithStatus(status, message, code) {
  const err = new Error(message)
  err.status = status
  if (code) err.code = code
  return err
}

async function upstreamFetch({ method = "GET", target, headers, body, signal, timeoutMs, onService }) {
  let svc = readService()
  if (!svc) {
    throw errorWithStatus(
      503,
      "没有找到 OpenCode 后台服务。请先运行 opencode（或 opencode serve），再刷新页面。",
      "no_service",
    )
  }
  if (onService) onService(svc)

  const attempt = (s) =>
    fetch(s.url + target, {
      method,
      headers: { ...headers, ...(authHeader(s) ? { authorization: authHeader(s) } : {}) },
      body,
      signal: signal ?? (timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined),
      redirect: "manual",
    })

  let res
  try {
    res = await attempt(svc)
  } catch (err) {
    if (signal?.aborted) throw err
    if (err?.name === "TimeoutError") throw err
    const fresh = readService(true)
    if (fresh && (fresh.url !== svc.url || fresh.password !== svc.password)) {
      res = await attempt(fresh)
      svc = fresh
      if (onService) onService(svc)
    } else {
      throw errorWithStatus(502, "连接 OpenCode 后台服务失败，请确认 OpenCode 正在运行。", "upstream_unreachable")
    }
  }

  if (res.status === 401) {
    const fresh = readService(true)
    if (fresh && (fresh.password !== svc.password || fresh.url !== svc.url)) {
      res = await attempt(fresh)
      svc = fresh
      if (onService) onService(svc)
    }
  }
  return { res, svc }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
    ...SECURITY_HEADERS,
  })
  res.end(body)
}

function sendText(res, status, text) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    ...SECURITY_HEADERS,
  })
  res.end(text)
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw errorWithStatus(413, "请求体过大")
    chunks.push(chunk)
  }
  return chunks.length ? Buffer.concat(chunks) : undefined
}

async function pipeSSE(upstream, res, controller) {
  res.writeHead(upstream.status, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    ...SECURITY_HEADERS,
  })
  if (typeof res.flushHeaders === "function") res.flushHeaders()

  const reader = upstream.body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!res.write(value)) await once(res, "drain")
    }
  } catch {
    // 客户端关闭或上游重启：安静结束，浏览器 EventSource 会自动重连
  } finally {
    try {
      await reader.cancel()
    } catch {}
    if (!res.writableEnded) res.end()
  }
}

async function handleProxy(req, res, url) {
  const targetPath = url.pathname.slice(3) + url.search
  if (!targetPath.startsWith("/api/")) {
    sendJson(res, 404, { error: "Not Found" })
    return
  }
  const method = req.method || "GET"
  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    sendJson(res, 405, { error: "Method Not Allowed" })
    return
  }

  const controller = new AbortController()
  res.on("close", () => {
    if (!res.writableEnded) controller.abort()
  })

  let body
  try {
    if (method !== "GET" && method !== "HEAD") body = await readBody(req)
  } catch (err) {
    sendJson(res, err.status || 400, { error: err.message })
    return
  }

  let upstream
  try {
    const headers = {}
    if (req.headers["content-type"]) headers["content-type"] = req.headers["content-type"]
    if (req.headers.accept) headers.accept = req.headers.accept
    upstream = await upstreamFetch({
      method,
      target: targetPath,
      headers,
      body,
      signal: controller.signal,
    })
  } catch (err) {
    if (controller.signal.aborted) return
    sendJson(res, err.status || 502, {
      _tag: "ProxyError",
      message: err.message || "OpenCode 服务不可用",
      kind: err.code,
    })
    return
  }

  const { res: upRes } = upstream
  const contentType = upRes.headers.get("content-type") || ""

  if (contentType.includes("text/event-stream")) {
    await pipeSSE(upRes, res, controller)
    return
  }

  try {
    if (upRes.status === 204 || method === "HEAD") {
      res.writeHead(upRes.status, { "cache-control": "no-store", ...SECURITY_HEADERS })
      res.end()
      return
    }
    const buf = Buffer.from(await upRes.arrayBuffer())
    res.writeHead(upRes.status, {
      "content-type": contentType || "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-length": buf.length,
      ...SECURITY_HEADERS,
    })
    res.end(buf)
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 502, { _tag: "ProxyError", message: "读取 OpenCode 响应失败" })
    } else if (!res.writableEnded) {
      res.end()
    }
  }
}

async function handleHealthz(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { ok: false, error: "Method Not Allowed" })
    return
  }
  let svc = null
  try {
    const { res: upRes, svc: used } = await upstreamFetch({
      target: "/api/info",
      headers: { accept: "application/json" },
      timeoutMs: 2500,
      onService: (s) => (svc = s),
    })
    if (!upRes.ok) {
      sendJson(res, 200, { ok: false, error: `OpenCode 服务返回 ${upRes.status}`, hasService: !!svc })
      return
    }
    const info = await upRes.json().catch(() => null)
    sendJson(res, 200, {
      ok: true,
      version: info?.version ?? used?.version ?? null,
      pid: info?.pid ?? used?.pid ?? null,
      demo: false,
    })
  } catch (err) {
    sendJson(res, 200, { ok: false, error: err.message || "OpenCode 服务不可用", hasService: !!svc })
  }
}

async function serveStatic(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(res, 405, "Method Not Allowed")
    return
  }
  let rel
  try {
    rel = decodeURIComponent(url.pathname)
  } catch {
    sendText(res, 400, "Bad Request")
    return
  }
  if (rel === "/") rel = "/index.html"
  if (rel.includes("\0")) {
    sendText(res, 400, "Bad Request")
    return
  }
  const normalized = path.posix.normalize(rel)
  if (!normalized.startsWith("/") || normalized.split("/").includes("..")) {
    sendText(res, 404, "Not Found")
    return
  }
  const filePath = path.join(PUBLIC_DIR, normalized)
  if (!(filePath === PUBLIC_DIR || filePath.startsWith(PUBLIC_DIR + path.sep))) {
    sendText(res, 404, "Not Found")
    return
  }
  let data
  try {
    const stat = await fsp.stat(filePath)
    if (!stat.isFile()) throw new Error("not a file")
    data = await fsp.readFile(filePath)
  } catch {
    sendText(res, 404, "Not Found")
    return
  }
  const ext = path.extname(filePath).toLowerCase()
  res.writeHead(200, {
    "content-type": MIME[ext] || "application/octet-stream",
    "cache-control": "no-cache",
    "content-length": data.length,
    ...SECURITY_HEADERS,
  })
  res.end(req.method === "HEAD" ? undefined : data)
}

export function createHandler() {
  return async (req, res) => {
    let url
    try {
      url = new URL(req.url || "/", "http://localhost")
    } catch {
      sendText(res, 400, "Bad Request")
      return
    }
    try {
      if (url.pathname === "/healthz") {
        await handleHealthz(req, res)
        return
      }
      if (url.pathname === "/oc/api" || url.pathname.startsWith("/oc/api/")) {
        await handleProxy(req, res, url)
        return
      }
      if (url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/local/")) {
        // 避免误把 OpenCode 的 /api 路径当成本地静态资源
        sendJson(res, 404, { error: "Not Found. Use /oc/api/* for the OpenCode proxy." })
        return
      }
      await serveStatic(req, res, url)
    } catch (err) {
      if (!res.headersSent) {
        sendText(res, 500, "Internal Server Error")
      } else if (!res.writableEnded) {
        res.end()
      }
    }
  }
}

function parseArgs(argv) {
  const out = { port: undefined, host: undefined, open: true, demo: false, help: false, version: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--no-open") out.open = false
    else if (a === "--demo") out.demo = true
    else if (a === "--help" || a === "-h") out.help = true
    else if (a === "--version" || a === "-v") out.version = true
    else if (a === "--port" || a === "-p") out.port = Number(argv[++i])
    else if (a.startsWith("--port=")) out.port = Number(a.slice("--port=".length))
    else if (a === "--host") out.host = argv[++i]
    else if (a.startsWith("--host=")) out.host = a.slice("--host=".length)
    else {
      console.error(`未知参数：${a}（使用 --help 查看帮助）`)
      process.exit(2)
    }
  }
  if (out.port !== undefined && (!Number.isInteger(out.port) || out.port < 0 || out.port > 65535)) {
    console.error("--port 必须是 0-65535 的整数")
    process.exit(2)
  }
  return out
}

function printHelp() {
  console.log(`Branchline v${VERSION} — OpenCode 分支路线可视化

用法:
  node branchline-server.mjs [选项]          # 或 bun branchline-server.mjs

选项:
  -p, --port <n>    监听端口（默认 ${DEFAULT_PORT}；被占用且未显式指定时自动换下一个）
      --host <addr> 监听地址（默认 ${DEFAULT_HOST}）
      --demo        以演示模式打开（假数据，不需要 OpenCode）
      --no-open     不自动打开浏览器
  -h, --help        显示帮助
  -v, --version     显示版本

环境变量:
  OPENCODE_SERVER_URL / OPENCODE_URL             手动指定 OpenCode 服务地址
  OPENCODE_SERVER_PASSWORD / OPENCODE_PASSWORD   手动指定密码
  OPENCODE_SERVICE_FILE                          自定义 service.json 路径
  PORT / HOST                                    默认端口/地址
  NO_OPEN=1                                      等价于 --no-open
  NO_COLOR=1                                     关闭彩色输出
`)
}

function openBrowser(url) {
  if (process.env.NO_OPEN) return
  try {
    if (process.platform === "win32") {
      const child = spawn("cmd", ["/c", "start", "", url], {
        stdio: "ignore",
        detached: true,
        windowsHide: true,
      })
      child.on("error", () => {})
      child.unref()
    } else if (process.platform === "darwin") {
      const child = spawn("open", [url], { stdio: "ignore", detached: true })
      child.on("error", () => {})
      child.unref()
    } else {
      const child = spawn("xdg-open", [url], { stdio: "ignore", detached: true })
      child.on("error", () => {})
      child.unref()
    }
  } catch {
    // 打不开浏览器时用户可手动复制地址
  }
}

function color(code, text) {
  if (process.env.NO_COLOR || !process.stdout.isTTY) return text
  return `\x1b[${code}m${text}\x1b[0m`
}

async function listenWithFallback(server, port, host, portExplicit) {
  const maxTries = portExplicit ? 1 : 20
  for (let i = 0; i < maxTries; i++) {
    const candidate = port === 0 ? 0 : port + i
    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => {
          server.off("listening", onListening)
          reject(err)
        }
        const onListening = () => {
          server.off("error", onError)
          resolve()
        }
        server.once("error", onError)
        server.once("listening", onListening)
        server.listen(candidate, host)
      })
      return server.address().port
    } catch (err) {
      if (err.code === "EADDRINUSE" && i < maxTries - 1) continue
      throw err
    }
  }
  throw new Error("无法找到可用端口")
}

export async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    printHelp()
    return
  }
  if (args.version) {
    console.log(VERSION)
    return
  }
  if (process.env.NO_OPEN) args.open = false

  const host = args.host || process.env.HOST || DEFAULT_HOST
  const portExplicit = args.port !== undefined || process.env.PORT !== undefined
  const wantedPort = args.port !== undefined ? args.port : Number(process.env.PORT || DEFAULT_PORT)
  if (!Number.isInteger(wantedPort) || wantedPort < 0 || wantedPort > 65535) {
    console.error("端口配置无效")
    process.exit(2)
  }

  const server = http.createServer(createHandler())
  const port = await listenWithFallback(server, wantedPort, host, portExplicit)
  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host
  const pageUrl = `http://${displayHost}:${port}/${args.demo ? "?demo=1" : ""}`
  const svc = readService(true)

  console.log("")
  console.log(`  ${color(1, "Branchline")} ${color(2, "· OpenCode 分支路线可视化")} ${color(2, `v${VERSION}`)}`)
  console.log(`  ${color(32, "➜")} 页面地址   ${color(36, pageUrl)}`)
  if (args.demo) {
    console.log(`  ${color(33, "演示模式")} 使用内置假数据，不连接 OpenCode`)
  } else if (svc) {
    console.log(
      `  ${color(32, "➜")} OpenCode   ${svc.url}${svc.version ? ` ${color(2, `v${svc.version}`)}` : ""} ${color(2, `(PID ${svc.pid ?? "?"})`)}`,
    )
  } else {
    console.log(`  ${color(33, "!")} 未找到 OpenCode 后台服务，请先启动 opencode；页面内可重试或打开演示模式`)
  }
  console.log(`  ${color(2, "按 Ctrl+C 停止服务")}`)
  console.log("")

  if (args.open) openBrowser(pageUrl)

  let closing = false
  const shutdown = () => {
    if (closing) return
    closing = true
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 600).unref()
  }
  process.once("SIGINT", shutdown)
  process.once("SIGTERM", shutdown)
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  main().catch((err) => {
    console.error(err?.message || err)
    process.exit(1)
  })
}
