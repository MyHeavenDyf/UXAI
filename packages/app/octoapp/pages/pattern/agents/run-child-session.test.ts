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
})
