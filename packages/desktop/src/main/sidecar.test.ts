/**
 * sidecar.ts parseCommand —— StartCommand 字段校验与 proxyEnv 显式拷贝。
 * sidecar 顶层会取 process.parentPort,bun 环境没有,须在动态 import 前注入 mock。
 * drizzle-orm/node-sqlite/driver 是纯 JS 包装,可正常加载。
 */
import { describe, expect, mock, test } from "bun:test"
import { channel } from "node:diagnostics_channel"

// bun 没有 node:sqlite 内建模块,drizzle 的 node-sqlite driver 无法加载;
// parseCommand 是纯函数,drizzle 只在 start() 内部使用,这里 mock 掉即可
mock.module("drizzle-orm/node-sqlite/driver", () => ({ drizzle: () => ({}) }))

const parentPortMock = { postMessage: mock((_message: unknown) => {}), on: () => {} }
if ("parentPort" in process) {
  throw new Error("process.parentPort 已存在,defineProperty 前置断言失效,请检查测试环境")
}
Object.defineProperty(process, "parentPort", { value: parentPortMock, configurable: true })

const traceChannel = channel("octo.design-preview")
const Sidecar = await import("./sidecar")

test("设计预览诊断在启动服务前订阅，与控制消息分开传递", () => {
  const event = { stage: "backend.ready" }
  expect(traceChannel.hasSubscribers).toBe(true)
  traceChannel.publish(event)
  expect(parentPortMock.postMessage).toHaveBeenCalledWith({ type: "design-preview", event })
})

test("主进程通道关闭不影响设计工具执行", () => {
  parentPortMock.postMessage.mockImplementationOnce(() => { throw new Error("port closed") })
  expect(() => traceChannel.publish({ stage: "mcp.result" })).not.toThrow()
})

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
