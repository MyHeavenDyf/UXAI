import { describe, expect, test } from "bun:test"
import { isOpencodeHostedHostname } from "./opencode-host"

/**
 * R-154（纵深防御）：`entry.tsx` 曾用 `location.hostname.includes("opencode.ai")` 判断
 * 「站点托管在 opencode.ai」并把默认服务地址指向 `http://localhost:4096`。
 * 子串匹配会被 `opencode.ai.<attacker>` 触发——配合（已修的）服务端宽松 CORS，
 * 这正是「钓鱼站点 → 读本机会话数据」链条的客户端一半。
 */
describe("opencode.ai 托管主机判定", () => {
  test("攻击者可注册的域名不得命中", () => {
    expect(isOpencodeHostedHostname("opencode.ai.attacker.example")).toBe(false)
    expect(isOpencodeHostedHostname("notopencode.ai")).toBe(false)
    expect(isOpencodeHostedHostname("evil-opencode.ai")).toBe(false)
  })

  test("官方域名与其子域仍然命中", () => {
    expect(isOpencodeHostedHostname("opencode.ai")).toBe(true)
    expect(isOpencodeHostedHostname("app.opencode.ai")).toBe(true)
    expect(isOpencodeHostedHostname("a.b.opencode.ai")).toBe(true)
  })
})
