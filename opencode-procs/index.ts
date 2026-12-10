import { Plugin } from "@opencode/plugin"

// Server part. It has no behaviour of its own: it exists so the server loads the
// package, which is how the TUI part gets picked up ("the TUI loads the TUI parts
// of the plugins its server loads"). The plugin id comes from here.
export default Plugin.define({
  id: "oc-processes",
  setup() {},
})
