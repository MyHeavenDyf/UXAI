/**
 * proxy-config.ts —— v1/v2 判别、buildProxyUrl 编码往返、文件解析。
 * 纯 node 模块,不需要 electron mock。
 */
import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = realpathSync(mkdtempSync(join(tmpdir(), "proxy-config-test-")))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const Config = await import("./proxy-config")

test("调试版代理设置只访问独立目录", () => {
  const before = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, OCTO_DIAGNOSTICS_DIR: process.env.OCTO_DIAGNOSTICS_DIR }
  try {
    process.env.XDG_CONFIG_HOME = join(root, "config")
    process.env.OCTO_DIAGNOSTICS_DIR = join(root, "diagnostics")
    expect(Config.proxyConfigFile()).toBe(join(root, "config", "octo", "proxy_config.json"))
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

describe("buildProxyUrl", () => {
  test("带凭据:URL 编码后可被 new URL 解析并往返还原", () => {
    const account = "w12345"
    const password = "p@:/'()!*中文"
    const url = Config.buildProxyUrl("http", "proxyhk.huawei.com", 8080, account, password)
    expect(url).toBe("http://w12345:p%40%3A%2F%27%28%29%21%2A%E4%B8%AD%E6%96%87@proxyhk.huawei.com:8080")

    const parsed = new URL(url)
    expect(parsed.hostname).toBe("proxyhk.huawei.com")
    expect(parsed.port).toBe("8080")
    expect(decodeURIComponent(parsed.username)).toBe(account)
    expect(decodeURIComponent(parsed.password)).toBe(password)
  })

  test("无凭据:纯 host:port", () => {
    expect(Config.buildProxyUrl("http", "proxyhk.huawei.com", 8080)).toBe("http://proxyhk.huawei.com:8080")
    expect(Config.buildProxyUrl("http", "proxyhk.huawei.com", 8080, "", "")).toBe("http://proxyhk.huawei.com:8080")
  })
})

describe("readProxyConfig", () => {
  test("v1 明文格式", () => {
    const file = join(root, "v1.json")
    writeFileSync(file, JSON.stringify({ http_proxy: "http://a:b@proxyhk.huawei.com:8080", no_proxy: ".huawei.com" }))
    const config = Config.readProxyConfig(file)
    expect(config).not.toBeNull()
    expect(Config.isProxyConfigV2(config)).toBe(false)
    if (!Config.isProxyConfigV2(config)) {
      expect(config.http_proxy).toBe("http://a:b@proxyhk.huawei.com:8080")
      expect(config.no_proxy).toBe(".huawei.com")
    }
  })

  test("v2 加密格式", () => {
    const file = join(root, "v2.json")
    writeFileSync(
      file,
      JSON.stringify({
        version: 2,
        scheme: "http",
        host: "proxyhk.huawei.com",
        port: 8080,
        dekEnc: "abc",
        accountEnc: "enc.v1.aes-256-gcm.x.y.z",
        passwordEnc: "enc.v1.aes-256-gcm.x.y.z",
        no_proxy: ".huawei.com",
      }),
    )
    const config = Config.readProxyConfig(file)
    expect(Config.isProxyConfigV2(config)).toBe(true)
    if (Config.isProxyConfigV2(config)) {
      expect(config.host).toBe("proxyhk.huawei.com")
      expect(config.port).toBe(8080)
      expect(config.dekEnc).toBe("abc")
    }
  })

  test("损坏 JSON / 文件不存在 / 非对象内容返回 null", () => {
    const broken = join(root, "broken.json")
    writeFileSync(broken, "{not json")
    expect(Config.readProxyConfig(broken)).toBeNull()

    const scalar = join(root, "scalar.json")
    writeFileSync(scalar, '"hello"')
    expect(Config.readProxyConfig(scalar)).toBeNull()

    expect(Config.readProxyConfig(join(root, "no-such.json"))).toBeNull()
  })

  test("proxyConfigFile 钉死 ~/.config/octo 路径(不跟随 XDG_CONFIG_HOME)", () => {
    const file = Config.proxyConfigFile()
    expect(file).toContain(join(".config", "octo"))
    expect(typeof file).toBe("string")
  })
})
