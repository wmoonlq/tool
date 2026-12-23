import { describe, expect, test } from "bun:test"
import { branchlineUrl, isBranchlineUp, launchSpec, openUrlSpec, type SpawnSpec } from "../web"

describe("web launcher specs", () => {
  test("launchSpec windows 用 start.cmd + --no-open（shell:true）", () => {
    const spec = launchSpec("win32", "C:\\plugins\\opencode-branches")
    expect(spec.command).toBe("C:\\plugins\\opencode-branches\\start.cmd")
    expect(spec.args).toEqual(["--no-open"])
    expect(spec.options.detached).toBe(true)
    expect(spec.options.stdio).toBe("ignore")
    expect(spec.options.windowsHide).toBe(true)
    expect(spec.options.shell).toBe(true)
    expect(spec.options.cwd).toBe("C:\\plugins\\opencode-branches")
  })

  test("launchSpec 类 Unix 用 sh + start.sh", () => {
    const spec = launchSpec("linux", "/opt/opencode-branches")
    expect(spec.command).toBe("sh")
    expect(spec.args).toEqual(["/opt/opencode-branches/start.sh", "--no-open"])
    expect(spec.options.detached).toBe(true)
    expect(spec.options.windowsHide).toBeUndefined()
  })

  test("openUrlSpec 按平台打开默认浏览器", () => {
    const win = openUrlSpec("win32", "http://127.0.0.1:4318/")
    expect(win.command).toBe('start "" "http://127.0.0.1:4318/"')
    expect(win.args).toEqual([])
    expect(win.options.shell).toBe(true)
    const mac = openUrlSpec("darwin", "http://127.0.0.1:4318/")
    expect(mac.command).toBe("open")
    expect(mac.args).toEqual(["http://127.0.0.1:4318/"])
    const linux = openUrlSpec("linux", "http://127.0.0.1:4318/")
    expect(linux.command).toBe("xdg-open")
    expect(linux.args).toEqual(["http://127.0.0.1:4318/"])
  })

  test("branchlineUrl 默认 4318", () => {
    expect(branchlineUrl()).toBe("http://127.0.0.1:4318/")
    expect(branchlineUrl(5000)).toBe("http://127.0.0.1:5000/")
  })

  test("isBranchlineUp 对不可达地址返回 false", async () => {
    expect(await isBranchlineUp("http://127.0.0.1:9/", 150)).toBe(false)
  })

  test("SpawnSpec 类型结构正确", () => {
    const spec: SpawnSpec = launchSpec("linux", "/tmp/x")
    expect(typeof spec.command).toBe("string")
    expect(Array.isArray(spec.args)).toBe(true)
  })
})
