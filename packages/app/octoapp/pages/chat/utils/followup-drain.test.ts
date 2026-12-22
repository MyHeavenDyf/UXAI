import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import type { FollowupItem } from "./followup-queue"

let sendFollowupBackground: typeof import("./followup-drain").sendFollowupBackground
let sent: Array<Record<string, unknown>> = []

beforeAll(async () => {
  mock.module("@/components/prompt-input/build-request-parts", () => ({
    buildRequestParts: () => ({ requestParts: [] }),
  }))
  sendFollowupBackground = (await import("./followup-drain")).sendFollowupBackground
})

beforeEach(() => {
  sent = []
})

function harness() {
  const globalSDK = {
    createClient: () => ({
      session: {
        promptAsync: async (input: Record<string, unknown>) => {
          sent.push(input)
        },
      },
    }),
  }
  const globalSync = { child: () => [{}, () => undefined] }
  return {
    globalSDK: globalSDK as unknown as Parameters<typeof sendFollowupBackground>[0],
    globalSync: globalSync as unknown as Parameters<typeof sendFollowupBackground>[1],
  }
}

function item(autoCandidates?: string[]): FollowupItem {
  return {
    id: "msg_1",
    sessionID: "ses_1",
    sessionDirectory: "/repo",
    prompt: [],
    context: [],
    agent: "build",
    model: { providerID: "provider", modelID: "manual" },
    variant: "high",
    ...(autoCandidates !== undefined ? { autoCandidates } : {}),
  }
}

describe("sendFollowupBackground", () => {
  test("forwards the captured Auto candidate scope for a manual model", async () => {
    const { globalSDK, globalSync } = harness()
    await sendFollowupBackground(globalSDK, globalSync, "ses_1", item(["provider-a/model-a"]))
    expect(sent[0]).toMatchObject({
      sessionID: "ses_1",
      agent: "build",
      model: { providerID: "provider", modelID: "manual" },
      variant: "high",
      autoCandidates: ["provider-a/model-a"],
    })
    expect("candidates" in sent[0]!).toBe(false)
  })

  test("omits the field for legacy queued items", async () => {
    const { globalSDK, globalSync } = harness()
    await sendFollowupBackground(globalSDK, globalSync, "ses_1", item())
    expect("autoCandidates" in sent[0]!).toBe(false)
  })
})
