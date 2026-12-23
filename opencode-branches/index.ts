import { Plugin } from "@opencode/plugin"

// Server part：本身没有行为，只负责让 OpenCode server 加载本插件包，
// 这样 TUI 部分（tui.tsx 的 /branches、/branchline）会随 server 插件一起被 TUI 加载。
export default Plugin.define({
  id: "opencode-branches",
  setup() {},
})
