import { describe, expect, test } from "bun:test"
import { runChildSession } from "./run-child-session"

const modelKey = { providerID: "provider", modelID: "model" }
const base = {
  agent: "proto_test",
  prompt: "hello",
  directory: "/tmp",
  parentSessionID: "root-session",
  modelKey,
}

describe("runChildSession cancellation", () => {
  test("does not create a child session when the workflow is already cancelled", async () => {
    const controller = new AbortController()
    controller.abort()
    let created = 0
    let prompted = 0

    await expect(
      runChildSession({
        ...base,
        signal: controller.signal,
        client: {
          session: {
            create: async () => {
              created++
              return { data: { id: "child" } }
            },
            promptAsync: async () => {
              prompted++
            },
          },
        },
      }),
    ).rejects.toThrow("aborted")

    expect(created).toBe(0)
    expect(prompted).toBe(0)
  })

  test("does not send the prompt when cancelled during child session creation", async () => {
    const controller = new AbortController()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let created = 0
    let prompted = 0
    let announced = 0

    const pending = runChildSession({
      ...base,
      signal: controller.signal,
      onSessionCreated: () => {
        announced++
      },
      client: {
        session: {
          create: async () => {
            created++
            await gate
            return { data: { id: "child" } }
          },
          promptAsync: async () => {
            prompted++
          },
        },
      },
    })
    controller.abort()
    release()

    await expect(pending).rejects.toThrow("aborted")
    expect(created).toBe(1)
    expect(announced).toBe(0)
    expect(prompted).toBe(0)
  })

  test("C03 does not send a prompt when cancelled during child session sync", async () => {
    const controller = new AbortController()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let prompted = 0
    let announced = 0

    const pending = runChildSession({
      ...base,
      signal: controller.signal,
      sync: {
        session: {
          sync: async () => {
            await gate
          },
        },
        data: { message: {}, part: {} },
      },
      onSessionCreated: () => {
        announced++
      },
      client: {
        session: {
          create: async () => ({ data: { id: "child" } }),
          promptAsync: async () => {
            prompted++
          },
        },
      },
    })
    controller.abort()
    release()

    await expect(pending).rejects.toThrow("aborted")
    expect(announced).toBe(0)
    expect(prompted).toBe(0)
  })

  test("C04/C05 compensates with abort after promptAsync returns when stopped while sending", async () => {
    const controller = new AbortController()
    let releasePrompt: () => void = () => {}
    const promptGate = new Promise<void>((resolve) => {
      releasePrompt = resolve
    })
    let promptStarted: () => void = () => {}
    const promptStartedGate = new Promise<void>((resolve) => {
      promptStarted = resolve
    })
    let releaseAbort: () => void = () => {}
    const abortGate = new Promise<void>((resolve) => {
      releaseAbort = resolve
    })
    let signalAbortStarted: () => void = () => {}
    const abortStarted = new Promise<void>((resolve) => {
      signalAbortStarted = resolve
    })
    const abortCalls: string[] = []
    let abortFinished = false
    let prompted = 0

    const pending = runChildSession({
      ...base,
      signal: controller.signal,
      sync: { data: { message: {}, part: {} } },
      client: {
        session: {
          create: async () => ({ data: { id: "child-old" } }),
          promptAsync: async () => {
            prompted++
            promptStarted()
            await promptGate
          },
          abort: async ({ sessionID }: { sessionID: string }) => {
            abortCalls.push(sessionID)
            signalAbortStarted()
            await abortGate
            abortFinished = true
            return { data: true }
          },
        },
      },
    })

    await promptStartedGate
    controller.abort()
    releasePrompt()
    await abortStarted

    expect(prompted).toBe(1)
    expect(abortCalls).toEqual(["child-old"])
    expect(abortFinished).toBe(false)

    releaseAbort()
    await expect(pending).rejects.toThrow("aborted")
    expect(abortFinished).toBe(true)
  })

  test("C06 the post-prompt check aborts the same child session when cancellation happens right after send", async () => {
    const controller = new AbortController()
    const abortCalls: string[] = []
    let prompted = 0

    const pending = runChildSession({
      ...base,
      signal: controller.signal,
      sync: { data: { message: {}, part: {} } },
      client: {
        session: {
          create: async () => ({ data: { id: "child-immediate" } }),
          promptAsync: async () => {
            prompted++
            controller.abort()
          },
          abort: async ({ sessionID }: { sessionID: string }) => {
            abortCalls.push(sessionID)
            return { data: true }
          },
        },
      },
    })

    await expect(pending).rejects.toThrow("aborted")
    expect(prompted).toBe(1)
    expect(abortCalls).toEqual(["child-immediate"])
  })

  test("C09 parallel child agents are each compensated with abort on their own session", async () => {
    const controller = new AbortController()
    let releaseA: () => void = () => {}
    let releaseB: () => void = () => {}
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve
    })
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve
    })
    let startedA: () => void = () => {}
    let startedB: () => void = () => {}
    const started = {
      a: new Promise<void>((resolve) => {
        startedA = resolve
      }),
      b: new Promise<void>((resolve) => {
        startedB = resolve
      }),
    }
    const abortCalls: string[] = []
    const start = (id: string, gate: Promise<void>, started: () => void) =>
      runChildSession({
        ...base,
        signal: controller.signal,
        sync: { data: { message: {}, part: {} } },
        client: {
          session: {
            create: async () => ({ data: { id } }),
            promptAsync: async () => {
              started()
              await gate
            },
            abort: async ({ sessionID }: { sessionID: string }) => {
              abortCalls.push(sessionID)
              return { data: true }
            },
          },
        },
      })

    const a = start("child-a", gateA, startedA)
    const b = start("child-b", gateB, startedB)
    const settledA = a.then(
      () => undefined,
      (err) => err,
    )
    const settledB = b.then(
      () => undefined,
      (err) => err,
    )
    await Promise.all([started.a, started.b])
    controller.abort()
    releaseA()
    releaseB()

    const [errA, errB] = await Promise.all([settledA, settledB])
    expect(errA instanceof Error && errA.message).toBe("aborted")
    expect(errB instanceof Error && errB.message).toBe("aborted")
    expect(abortCalls.sort()).toEqual(["child-a", "child-b"])
  })

  test("C08 releasing the result listener exits waiting immediately on cancel", async () => {
    const controller = new AbortController()
    const abortCalls: string[] = []
    const pending = runChildSession({
      ...base,
      signal: controller.signal,
      sync: { data: { message: {}, part: {} } },
      client: {
        session: {
          create: async () => ({ data: { id: "child-waiting" } }),
          promptAsync: async () => undefined,
          abort: async ({ sessionID }: { sessionID: string }) => {
            abortCalls.push(sessionID)
            return { data: true }
          },
        },
      },
    })

    // 等待 promptAsync 返回并进入 getResultFromMessages 等待阶段
    await new Promise((resolve) => setTimeout(resolve, 0))
    let settled = false
    void pending.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    expect(settled).toBe(false)
    controller.abort()
    await expect(pending).rejects.toThrow("aborted")
    expect(abortCalls).toEqual([])
  })
})
