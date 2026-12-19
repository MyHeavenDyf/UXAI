import { describe, expect, test } from "bun:test"

/**
 * D12① / M11-0-6: the terminal panel was fully implemented but had no consumer.
 * These source-level assertions pin the wiring that makes it reachable from the
 * two session pages (`/make/:id` and `/insight/:id`).
 */
const make = await Bun.file(new URL("../make/index.tsx", import.meta.url)).text()
const insight = await Bun.file(new URL("../insight/index.tsx", import.meta.url)).text()
const context = await Bun.file(new URL("../../context/terminal.tsx", import.meta.url)).text()
const panel = await Bun.file(new URL("./terminal-panel.tsx", import.meta.url)).text()
const commands = await Bun.file(new URL("./use-terminal-commands.tsx", import.meta.url)).text()

describe("D12① terminal wiring", () => {
  for (const [name, source] of [
    ["make", make],
    ["insight", insight],
  ] as const) {
    test(`${name} 页挂载 TerminalProvider + TerminalPanel + 可见入口 + 命令`, () => {
      expect(source).toContain("<TerminalProvider>")
      expect(source).toContain("<TerminalPanel />")
      expect(source).toContain("useTerminalCommands()")
      expect(source).toContain("TerminalToggleButton")
    })
  }

  test("TerminalProvider 在无 :dir 路由参数时使用 SDK 目录", () => {
    expect(context).toContain("params.dir || sdk.directory")
  })

  test("TerminalPanel 同样用 SDK 目录做 handoff", () => {
    expect(panel).toContain("params.dir || sdk.directory")
  })

  test("terminal.toggle / terminal.new 命令已注册（桌面菜单与快捷键可触发）", () => {
    expect(commands).toContain('id: "terminal.toggle"')
    expect(commands).toContain('id: "terminal.new"')
    expect(commands).toContain("view().terminal.toggle()")
  })
})
