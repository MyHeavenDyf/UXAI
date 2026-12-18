import { describe, expect, test } from "bun:test"
import { InstanceRoutes } from "../../src/server/routes/instance"

/**
 * Legacy instance routes 的 CORS origin 白名单必须与另外两栈一致（`isAllowedCorsOrigin`）。
 *
 * 复核 R-150 时发现该栈用**子串匹配**放行 origin：
 * `origin.startsWith("http://localhost")` / `origin.includes("tauri")` / `origin.includes("opencode.ai")`
 * ——攻击者可注册 `opencode.ai.<attacker>`、`tauri.<attacker>`、`localhost.<attacker>` 之类的域名，
 * 而 `AuthMiddleware` 在未设置 `OPENCODE_SERVER_PASSWORD` 时**完全不鉴权**，于是任意站点都能
 * 跨域读取本机会话数据。
 */
const upgrade = (() => {}) as never

async function allowOrigin(origin: string) {
  const response = await InstanceRoutes(upgrade).request("/session", { headers: { Origin: origin } })
  return response.headers.get("access-control-allow-origin")
}

describe("legacy instance routes 的 CORS origin 白名单", () => {
  test("攻击者可注册的 origin 不得被回显", async () => {
    expect(await allowOrigin("https://opencode.ai.attacker.example")).toBeNull()
    expect(await allowOrigin("https://tauri.attacker.example")).toBeNull()
    expect(await allowOrigin("http://localhost.attacker.example")).toBeNull()
    expect(await allowOrigin("http://127.0.0.1.attacker.example")).toBeNull()
  })

  test("合法 origin 仍然放行（收紧不得造成回归）", async () => {
    expect(await allowOrigin("http://localhost:4096")).toBe("http://localhost:4096")
    expect(await allowOrigin("http://127.0.0.1:4096")).toBe("http://127.0.0.1:4096")
    expect(await allowOrigin("app://-")).toBe("app://-")
    expect(await allowOrigin("tauri://localhost")).toBe("tauri://localhost")
    expect(await allowOrigin("https://app.opencode.ai")).toBe("https://app.opencode.ai")
  })
})
