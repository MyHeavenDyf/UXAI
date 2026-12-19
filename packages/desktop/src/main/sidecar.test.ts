/**
 * sidecar.ts parseCommand —— StartCommand 字段校验与 proxyEnv 显式拷贝。
 * sidecar 顶层会取 process.parentPort,bun 环境没有,须在动态 import 前注入 mock。
 * drizzle-orm/node-sqlite/driver 是纯 JS 包装,可正常加载。
 */
import { describe, expect, mock, test } from "bun:test"

// bun 没有 node:sqlite 内建模块,drizzle 的 node-sqlite driver 无法加载;
// parseCommand 是纯函数,drizzle 只在 start() 内部使用,这里 mock 掉即可
mock.module("drizzle-orm/node-sqlite/driver", () => ({ drizzle: () => ({}) }))

const parentPortMock = { postMessage: () => {}, on: () => {} }
if ("parentPort" in process) {
  throw new Error("process.parentPort 已存在,defineProperty 前置断言失效,请检查测试环境")
}
Object.defineProperty(process, "parentPort", { value: parentPortMock, configurable: true })

const Sidecar = await import("./sidecar")

const baseStart = {
  type: "start",
  hostname: "127.0.0.1",
  port: 4096,
  password: "server-pass",
  storage: { mode: "legacy", env: {} },
  userDataPath: "C:/tmp/user-data",
  needsMigration: false,
}

describe("parseCommand", () => {
  test("start 携带完整 proxyEnv:显式拷贝进返回对象", () => {
    const command = Sidecar.parseCommand({
      ...baseStart,
      proxyEnv: { httpProxy: "http://u:p@proxyhk.huawei.com:8080", noProxy: ".huawei.com" },
    })
    expect(command).toEqual({
      type: "start",
      ...baseStart,
      proxyEnv: { httpProxy: "http://u:p@proxyhk.huawei.com:8080", noProxy: ".huawei.com" },
    })
  })

  test("start 只有 noProxy:部分注入仍保留", () => {
    const command = Sidecar.parseCommand({ ...baseStart, proxyEnv: { noProxy: ".huawei.com" } })
    expect(command!.proxyEnv).toEqual({ noProxy: ".huawei.com" })
  })

  test("start 无 proxyEnv / proxyEnv 为空对象:返回 undefined 字段", () => {
    expect(Sidecar.parseCommand({ ...baseStart })!.proxyEnv).toBeUndefined()
    expect(Sidecar.parseCommand({ ...baseStart, proxyEnv: {} })!.proxyEnv).toBeUndefined()
  })

  test("proxyEnv 字段类型不对被剥离而非报错", () => {
    expect(Sidecar.parseCommand({ ...baseStart, proxyEnv: { httpProxy: 123 } })!.proxyEnv).toBeUndefined()
    expect(Sidecar.parseCommand({ ...baseStart, proxyEnv: "http://x" })!.proxyEnv).toBeUndefined()
    expect(Sidecar.parseCommand({ ...baseStart, proxyEnv: { httpProxy: "" } })!.proxyEnv).toBeUndefined()
  })

  test("stop 命令透传", () => {
    expect(Sidecar.parseCommand({ type: "stop" })).toEqual({ type: "stop" })
  })

  test("非法输入返回 undefined", () => {
    expect(Sidecar.parseCommand(undefined)).toBeUndefined()
    expect(Sidecar.parseCommand(null)).toBeUndefined()
    expect(Sidecar.parseCommand("start")).toBeUndefined()
    expect(Sidecar.parseCommand({ type: "bogus" })).toBeUndefined()
    expect(Sidecar.parseCommand({ ...baseStart, port: "4096" })).toBeUndefined()
    expect(Sidecar.parseCommand({ ...baseStart, needsMigration: "no" })).toBeUndefined()
    expect(Sidecar.parseCommand({ ...baseStart, storage: { mode: "weird", env: {} } })).toBeUndefined()
    expect(Sidecar.parseCommand({ ...baseStart, storage: { mode: "legacy", env: { X: 1 } } })).toBeUndefined()
  })
})

/**
 * D-SEC-2①（R-157）：sidecar 必须把 per-launch 密码写进**服务端真正读取的**环境变量。
 *
 * 服务端 `AuthMiddleware`（packages/opencode/src/server/middleware.ts:51-59）只读
 * `Flag.OPENCODE_SERVER_PASSWORD` / `Flag.OPENCODE_SERVER_USERNAME`，而 `Flag` 在模块加载时
 * 从 env 取值；`Server.listen` 的 `ListenOptions` 没有 username/password 字段（server.ts:51-56），
 * 传进去的凭据被忽略。因此只有「在动态 import server 之前写进 env」这一条路能让鉴权真正生效。
 */
describe("prepareSidecarEnv（D-SEC-2① / R-157）", () => {
  test("同时设 OPENCODE_SERVER_USERNAME / OPENCODE_SERVER_PASSWORD", () => {
    const original = {
      username: process.env.OPENCODE_SERVER_USERNAME,
      password: process.env.OPENCODE_SERVER_PASSWORD,
      octoUsername: process.env.OCTO_SERVER_USERNAME,
      octoPassword: process.env.OCTO_SERVER_PASSWORD,
    }
    delete process.env.OPENCODE_SERVER_USERNAME
    delete process.env.OPENCODE_SERVER_PASSWORD

    Sidecar.prepareSidecarEnv("server-pass", "C:/tmp/user-data", { mode: "legacy", env: {} })

    expect(process.env.OPENCODE_SERVER_USERNAME).toBe("opencode")
    expect(process.env.OPENCODE_SERVER_PASSWORD).toBe("server-pass")
    // 既有 OCTO_* 变量保持不变（其它消费方可能仍在读）。
    expect(process.env.OCTO_SERVER_USERNAME).toBe("opencode")
    expect(process.env.OCTO_SERVER_PASSWORD).toBe("server-pass")

    for (const [key, value] of [
      ["OPENCODE_SERVER_USERNAME", original.username],
      ["OPENCODE_SERVER_PASSWORD", original.password],
      ["OCTO_SERVER_USERNAME", original.octoUsername],
      ["OCTO_SERVER_PASSWORD", original.octoPassword],
    ] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
})
