import { afterEach, expect, test } from "bun:test"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import { createRoot } from "solid-js"
import type { Event as SdkEvent, Message, Part, Session } from "@opencode-ai/sdk/v2/client"
import { startAssistantService, stopAssistantService } from "@/utils/personal-assistant"
import { createInsightAssistant } from "./personal-assistant"
import { insightAssistantTurn, insightQuestionAnswers } from "./utils/assistant-turn"

const session = { id: "ses_main", title: "研究", directory: "/original", agent: "octo_insight", time: {} } as Session
const child = { ...session, id: "ses_child", parentID: session.id, agent: "insight_reader" }
const design = { ...session, id: "ses_design", agent: "octo_make" }
const request = {
  id: "q1", sessionID: child.id,
  questions: [{ header: "方向", question: "选一个", custom: false, options: ["甲", "乙"].map(label => ({ label, description: "" })) }],
}
const ctx = { sessionId: session.id, agent: session.agent, folder: session.directory }
const user = { info: { role: "user", id: "u1", sessionID: session.id, agent: session.agent } as Message, parts: [] as Part[] }
const reply = {
  info: { role: "assistant", id: "a1", parentID: "u1", sessionID: session.id, agent: session.agent } as Message,
  parts: [{ type: "reasoning", text: "内部思考" }, { type: "text", text: "结论" }, { type: "text", text: "隐藏", synthetic: true }] as Part[],
}
const dispose: Array<() => void> = []
afterEach(() => {
  stopAssistantService()
  dispose.splice(0).forEach(fn => fn())
  for (const key of ["userInfo", "uiplusToken", "octo:insight:assistant-reported"]) localStorage.removeItem(key)
})

function setup(items = [user, reply]) {
  localStorage.setItem("userInfo", JSON.stringify({ account: "demo", userId: "u" }))
  localStorage.setItem("uiplusToken", "test")
  const frames: { action: string; account: string; text: string; ctx: Record<string, unknown> }[] = []
  const socket = Object.assign(new EventTarget(), {
    readyState: WebSocket.OPEN,
    send(data: string) {
      const frame = JSON.parse(data)
      if (frame.action === "send") frames.push(frame)
    },
    close() {},
  })
  const receive = (frame: object) => socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }))
  const event = createGlobalEmitter<Record<string, SdkEvent>>()
  const store = { session: [session, child, design], message: {}, session_status: {}, status: "complete" }
  const answers: unknown[] = []
  const prompts: unknown[] = []
  const pending = [request]
  const client = {
    session: {
      get: async (args: { sessionID: string }) => ({ data: store.session.find(item => item.id === args.sessionID) }),
      messages: async () => ({ data: items, response: new Response() }),
      promptAsync: async (input: unknown) => { prompts.push(input) },
    },
    question: {
      list: async () => ({ data: pending }),
      reply: async (input: unknown) => { answers.push(input); pending.pop() },
    },
  }
  const sdk = { event, client, createClient: (opts: { directory: string }) => {
    expect(opts.directory).toBe(session.directory)
    return client
  } } as unknown as Parameters<typeof createInsightAssistant>[0]
  const sync = { peek: () => [store] } as unknown as Parameters<typeof createInsightAssistant>[1]
  const handle = createRoot(cleanup => {
    dispose.push(cleanup)
    return createInsightAssistant(sdk, sync)
  })
  const start = (account: string) => startAssistantService({
    account, mac: "00:11:22:33:44:55", openWebUrl() {}, onFatalError() {},
    onMessage: (text, ctx) => void handle(text, ctx),
    socketFactory: () => socket as unknown as WebSocket,
  })
  const ready = () => {
    socket.dispatchEvent(new Event("open"))
    receive({ type: "init_result", status: "ready" })
  }
  start("demo")
  ready()
  const emit = (details: SdkEvent) => event.emit(session.directory, details)
  emit({ type: "message.updated", id: "user", properties: { sessionID: session.id, info: user.info } })
  const idle = (sessionID: string) => emit({ type: "session.idle", id: "idle", properties: { sessionID } })
  return { frames, emit, idle, answers, prompts, handle, receive, socket, ready, start }
}

test("切换账号后旧会话迟到的回复、提问和 idle 不向新账号推送", async () => {
  const h = setup()
  stopAssistantService()
  localStorage.setItem("userInfo", JSON.stringify({ account: "other", userId: "u2" }))
  h.start("other")
  h.ready()
  h.emit({ type: "message.updated", id: "old", properties: { sessionID: session.id, info: reply.info } })
  h.emit({ type: "question.asked", id: "ask", properties: request })
  await Bun.sleep(0)
  h.idle(session.id)
  await Bun.sleep(0)
  expect(h.frames).toEqual([])
})

test("仅推送 Insight 主会话的最终回复，重复 idle、切换账号和停服均不重复发送", async () => {
  const h = setup()
  h.idle(design.id)
  h.idle(child.id)
  h.emit({ type: "message.updated", id: "msg", properties: { sessionID: session.id, info: reply.info } })
  h.idle(session.id)
  h.idle(session.id)
  await Bun.sleep(0)
  expect(h.frames).toEqual([{ action: "send", account: "demo", ctx: { ...ctx, sessionTitle: session.title, ip: "" }, text: "结论" }])
  localStorage.setItem("userInfo", JSON.stringify({ account: "other" }))
  await h.handle("旧账号的消息", ctx)
  stopAssistantService()
  await h.handle("停服", ctx)
  expect(h.prompts).toHaveLength(0)
})

test("定时任务等本次补存结束再读取消息，不消费其他任务的完成事件或重复 idle", async () => {
  const items = [user, reply]
  const h = setup(items)
  h.emit({ type: "schedule.run.session", id: "s", properties: { sessionID: session.id, taskID: "task", runID: "run" } })
  const finish = (runID: string) => h.emit({
    type: "schedule.run.finished", id: runID, properties: { taskID: "task", runID, status: "success" },
  })
  h.idle(session.id)
  h.idle(session.id)
  finish("other")
  await Bun.sleep(0)
  expect(h.frames).toEqual([])
  items[1] = { ...reply, parts: [{ type: "text", text: "补存完成" } as Part] }
  finish("run")
  finish("run")
  await Bun.sleep(0)
  expect(h.frames.map(frame => frame.text)).toEqual(["补存完成"])
})

test("WeLink 续聊只发给原目录的 Insight 主会话", async () => {
  const h = setup()
  await h.handle("其他目录", { ...ctx, folder: "/other" })
  await h.handle("错误 Agent", { ...ctx, sessionId: design.id })
  await h.handle("子会话", { ...ctx, sessionId: child.id })
  await h.handle("已删", { ...ctx, sessionId: "missing" })
  h.receive({ type: "message", ctx, text: "继续分析" })
  await Bun.sleep(0)
  expect(h.prompts).toHaveLength(1)
  expect(h.prompts[0]).toMatchObject({ sessionID: session.id, agent: session.agent, parts: [{ type: "text", text: "继续分析" }] })
  h.emit({ type: "session.status", id: "busy", properties: { sessionID: session.id, status: { type: "busy" } } })
})

test("本轮正文先发，再发归档成功的链接，失败项和非白名单文件不影响其他结果", async () => {
  const api = Object.getOwnPropertyDescriptor(window, "api")
  const fetch = globalThis.fetch
  const base = process.env.VITE_OCTO_BASE_URL
  dispose.push(() => {
    if (api) Object.defineProperty(window, "api", api)
    if (!api) Reflect.deleteProperty(window, "api")
    globalThis.fetch = fetch
    if (base === undefined) delete process.env.VITE_OCTO_BASE_URL
    if (base !== undefined) process.env.VITE_OCTO_BASE_URL = base
  })
  process.env.VITE_OCTO_BASE_URL = "https://example.test"
  const writes = ["report.md", "page.html", "page.html", "input.pdf"].map<Part>((name, i) => ({
    id: "part_" + i, callID: "call_" + i, sessionID: session.id, messageID: reply.info.id,
    type: "tool", tool: "write", state: {
      input: {}, output: "", title: name, time: { start: 0, end: 1 },
      status: "completed", metadata: { filepath: session.directory + "/.octo/" + session.id + "/outputs/" + name },
    },
  }))
  const items = [user, reply]
  const h = setup(items)
  h.emit({ type: "schedule.run.session", id: "start", properties: { sessionID: session.id, taskID: "task", runID: "run" } })
  const uploads: string[] = []
  Object.defineProperty(window, "api", { configurable: true, value: {
    fileExists: async () => true,
    readFileBuffer: async () => new TextEncoder().encode("report").buffer,
  } })
  globalThis.fetch = (async (url, init) => {
    if (String(url).endsWith("/asset/uploadPackage")) {
      const name = String((init?.body as FormData).get("content")).split("【产物】").pop()!
      uploads.push(name)
      return Response.json({ success: true, content: name === "report.md" ? 1 : 2 })
    }
    if (String(url).endsWith("/getDecompressStatus?id=1")) return Response.json({ content: { status: 2 } })
    if (String(url).endsWith("/getDecompressStatus?id=2")) return Response.json({ content: { status: 1, path: "https://example.test/report" } })
    throw new Error("unexpected endpoint")
  }) as typeof globalThis.fetch
  h.socket.dispatchEvent(new Event("close"))
  await Bun.sleep(1100)
  h.idle(session.id)
  h.idle(session.id)
  await Bun.sleep(0)
  expect(uploads).toEqual([])
  items[1] = { ...reply, parts: [...reply.parts, ...writes] }
  h.emit({ type: "schedule.run.finished", id: "finish", properties: { taskID: "task", runID: "run", status: "success" } })
  for (let i = 0; i < 200 && uploads.length < 2; i++) await Bun.sleep(5)
  expect(h.frames).toHaveLength(0)
  h.ready()
  for (let i = 0; i < 100 && !h.frames.length; i++) await Bun.sleep(5)
  expect(h.frames[0]?.text).toBe("结论")
  h.receive({ type: "send_result", code: "200" })
  for (let i = 0; i < 200 && h.frames.length < 2; i++) await Bun.sleep(5)
  expect(uploads.sort()).toEqual(["page.html", "report.md"])
  expect(h.frames.map(item => item.text)).toEqual(["结论", "https://example.test/report"])
  expect(h.frames[1].ctx).toEqual(h.frames[0].ctx)
})

test("子代理提问沿主会话推送一次，已答、无效、过期问题不转为普通续聊", async () => {
  const h = setup()
  for (const _ of [1, 2]) h.emit({ type: "question.asked", id: "ask", properties: request })
  await Bun.sleep(0)
  expect(h.frames).toHaveLength(1)
  const question = h.frames[0].ctx
  expect(question).toMatchObject({ ...ctx, questionId: request.id })
  await h.handle("不存在", question)
  await h.handle("1,2", question)
  await h.handle("1,9", question)
  await h.handle("2", question)
  await h.handle("1", question)
  expect(h.answers).toEqual([{ requestID: "q1", answers: [["乙"]] }])
  expect(h.prompts).toHaveLength(0)
})

test("不跨轮取内容，不转发错误、摘要和上下文压缩", () => {
  const next = { ...user, info: { ...user.info, id: "u2" } }
  expect(insightAssistantTurn([user, reply, next], "u1")?.text).toBe("结论")
  expect(insightAssistantTurn([user, reply, next])).toBeUndefined()
  for (const change of [{ error: { name: "MessageAbortedError" } }, { summary: true }]) {
    const other = { ...reply, info: { ...reply.info, ...change } as Message }
    expect(insightAssistantTurn([user, other])).toBeUndefined()
  }
  expect(insightAssistantTurn([{ ...user, parts: [{ type: "compaction" } as Part] }, reply])).toBeUndefined()
})

test("多道问题支持多选和自定义答案，缺少答案不提交", () => {
  const questions = [{ ...request.questions[0], multiple: true }, { ...request.questions[0], custom: true }]
  expect(insightQuestionAnswers({ ...request, questions }, "1,2\n其他")).toEqual([["甲", "乙"], ["其他"]])
  expect(insightQuestionAnswers({ ...request, questions }, "1")).toBeUndefined()
  expect(insightQuestionAnswers({ ...request, questions }, "1,9\n其他")).toBeUndefined()
  expect(insightQuestionAnswers({ ...request, questions }, "1\n4")).toEqual([["甲"], ["乙"]])
  expect(insightQuestionAnswers({ ...request, questions: [{ ...questions[0], custom: true }] }, "1,其他")).toEqual([["甲", "其他"]])
})
