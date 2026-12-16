import { describe, expect, test } from "bun:test"
import { Session as SessionNs } from "@/session/session"
import { MessageV2 } from "@/session/message-v2"
import { MessageID } from "@/session/schema"
import { WithInstance } from "@/project/with-instance"
import { AppRuntime } from "@/effect/app-runtime"
import { tmpdir } from "../fixture/fixture"
import * as Log from "@opencode-ai/core/util/log"
import { Config } from "@/config/config"
import { Skill } from "@/skill"
import { Command } from "@/command"

void Log.init({ print: false })

const create = (input?: SessionNs.CreateInput) =>
  AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.create(input)))

const updateMessage = (msg: MessageV2.Info) =>
  AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.updateMessage(msg)))

const list = (input: SessionNs.ListInput, trace?: { traceId?: string }) =>
  AppRuntime.runPromise(SessionNs.Service.use((svc) => svc.list(input, trace)))

describe("perf log file visibility", () => {
  test("writes session and message stage timings at INFO", async () => {
    const sessionTrace = `trace-session-${crypto.randomUUID()}`
    const messageTrace = `trace-message-${crypto.randomUUID()}`
    await using tmp = await tmpdir()
    await WithInstance.provide({
      directory: tmp.path,
      fn: async () => {
        const info = await create({ title: "perf-log" })
        await updateMessage({
          id: MessageID.ascending(),
          sessionID: info.id,
          role: "user",
          time: { created: Date.now() },
          agent: "user",
          model: { providerID: "test", modelID: "test" },
          tools: {},
          mode: "",
        } as unknown as MessageV2.Info)

        await list({ roots: true, limit: 10 }, { traceId: sessionTrace })
        MessageV2.page({ sessionID: info.id, limit: 10, traceId: messageTrace })
        await AppRuntime.runPromise(Config.Service.use((svc) => svc.get()))
        await AppRuntime.runPromise(Skill.Service.use((svc) => svc.refresh()))
        await AppRuntime.runPromise(Skill.Service.use((svc) => svc.all()))
        await AppRuntime.runPromise(Command.Service.use((svc) => svc.refresh()))
        await AppRuntime.runPromise(Command.Service.use((svc) => svc.list()))
      },
    })

    // Log writes through an async stream; give it a moment to reach the file.
    await new Promise((resolve) => setTimeout(resolve, 150))
    const text = await Bun.file(Log.file()).text()

    expect(text).toContain("[OCTO-PERF][HTTP][session] event=query.complete")
    expect(text).toContain(sessionTrace)
    expect(text).toContain("[OCTO-PERF][HTTP][message] event=db.complete")
    expect(text).toContain("[OCTO-PERF][HTTP][message] event=hydrate.complete")
    expect(text).toContain(messageTrace)
    expect(text).toContain("[OCTO-PERF][CONFIG]")
    expect(text).toContain("[OCTO-PERF][SKILL] event=refresh.complete")
    expect(text).toContain("[OCTO-PERF][COMMAND] event=refresh.complete")
  })
})
