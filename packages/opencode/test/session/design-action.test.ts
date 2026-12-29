import { expect, test } from "bun:test"
import { sanitizeDesignTrace } from "@opencode-ai/core/design-preview-trace"
import { DesignAction } from "@/session/design-action"

const describe = DesignAction.describe

test("classifies file operations and links repeated targets without recording names or content", () => {
  const filePath = "C:\\private\\.octo\\secret01\\index.html"
  const first = describe("read", { filePath })
  expect(first).toMatchObject({ tool: "read", target: "index" })
  expect(first.targetKey).toMatch(/^k_[a-f0-9]{7}$/)
  expect(describe("write", { filePath, content: "private" }).targetKey).toBe(first.targetKey)
  expect(describe("edit", { filePath: "/private/index.html" }).targetKey).not.toBe(first.targetKey)
  expect(describe("glob", { path: "/private", pattern: "**/SKILL.md" }).target).toBe("skill")
  expect(describe("grep", { path: "/private/assets", pattern: "secret01" }).target).toBe("asset")
  expect(describe("read", { filePath: ".octo/secret01" }).target).toBe("design")
  expect(describe("read", { filePath: ".octo/ses_private/outputs" }).target).toBe("output")
  expect(describe("read", { filePath: "assets_config.json" }).target).toBe("config")
  expect(JSON.stringify(first)).not.toMatch(/private|secret01|\.octo|\.html/)
})

test("read targets distinguish source files, preview copies and literal placeholders across platforms", () => {
  for (const [filePath, pathSource, target] of [
    ["D:\\octo-new-project\\.octo\\secret01\\index.html", "design", "index"],
    ["D:\\octo-new-project\\\\[设计文件]", "placeholder", "other"],
    [".octo/secret01/page.json", "design", "json"],
    [".octo/secret01/assets/logo.png", "design", "asset"],
    ["D:\\octo-new-project\\output\\secret01\\style.css", "project_output", "style"],
    ["/private/.octo/ses_secret01/outputs/page/index.html", "session_output", "index"],
    ["/private/.octo-backup/secret01/logo.png", "other", "image"],
  ]) {
    const result = describe("read", { filePath })
    expect(result).toMatchObject({ tool: "read", target, pathSource })
    expect(describe("execute_tool", { tool_name: "read", params: { filePath } })).toEqual(result)
    expect(JSON.stringify(result)).not.toMatch(/secret01|private|\.octo|设计文件|octo-new-project/)
  }
})

test("labels common shell commands on macOS and Windows without outputting credentials", () => {
  for (const [command, action] of [
    ["ls -la", "list"],
    ["cmd.exe /c dir", "list"],
    ['cmd.exe /d /s /c "dir"', "list"],
    ["bash -lc 'pwd'", "pwd"],
    ["pwsh -NoProfile -Command 'Get-ChildItem .'", "list"],
    ["Get-Location", "pwd"],
    ["cd private && /usr/bin/find .", "search"],
    ["Select-String secret01", "search"],
    ["Copy-Item hidden", "copy"],
    ["bash -lc 'cp hidden'", "copy"],
    ['"C:\\Program Files\\node.exe" hidden', "script"],
    ["python3.12 hidden", "script"],
    ["npm run build", "build"],
    ["curl -H 'Authorization: Bearer secret01'", "network"],
    ["__proto__ secret01", "other"],
  ] as const) {
    const result = describe("bash", { command, description: "secret01" })
    expect(result).toMatchObject({ tool: "bash", action })
    expect(sanitizeDesignTrace({ stage: "tool.start", ...result })).toMatchObject(result)
    expect(result.targetKey).toMatch(/^k_[a-f0-9]{7}$/)
    expect(describe("shell", { command })).toEqual(result)
    expect(describe("bash", { command, workdir: "/private" }).targetKey).not.toBe(result.targetKey)
    expect(JSON.stringify(result)).not.toMatch(/secret01|Authorization|hidden|private/)
  }
})

test("unwraps one execute_tool envelope and admits only the known MCP labels", () => {
  const nested = { tool_name: "read", params: { filePath: "/private/SKILL.md" } }
  expect(describe("execute_tool", nested)).toEqual(describe("read", nested.params))
  for (const action of [
    "get_design_data",
    "get_octoagent_design",
    "generate_arkui_dsl",
    "arkui_dsl_to_arkts",
  ] as const) {
    const tool_name = "octo-d2c_" + action
    expect(describe("execute_tool", { tool_name, params: { input: "##secret01##" } })).toEqual({ tool: "mcp", action })
  }
  expect(describe("read", null, "plugin").tool).toBe("plugin")
  expect(describe("execute_tool", { tool_name: "execute_tool" }).tool).toBe("other")
  const unknown = describe("private_get_design_data", { token: "secret01" }, "mcp")
  expect(unknown.tool).toBe("mcp")
  expect(unknown.toolKey).toMatch(/^k_[a-z0-9]{1,7}$/)
  expect(JSON.stringify(unknown)).not.toMatch(/private|secret01|get_design_data/)
})
