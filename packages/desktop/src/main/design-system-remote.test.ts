import { afterEach, describe, expect, test } from "bun:test"
import { RemoteError, remoteFetch, setDsCredentialProvider, setDsDefaultCredentialProvider, setDsFetch } from "./design-system-remote"

const cfg = { url: "https://ds.example.intra", token: "debug-token" }
const seen: Array<{ url: string; auth: string | null }> = []
const fake = async (input: string, init?: RequestInit) => {
  seen.push({ url: input, auth: new Headers(init?.headers).get("authorization") })
  return new Response("{}", { status: 200 })
}

afterEach(() => {
  seen.length = 0
  setDsCredentialProvider(undefined)
  setDsDefaultCredentialProvider(undefined)
  setDsFetch((input, init) => fetch(input, init))
})

describe("连后台：网络与身份", () => {
  test("请求走注入的网络实现（桌面端运行时是 Electron 的 net.fetch）", async () => {
    setDsFetch(fake)
    await remoteFetch(cfg, "/api/mirror")
    expect(seen).toEqual([{ url: "https://ds.example.intra/api/mirror", auth: "Bearer debug-token" }])
  })

  test("已登录：用 Octo 的登录令牌，不用联调令牌", async () => {
    setDsFetch(fake)
    setDsCredentialProvider(() => "uiplus-abc")
    await remoteFetch(cfg, "/api/list")
    expect(seen[0].auth).toBe("Bearer uiplus-abc")
  })

  test("默认凭证来源（Octo 登录）不会覆盖内网自己接的凭证来源", async () => {
    setDsFetch(fake)
    setDsCredentialProvider(() => "intranet-sso")
    setDsDefaultCredentialProvider(() => "uiplus-abc")
    await remoteFetch(cfg, "/api/list")
    setDsCredentialProvider(undefined)
    await remoteFetch(cfg, "/api/list")
    expect(seen.map((x) => x.auth)).toEqual(["Bearer intranet-sso", "Bearer uiplus-abc"])
  })

  test("开启了登录但还没登录：报未登录，不用联调令牌兜底，也不发请求", async () => {
    setDsFetch(fake)
    setDsCredentialProvider(() => null)
    const error = await remoteFetch(cfg, "/api/list").catch((e) => e)
    expect(error).toBeInstanceOf(RemoteError)
    expect((error as RemoteError).status).toBe(401)
    expect(seen).toHaveLength(0)
  })

  test("没有开启登录的版本：用 ds-remote.json 里的联调令牌", async () => {
    setDsFetch(fake)
    setDsCredentialProvider(() => undefined)
    await remoteFetch(cfg, "/api/list")
    expect(seen[0].auth).toBe("Bearer debug-token")
  })

  test("都没有凭证：报未登录", async () => {
    setDsFetch(fake)
    const error = await remoteFetch({ url: cfg.url }, "/api/list").catch((e) => e)
    expect((error as RemoteError).status).toBe(401)
  })

  test("网络错误统一成「连不上设计系统服务」", async () => {
    setDsFetch(async () => {
      throw new Error("net::ERR_CERT_AUTHORITY_INVALID")
    })
    const error = await remoteFetch(cfg, "/api/list").catch((e) => e)
    expect((error as RemoteError).status).toBe(502)
    expect((error as RemoteError).message).toContain("ERR_CERT_AUTHORITY_INVALID")
  })
})
