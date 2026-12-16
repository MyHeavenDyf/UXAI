import { describe, expect, test } from "bun:test"
import { decideMcpGrant } from "../../src/runtime/mcp-bridge"
import { toDshEntry } from "../../../octo-mcp-bridge/index.js"

const REMOTE = { type: "remote", url: "https://mcp.example.com/mcp" }
const VALID_RECORD = { tokens: { accessToken: "token-123" }, serverUrl: "https://mcp.example.com/mcp" }

describe("OctoAgent MCP config → DSH runtime grant", () => {
  test("grants a local server and never attaches a credential to it", () => {
    const grant = decideMcpGrant({ type: "local", command: ["npx", "-y", "server"], environment: { A: "1" } }, undefined, null)
    expect(grant).toEqual({ granted: true, config: { type: "local", command: ["npx", "-y", "server"], environment: { A: "1" } } })
  })

  test("grants a remote server with a valid stored token, keeping the token host-side", () => {
    const grant = decideMcpGrant(REMOTE, VALID_RECORD, false)
    expect(grant.granted).toBe(true)
    // The token is what the host injects when it forwards a request; it is
    // never part of what the runtime receives.
    expect(grant.granted && grant.accessToken).toBe("token-123")
  })

  test("grants a remote server that has no credential record at all", () => {
    expect(decideMcpGrant(REMOTE, undefined, null)).toEqual({ granted: true, config: REMOTE })
  })

  test("withholds disabled, commandless and unsupported servers", () => {
    expect(decideMcpGrant({ ...REMOTE, enabled: false }, VALID_RECORD, false)).toEqual({
      granted: false,
      reason: "disabled in configuration",
    })
    expect(decideMcpGrant({ type: "local", command: [] }, undefined, null).granted).toBe(false)
    expect(decideMcpGrant({ type: "sse", url: "https://x" }, undefined, null).granted).toBe(false)
    expect(decideMcpGrant(undefined, undefined, null).granted).toBe(false)
  })

  test("withholds a server whose stored OAuth credentials are not in an authorized state", () => {
    expect(decideMcpGrant(REMOTE, { serverUrl: REMOTE.url }, null)).toEqual({
      granted: false,
      reason: "oauth credentials are recorded but no token is stored",
    })
    expect(decideMcpGrant(REMOTE, VALID_RECORD, true)).toEqual({ granted: false, reason: "stored oauth token is expired" })
    expect(decideMcpGrant(REMOTE, { ...VALID_RECORD, serverUrl: "https://other.example.com/mcp" }, false)).toEqual({
      granted: false,
      reason: "stored oauth credentials belong to a different server url",
    })
  })

  test("never sends a stored token to a server that turned OAuth off", () => {
    const grant = decideMcpGrant({ ...REMOTE, oauth: false }, VALID_RECORD, false)
    expect(grant.granted).toBe(true)
    expect(grant.granted && grant.accessToken).toBeUndefined()
  })
})

describe("bridge descriptor → DSH mcp-manager entry", () => {
  test("registers a remote server as the host proxy URL with no headers", () => {
    const entry = toDshEntry(
      {
        name: "remote",
        transport: "streamable-http",
        url: "http://127.0.0.1:9/runtime/mcp/http/remote?ticket=abc",
        toolCallTimeoutMs: 60_000,
        startupTimeoutMs: 60_000,
        closeTimeoutMs: 5_000,
      },
      "/tmp/relay.mjs",
    )
    expect(entry).toEqual({
      transport: "streamable-http",
      command: "",
      args: [],
      env: {},
      cwd: "",
      url: "http://127.0.0.1:9/runtime/mcp/http/remote?ticket=abc",
      headers: {},
      toolCallTimeoutMs: 60_000,
      startupTimeoutMs: 60_000,
      closeTimeoutMs: 5_000,
    })
  })

  test("registers a stdio server as the host relay shim with no environment", () => {
    const entry = toDshEntry(
      {
        name: "local",
        transport: "stdio",
        relay: { host: "127.0.0.1", port: 4321, ticket: "abc" },
        toolCallTimeoutMs: 5_000,
        startupTimeoutMs: 30_000,
        closeTimeoutMs: 5_000,
      },
      "/tmp/relay.mjs",
    )
    expect(entry).toEqual({
      transport: "stdio",
      command: process.execPath,
      args: ["/tmp/relay.mjs", "127.0.0.1", "4321", "local", "abc"],
      env: {},
      cwd: "",
      url: "",
      headers: {},
      toolCallTimeoutMs: 5_000,
      startupTimeoutMs: 30_000,
      closeTimeoutMs: 5_000,
    })
  })
})
