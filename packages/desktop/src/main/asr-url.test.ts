import { describe, expect, test } from "bun:test"
import { CHANNEL_ENDPOINTS, HTTP_CREDENTIAL_ERROR, resolveCredentialEndpoint } from "./asr-url"

describe("resolveCredentialEndpoint:HTTP 明文禁令", () => {
  test("显式配置 http:// 被拒绝:返回错误且不产生可请求地址", () => {
    const result = resolveCredentialEndpoint({ explicit: "http://octo-beta.hdesign.huawei.com/pipeline/rest.root/dtsOperate/token/dynamic", channel: "beta" })
    expect(result.url).toBe("")
    expect(result.error).toBe(HTTP_CREDENTIAL_ERROR)
  })

  test("显式配置 https:// 放行", () => {
    expect(resolveCredentialEndpoint({ explicit: "https://example.com/token", channel: "beta" })).toEqual({ url: "https://example.com/token" })
  })

  test("refresh 派生:刷新地址是 http 也强制升级为 https 凭证接口", () => {
    const result = resolveCredentialEndpoint({ refreshUrl: "http://octo-beta.hdesign.huawei.com/pipeline/rest.root/workflow/user/getUserRole", channel: "beta" })
    expect(result).toEqual({ url: "https://octo-beta.hdesign.huawei.com/pipeline/rest.root/dtsOperate/token/dynamic" })
  })

  test("无显式无派生:回退渠道端点,且端点均为 https", () => {
    expect(resolveCredentialEndpoint({ channel: "beta" })).toEqual({ url: CHANNEL_ENDPOINTS.beta.credentialUrl })
    expect(resolveCredentialEndpoint({ channel: "prod" })).toEqual({ url: CHANNEL_ENDPOINTS.prod.credentialUrl })
    expect(CHANNEL_ENDPOINTS.beta.credentialUrl.startsWith("https://")).toBe(true)
    expect(CHANNEL_ENDPOINTS.prod.credentialUrl.startsWith("https://")).toBe(true)
  })

  test("显式配置优先级高于 refresh 派生", () => {
    expect(resolveCredentialEndpoint({ explicit: "https://custom.example.com/token", refreshUrl: "https://other.example.com/refresh", channel: "prod" })).toEqual({
      url: "https://custom.example.com/token",
    })
  })
})
