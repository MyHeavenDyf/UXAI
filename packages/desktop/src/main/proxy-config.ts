import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export type ProxyConfigV1 = {
  http_proxy?: string
  https_proxy?: string
  no_proxy?: string
  proxyOptionId?: string
}

// v2:凭据加密存储,不再以 user:pass@ 形式内嵌 URL。
// dekEnc = 被 safeStorage(OS 密钥)包裹的 AES-256 数据密钥;base64。
// accountEnc/passwordEnc = enc.v1.aes-256-gcm.<iv>.<tag>.<ct> 信封格式。
export type ProxyConfigV2 = {
  version: 2
  scheme?: string
  host: string
  port: number
  dekEnc?: string
  accountEnc?: string
  passwordEnc?: string
  no_proxy?: string
  proxyOptionId?: string
}

export type ProxyConfig = ProxyConfigV1 | ProxyConfigV2

export function isProxyConfigV2(config: ProxyConfig | null): config is ProxyConfigV2 {
  return config !== null && (config as ProxyConfigV2).version === 2
}

// URL userinfo 里的账号密码须做 URL 编码;encodeURIComponent 不覆盖 '()!*
// 这五个字符,旧实现(ipc.ts configure-proxy)的二次转义逻辑抽到这里共用
export function encodeProxyCredentials(account: string, password: string) {
  const encode = (value: string) =>
    encodeURIComponent(value).replace(/['()!*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
  return { account: encode(account), password: encode(password) }
}

export function buildProxyUrl(
  scheme: string,
  host: string,
  port: number,
  account?: string,
  password?: string,
): string {
  if (!account && !password) return `${scheme}://${host}:${port}`
  const encoded = encodeProxyCredentials(account ?? "", password ?? "")
  return `${scheme}://${encoded.account}:${encoded.password}@${host}:${port}`
}

// proxy_config.json 固定存放在 ~/.config/octo/，刻意不跟随 XDG_CONFIG_HOME。
// 旧实现写入用 getOctoConfigPath()（尊重 XDG_CONFIG_HOME），而 index.ts / server.ts /
// sidecar.ts 读取时硬编码 ~/.config/octo —— shell 里设置了 XDG_CONFIG_HOME 的 mac 上
// 写读分裂，重启后主进程与 sidecar 都读不到代理（设置页却仍显示已配置）。
// 所有读写必须统一走本模块。
export function proxyConfigFile() {
  if (process.env.OCTO_DIAGNOSTICS_DIR && process.env.XDG_CONFIG_HOME) {
    return join(process.env.XDG_CONFIG_HOME, "octo", "proxy_config.json")
  }
  return join(homedir(), ".config", "octo", "proxy_config.json")
}

export function readProxyConfig(file: string = proxyConfigFile()): ProxyConfig | null {
  try {
    if (!existsSync(file)) return null
    const parsed = JSON.parse(readFileSync(file, "utf-8"))
    if (!parsed || typeof parsed !== "object") return null
    return parsed as ProxyConfig
  } catch {
    return null
  }
}

// 日志用：隐藏代理 URL 中的账号密码
export function maskProxyUrl(url: string | undefined): string | undefined {
  if (!url) return url
  try {
    const parsed = new URL(url)
    if (parsed.username) {
      parsed.username = "***"
      parsed.password = ""
    }
    return parsed.toString()
  } catch {
    return "<invalid-url>"
  }
}
