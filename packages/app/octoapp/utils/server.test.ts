import { describe, expect, test } from "bun:test"
import { authFromToken, authTokenFromCredentials, createSdkForServer } from "./server"

describe("authFromToken", () => {
  test("decodes basic auth credentials from auth_token", () => {
    expect(authFromToken(btoa("kit:secret"))).toEqual({ username: "kit", password: "secret" })
  })

  test("defaults blank username to opencode", () => {
    expect(authFromToken(btoa(":secret"))).toEqual({ username: "opencode", password: "secret" })
  })

  test("ignores malformed tokens", () => {
    expect(authFromToken("not base64")).toBeUndefined()
    expect(authFromToken(btoa("missing-separator"))).toBeUndefined()
  })
})

describe("authTokenFromCredentials", () => {
  test("encodes credentials with the default username", () => {
    expect(authTokenFromCredentials({ password: "secret" })).toBe(btoa("opencode:secret"))
  })
})

test("a reused provider client sends only the current login credentials", async () => {
  const saved = ["uiplusToken", "userInfo"].map((key) => [key, localStorage.getItem(key)] as const)
  const received: Headers[] = []
  const login = (account: string) => {
    localStorage.setItem("uiplusToken", `login-${account}`)
    localStorage.setItem("userInfo", JSON.stringify({ account, thirdToken: `third-${account}` }))
  }
  try {
    login("alice")
    const sdk = createSdkForServer({
      server: { url: "http://127.0.0.1:4096", username: "opencode", password: "sidecar" },
      fetch: Object.assign(async (request: Parameters<typeof fetch>[0]) => {
        if (!(request instanceof Request)) throw new Error("Expected a Request")
        received.push(request.headers)
        return Response.json({ all: [], connected: [], default: {} })
      }, { preconnect: () => {} }),
    })
    await sdk.provider.list()
    for (const [key] of saved) localStorage.removeItem(key)
    await sdk.provider.list()
    login("bob")
    await sdk.provider.list()
    expect(received.map((headers) => [
      headers.get("uiplustoken"),
      headers.get("x-auth-token"),
      headers.get("x-opencode-w3-account"),
      headers.get("authorization"),
    ])).toEqual([
      ["login-alice", "third-alice", "alice", `Basic ${btoa("opencode:sidecar")}`],
      [null, null, null, `Basic ${btoa("opencode:sidecar")}`],
      ["login-bob", "third-bob", "bob", `Basic ${btoa("opencode:sidecar")}`],
    ])
  } finally {
    for (const [key, value] of saved) {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    }
  }
})
