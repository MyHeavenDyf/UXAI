import { describe, expect, test } from "bun:test"
import {
  averageTtft,
  decodeBase64,
  exportFilename,
  formatDuration,
  localizedText,
  projectionUnit,
  reasoningTokensFromTrace,
  runtimeAuthHeaders,
  type RuntimeTrace,
  type RuntimeProjection,
  type SessionStats,
} from "./runtime-composition"
import { setServerAuth } from "./headers"

const snapshot = (values: Record<string, unknown>): RuntimeProjection => ({
  live: true,
  units: Object.keys(values),
  values,
  asOfSeq: 10,
})

describe("runtime composition helpers (M10-C-1)", () => {
  test("an absent unit stays absent instead of becoming zeroes", () => {
    expect(projectionUnit<SessionStats>(snapshot({}), "sessionStats")).toBeUndefined()
    expect(projectionUnit<SessionStats>(snapshot({ sessionStats: null }), "sessionStats")).toBeUndefined()
    expect(projectionUnit<SessionStats>(undefined, "sessionStats")).toBeUndefined()
    const stats: SessionStats = { turns: 2, steps: 3, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 }
    expect(projectionUnit<SessionStats>(snapshot({ sessionStats: stats }), "sessionStats")).toEqual(stats)
  })

  test("durations read as ms, seconds and minutes; unknown stays unknown", () => {
    expect(formatDuration(250)).toBe("250 ms")
    expect(formatDuration(1_500)).toBe("1.5 s")
    expect(formatDuration(90_000)).toBe("1 min 30 s")
    expect(formatDuration(undefined)).toBe("—")
    expect(formatDuration(Number.NaN)).toBe("—")
  })

  test("the average first-token latency needs at least one recorded step", () => {
    expect(averageTtft(undefined)).toBeUndefined()
    expect(averageTtft({ turns: 1, steps: 1, llmMs: 0, toolMs: 0, ttftMs: 400, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 })).toBeUndefined()
    expect(averageTtft({ turns: 1, steps: 2, llmMs: 0, toolMs: 0, ttftMs: 400, ttftSteps: 2, decodeMs: 0, decodeTokens: 0 })).toBe(200)
  })

  test("a base64 export payload decodes to its bytes", () => {
    expect(Array.from(decodeBase64("aGVsbG8="))).toEqual([104, 101, 108, 108, 111])
  })

  test("the export filename prefers the name the plugin chose", () => {
    expect(exportFilename("ses_1", { format: "zip", filename: "session-log.zip" })).toBe("session-log.zip")
    expect(exportFilename("ses_1", { format: "zip" })).toBe("session-ses_1.zip")
    expect(exportFilename("ses_1", { format: "markdown" })).toBe("session-ses_1.md")
  })

  test("plugin metadata picks the active locale and falls back to the first known language", () => {
    expect(localizedText("plain", "zh")).toBe("plain")
    expect(localizedText({ en: "Hello", zh: "你好" }, "zh")).toBe("你好")
    expect(localizedText({ en: "Hello", zh: "你好" }, "zht")).toBe("你好")
    expect(localizedText({ en: "Hello" }, "de")).toBe("Hello")
    expect(localizedText({ de: "Hallo" }, "de")).toBe("Hallo")
    expect(localizedText(undefined, "en")).toBeUndefined()
  })

  test("reasoning tokens sum only provider-reported reasoning values", () => {
    const trace = {
      trace: {
        turns: [
          {
            turn: 1,
            steps: [
              {
                turn: 1,
                step: 1,
                assistantSeqs: [1, 2],
                attempts: [
                  { seq: 1, usage: { reasoningTokens: 10 } },
                  { seq: 2, usage: { reasoningTokens: 5 } },
                ],
                toolCallIds: [],
              },
            ],
          },
        ],
        toolCalls: [],
      },
    } as unknown as RuntimeTrace
    expect(reasoningTokensFromTrace(trace)).toBe(15)
    expect(reasoningTokensFromTrace(undefined)).toBeUndefined()
    expect(
      reasoningTokensFromTrace({
        trace: { turns: [{ turn: 1, steps: [{ turn: 1, step: 1, assistantSeqs: [], attempts: [{ seq: 1, usage: {} }], toolCallIds: [] }] }], toolCalls: [] },
      } as unknown as RuntimeTrace),
    ).toBeUndefined()
  })
})

describe("raw runtime request credentials", () => {
  test("uses the credentials of the connection the request goes to", () => {
    expect(runtimeAuthHeaders("http://127.0.0.1:4096", { username: "opencode", password: "pw" })).toEqual({
      authorization: `Basic ${btoa("opencode:pw")}`,
    })
  })

  // The panel reads `server.current` at call time while the SDK keeps the
  // connection it captured at startup. Without the fallback a passwordless
  // current connection sends the request anonymously and the server answers
  // 401 while every SDK request keeps working.
  test("falls back to the credentials the SDK captured for the same origin", () => {
    setServerAuth({ url: "http://127.0.0.1:4096", username: "opencode", password: "sidecar" })
    try {
      expect(runtimeAuthHeaders("http://127.0.0.1:4096/experimental/runtime/status", {})).toEqual({
        Authorization: `Basic ${btoa("opencode:sidecar")}`,
      })
    } finally {
      setServerAuth(undefined)
    }
  })

  test("stays anonymous for another origin instead of leaking credentials", () => {
    setServerAuth({ url: "http://127.0.0.1:4096", username: "opencode", password: "sidecar" })
    try {
      expect(runtimeAuthHeaders("http://127.0.0.1:5173", {})).toEqual({})
    } finally {
      setServerAuth(undefined)
    }
  })
})
