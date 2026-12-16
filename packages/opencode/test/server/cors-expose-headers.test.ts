import { afterEach, describe, expect, test } from "bun:test"
import { Server } from "../../src/server/server"

/**
 * Cross-origin clients must be able to read the session list's pagination
 * cursor. The Effect HttpApi stack and the `/api/*` instance app already
 * expose it; the main Hono app did not, so a browser client paging
 * `GET /session` cross-origin silently stopped after the first page.
 */
describe("CORS exposes the pagination headers", () => {
  afterEach(() => {
    delete process.env.OPENCODE_SERVER_PASSWORD
  })

  test("the main Hono app exposes X-Next-Cursor and Link", async () => {
    const app = Server.Legacy().app
    const response = await app.request("/session", { headers: { origin: "http://localhost:1234" } })
    const exposed = response.headers.get("access-control-expose-headers") ?? ""
    expect(response.headers.get("access-control-allow-origin")).toBe("http://localhost:1234")
    for (const header of ["X-Next-Cursor", "Link", "X-Opencode-Invalid-Messages", "X-Request-Id"]) {
      expect(exposed.toLowerCase()).toContain(header.toLowerCase())
    }
  })

  test("a disallowed origin gets no allow-origin header", async () => {
    const app = Server.Legacy().app
    const response = await app.request("/session", { headers: { origin: "https://evil.example" } })
    expect(response.headers.get("access-control-allow-origin")).toBeNull()
  })
})
