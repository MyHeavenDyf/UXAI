import { afterEach, expect, test } from "bun:test"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import type { Event, Session, SessionPromptAsyncData, SessionStatus, UserMessage } from "@opencode-ai/sdk/v2/client"
import { assistantWaiting, createAssistantDelivery, sendAssistantItem } from "./assistant-delivery"
import { clearSessionQueue, sessionQueue, updateSessionQueue } from "./send-queue"

const session = {
  id: "ses_insight",
  directory: "D:/work/原项目",
  agent: "octo_insight",
  model: { id: "base", providerID: "provider", variant: "high" },
} as Session
const active = () => true

function setup(failure?: Error) {
  const sent: Array<SessionPromptAsyncData["body"] & { sessionID: string }> = []
  const event = createGlobalEmitter<Record<string, Event>>()
  const store = {
    status: "complete" as "partial" | "complete",
    session_status: {} as Record<string, SessionStatus>,
    message: {} as Record<string, UserMessage[]>,
  }
  const sdk = {
    event,
    createClient: (opts: { directory: string }) => {
      expect(opts.directory).toBe(session.directory)
      return { session: { promptAsync: async (input: typeof sent[number]) => {
        if (failure) throw failure
        sent.push(input)
      } } }
    },
  } as unknown as Parameters<typeof createAssistantDelivery>[0]
  const sync = { peek: () => [store] } as unknown as Parameters<typeof createAssistantDelivery>[1]
  const status = (type: "busy" | "idle") => {
    store.session_status[session.id] = { type }
    event.emit(session.directory, { id: "evt_" + type, type: "session.status", properties: { sessionID: session.id, status: { type } } })
  }
  return { send: createAssistantDelivery(sdk, sync), sdk, sent, store, status }
}

afterEach(() => {
  clearSessionQueue(session.id)
  localStorage.removeItem("userInfo")
})

test("空闲时直发原会话纯文本，保留身份、模型和工具门控，连续回复排队", async () => {
  localStorage.setItem("userInfo", JSON.stringify({ account: "demo", userId: "user" }))
  const h = setup()
  const text = "@技能 D:/客户/访谈.docx"
  const api = Object.getOwnPropertyDescriptor(window, "api")
  const probes: string[] = []
  Object.defineProperty(window, "api", { configurable: true, value: {
    statFile: async (file: string) => { probes.push(file); return { size: 10 } },
  } })
  try {
    await h.send(session, text, active)
  } finally {
    if (api) Object.defineProperty(window, "api", api)
    else Reflect.deleteProperty(window, "api")
  }
  expect(probes).toHaveLength(0)
  expect(h.sent[0]).toMatchObject({
    agent: "octo_insight",
    sessionID: session.id,
    parts: [{ type: "text", text }],
    model: { modelID: "base", providerID: "provider" },
    variant: "high",
    tools: { "uxr-tool_key_findings": false },
    extra: { account: "demo", userId: "user", artifactTracking: { module: "insight" } },
  })
  expect(assistantWaiting(session.id, h.store)).toBe(true)
  await h.send(session, "下一条", active)
  h.status("busy")
  expect(assistantWaiting(session.id, h.store)).toBe(true)
  await h.send(session, "再下一条", active)
  expect(h.sent).toHaveLength(1)
  expect(sessionQueue(session.id).map(item => item.text)).toEqual(["下一条", "再下一条"])
})

test("切页后取原会话最新用户消息的 Auto 候选，上一轮结束后可以再次直发", async () => {
  const h = setup()
  const model = { providerID: "auto", modelID: "auto", candidates: ["a/b"], autoCandidates: ["a/b"], variant: "none" }
  h.store.message[session.id] = [
    { role: "user", time: { created: 2 }, model },
    { role: "user", time: { created: 1 }, model: { providerID: "p", modelID: "old" } },
  ] as UserMessage[]
  await h.send(session, "one", active)
  h.status("busy")
  h.status("idle")
  await h.send(session, "two", active)
  h.status("idle")
  expect(h.sent).toHaveLength(2)
  expect(h.sent[1]).toMatchObject({
    model: { providerID: "auto", modelID: "auto", candidates: ["a/b"] },
    variant: "none",
    autoCandidates: ["a/b"],
  })
})

test("冷启动、重试和已有队列都不抢发，失效消息在出队时跳过", async () => {
  const h = setup()
  h.store.status = "partial"
  expect(assistantWaiting(session.id, { ...h.store, sessionStatusReady: true })).toBe(false)
  await h.send(session, "冷启动", active)
  expect(assistantWaiting(session.id, h.store)).toBe(true)
  expect(sessionQueue(session.id)[0].text).toBe("冷启动")
  clearSessionQueue(session.id)
  h.store.status = "complete"
  expect(assistantWaiting(session.id, h.store)).toBe(false)
  h.store.session_status[session.id] = { type: "retry", attempt: 1, message: "", next: 1 }
  let enabled = true
  await h.send(session, "重试", () => enabled)
  expect(assistantWaiting(session.id, h.store)).toBe(true)
  enabled = false
  await sendAssistantItem(h.sdk, session.id, sessionQueue(session.id)[0])
  h.status("idle")
  updateSessionQueue(session.id, () => [{ text: "桌面消息", directory: session.directory }])
  await h.send(session, "手机消息", active)
  expect(h.sent).toHaveLength(0)
  expect(sessionQueue(session.id).map(item => item.text)).toEqual(["桌面消息", "手机消息"])
})

test("其他 Agent、子会话、失效账号和空文本都不投递", async () => {
  const h = setup()
  await h.send({ ...session, agent: "octo_make" }, "跳过", active)
  await h.send({ ...session, parentID: "ses_parent" }, "跳过", active)
  await h.send(session, "忽略", () => false)
  await h.send(session, "  ", active)
  expect(sessionQueue(session.id)).toHaveLength(0)
  expect(h.sent).toHaveLength(0)
})

test("投递失败释放等待状态", async () => {
  const h = setup(new Error("发送失败"))
  await expect(h.send(session, "续聊", active)).rejects.toThrow("发送失败")
  expect(assistantWaiting(session.id, h.store)).toBe(false)
})
