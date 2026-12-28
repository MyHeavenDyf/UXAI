import { describe, expect, test } from "bun:test"
import path from "path"
import { Session as SessionNs } from "@/session/session"
import { Bus } from "../../src/bus"
import * as Log from "@opencode-ai/core/util/log"
import { Instance } from "../../src/project/instance"
import { WithInstance } from "../../src/project/with-instance"
import { MessageV2 } from "../../src/session/message-v2"
import { MessageID, PartID, type SessionID } from "../../src/session/schema"
import { AppRuntime } from "../../src/effect/app-runtime"
import { tmpdir } from "../fixture/fixture"

const projectRoot = path.join(__dirname, "../..")
void Log.init({ print: false })

function create(input?: SessionNs.CreateInput) {
  return AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.create(input)))
}

function get(id: SessionID) {
  return AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.get(id)))
}

function remove(id: SessionID) {
  return AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.remove(id)))
}

function updateMessage<T extends MessageV2.Info>(msg: T) {
  return AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.updateMessage(msg)))
}

function updatePart<T extends MessageV2.Part>(part: T) {
  return AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.updatePart(part)))
}

function touch(id: SessionID) {
  return AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.touch(id)))
}

function setSortOrder(id: SessionID, sortOrder: number) {
  return AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.setSortOrder({ sessionID: id, sortOrder })))
}

function setPinned(id: SessionID, pinned: boolean) {
  return AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.setPinned({ sessionID: id, pinned })))
}

describe("session.created event", () => {
  test("should emit session.created event when session is created", async () => {
    await WithInstance.provide({
      directory: projectRoot,
      fn: async () => {
        let eventReceived = false
        let receivedInfo: SessionNs.Info | undefined

        const unsub = Bus.subscribe(SessionNs.Event.Created, (event) => {
          eventReceived = true
          receivedInfo = event.properties.info as SessionNs.Info
        })

        const info = await create({})
        await new Promise((resolve) => setTimeout(resolve, 100))
        unsub()

        expect(eventReceived).toBe(true)
        expect(receivedInfo).toBeDefined()
        expect(receivedInfo?.id).toBe(info.id)
        expect(receivedInfo?.projectID).toBe(info.projectID)
        expect(receivedInfo?.directory).toBe(info.directory)
        expect(receivedInfo?.path).toBe(info.path)
        expect(receivedInfo?.title).toBe(info.title)

        await remove(info.id)
      },
    })
  })

  test("session.created is emitted on create without the redundant legacy session.updated", async () => {
    await WithInstance.provide({
      directory: projectRoot,
      fn: async () => {
        const events: string[] = []

        const unsubCreated = Bus.subscribe(SessionNs.Event.Created, () => {
          events.push("created")
        })

        const unsubUpdated = Bus.subscribe(SessionNs.Event.Updated, () => {
          events.push("updated")
        })

        const info = await create({})
        await new Promise((resolve) => setTimeout(resolve, 100))
        unsubCreated()
        unsubUpdated()

        // 同步事件总线发 session.created;legacy 双发布已砍——create 不再补发
        // session.updated(标题/状态等更新路径的 session.updated 不受影响)。
        expect(events).toEqual(["created"])

        await remove(info.id)
      },
    })
  })
})

describe("step-finish token propagation via Bus event", () => {
  test(
    "non-zero tokens propagate through PartUpdated event",
    async () => {
      await WithInstance.provide({
        directory: projectRoot,
        fn: async () => {
          const info = await create({})

          const messageID = MessageID.ascending()
          await updateMessage({
            id: messageID,
            sessionID: info.id,
            role: "user",
            time: { created: Date.now() },
            agent: "user",
            model: { providerID: "test", modelID: "test" },
            tools: {},
            mode: "",
          } as unknown as MessageV2.Info)

          // Bus subscribers receive readonly Schema.Type payloads; `MessageV2.Part`
          // is the mutable domain type. Cast bridges the two — safe because the
          // test only reads the value afterwards.
          let received: MessageV2.Part | undefined
          const unsub = Bus.subscribe(MessageV2.Event.PartUpdated, (event) => {
            received = event.properties.part as MessageV2.Part
          })

          const tokens = {
            total: 1500,
            input: 500,
            output: 800,
            reasoning: 200,
            cache: { read: 100, write: 50 },
          }

          const partInput = {
            id: PartID.ascending(),
            messageID,
            sessionID: info.id,
            type: "step-finish" as const,
            reason: "stop",
            cost: 0.005,
            tokens,
          }

          await updatePart(partInput)
          await new Promise((resolve) => setTimeout(resolve, 100))

          expect(received).toBeDefined()
          expect(received!.type).toBe("step-finish")
          const finish = received as MessageV2.StepFinishPart
          expect(finish.tokens.input).toBe(500)
          expect(finish.tokens.output).toBe(800)
          expect(finish.tokens.reasoning).toBe(200)
          expect(finish.tokens.total).toBe(1500)
          expect(finish.tokens.cache.read).toBe(100)
          expect(finish.tokens.cache.write).toBe(50)
          expect(finish.cost).toBe(0.005)
          expect(received).not.toBe(partInput)

          unsub()
          await remove(info.id)
        },
      })
    },
    { timeout: 30000 },
  )
})

describe("Session", () => {
  test("remove works without an instance", async () => {
    await using tmp = await tmpdir({ git: true })

    const info = await WithInstance.provide({
      directory: tmp.path,
      fn: () => create({ title: "remove-without-instance" }),
    })

    await expect(async () => {
      await remove(info.id)
    }).not.toThrow()

    let missing = false
    await get(info.id).catch(() => {
      missing = true
    })

    expect(missing).toBe(true)
  })
})

// 侧栏「最近」按 (sort_order asc, time_updated desc) 排序:手动拖拽给会话写入
// 0..N 的具体 sort_order 后,仅 bump time 永远追不上去(比较器先比 sort_order,
// 时间只在并列时参与)。touch 因此同时归零 sort_order,让被 touch 的会话回到
// "活跃层"(与 sort_order=0 并列、靠更新的时间取胜);未被 touch 的手动排序不动。
describe("Session.touch", () => {
  test("resets a manually-reordered sort_order back to the top tier", async () => {
    await using tmp = await tmpdir({ git: true })

    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const info = await create({ title: "touch-resets-sort-order" })
        await setSortOrder(info.id, 7)
        const before = await get(info.id)
        expect(before.sort_order).toBe(7)
        // 保证 touch 的 Date.now() 严格晚于 setSortOrder 触发的 $onUpdate(时钟粒度兜底)
        await new Promise((resolve) => setTimeout(resolve, 25))

        await touch(info.id)

        const after = await get(info.id)
        expect(after.sort_order).toBe(0)
        expect(after.time.updated).toBeGreaterThan(before.time.updated)
      },
    })
  }, 30000)

  test("keeps a pinned session's manual slot", async () => {
    await using tmp = await tmpdir({ git: true })

    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const info = await create({ title: "touch-keeps-pinned-slot" })
        await setSortOrder(info.id, 3)
        await setPinned(info.id, true)
        const before = await get(info.id)
        expect(before.sort_order).toBe(3)
        expect(before.pinned).toBe(true)
        await new Promise((resolve) => setTimeout(resolve, 25))

        await touch(info.id)

        const after = await get(info.id)
        // 置顶区的顺序由 pinned 域自管,发消息不得打乱置顶槽位
        expect(after.sort_order).toBe(3)
        expect(after.time.updated).toBeGreaterThan(before.time.updated)
      },
    })
  }, 30000)
})
