// ASR 凭证 URL 决策(纯函数,无 electron 依赖,便于单元测试):
// 凭证请求携带 Cookie/uiplustoken,任何入口都不允许明文 HTTP 传输。

export const HTTP_CREDENTIAL_ERROR =
  "ASR 凭证接口配置为 HTTP：凭证请求携带 Cookie/uiplustoken，禁止明文传输认证信息，请将 ASR_CREDENTIAL_URL 改为 HTTPS"

export const CHANNEL_ENDPOINTS = {
  beta: {
    credentialUrl: "https://octo-beta.hdesign.huawei.com/pipeline/rest.root/dtsOperate/token/dynamic",
    wssUrl: "wss://slt.his-beta.huawei.com/sltAsr/his/asr/reg",
  },
  prod: {
    credentialUrl: "https://octo.hdesign.huawei.com/pipeline/rest.root/dtsOperate/token/dynamic",
    wssUrl: "wss://api.translate.huawei.com/sltAsr/his/asr/reg",
  },
} as const

export type CredentialEndpoint = { url: string; error?: string }

export function resolveCredentialEndpoint(input: {
  explicit?: string
  refreshUrl?: string
  channel: keyof typeof CHANNEL_ENDPOINTS
}): CredentialEndpoint {
  // 显式配置的 http:// 一律拒绝(不存在合法的明文凭证场景)
  if (input.explicit) {
    if (URL.canParse(input.explicit) && new URL(input.explicit).protocol === "http:") {
      return { url: "", error: HTTP_CREDENTIAL_ERROR }
    }
    return { url: input.explicit }
  }
  // 从登录刷新地址派生:即使刷新地址是 http,凭证接口也强制升级 https
  if (input.refreshUrl && URL.canParse(input.refreshUrl)) {
    const origin = new URL(input.refreshUrl)
    origin.protocol = "https:"
    return { url: `${origin.origin}/pipeline/rest.root/dtsOperate/token/dynamic` }
  }
  return { url: CHANNEL_ENDPOINTS[input.channel].credentialUrl }
}
