/**
 * 个人助手 WS 协议纯函数测试。
 *
 * 运行: bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/utils/personal-assistant.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import {
  ASSISTANT_GREETING_TEXT,
  ASSISTANT_SEND_TEXT_MAX,
  assistantGreet,
  assistantHandlerFor,
  assistantSend,
  assistantSubscribe,
  assistantUnbind,
  assistantWsUrl,
  buildCreateFrame,
  buildCreateStatusFrame,
  buildInitFrame,
  buildPingFrame,
  buildRegisterFrame,
  buildSendFrame,
  buildUnbindFrame,
  classifyCreateResult,
  classifyCreateStatusResult,
  classifyInitResult,
  classifySendResult,
  classifyUnbindResult,
  currentAccount,
  extractInitPhase,
  isMakeCtxAgent,
  mapCtxAgent,
  readAssistantPhase,
  registerAssistantHandler,
  splitSendText,
  startAssistantService,
  stopAssistantService,
  type AssistantCtx,
  type AssistantMessage,
  type AssistantSendReceipt,
} from "./personal-assistant"

describe("assistantWsUrl（WS 地址：account 拼接 + 编码）", () => {
  test("普通 account 原样拼接（§7 改版地址：正式域名 + wss + 路径前缀）", () => {
    expect(assistantWsUrl("user01")).toBe("wss://octo.hdesign.huawei.com/octo-welink-assist/ws?account=user01")
  })

  test("特殊字符 encodeURIComponent", () => {
    expect(assistantWsUrl("a b")).toBe("wss://octo.hdesign.huawei.com/octo-welink-assist/ws?account=a%20b")
  })
})

describe("splitSendText（send 帧 text 拆分 ≤4000）", () => {
  test("短文本原样返回；空文本不产生空帧", () => {
    expect(splitSendText("hello")).toEqual(["hello"])
    expect(splitSendText("")).toEqual([])
  })

  test("超长文本按上限拆分，拼接无损", () => {
    const text = "a".repeat(9000)
    const chunks = splitSendText(text)
    expect(chunks.length).toBe(3)
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(ASSISTANT_SEND_TEXT_MAX)
    expect(chunks.join("")).toBe(text)
  })

  test("UTF-16 代理对不在中间截断（emoji / 扩展字符无乱码）", () => {
    const emoji = "😀".repeat(2001) // length = 4002
    const chunks = splitSendText(emoji)
    for (const chunk of chunks) expect(chunk.length % 2).toBe(0)
    expect(chunks.join("")).toBe(emoji)
  })

  test("自定义上限拆分", () => {
    expect(splitSendText("abcdef", 4)).toEqual(["abcd", "ef"])
  })
})

describe("帧构造（上行 action 帧）", () => {
  test("init 帧：action + account + mac", () => {
    expect(buildInitFrame("user01", "01:23:45:67:89:ab")).toEqual({
      action: "init",
      account: "user01",
      mac: "01:23:45:67:89:ab",
    })
  })

  test("send 帧：action + account + ctx 原样 + text", () => {
    const ctx = { sessionId: "s1", sessionTitle: "落地页", agent: "octo_make", project: "P", version: "V1", folder: "/d" }
    expect(buildSendFrame("user01", ctx, "回复文本")).toEqual({
      action: "send",
      account: "user01",
      ctx,
      text: "回复文本",
    })
  })

  test("ping 帧", () => {
    expect(buildPingFrame()).toEqual({ action: "ping" })
  })
})

describe("classifyInitResult（init_result 分类）", () => {
  test("ready / pending(webUrl) / expired", () => {
    expect(classifyInitResult({ type: "init_result", status: "ready", assistant: "a1" })).toEqual({ kind: "ready" })
    expect(classifyInitResult({ type: "init_result", status: "pending", webUrl: "https://auth/x" })).toEqual({
      kind: "pending",
      webUrl: "https://auth/x",
    })
    expect(classifyInitResult({ type: "init_result", status: "expired" })).toEqual({ kind: "expired" })
  })

  test("error 帧优先于 status（INVALID_PARAMS / 502 等错误码透出）", () => {
    expect(classifyInitResult({ type: "init_result", error: "INVALID_PARAMS", msg: "缺少account或mac" })).toEqual({
      kind: "error",
      error: "INVALID_PARAMS",
      msg: "缺少account或mac",
    })
    expect(classifyInitResult({ type: "init_result", error: "502" })).toEqual({ kind: "error", error: "502", msg: "" })
  })

  test("pending 无 webUrl → webUrl 空串（调用方判定不开浏览器）", () => {
    expect(classifyInitResult({ type: "init_result", status: "pending" })).toEqual({ kind: "pending", webUrl: "" })
  })

  test("非 init_result / 未定义 status / 畸形帧 → unknown", () => {
    expect(classifyInitResult({ type: "message", text: "x" })).toEqual({ kind: "unknown" })
    expect(classifyInitResult({ type: "init_result", status: "whatever" })).toEqual({ kind: "unknown" })
    expect(classifyInitResult(null)).toEqual({ kind: "unknown" })
  })
})

describe("classifySendResult（send_result 分类）", () => {
  test("code 200（字符串/数字形态）→ ok", () => {
    expect(classifySendResult({ type: "send_result", code: "200" })).toEqual({ kind: "ok" })
    expect(classifySendResult({ type: "send_result", code: 200 })).toEqual({ kind: "ok" })
  })

  test("错误码透出（TEXT_TOO_LONG / ASSISTANT_NOT_CONNECTED / UNKNOWN / 502 等）", () => {
    expect(classifySendResult({ type: "send_result", error: "TEXT_TOO_LONG", msg: "text超过4000" })).toEqual({
      kind: "error",
      error: "TEXT_TOO_LONG",
      msg: "text超过4000",
    })
    expect(classifySendResult({ type: "send_result", error: "UNKNOWN" })).toEqual({ kind: "error", error: "UNKNOWN", msg: "" })
  })

  test("非 send_result / 无 code 无 error → unknown（忽略，挂起超时兜底）", () => {
    expect(classifySendResult({ type: "pong" })).toEqual({ kind: "unknown" })
    expect(classifySendResult({ type: "send_result" })).toEqual({ kind: "unknown" })
    expect(classifySendResult(undefined)).toEqual({ kind: "unknown" })
  })
})

describe("currentAccount（localStorage.userInfo.account 读取）", () => {
  test("缺失/非法 JSON/非字符串 → 空串", () => {
    localStorage.removeItem("userInfo")
    expect(currentAccount()).toBe("")
    localStorage.setItem("userInfo", "{not json")
    expect(currentAccount()).toBe("")
    localStorage.setItem("userInfo", JSON.stringify({ userId: 1 }))
    expect(currentAccount()).toBe("")
  })

  test("正常读取", () => {
    localStorage.setItem("userInfo", JSON.stringify({ account: "user01", userId: 1 }))
    expect(currentAccount()).toBe("user01")
    localStorage.removeItem("userInfo")
  })
})

describe("§7 连接状态机协议（create / register / phase）", () => {
  test("create / create_status / register 帧构造", () => {
    expect(buildCreateFrame("user01", "01:23:45:67:89:ab")).toEqual({
      action: "create",
      account: "user01",
      mac: "01:23:45:67:89:ab",
    })
    expect(buildCreateStatusFrame("user01")).toEqual({ action: "create_status", account: "user01" })
    expect(buildRegisterFrame("user01")).toEqual({ action: "register", account: "user01" })
  })

  test("extractInitPhase：三态透出；缺失/非法 → undefined", () => {
    expect(extractInitPhase({ type: "init_result", status: "pending", phase: "CREATE_PENDING" })).toBe("CREATE_PENDING")
    expect(extractInitPhase({ type: "init_result", phase: "ACTIVATE_PENDING" })).toBe("ACTIVATE_PENDING")
    expect(extractInitPhase({ type: "init_result", status: "ready", phase: "ACTIVE" })).toBe("ACTIVE")
    expect(extractInitPhase({ type: "init_result", status: "ready" })).toBeUndefined()
    expect(extractInitPhase({ type: "init_result", phase: "WHATEVER" })).toBeUndefined()
    expect(extractInitPhase(null)).toBeUndefined()
  })

  test("classifyCreateResult：pcUrl/expireTime/qrcodeDataUrl 透出；字段缺失/非 create_result → undefined", () => {
    expect(
      classifyCreateResult({ type: "create_result", pcUrl: "https://x", expireTime: 173000000, qrcodeDataUrl: "data:image/png;base64,abc" }),
    ).toEqual({ pcUrl: "https://x", expireTime: 173000000, qrcodeDataUrl: "data:image/png;base64,abc" })
    // 字段类型容错：缺失数字/字符串按 0/"" 收
    expect(classifyCreateResult({ type: "create_result", pcUrl: "https://x" })).toEqual({
      pcUrl: "https://x",
      expireTime: 0,
      qrcodeDataUrl: "",
    })
    // pcUrl 与二维码全缺 → undefined（状态区保持旧数据）
    expect(classifyCreateResult({ type: "create_result" })).toBeUndefined()
    expect(classifyCreateResult({ type: "init_result", pcUrl: "https://x" })).toBeUndefined()
    expect(classifyCreateResult(undefined)).toBeUndefined()
  })

  test("classifyCreateStatusResult：0/1 继续、2 成功、3 出错、expired/error 关开关、其余 unknown", () => {
    expect(classifyCreateStatusResult({ type: "create_status_result", status: 0 })).toEqual({ kind: "processing" })
    expect(classifyCreateStatusResult({ type: "create_status_result", status: 1 })).toEqual({ kind: "processing" })
    expect(classifyCreateStatusResult({ type: "create_status_result", status: 2 })).toEqual({ kind: "success" })
    expect(classifyCreateStatusResult({ type: "create_status_result", status: 3 })).toEqual({
      kind: "error",
      error: "CREATE_STATUS_3",
    })
    expect(classifyCreateStatusResult({ type: "create_status_result", status: 2, expired: true })).toEqual({ kind: "expired" })
    expect(classifyCreateStatusResult({ type: "create_status_result", error: "NO_CREATE_SESSION" })).toEqual({
      kind: "error",
      error: "NO_CREATE_SESSION",
    })
    expect(classifyCreateStatusResult({ type: "create_status_result", status: 9 })).toEqual({ kind: "unknown" })
    expect(classifyCreateStatusResult({ type: "message" })).toEqual({ kind: "unknown" })
    expect(classifyCreateStatusResult(null)).toEqual({ kind: "unknown" })
  })

  test("欢迎语文本固定（「在WeLink中给我发送消息」按钮）", () => {
    expect(ASSISTANT_GREETING_TEXT).toBe("您好！我是Octo Agent, 随时可以开始对话哦~")
  })

  test("unbind 帧构造（仅 action，不带 account——需求契约）", () => {
    expect(buildUnbindFrame()).toEqual({ action: "unbind" })
  })

  test("mapCtxAgent：octo_make/octo_design → Design（需求方契约演进），其余透传", () => {
    expect(mapCtxAgent("octo_make")).toBe("Design")
    expect(mapCtxAgent("octo_design")).toBe("Design")
    expect(mapCtxAgent("Design")).toBe("Design")
    expect(mapCtxAgent("octo_insight")).toBe("octo_insight")
    expect(mapCtxAgent("")).toBe("")
  })

  test("isMakeCtxAgent：回声兼容三值（Design/octo_make/octo_design），其余 false", () => {
    expect(isMakeCtxAgent("Design")).toBe(true)
    expect(isMakeCtxAgent("octo_make")).toBe(true)
    expect(isMakeCtxAgent("octo_design")).toBe(true)
    expect(isMakeCtxAgent("octo_insight")).toBe(false)
    expect(isMakeCtxAgent("")).toBe(false)
  })

  test("classifyUnbindResult：当且仅当 ok===true 成功；非 unbind_result/畸形 → undefined", () => {
    expect(classifyUnbindResult({ type: "unbind_result", ok: true, msg: "" })).toEqual({ ok: true, msg: "" })
    expect(classifyUnbindResult({ type: "unbind_result", ok: false, msg: "服务繁忙" })).toEqual({ ok: false, msg: "服务繁忙" })
    expect(classifyUnbindResult({ type: "unbind_result", ok: undefined, msg: "x" })).toEqual({ ok: false, msg: "x" })
    expect(classifyUnbindResult({ type: "unbind_result" })).toEqual({ ok: false, msg: "" })
    expect(classifyUnbindResult({ type: "init_result", ok: true })).toBeUndefined()
    expect(classifyUnbindResult(null)).toBeUndefined()
  })
})

describe("assistantSend §8 公共接口（ctx 必校验 + 拒绝原因返回值）", () => {
  const validCtx = { sessionId: "s1", sessionTitle: "落地页", agent: "octo_make" }

  test("sessionId / sessionTitle / agent 任一为空 → 拒绝,reason=invalid_ctx", () => {
    expect(assistantSend({ ...validCtx, sessionId: "" }, "text")).toEqual({ accepted: false, reason: "invalid_ctx" })
    expect(assistantSend({ ...validCtx, sessionTitle: "" }, "text")).toEqual({ accepted: false, reason: "invalid_ctx" })
    expect(assistantSend({ ...validCtx, agent: "" }, "text")).toEqual({ accepted: false, reason: "invalid_ctx" })
  })

  test("ctx 合法但服务未运行 → 拒绝,reason=not_running（开关关/未登录/非桌面/启动窗口）", () => {
    expect(assistantSend(validCtx, "text")).toEqual({ accepted: false, reason: "not_running" })
  })

  test("project/version/folder 可选（未选项目/版本时不触发 invalid_ctx 拦截）", () => {
    // 服务未运行 → not_running；若可选字段缺失被误判为 ctx 无效会得到 invalid_ctx——
    // 此用例保证可选字段缺失不改变拒绝原因
    expect(assistantSend({ sessionId: "s1", sessionTitle: "t", agent: "octo_make" }, "text")).toEqual({
      accepted: false,
      reason: "not_running",
    })
  })

  test("自定义字段开放（索引签名）：任意键值不触发 invalid_ctx（需求方契约「自定义上下文参数」）", () => {
    expect(
      assistantSend({ ...validCtx, myTag: "order-42", nested: { a: 1 } }, "text"),
    ).toEqual({ accepted: false, reason: "not_running" })
  })

  test("ctx 序列化超 2000 字符 → 本地拒绝 invalid_ctx（服务端 INVALID_PARAMS 口径预校验）", () => {
    expect(assistantSend({ ...validCtx, blob: "x".repeat(2000) }, "text")).toEqual({
      accepted: false,
      reason: "invalid_ctx",
    })
  })

  test("ctx 不可序列化（循环引用）→ invalid_ctx", () => {
    const bad: AssistantCtx = { ...validCtx }
    bad.self = bad
    expect(assistantSend(bad, "text")).toEqual({ accepted: false, reason: "invalid_ctx" })
  })
})

// ── 集成用例：socketFactory 注入 FakeSocket（模块既有测试注入点，真实事件流非 mock） ──

/** 最小 WS 假体：EventTarget 事件流 + 帧记录，readyState 对齐 WebSocket 常量 */
class FakeSocket extends EventTarget {
  readyState = 0
  sentFrames: Record<string, unknown>[] = []
  open() {
    this.readyState = WebSocket.OPEN
    this.dispatchEvent(new Event("open"))
  }
  receive(frame: Record<string, unknown>) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }))
  }
  send(data: string) {
    this.sentFrames.push(JSON.parse(data) as Record<string, unknown>)
  }
  close() {
    this.readyState = 3
    this.dispatchEvent(new Event("close"))
  }
}

describe("assistantSend ctx.ip 注入（需求 §send ctx：机器属性连接层补齐）", () => {
  const ctxOf = () => ({ sessionId: "s1", sessionTitle: "t", agent: "octo_make" })
  const startWith = (ip?: string) => {
    const socket = new FakeSocket()
    startAssistantService({
      account: "user01",
      mac: "01:23:45:67:89:ab",
      ...(ip !== undefined ? { ip } : {}),
      openWebUrl: () => {},
      onFatalError: () => {},
      onMessage: () => {},
      socketFactory: (() => socket) as unknown as (url: string) => WebSocket,
    })
    socket.open()
    socket.receive({ type: "init_result", status: "ready" })
    return socket
  }
  const sentCtxs = (socket: FakeSocket) =>
    socket.sentFrames.filter((f) => f.action === "send").map((f) => f.ctx)

  test("opts.ip → 帧 ctx 自动带 ip（域侧 ctx 零改动）", () => {
    const socket = startWith("10.1.2.3")
    expect(assistantSend(ctxOf(), "hi")).toEqual({ accepted: true })
    expect(sentCtxs(socket)).toEqual([{ ...ctxOf(), ip: "10.1.2.3" }])
    stopAssistantService()
  })

  test("opts 无 ip → 注入空串兜底（字段恒在）", () => {
    const socket = startWith(undefined)
    expect(assistantSend(ctxOf(), "hi")).toEqual({ accepted: true })
    expect(sentCtxs(socket)).toEqual([{ ...ctxOf(), ip: "" }])
    stopAssistantService()
  })

  test("发送方显式 ctx.ip → 尊重不覆盖", () => {
    const socket = startWith("10.1.2.3")
    expect(assistantSend({ ...ctxOf(), ip: "192.168.0.9" }, "hi")).toEqual({ accepted: true })
    expect(sentCtxs(socket)).toEqual([{ ...ctxOf(), ip: "192.168.0.9" }])
    stopAssistantService()
  })
})

describe("assistantSubscribe / send 回执（集成用例）", () => {
  const start = (socket: FakeSocket) =>
    startAssistantService({
      account: "user01",
      mac: "01:23:45:67:89:ab",
      openWebUrl: () => {},
      onFatalError: () => {},
      onMessage: () => {},
      // 客户端只消费 addEventListener/send/close/readyState,FakeSocket 结构等价;
      // 类型上收窄 cast 到 WebSocket 签名(仅测试注入点使用)
      socketFactory: (() => socket) as unknown as (url: string) => WebSocket,
    })
  const activate = (socket: FakeSocket) => {
    socket.open()
    socket.receive({ type: "init_result", status: "ready" })
  }

  test("订阅收 message 帧（timestamp 透传）+ 同回调去重 + 解绑", () => {
    const socket = new FakeSocket()
    start(socket)
    activate(socket)
    const got: AssistantMessage[] = []
    const onMessage = (m: AssistantMessage) => got.push(m)
    const unbind = assistantSubscribe("s1", onMessage)
    assistantSubscribe("s1", onMessage) // 同回调去重：仍只收一次
    socket.receive({ type: "message", text: "你好", ctx: { sessionId: "s1" }, timestamp: "2026-12-15T10:00:00.000Z" })
    expect(got).toEqual([{ text: "你好", ctx: { sessionId: "s1" }, timestamp: "2026-12-15T10:00:00.000Z" }])
    unbind()
    socket.receive({ type: "message", text: "再见", ctx: { sessionId: "s1" } })
    expect(got.length).toBe(1)
    stopAssistantService()
  })

  test("订阅注册表跨 stop → start 存活（第三方全局订阅自救约定）", () => {
    const socket1 = new FakeSocket()
    start(socket1)
    const got: AssistantMessage[] = []
    const unbind = assistantSubscribe("s1", (m) => got.push(m))
    socket1.receive({ type: "message", text: "第一次", ctx: { sessionId: "s1" } })
    expect(got.length).toBe(1)
    stopAssistantService()
    const socket2 = new FakeSocket()
    start(socket2)
    activate(socket2)
    socket2.receive({ type: "message", text: "重启后", ctx: { sessionId: "s1" } })
    expect(got.map((m) => m.text)).toEqual(["第一次", "重启后"])
    unbind()
    stopAssistantService()
  })

  test("缺 ctx 桶：sessionId \"\" 的订阅收到无 sessionId 消息（欢迎语回声）", () => {
    const socket = new FakeSocket()
    start(socket)
    activate(socket)
    const got: AssistantMessage[] = []
    const unbind = assistantSubscribe("", (m) => got.push(m))
    socket.receive({ type: "message", text: "欢迎语回声", ctx: {} })
    expect(got.map((m) => m.text)).toEqual(["欢迎语回声"])
    unbind()
    stopAssistantService()
  })

  test("assistantSend 回执：send_result 200 → ok；错误码 → error/msg 透传", () => {
    const socket = new FakeSocket()
    start(socket)
    activate(socket)
    const receipts: AssistantSendReceipt[] = []
    const ctx = { sessionId: "s1", sessionTitle: "落地页", agent: "octo_make" }
    expect(assistantSend(ctx, "回复文本", (r) => receipts.push(r))).toEqual({ accepted: true })
    expect(socket.sentFrames.at(-1)?.action).toBe("send")
    socket.receive({ type: "send_result", code: "200" })
    expect(receipts).toEqual([{ ok: true }])
    assistantSend(ctx, "第二条", (r) => receipts.push(r))
    socket.receive({ type: "send_result", error: "ASSISTANT_NOT_CONNECTED", msg: "助手不在线" })
    expect(receipts).toEqual([{ ok: true }, { ok: false, error: "ASSISTANT_NOT_CONNECTED", msg: "助手不在线" }])
    stopAssistantService()
  })

  test("assistantGreet：ACTIVE 后发送欢迎语（ctx sessionId 置空 → 回声走新建 session 分支；agent 出站映射 Design）", () => {
    const socket = new FakeSocket()
    start(socket)
    activate(socket)
    expect(assistantGreet()).toBe(true)
    const last = socket.sentFrames.at(-1)
    expect(last?.action).toBe("send")
    expect(last?.text).toBe(ASSISTANT_GREETING_TEXT)
    expect((last?.ctx as Record<string, unknown> | undefined)?.sessionId).toBe("")
    expect((last?.ctx as Record<string, unknown> | undefined)?.agent).toBe("Design")
    stopAssistantService()
  })

  test("assistantUnbind：发 unbind 帧；失败/成功回调；成功后服务端推 CREATE_PENDING → phase 回退 + ready 复位", () => {
    const socket = new FakeSocket()
    const results: Array<{ ok: boolean; msg: string }> = []
    startAssistantService({
      account: "user01",
      mac: "01:23:45:67:89:ab",
      openWebUrl: () => {},
      onFatalError: () => {},
      onMessage: () => {},
      onUnbindResult: (ok, msg) => results.push({ ok, msg }),
      socketFactory: (() => socket) as unknown as (url: string) => WebSocket,
    })
    activate(socket)
    expect(readAssistantPhase()).toBe("ACTIVE")
    expect(assistantUnbind()).toBe(true)
    expect(socket.sentFrames.at(-1)).toEqual({ action: "unbind" })
    socket.receive({ type: "unbind_result", ok: false, msg: "服务繁忙" })
    expect(results).toEqual([{ ok: false, msg: "服务繁忙" }])
    expect(readAssistantPhase()).toBe("ACTIVE")
    socket.receive({ type: "unbind_result", ok: true })
    expect(results).toEqual([{ ok: false, msg: "服务繁忙" }, { ok: true, msg: "" }])
    expect(readAssistantPhase()).toBe("ACTIVE")
    socket.receive({ type: "init_result", phase: "CREATE_PENDING" })
    expect(readAssistantPhase()).toBe("CREATE_PENDING")
    expect(assistantSend({ sessionId: "s1", sessionTitle: "t", agent: "octo_make" }, "queued text")).toEqual({ accepted: true })
    expect(socket.sentFrames.filter((f) => f.action === "send").length).toBe(0)
    stopAssistantService()
  })
})

describe("registerAssistantHandler（agent 级分发注册表：独占 + 多值 + unreg）", () => {
  // 注册表是模块级单例——用例间必须 unreg 清场，防泄漏到其他用例
  const handlerA = () => {}
  const handlerB = () => {}

  test("注册成功返回 unreg 函数，查表命中", () => {
    const unreg = registerAssistantHandler("octo_insight", handlerA)
    expect(typeof unreg).toBe("function")
    expect(assistantHandlerFor("octo_insight")).toBe(handlerA)
    if (typeof unreg === "function") unreg()
    expect(assistantHandlerFor("octo_insight")).toBeUndefined()
  })

  test("独占：同 agent 二次注册拒绝（返回 false，原 handler 不被覆盖）", () => {
    const unreg = registerAssistantHandler("octo_insight", handlerA)
    expect(registerAssistantHandler("octo_insight", handlerB)).toBe(false)
    expect(assistantHandlerFor("octo_insight")).toBe(handlerA)
    if (typeof unreg === "function") unreg()
  })

  test("多值注册（Make 域历史兼容键）；部分键被占 → 整组拒绝、无残留", () => {
    const keep = registerAssistantHandler("Design", handlerA)
    expect(registerAssistantHandler(["Design", "octo_make", "octo_design"], handlerB)).toBe(false)
    expect(assistantHandlerFor("Design")).toBe(handlerA)
    expect(assistantHandlerFor("octo_make")).toBeUndefined()
    if (typeof keep === "function") keep()

    const multi = registerAssistantHandler(["Design", "octo_make", "octo_design"], handlerB)
    expect(typeof multi).toBe("function")
    expect(assistantHandlerFor("octo_design")).toBe(handlerB)
    if (typeof multi === "function") multi()
    expect(assistantHandlerFor("Design")).toBeUndefined()
  })

  test("unreg 身份校验：只清自己注册的条目（不误清他人的所有权）", () => {
    const first = registerAssistantHandler("octo_insight", handlerA)
    const second = registerAssistantHandler("octo_insight", handlerB)
    expect(second).toBe(false) // 独占拒绝，second 无 unreg 权
    if (typeof first === "function") first() // 只有注册成功者能清
    const again = registerAssistantHandler("octo_insight", handlerB)
    expect(typeof again).toBe("function")
    if (typeof again === "function") again()
  })

  test("非函数 handler 拒绝（返回 false）", () => {
    expect(registerAssistantHandler("x", undefined as unknown as () => void)).toBe(false)
    expect(assistantHandlerFor("x")).toBeUndefined()
  })

  test("未注册 agent 查表 miss（Runner 走默认丢弃路径）", () => {
    expect(assistantHandlerFor("unknown-agent")).toBeUndefined()
  })
})

describe("welinkLog 帧日志缓冲（无开关常开、FIFO 1000、new Date 时间戳）", () => {
  const buffer = () => (globalThis as Record<string, unknown>).__welinkLog as Array<{ time: string; tag: string; frame: Record<string, unknown> }>
  const reset = () => { delete (globalThis as Record<string, unknown>).__welinkLog }

  test("默认即捕获：入站 message 帧 tag← / 出站 send 帧 tag→，time 为 ISO 时间戳", () => {
    reset()
    const socket = new FakeSocket()
    startAssistantService({
      account: "user01",
      mac: "01:23:45:67:89:ab",
      openWebUrl: () => {},
      onFatalError: () => {},
      onMessage: () => {},
      socketFactory: (() => socket) as unknown as (url: string) => WebSocket,
    })
    socket.open()
    socket.receive({ type: "init_result", status: "ready" })
    expect(assistantSend({ sessionId: "s1", sessionTitle: "t", agent: "octo_make" }, "hi")).toEqual({ accepted: true })
    socket.receive({ type: "message", text: "你好", ctx: { sessionId: "s1" } })
    const entries = buffer()
    expect(entries.length).toBe(2)
    // 出站在前（pumpOutbound 即时发）、入站在后
    expect(entries[0].tag).toBe("→")
    expect(entries[0].frame).toEqual({ action: "send", account: "user01", ctx: { sessionId: "s1", sessionTitle: "t", agent: "octo_make", ip: "" }, text: "hi" })
    expect(entries[1].tag).toBe("←")
    expect(entries[1].frame).toEqual({ type: "message", text: "你好", ctx: { sessionId: "s1" } })
    for (const e of entries) expect(Number.isNaN(Date.parse(e.time))).toBe(false) // new Date() 可解析
    stopAssistantService()
    reset()
  })

  test("FIFO 上限 1000：第 1001 条起丢最旧，缓冲恒为最近 1000 条", () => {
    reset()
    const socket = new FakeSocket()
    startAssistantService({
      account: "user01",
      mac: "01:23:45:67:89:ab",
      openWebUrl: () => {},
      onFatalError: () => {},
      onMessage: () => {},
      socketFactory: (() => socket) as unknown as (url: string) => WebSocket,
    })
    socket.open()
    socket.receive({ type: "init_result", status: "ready" })
    for (let i = 0; i < 1001; i++) socket.receive({ type: "message", text: `msg-${i}`, ctx: { sessionId: "s1" } })
    const entries = buffer()
    expect(entries.length).toBe(1000)
    expect(entries[0].frame.text).toBe("msg-1") // 最旧（msg-0）被丢
    expect(entries[999].frame.text).toBe("msg-1000")
    stopAssistantService()
    reset()
  })

  test("置新数组即清空：__welinkLog = [] 后下一条帧继续写入新数组", () => {
    reset()
    const socket = new FakeSocket()
    startAssistantService({
      account: "user01",
      mac: "01:23:45:67:89:ab",
      openWebUrl: () => {},
      onFatalError: () => {},
      onMessage: () => {},
      socketFactory: (() => socket) as unknown as (url: string) => WebSocket,
    })
    socket.open()
    socket.receive({ type: "init_result", status: "ready" })
    socket.receive({ type: "message", text: "a", ctx: {} })
    expect(buffer().length).toBe(1)
    ;(globalThis as Record<string, unknown>).__welinkLog = []
    socket.receive({ type: "message", text: "b", ctx: {} })
    const entries = buffer()
    expect(entries.length).toBe(1)
    expect(entries[0].frame.text).toBe("b")
    stopAssistantService()
    reset()
  })
})
