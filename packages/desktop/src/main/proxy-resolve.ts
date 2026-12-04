import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import {
  buildProxyUrl,
  isProxyConfigV2,
  proxyConfigFile,
  readProxyConfig,
  type ProxyConfigV2,
} from "./proxy-config"
import {
  decryptWithDek,
  encryptWithDek,
  generateDek,
  isProxyEncryptionAvailable,
  unwrapDek,
  wrapDek,
} from "./proxy-secret"

// 主进程专用:proxy_config.json 的 v1(明文 URL)/v2(信封加密)统一解密收口。
// sidecar(utilityProcess)拿不到 safeStorage,禁止 import 本模块。

export type ResolvedProxyEnv = {
  // 凭据不可用(v2 解密失败/无凭据)时为 undefined —— 注入方据此跳过代理
  httpProxy?: string
  noProxy?: string
  // host:port 形式,兼容设置页回显
  proxyHost?: string
  account?: string
  hasPassword: boolean
  // 仅限主进程内部使用(configure-proxy 留空沿用);严禁进入 IPC 返回值
  password?: string
  proxyOptionId?: string
}

export function resolveProxyEnv(file?: string): ResolvedProxyEnv | null {
  const config = readProxyConfig(file)
  if (!config) return null

  if (!isProxyConfigV2(config)) {
    const url = config.http_proxy
    if (!url) return null
    let account: string | undefined
    let password: string | undefined
    let hasPassword = false
    try {
      const parsed = new URL(url)
      account = parsed.username ? decodeURIComponent(parsed.username) : undefined
      password = parsed.password ? decodeURIComponent(parsed.password) : undefined
      hasPassword = Boolean(parsed.password)
    } catch {
      account = undefined
      password = undefined
      hasPassword = false
    }
    return {
      httpProxy: url,
      noProxy: config.no_proxy,
      proxyHost: parseUrlHost(url),
      account,
      password,
      hasPassword,
      proxyOptionId: config.proxyOptionId,
    }
  }

  const result: ResolvedProxyEnv = {
    noProxy: config.no_proxy,
    proxyHost: `${config.host}:${config.port}`,
    account: undefined,
    hasPassword: false,
    proxyOptionId: config.proxyOptionId,
  }

  if (!config.dekEnc) return result

  const dek = unwrapDek(config.dekEnc)
  if (!dek) {
    console.warn("[proxy:resolve] DEK 解包失败(换机/换 OS 用户/文件损坏),代理凭据不可用,请在设置页重新输入密码")
    return result
  }

  const account = config.accountEnc ? decryptWithDek(dek, config.accountEnc) : undefined
  const password = config.passwordEnc ? decryptWithDek(dek, config.passwordEnc) : undefined
  if (config.accountEnc && account === undefined) {
    console.warn("[proxy:resolve] 账号信封解密失败(密文被篡改或密钥不匹配)")
  }
  if (config.passwordEnc && password === undefined) {
    console.warn("[proxy:resolve] 密码信封解密失败(密文被篡改或密钥不匹配)")
  }

  result.account = account
  result.hasPassword = password !== undefined
  result.password = password
  if (account !== undefined && password !== undefined) {
    result.httpProxy = buildProxyUrl(config.scheme ?? "http", config.host, config.port, account, password)
  }
  return result
}

function parseUrlHost(url: string): string | undefined {
  try {
    const parsed = new URL(url)
    return parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname
  } catch {
    return undefined
  }
}

// v1(明文 URL)→ v2(信封加密)原地迁移:tmp + rename 原子覆盖,任何失败保持 v1 原样。
// 必须在 app ready 之后调用(safeStorage 才可用)。
export function migrateProxyConfigToV2(file?: string): boolean {
  const configFile = file ?? proxyConfigFile()
  const config = readProxyConfig(configFile)
  if (!config || isProxyConfigV2(config) || !config.http_proxy) return false
  if (!isProxyEncryptionAvailable()) {
    console.warn("[proxy:migrate] safeStorage 不可用,保持 v1 明文格式不迁移")
    return false
  }

  try {
    let parsed: URL
    try {
      parsed = new URL(config.http_proxy)
    } catch {
      console.warn("[proxy:migrate] v1 http_proxy 不是合法 URL,跳过迁移")
      return false
    }

    const account = parsed.username ? decodeURIComponent(parsed.username) : undefined
    const password = parsed.password ? decodeURIComponent(parsed.password) : undefined

    const v2: ProxyConfigV2 = {
      version: 2,
      scheme: parsed.protocol.replace(/:$/, "") || "http",
      host: parsed.hostname,
      port: Number(parsed.port) || 80,
      no_proxy: config.no_proxy,
      proxyOptionId: config.proxyOptionId,
    }

    if (account !== undefined && password !== undefined) {
      const dek = generateDek()
      v2.dekEnc = wrapDek(dek)
      v2.accountEnc = encryptWithDek(dek, account)
      v2.passwordEnc = encryptWithDek(dek, password)
    }

    const tmp = `${configFile}.tmp`
    mkdirSync(dirname(configFile), { recursive: true })
    writeFileSync(tmp, JSON.stringify(v2, null, 2), { mode: 0o600 })
    renameSync(tmp, configFile)
    console.log("[proxy:migrate] v1 已迁移为 v2 加密格式", {
      file: configFile,
      host: `${v2.host}:${v2.port}`,
      encrypted: Boolean(v2.dekEnc),
    })
    return true
  } catch (error) {
    console.warn("[proxy:migrate] 迁移失败,保持 v1 原样", {
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }
}
