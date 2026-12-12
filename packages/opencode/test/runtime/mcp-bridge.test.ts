import { describe, expect, test } from "bun:test"
import { toDshEntry } from "../../src/runtime/mcp-bridge"

describe("OctoAgent MCP config → DSH mcp-manager entry", () => {
  test("maps a local server to stdio", () => {
    expect(
      toDshEntry({
        type: "local",
        command: ["npx", "-y", "server"],
        environment: { A: "1" },
        timeout: 60_000,
      }),
    ).toEqual({
      transport: "stdio",
      command: "npx",
      args: ["-y", "server"],
      env: { A: "1" },
      cwd: "",
      url: "",
      headers: {},
      toolCallTimeoutMs: 60_000,
      startupTimeoutMs: 60_000,
      closeTimeoutMs: 5_000,
    })
  })

  test("maps a remote server to streamable-http and injects the OAuth bearer token", () => {
    const entry = toDshEntry({ type: "remote", url: "https://mcp.example.com/mcp", headers: { "X-A": "1" } }, "token-123")
    expect(entry).toMatchObject({
      transport: "streamable-http",
      url: "https://mcp.example.com/mcp",
      headers: { "X-A": "1", Authorization: "Bearer token-123" },
      toolCallTimeoutMs: 5_000,
    })
  })

  test("skips disabled and unsupported servers", () => {
    expect(toDshEntry({ type: "remote", url: "https://x", enabled: false })).toBeUndefined()
    expect(toDshEntry({ type: "local", command: [] })).toBeUndefined()
    expect(toDshEntry({ type: "sse", url: "https://x" })).toBeUndefined()
  })
})
