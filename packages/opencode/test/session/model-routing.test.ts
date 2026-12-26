import { describe, expect, test } from "bun:test"
import { getEventListeners } from "node:events"
import { Schema } from "effect"
import { ModelRouting } from "../../src/session/model-routing"
import { capacity, preflight, usableWithOutput } from "../../src/session/overflow"
import { ConfigModelRouting } from "../../src/config/model-routing"
import { ProviderTest } from "../fake/provider"
import { ModelID } from "../../src/provider/schema"
import { ModelStatusClassify } from "../../src/model-status/classify"
import { configureModelsApi, modelsApiGeneration } from "../../src/plugin/model-headers"
import type { Config } from "../../src/config/config"
import type { Provider } from "../../src/provider/provider"

const req: ModelRouting.Requirements = {
  modalities: new Set(["text"]),
  tools: true,
  inputTokens: 100,
  outputTokens: 1024,
  candidates: ["openai/a", "openai/b", "openai/c"],
}
const healthy: ModelRouting.Health = {
  availability: "available",
  healthConfidence: "high",
  performanceFresh: true,
  reasonCode: "IDLE",
  ttftMs: 100,
  tokensPerSecond: 100,
  sampleCount: 5,
  retryAfterMs: 0,
  performanceConfidence: "high",
  performanceSlow: false,
  inflightWaitMs: 0,
  suspectedSlow: false,
}
const models = ["a", "b", "c"].map((id) => ProviderTest.model({ id: ModelID.make(id) }))
const ranked = (health: ModelRouting.Health[], requirements = req, attempted = new Set<string>(), current?: string) =>
  ModelRouting.rank(
    models,
    requirements,
    (key) => health[["a", "b", "c"].findIndex((id) => key.endsWith(`::${id}`))],
    attempted,
    current,
  )

describe("Auto input modality scan", () => {
  test("converted text files and directory references do not require media support", () => {
    const converted = ModelRouting.modalities([
      {
        info: { role: "user" },
        parts: [
          { type: "file", mime: "text/plain", url: "data:text/plain;base64,AAAA" },
          { type: "file", mime: "application/x-directory", url: "file:///tmp/project" },
          { type: "text", text: "expanded content" },
        ],
      },
    ])
    expect([...converted]).toEqual(["text"])
  })

  test("real images, PDFs and unsupported files keep their requirements", () => {
    const image = ModelRouting.modalities([
      {
        info: { role: "user" },
        parts: [{ type: "file", mime: "image/png", url: "data:image/png;base64,AAAA" }],
      },
    ])
    expect(image.has("image")).toBe(true)
    const pdf = ModelRouting.modalities([
      {
        info: { role: "user" },
        parts: [{ type: "file", mime: "application/pdf", url: "data:application/pdf;base64,AAAA" }],
      },
    ])
    expect(pdf.has("pdf")).toBe(true)
    const unsupported = ModelRouting.modalities([
      {
        info: { role: "user" },
        parts: [{ type: "file", mime: "application/zip", url: "data:application/zip;base64,AAAA" }],
      },
    ])
    expect(unsupported.has("unsupported")).toBe(true)
  })

  test("tool attachments still require their media capabilities", () => {
    const result = ModelRouting.modalities([
      {
        info: { role: "assistant" },
        parts: [
          {
            type: "tool",
            state: {
              status: "completed",
              attachments: [{ type: "file", mime: "image/png", url: "data:image/png;base64,AAAA" }],
            },
          },
        ],
      },
    ])
    expect(result.has("image")).toBe(true)
  })

  test("cleaned tool screenshots and business JSON fields do not require media support", () => {
    const result = ModelRouting.modalities([
      {
        info: { role: "assistant" },
        parts: [
          {
            type: "tool",
            state: {
              status: "completed",
              input: { file: { type: "file", mime: "image/png" } },
              metadata: { upload: { type: "file", mime: "application/pdf" } },
              output: JSON.stringify({ file: { type: "file", mime: "image/png" } }),
              time: { start: 0, end: 1, compacted: 2 },
              attachments: [{ type: "file", mime: "image/png", url: "data:image/png;base64,AAAA" }],
            },
          },
        ],
      },
    ])
    expect([...result]).toEqual(["text"])
    const modelMessage = ModelRouting.modalities([
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "read",
            output: { type: "json", value: { file: { type: "file", mime: "image/png" } } },
          },
        ],
      },
    ])
    expect([...modelMessage]).toEqual(["text"])
  })

  test("effective tool media and replayable partial turns still require capabilities", () => {
    const toolPdf = ModelRouting.modalities([
      {
        info: { role: "assistant" },
        parts: [
          {
            type: "tool",
            state: {
              status: "completed",
              time: { start: 0, end: 1 },
              attachments: [{ type: "file", mime: "application/pdf", url: "data:application/pdf;base64,AAAA" }],
            },
          },
        ],
      },
    ])
    expect(toolPdf.has("pdf")).toBe(true)

    const incompleteReplay = ModelRouting.modalities([
      {
        info: { role: "assistant", error: { name: "StreamIncompleteError" } },
        parts: [
          {
            type: "tool",
            state: {
              status: "completed",
              time: { start: 0, end: 1 },
              attachments: [{ type: "file", mime: "image/png", url: "data:image/png;base64,AAAA" }],
            },
          },
        ],
      },
    ])
    expect(incompleteReplay.has("image")).toBe(true)

    const localInterruptionReplay = ModelRouting.modalities([
      {
        info: { role: "assistant", error: { name: "LocalInterruptionError" } },
        parts: [
          {
            type: "tool",
            state: {
              status: "completed",
              time: { start: 0, end: 1 },
              attachments: [{ type: "file", mime: "image/png", url: "data:image/png;base64,AAAA" }],
            },
          },
        ],
      },
    ])
    expect(localInterruptionReplay.has("image")).toBe(true)

    const realModelMedia = ModelRouting.modalities([
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            output: {
              type: "content",
              value: [{ type: "media", mediaType: "image/png", data: "AAAA" }],
            },
          },
        ],
      },
    ])
    expect(realModelMedia.has("image")).toBe(true)

    const failed = ModelRouting.modalities([
      {
        info: { role: "assistant", error: { name: "ProviderAuthError" } },
        parts: [
          {
            type: "tool",
            state: {
              status: "completed",
              attachments: [{ type: "file", mime: "image/png", url: "data:image/png;base64,AAAA" }],
            },
          },
        ],
      },
    ])
    expect(failed.has("image")).toBe(false)
    expect(failed.has("unsupported")).toBe(false)
  })
})

describe("Auto selection failure diagnostics", () => {
  const healthy = () => ({
    availability: "available" as const,
    healthConfidence: "high" as const,
    performanceFresh: false,
    reasonCode: "IDLE" as const,
    ttftMs: null,
    tokensPerSecond: null,
    sampleCount: 0,
    retryAfterMs: 0,
    performanceConfidence: "unknown" as const,
    performanceSlow: false,
    inflightWaitMs: 0,
    suspectedSlow: false,
  })
  const diagnose = (models: Provider.Model[], candidates: string[]) =>
    ModelRouting.diagnoseSelection(models, { ...req, candidates }, healthy, new Set()).counts
  const a = ProviderTest.model({ id: ModelID.make("a") })
  const b = ProviderTest.model({ id: ModelID.make("b") })
  const special = ProviderTest.model({ id: ModelID.make("vendor/model:v1@beta") })

  test("counts full, partial and empty intersections", () => {
    expect(diagnose([a, b], ["openai/a", "openai/b"]).intersectionCount).toBe(2)
    expect(diagnose([a, b], ["openai/a", "openai/missing"]).intersectionCount).toBe(1)
    expect(diagnose([a, b], ["openai/x", "openai/y"]).intersectionCount).toBe(0)
  })

  test("no-send diagnostics distinguish scope, permission, capability and health", () => {
    const base = {
      requestedUnique: 1,
      snapshotCount: 1,
      intersectionCount: 1,
      attemptedCount: 0,
      passedCount: 0,
      reasons: {},
    }
    expect(
      ModelRouting.selectionMessage({ ...base, requestedUnique: 2, intersectionCount: 1 }),
    ).toContain("候选范围")
    expect(ModelRouting.selectionMessage({ ...base, reasons: { stateMissing: 1 } })).toContain("权限")
    expect(ModelRouting.selectionMessage({ ...base, reasons: { unsupportedModality: 1 } })).toContain("能力")
    expect(ModelRouting.selectionMessage({ ...base, reasons: { healthUnknown: 1 } })).toContain("健康")
    expect(ModelRouting.selectionMessage({ ...base, reasons: { attempted: 1 } })).toContain("已尝试")
    expect(ModelRouting.selectionMessage(base)).toBeUndefined()
    expect(ModelRouting.selectionMessage({ ...base, reasons: { inferenceCooldown: 1 } })).toContain("超时冷却")
    expect(ModelRouting.selectionMessage({ ...base, reasons: { inferenceVerifying: 1 } })).toContain("恢复验证")
    expect(new ModelRouting.RoutingInferenceCooling(61_000).message).toContain("约 61 秒")
  })

  test("deduplicates requested candidates and matches special model IDs", () => {
    const duplicated = diagnose([a, b], ["openai/a", "openai/a", "openai/b"])
    expect(duplicated.requestedUnique).toBe(2)
    expect(duplicated.snapshotCount).toBe(2)
    expect(duplicated.intersectionCount).toBe(2)
    const slash = diagnose([special], ["openai/vendor/model:v1@beta"])
    expect(slash.requestedUnique).toBe(1)
    expect(slash.snapshotCount).toBe(1)
    expect(slash.intersectionCount).toBe(1)
  })

  test("records first health rejection reasons without changing selection rules", () => {
    const result = ModelRouting.diagnoseSelection(
      [a, b],
      { ...req, candidates: ["openai/a", "openai/b"] },
      (key) =>
        key.endsWith("::a")
          ? { ...healthy(), availability: "unknown" as const, reasonCode: "CHECKING" as const }
          : { ...healthy(), availability: "unknown" as const, reasonCode: "AUTH_FAILED" as const },
      new Set(),
    )
    expect(result.waitable).toEqual(["openai::a"])
    expect(result.counts.reasons).toEqual({ checking: 1, explicitFailure: 1 })
    expect(result.counts.passedCount).toBe(0)
  })
})

describe("Auto same-model retry health relaxation", () => {
  test("relaxes only temporary health failures", () => {
    expect(ModelRouting.relaxHealthForRetry({ ...healthy, availability: "unavailable", reasonCode: "PROVIDER_UNAVAILABLE" }))
      .toMatchObject({ availability: "available", reasonCode: undefined, retryAfterMs: 0 })
    expect(ModelRouting.relaxHealthForRetry({ ...healthy, availability: "busy", reasonCode: "PROVIDER_BUSY" }))
      .toMatchObject({ availability: "available" })
  })

  test("keeps definitive authorization, quota, catalog and live Retry-After state", () => {
    for (const reasonCode of ["AUTH_FAILED", "QUOTA_EXHAUSTED", "MODEL_ACCESS_DENIED", "MODEL_NOT_FOUND", "MODEL_NOT_LISTED"] as const) {
      const health = { ...healthy, availability: "unavailable" as const, reasonCode }
      expect(ModelRouting.relaxHealthForRetry(health)).toEqual(health)
    }
    const retryAfter = { ...healthy, availability: "unavailable" as const, reasonCode: "PROVIDER_RATE_LIMITED" as const, retryAfterMs: 30_000 }
    expect(ModelRouting.relaxHealthForRetry(retryAfter)).toEqual(retryAfter)
  })

  test("same-request retry bypasses only the target model's inference cooldown", () => {
    const inference = {
      failureCount: 1,
      failedAtMono: 1,
      cooldownUntilMono: 60_001,
      expiresAtMono: 900_001,
      lastFailureSeq: 1,
      trialInFlight: false,
      cooldownActive: true,
      pendingVerification: false,
      cooldownRemainingMs: 60_000,
    }
    const relaxed = ModelRouting.relaxHealthForRetry({ ...healthy, inference })
    expect(relaxed.inference?.cooldownActive).toBe(false)
    expect(relaxed.inference?.pendingVerification).toBe(false)
    expect(relaxed.inference?.trialInFlight).toBe(false)
  })
})

describe("Auto health recovery classification", () => {
  test("only recoverable unknown health is waitable", () => {
    const health = (key: string) => {
      if (key.endsWith("::a")) return { ...healthy, availability: "unknown" as const, reasonCode: "CHECKING" as const }
      if (key.endsWith("::b"))
        return { ...healthy, availability: "unknown" as const, reasonCode: "STATUS_UNKNOWN" as const }
      return { ...healthy, availability: "unavailable" as const, reasonCode: "AUTH_FAILED" as const }
    }
    expect(ModelRouting.waitableKeys(models, req, health, new Set())).toEqual(["openai::a", "openai::b"])
  })
  test("attempted, cooldown, explicit failure and unsupported input are not waitable", () => {
    const health = () => ({ ...healthy, availability: "unknown" as const, reasonCode: "STATUS_UNKNOWN" as const })
    const eligible = (key: string) => !key.endsWith("::c")
    expect(ModelRouting.waitableKeys(models, req, health, new Set(["openai::a"]), eligible)).toEqual(["openai::b"])
    const imageReq = { ...req, modalities: new Set(["image"]) as ModelRouting.Requirements["modalities"] }
    expect(ModelRouting.waitableKeys(models, imageReq, health, new Set())).toEqual([])
  })
})

describe("Auto hard filters and deterministic health tiers", () => {
  test("fastest comparable green wins; faster yellow cannot preempt green", () => {
    expect(
      ranked([healthy, { ...healthy, ttftMs: 50 }, { ...healthy, availability: "busy", ttftMs: 1 }])[0].model.id,
    ).toBe(ModelID.make("b"))
  })
  test("green without samples stays above yellow; trusted green above unmeasured green", () => {
    expect(
      ranked([{ ...healthy, performanceFresh: false }, healthy, { ...healthy, availability: "busy" }])[0].model.id,
    ).toBe(ModelID.make("b"))
  })
  test("a probe-only model never outranks a model with real inference performance evidence", () => {
    const probeOnly = {
      ...healthy,
      healthConfidence: "high" as const,
      performanceFresh: false,
      ttftMs: null,
      tokensPerSecond: null,
      sampleCount: 0,
    }
    const verified = { ...healthy, healthConfidence: "medium" as const }
    const health = (key: string) => (key.endsWith("::a") ? probeOnly : key.endsWith("::b") ? verified : probeOnly)
    expect(ModelRouting.rank(models, { ...req, seed: "probe-vs-real" }, health, new Set())[0].model.id).toBe(
      ModelID.make("b"),
    )
    // Missing performance data must not make a probe-only candidate look fastest
    // merely because its latency is unknown.
    const slowVerified = { ...healthy, healthConfidence: "medium" as const, ttftMs: 5_000, tokensPerSecond: 10 }
    const slowHealth = (key: string) =>
      key.endsWith("::a") ? probeOnly : key.endsWith("::b") ? slowVerified : probeOnly
    expect(ModelRouting.rank(models, { ...req, seed: "probe-vs-slow" }, slowHealth, new Set())[0].model.id).toBe(
      ModelID.make("b"),
    )
  })

  test("a cooling inference-verified model yields to a qualifying probe-only model", () => {
    const probeOnly = {
      ...healthy,
      healthConfidence: "high" as const,
      performanceFresh: false,
      ttftMs: null,
      tokensPerSecond: null,
      sampleCount: 0,
    }
    const inference = {
      failureCount: 1,
      failedAtMono: 1,
      cooldownUntilMono: 60_001,
      expiresAtMono: 900_001,
      lastFailureSeq: 1,
      trialInFlight: false,
      cooldownActive: true,
      pendingVerification: false,
      cooldownRemainingMs: 60_000,
    }
    const health = (key: string) =>
      key.endsWith("::a")
        ? { ...healthy, inference }
        : key.endsWith("::b")
          ? probeOnly
          : { ...healthy, availability: "unavailable" as const, reasonCode: "AUTH_FAILED" as const }
    const order = ModelRouting.rank(models, { ...req, seed: "cooling-probe" }, health, new Set())
    expect(order.map((item) => item.model.id)).not.toContain(ModelID.make("a"))
    expect(order[0].model.id).toBe(ModelID.make("b"))
  })

  test("freshness and missing metrics keep stable order without disabling measured speeds", () => {
    expect(ranked([{ ...healthy, ttftMs: null }, healthy, healthy])[0].model.id).toBe(ModelID.make("b"))
    expect(
      ranked([
        { ...healthy, ttftMs: null },
        { ...healthy, ttftMs: 200 },
        { ...healthy, ttftMs: 50 },
      ]).map((item) => item.model.id),
    ).toEqual([ModelID.make("c"), ModelID.make("b"), ModelID.make("a")])
    expect(ranked(models.map(() => ({ ...healthy, performanceFresh: false })))[0].tier).toBe(1)
    expect(ranked(models.map(() => ({ ...healthy, ttftMs: null })))[0].model.id).toBe(ModelID.make("a"))
  })
  test("same tier affinity only applies within the comparable speed range and never crosses tiers", () => {
    expect(ranked([healthy, { ...healthy, ttftMs: 110 }, healthy], req, new Set(), "openai::b")[0].model.id).toBe(
      ModelID.make("b"),
    )
    expect(ranked([healthy, { ...healthy, ttftMs: 9999 }, healthy], req, new Set(), "openai::b")[0].model.id).toBe(
      ModelID.make("a"),
    )
    expect(
      ranked([healthy, { ...healthy, availability: "busy" }, healthy], req, new Set(), "openai::b")[0].model.id,
    ).toBe(ModelID.make("a"))
  })
  test("all green models without speed samples use stable session hashing", () => {
    const missing = { ...healthy, performanceFresh: false, ttftMs: null, tokensPerSecond: null, sampleCount: 0 }
    const run = (seed: string) => ModelRouting.rank(models, { ...req, seed }, () => missing, new Set())[0].model.id
    expect(run("ses-hash-a")).toBe(run("ses-hash-a"))
    const seen = new Set(Array.from({ length: 32 }, (_, index) => run(`ses-hash-${index}`)))
    expect(seen.size).toBeGreaterThan(1)
    expect(seen.has(ModelID.make("a"))).toBe(true)
  })
  test("trusted ECT candidates always win over unknown-speed candidates, even with session hash", () => {
    const missing = { ...healthy, performanceFresh: false, ttftMs: null, tokensPerSecond: null, sampleCount: 0 }
    const health = (key: string) => (key.endsWith("::c") ? missing : healthy)
    expect(ModelRouting.rank(models, { ...req, seed: "exp-10" }, health, new Set())[0].model.id).toBe(ModelID.make("a"))
    const faster = (key: string) => {
      if (key.endsWith("::c")) return missing
      if (key.endsWith("::a")) return { ...healthy, ttftMs: 500 }
      return { ...healthy, ttftMs: 100 }
    }
    expect(ModelRouting.rank(models, { ...req, seed: "exp-10" }, faster, new Set())[0].model.id).toBe(ModelID.make("b"))
  })
  test("health-confidence source differences do not let a slower trusted model beat a faster trusted model", () => {
    const health = (key: string) => {
      if (key.endsWith("::a")) return { ...healthy, healthConfidence: "high" as const, ttftMs: 500 }
      if (key.endsWith("::b")) return { ...healthy, healthConfidence: "medium" as const, ttftMs: 100 }
      return { ...healthy, availability: "busy" as const }
    }
    expect(ModelRouting.rank(models, req, health, new Set())[0].model.id).toBe(ModelID.make("b"))
  })
  test("TTFT fallback is used only without ECT and is never mixed with ECT", () => {
    const withEct = (key: string) => {
      if (key.endsWith("::a")) return { ...healthy, ttftMs: 50, tokensPerSecond: null }
      if (key.endsWith("::b")) return { ...healthy, ttftMs: 100, tokensPerSecond: null }
      return { ...healthy, ttftMs: 1_000, tokensPerSecond: 10 }
    }
    expect(ModelRouting.rank(models, req, withEct, new Set())[0].model.id).toBe(ModelID.make("c"))
    const ttftOnly = (key: string) => {
      if (key.endsWith("::a")) return { ...healthy, ttftMs: 200, tokensPerSecond: null }
      if (key.endsWith("::b")) return { ...healthy, ttftMs: 100, tokensPerSecond: null }
      return { ...healthy, performanceFresh: false, ttftMs: null, tokensPerSecond: null, sampleCount: 0 }
    }
    expect(ModelRouting.rank(models, req, ttftOnly, new Set())[0].model.id).toBe(ModelID.make("b"))
  })
  test("capacity-safe candidates beat health-green candidates that need compaction; both safe keeps green", () => {
    const cfg = {} as Config.Info
    const small = ProviderTest.model({ id: ModelID.make("a"), limit: { context: 10_000, output: 8192 } })
    const large = ProviderTest.model({ id: ModelID.make("b"), limit: { context: 200_000, output: 8192 } })
    const health = (key: string) => (key.endsWith("::a") ? healthy : { ...healthy, availability: "busy" as const })
    // 8.5K 输入正好越过 A 的 85% 压缩线,但仍在 B 的直接发送范围内。
    const req2 = { ...req, candidates: ["openai/a", "openai/b"], inputTokens: 8_500, tools: false }
    expect(ModelRouting.rank([small, large], req2, health, new Set(), undefined, undefined, cfg)[0].model.id).toBe(
      ModelID.make("b"),
    )
    // 两者都能直接发送时,仍由既有健康/速度/偏好排序决定(绿灯 A 优先)。
    expect(
      ModelRouting.rank(
        [small, large],
        { ...req2, inputTokens: 8_000 },
        health,
        new Set(),
        undefined,
        undefined,
        cfg,
      )[0].model.id,
    ).toBe(ModelID.make("a"))

    // 所有候选都放不下时保留既有健康层级顺序。
    const greenUnsafe = ProviderTest.model({ id: ModelID.make("a"), limit: { context: 10_000, output: 8192 } })
    const yellowUnsafe = ProviderTest.model({ id: ModelID.make("b"), limit: { context: 12_000, output: 8192 } })
    const health2 = (key: string) => (key.endsWith("::a") ? healthy : { ...healthy, availability: "busy" as const })
    const reqAll = { ...req, candidates: ["openai/a", "openai/b"], inputTokens: 10_500, tools: false }
    expect(
      ModelRouting.rank([greenUnsafe, yellowUnsafe], reqAll, health2, new Set(), undefined, undefined, cfg)[0].model.id,
    ).toBe(ModelID.make("a"))
  })
  test("disabled auto-compaction does not prefer unsafe green over capacity-safe yellow", () => {
    const small = ProviderTest.model({ id: ModelID.make("a"), limit: { context: 10_000, output: 8_192 } })
    const large = ProviderTest.model({ id: ModelID.make("b"), limit: { context: 200_000, output: 8_192 } })
    const health = (key: string) => (key.endsWith("::a") ? healthy : { ...healthy, availability: "busy" as const })
    const req2 = { ...req, candidates: ["openai/a", "openai/b"], inputTokens: 9_000, tools: false }
    const enabled = {} as Config.Info
    const disabled = { compaction: { auto: false } } as Config.Info
    expect(ModelRouting.rank([small, large], req2, health, new Set(), undefined, undefined, enabled)[0].model.id).toBe(
      ModelID.make("b"),
    )
    expect(ModelRouting.rank([small, large], req2, health, new Set(), undefined, undefined, disabled)[0].model.id).toBe(
      ModelID.make("b"),
    )
  })
  test("long context without speed data keeps the healthy capacity-safe previous model", () => {
    const missing = { ...healthy, performanceFresh: false, ttftMs: null, tokensPerSecond: null, sampleCount: 0 }
    const order = ModelRouting.rank(
      models,
      { ...req, inputTokens: 20_000, seed: "long-new-message" },
      () => missing,
      new Set(),
      "openai::c",
    )
    expect(order[0].model.id).toBe(ModelID.make("c"))
  })
  test("long-context tasks skip exploration while reasoning models explore within the same tier", () => {
    const missing = { ...healthy, performanceFresh: false, ttftMs: null, tokensPerSecond: null, sampleCount: 0 }
    const long = (seed: string) =>
      ModelRouting.rank(models, { ...req, seed, inputTokens: 20_000 }, () => missing, new Set())[0].model.id
    expect(long("long-seed-a")).toBe(ModelID.make("a"))
    expect(long("long-seed-b")).toBe(ModelID.make("a"))
    const reasoning = models.map((model) => ({
      ...model,
      capabilities: { ...model.capabilities, reasoning: true },
    }))
    const run = (seed: string) => ModelRouting.rank(reasoning, { ...req, seed }, () => missing, new Set())[0].model.id
    expect(run("reason-seed-a")).toBe(run("reason-seed-a"))
    const seen = new Set(Array.from({ length: 64 }, (_, index) => run(`reason-seed-${index}`)))
    expect(seen.size).toBeGreaterThan(1)
    expect(seen.has(ModelID.make("a"))).toBe(true)
    const reversed = [...reasoning].reverse()
    expect(
      ModelRouting.rank(reversed, { ...req, seed: "reason-seed-a" }, () => missing, new Set())[0].model.id,
    ).toBe(run("reason-seed-a"))
  })
  test("suspectedSlow temporarily demotes a fast green model behind a normal green model", () => {
    const suspected = { ...healthy, ttftMs: 50, suspectedSlow: true }
    const normal = { ...healthy, ttftMs: 100 }
    expect(ranked([suspected, normal, healthy])[0].model.id).toBe(ModelID.make("b"))
    expect(ranked([{ ...healthy, ttftMs: 50 }, normal, healthy])[0].model.id).toBe(ModelID.make("a"))
  })
  test("session affinity keeps current unless a credible speed advantage saves >20% and >=2s", () => {
    const speedReq = { ...req, tools: false, outputTokens: 1 }
    const at = (current: number, candidate: number, currentKey = "openai::b") =>
      ModelRouting.rank(
        models,
        speedReq,
        (key) => {
          if (key.endsWith("::a")) return { ...healthy, ttftMs: candidate }
          if (key.endsWith("::b")) return { ...healthy, ttftMs: current }
          return { ...healthy, ttftMs: 9999 }
        },
        new Set(),
        currentKey,
      )[0].model.id
    // 轻微波动（约 10%）与节省不足 2s 的明显加速都不切换
    expect(at(2_000, 1_800)).toBe(ModelID.make("b"))
    expect(at(2_000, 1_500)).toBe(ModelID.make("b"))
    // 超过 20% 且预计节省 >=2s 才切换
    expect(at(4_000, 1_000)).toBe(ModelID.make("a"))
  })
  test("performance unknown current is re-evaluated, while an all-unknown pool keeps affinity", () => {
    const missing = { ...healthy, performanceFresh: false, ttftMs: null, tokensPerSecond: null, sampleCount: 0 }
    const currentMissing = ModelRouting.rank(
      models,
      { ...req, seed: "ses-affinity" },
      (key) => (key.endsWith("::b") ? missing : healthy),
      new Set(),
      "openai::b",
    )[0].model.id
    expect(currentMissing).toBe(ModelID.make("a"))
    // 有效会话亲和性不会被探索覆盖
    const noExploreOverride = ModelRouting.rank(
      models,
      { ...req, seed: "ses_routing_0" },
      () => missing,
      new Set(),
      "openai::b",
    )[0].model.id
    expect(noExploreOverride).toBe(ModelID.make("b"))
    // 当前模型有明确性能异常时不保留亲和性
    const risky = ModelRouting.rank(
      models,
      req,
      (key) => (key.endsWith("::b") ? { ...healthy, ttftMs: 50, performanceSlow: true } : healthy),
      new Set(),
      "openai::b",
    )[0].model.id
    expect(risky).toBe(ModelID.make("a"))
  })
  test("missing current speed re-evaluates once over twenty turns against stable data", () => {
    const missing = { ...healthy, performanceFresh: false, ttftMs: null, tokensPerSecond: null, sampleCount: 0 }
    const health = (key: string) => (key.endsWith("::b") ? missing : healthy)
    const requirements = { ...req, seed: undefined }
    let current = "openai::b"
    const switches: Array<{ from: string; to: string; estimatedMs: number | null }> = []
    const estimates: number[] = []
    for (let round = 0; round < 20; round++) {
      const selected = ModelRouting.rank(models, requirements, health, new Set(), current)[0]
      const key = `openai::${selected.model.id}`
      if (key !== current) switches.push({ from: current, to: key, estimatedMs: selected.ect })
      if (selected.ect !== null) estimates.push(selected.ect)
      current = key
    }
    expect(switches).toHaveLength(1)
    expect(switches[0]).toMatchObject({ from: "openai::b", to: "openai::a" })
    expect(switches[0]?.estimatedMs).toBeGreaterThan(0)
    expect(current).toBe("openai::a")
    expect(estimates).toHaveLength(20)
  })
  test("current affinity yields to capacity, health and multimodal capability changes", () => {
    const cfg = {} as Config.Info
    const small = ProviderTest.model({ id: ModelID.make("a"), limit: { context: 10_000, output: 8192 } })
    const large = ProviderTest.model({ id: ModelID.make("b"), limit: { context: 200_000, output: 8192 } })
    const capacity = ModelRouting.rank(
      [small, large],
      { ...req, candidates: ["openai/a", "openai/b"], inputTokens: 9_000, tools: false },
      (key) => (key.endsWith("::a") ? healthy : { ...healthy, ttftMs: 500 }),
      new Set(),
      "openai::a",
      undefined,
      cfg,
    )[0].model.id
    expect(capacity).toBe(ModelID.make("b"))
    const health = ranked(
      [
        { ...healthy, availability: "unavailable" },
        { ...healthy, ttftMs: 500 },
        { ...healthy, availability: "unavailable" },
      ],
      req,
      new Set(),
      "openai::a",
    )[0].model.id
    expect(health).toBe(ModelID.make("b"))
    const visionModels = [
      ProviderTest.model({ id: ModelID.make("a") }),
      ProviderTest.model({
        id: ModelID.make("b"),
        capabilities: {
          ...ProviderTest.model().capabilities,
          input: { ...ProviderTest.model().capabilities.input, image: true },
        },
      }),
    ]
    const vision = ModelRouting.rank(
      visionModels,
      {
        ...req,
        candidates: ["openai/a", "openai/b"],
        modalities: new Set(["text", "image"]),
      },
      () => healthy,
      new Set(),
      "openai::a",
    )[0].model.id
    expect(vision).toBe(ModelID.make("b"))
  })
  test("task-specific performanceSlow demotes only within the matching routing snapshot", () => {
    const slow = { ...healthy, ttftMs: 50, performanceSlow: true }
    const normal = { ...healthy, ttftMs: 100 }
    expect(ranked([slow, normal, healthy])[0].model.id).toBe(ModelID.make("b"))
    expect(ranked([{ ...healthy, ttftMs: 50 }, normal, healthy])[0].model.id).toBe(ModelID.make("a"))
  })
  test("exploration excludes suspectedSlow/performanceSlow candidates and falls back when all are risky", () => {
    const missing = { ...healthy, performanceFresh: false, ttftMs: null, tokensPerSecond: null, sampleCount: 0 }
    const partial = (key: string) => (key.endsWith("::c") ? { ...missing, suspectedSlow: true } : healthy)
    const partialOrder = (seed: string) => ModelRouting.rank(models, { ...req, seed }, partial, new Set())
    expect(partialOrder("exp-10")[0].model.id).toBe(ModelID.make("a"))
    // 全部正常候选缺样本时，哈希也不会落到有风险的 c。
    const hashPool = (key: string) => (key.endsWith("::c") ? { ...missing, performanceSlow: true } : missing)
    const winners = new Set(
      Array.from(
        { length: 32 },
        (_, index) =>
          ModelRouting.rank(models, { ...req, seed: `risk-hash-${index}` }, hashPool, new Set())[0].model.id,
      ),
    )
    expect(winners.has(ModelID.make("c"))).toBe(false)
    expect(winners.size).toBeGreaterThan(1)
    // 全部候选存在风险时仍按现有正常排序兜底。
    const allRisky = ModelRouting.rank(
      models,
      { ...req, seed: "all-risk" },
      () => ({ ...missing, suspectedSlow: true }),
      new Set(),
    )
    expect(allRisky).toHaveLength(3)
    expect(allRisky[0].model.id).toBe(ModelID.make("a"))
  })
  test("cooldown filtering happens before speed and affinity calculation", () => {
    const speeds: Record<string, ModelRouting.Health> = {
      a: { ...healthy, ttftMs: 130 },
      b: { ...healthy, ttftMs: 50 },
      c: { ...healthy, ttftMs: 110 },
    }
    const order = ModelRouting.rank(
      models,
      { ...req, tools: false, outputTokens: 1 },
      (key) => speeds[key.endsWith("::a") ? "a" : key.endsWith("::b") ? "b" : "c"],
      new Set(),
      "openai::a",
      (key) => key !== "openai::b",
    )
    expect(order.map((item) => item.model.id)).toEqual([ModelID.make("a"), ModelID.make("c")])
  })
  test("red, cooldown, rate limits, auth, offline and attempted models are excluded", () => {
    for (const reasonCode of [
      "PROVIDER_RATE_LIMITED",
      "AUTH_FAILED",
      "QUOTA_EXHAUSTED",
      "MODEL_ACCESS_DENIED",
      "NETWORK_ERROR",
    ] as const)
      expect(ranked(models.map(() => ({ ...healthy, reasonCode })))).toHaveLength(0)
    expect(
      ranked(
        [{ ...healthy, availability: "unavailable" }, { ...healthy, retryAfterMs: 100 }, healthy],
        req,
        new Set(["openai::c"]),
      ),
    ).toHaveLength(0)
  })
  test("external models are excluded from automatic data forwarding", () => {
    const external = ProviderTest.model({ id: ModelID.make("a"), isExternal: true })
    expect(ModelRouting.rank([external], req, () => healthy, new Set())).toHaveLength(0)
  })
  test("unknown health, missing candidates and models outside the visible list are excluded", () => {
    expect(ranked(models.map(() => ({ ...healthy, availability: "unknown" })))).toHaveLength(0)
    expect(
      ranked(
        models.map(() => healthy),
        { ...req, candidates: undefined },
      ),
    ).toHaveLength(0)
    expect(
      ranked(
        models.map(() => healthy),
        { ...req, candidates: ["openai/b"] },
      ).map((item) => item.model.id),
    ).toEqual([ModelID.make("b")])
    expect(
      ranked(
        models.map(() => healthy),
        { ...req, candidates: [] },
      ),
    ).toHaveLength(0)
  })
  test("unknown catalog limits reuse manual fallback while explicit limits still filter", () => {
    const model = ProviderTest.model({ id: ModelID.make("a"), limit: { context: 0, output: 0 } })
    expect(ModelRouting.rank([model], req, () => healthy, new Set())).toHaveLength(1)
    expect(
      ModelRouting.rank([{ ...model, limit: { context: 0, output: 512 } }], req, () => healthy, new Set()),
    ).toHaveLength(0)
    expect(
      ModelRouting.rank([{ ...model, limit: { context: 500, output: 0 } }], req, () => healthy, new Set()),
    ).toHaveLength(0)
  })
  test("vision including nested tool screenshots, tools, context and output limits never downgrade", () => {
    expect(
      ModelRouting.modalities([{ role: "tool", content: [{ output: { value: [{ type: "image-data" }] } }] }]).has(
        "image",
      ),
    ).toBe(true)
    expect(
      ranked(
        models.map(() => healthy),
        { ...req, modalities: new Set(["image"]) },
      ),
    ).toHaveLength(0)
    expect(
      ranked(
        models.map(() => healthy),
        { ...req, inputTokens: 200_000 },
      ),
    ).toHaveLength(0)
    expect(
      ranked(
        models.map(() => healthy),
        { ...req, outputTokens: 20_000 },
      ),
    ).toHaveLength(0)
    expect(
      ModelRouting.rank(
        [ProviderTest.model({ capabilities: { ...models[0].capabilities, toolcall: false } })],
        req,
        () => healthy,
        new Set(),
      ),
    ).toHaveLength(0)
    expect(
      ranked(
        models.map(() => healthy),
        { ...req, npm: "unsupported" },
      ),
    ).toHaveLength(0)
  })
  test("nonblocking yellow remains available while unknown health is excluded", () => {
    expect(ranked(models.map(() => ({ ...healthy, availability: "busy" })))[0].tier).toBe(2)
    expect(ranked(models.map(() => ({ ...healthy, availability: "unknown" })))).toHaveLength(0)
  })
  test("settings reject invalid, fractional and out-of-range timeout values", () => {
    const decode = Schema.decodeUnknownSync(ConfigModelRouting.Info)
    for (const idleTimeoutMs of [0, 14999, 600001, 15000.5, 15001, NaN, Infinity, "60000"])
      expect(() => decode({ idleTimeoutMs })).toThrow()
    expect(decode({ idleTimeoutMs: 120000 })).toEqual({ idleTimeoutMs: 120000 })
  })
  test("only explicit temporary status errors can fail over", () => {
    expect(ModelStatusClassify.classify(ModelStatusClassify.extract(new ModelRouting.IdleTimeout()))).toEqual({
      kind: "timeout",
      reasonCode: "REQUEST_TIMEOUT",
    })
    for (const statusCode of [429, 502, 503, 504]) expect(ModelRouting.recoverable({ statusCode })).toBe(true)
    for (const statusCode of [400, 401, 403, 404, 500]) expect(ModelRouting.recoverable({ statusCode })).toBe(false)
    expect(ModelRouting.recoverable(new Error("fetch failed"))).toBe(false)
    expect(ModelRouting.recoverable({ statusCode: 429, message: "insufficient_quota" })).toBe(false)
    expect(ModelRouting.recoverable({ statusCode: 503, message: "content policy refusal" })).toBe(false)
    expect(ModelRouting.recoverable(new ModelRouting.LocalInterruption("provider-changed"))).toBe(false)
    expect(ModelRouting.recoverable(new ModelRouting.RoutingBlocked())).toBe(false)
    expect(ModelRouting.recoverable({ statusCode: 500, message: "system cpu overloaded" })).toBe(true)
    expect(ModelRouting.recoverable({ statusCode: 500, message: "server is busy" })).toBe(true)
    expect(ModelRouting.recoverable({ statusCode: 529, message: "overloaded" })).toBe(true)
    expect(ModelRouting.recoverable({ statusCode: 500, message: "internal server error" })).toBe(false)
    expect(
      ModelRouting.recoverable({
        name: "AI_InvalidResponseDataError",
        message: "Response stream ended without a finish reason.",
      }),
    ).toBe(true)
    expect(
      ModelRouting.recoverable({
        name: "StreamIncompleteError",
        data: { message: "Response stream ended without a finish reason." },
      }),
    ).toBe(true)
    expect(
      ModelRouting.recoverable({
        name: "AI_InvalidResponseDataError",
        message: "Expected 'id' to be a string.",
      }),
    ).toBe(false)
    expect(
      ModelRouting.recoverable({
        message: "provider wrapper",
        cause: {
          name: "AI_InvalidResponseDataError",
          message: "Response stream ended without a finish reason.",
        },
      }),
    ).toBe(true)
    expect(
      ModelRouting.recoverable({
        statusCode: 401,
        message: "Response stream ended without a finish reason.",
        cause: { name: "AI_InvalidResponseDataError", message: "Response stream ended without a finish reason." },
      }),
    ).toBe(false)
    expect(
      ModelRouting.recoverable({
        statusCode: 503,
        message: "provider unavailable",
        cause: { name: "AbortError", message: "Aborted" },
      }),
    ).toBe(false)
  })

  test("2xx response-processing causes recover only when the underlying failure is explicitly recoverable", () => {
    const wrapper = (cause?: unknown, statusCode = 200) => ({
      name: "AI_APICallError",
      message: "Failed to process successful response",
      statusCode,
      cause,
    })
    expect(
      ModelRouting.recoverable(wrapper({ name: "AI_EmptyResponseBodyError", message: "Empty response body" })),
    ).toBe(true)
    expect(
      ModelRouting.recoverable(wrapper({ name: "AI_EmptyResponseBodyError", message: "Empty response body" }, 204)),
    ).toBe(true)
    expect(ModelRouting.recoverable(wrapper({ code: "ECONNRESET", message: "socket closed" }))).toBe(true)
    expect(ModelRouting.recoverable(wrapper({ code: "UND_ERR_SOCKET", message: "socket closed" }))).toBe(true)
    expect(ModelRouting.recoverable(wrapper({ code: "ENOTFOUND", message: "dns failed" }))).toBe(false)
    expect(ModelRouting.recoverable(wrapper({ name: "TypeError", message: "ReadableStream is locked" }))).toBe(false)
    expect(ModelRouting.recoverable(wrapper({ name: "TypeError", message: "Body is unusable" }))).toBe(false)
    expect(
      ModelRouting.recoverable(wrapper({ name: "TypeError", message: "Cannot read properties of undefined (reading 'pipeThrough')" })),
    ).toBe(false)
    expect(ModelRouting.recoverable(wrapper({ message: "something odd happened" }))).toBe(false)
    expect(ModelRouting.recoverable(wrapper(undefined))).toBe(false)
    expect(ModelRouting.recoverable({ statusCode: 200, message: "unknown 200" })).toBe(false)
    expect(ModelRouting.recoverable({ statusCode: 204, message: "ok but empty" })).toBe(true)
  })

  test("connection resets can recover without broadening auth, certificate, offline or cancel retries", () => {
    const message =
      "Cannot connect to API: Client network socket disconnected before secure TLS connection was established"
    expect(ModelRouting.recoverable({ name: "APIError", data: { message, isRetryable: true } })).toBe(true)
    for (const code of ["ECONNRESET", "UND_ERR_SOCKET", "ConnectionClosed"])
      expect(ModelRouting.recoverable(new Error("fetch failed", { cause: { code } }))).toBe(true)
    for (const code of [
      "ENOTFOUND",
      "ENETUNREACH",
      "CERT_HAS_EXPIRED",
      "ERR_TLS_CERT_ALTNAME_INVALID",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "DEPTH_ZERO_SELF_SIGNED_CERT",
    ])
      expect(ModelRouting.recoverable({ message, code })).toBe(false)
    for (const statusCode of [400, 401, 402, 403, 404, 500])
      expect(ModelRouting.recoverable({ statusCode, message, cause: { code: "ECONNRESET" } })).toBe(false)
    expect(ModelRouting.recoverable({ name: "AbortError", message, code: "ECONNRESET" })).toBe(false)
    expect(ModelRouting.recoverable({ message: `content policy refusal: ${message}` })).toBe(false)
  })
})

describe("Auto idle timeout defaults and recovery budget", () => {
  test("unconfigured idle timeout defaults to 120s and explicit values are preserved", () => {
    expect(ModelRouting.autoIdleTimeoutMs()).toBe(120_000)
    expect(ModelRouting.autoIdleTimeoutMs({})).toBe(120_000)
    expect(ModelRouting.autoIdleTimeoutMs({ idleTimeoutMs: 60_000 })).toBe(60_000)
    expect(ModelRouting.autoIdleTimeoutMs({ idleTimeoutMs: 180_000 })).toBe(180_000)
  })

  test("timeout keeps the existing retry cap and recovery budget limits", () => {
    expect(ModelRouting.autoMaxDispatches(new ModelRouting.IdleTimeout())).toBe(2)
    expect(ModelRouting.autoMaxDispatches({ statusCode: 503, message: "unavailable" })).toBe(3)
    expect(ModelRouting.autoRecoveryBudget(60_000)).toBe(180_000)
    expect(ModelRouting.autoRecoveryBudget(120_000)).toBe(360_000)
    expect(ModelRouting.autoRecoveryBudget(180_000)).toBe(540_000)
    expect(ModelRouting.autoRecoveryBudget(600_000)).toBe(600_000)
  })
})

describe("parsed-stream watchdog and attempt fence", () => {
  const event = (type: "text-delta" | "reasoning-delta", text: string) => ({ type, id: "1", text })
  const gate = () => {
    let resolve = () => {}
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    return { promise, resolve }
  }
  const fakeClock = () => {
    const state = {
      now: 0,
      jobs: [] as { at: number; callback: () => void; cancelled: boolean }[],
    }
    const clock = {
      now: () => state.now,
      schedule(callback: () => void, ms: number) {
        const job = { at: state.now + ms, callback, cancelled: false }
        state.jobs.push(job)
        return () => {
          job.cancelled = true
        }
      },
    }
    const run = (until: number) => {
      state.jobs.filter((job) => !job.cancelled && job.at <= until).forEach((job) => job.callback())
    }
    return { state, clock, run }
  }
  test("empty events cannot extend first-response timeout; late content is fenced", async () => {
    const ctrl = new AbortController()
    const watchdog = new ModelRouting.Watchdog(20, ctrl)
    watchdog.start()
    const received: string[] = []
    async function* source() {
      while (!ctrl.signal.aborted) {
        yield event("text-delta", "")
        await Bun.sleep(3)
      }
      yield event("text-delta", "late")
    }
    await expect(
      (async () => {
        for await (const item of watchdog.events(source())) if (item.type === "text-delta") received.push(item.text)
      })(),
    ).rejects.toBeInstanceOf(ModelRouting.IdleTimeout)
    expect(received).not.toContain("late")
    expect(ctrl.signal.aborted).toBe(true)
  })
  test("empty text/reasoning placeholders neither extend timeout nor block safe failover", async () => {
    const watchdog = new ModelRouting.Watchdog(20, new AbortController())
    watchdog.start()
    async function* source() {
      yield { type: "text-start", id: "t" } as never
      yield { type: "reasoning-start", id: "r" } as never
      yield event("text-delta", "")
      yield event("reasoning-delta", "")
      yield { type: "tool-input-delta", id: "c", delta: "" } as never
      await new Promise(() => {})
    }
    let caught: unknown
    try {
      for await (const _ of watchdog.events(source())) {
      }
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ModelRouting.IdleTimeout)
    expect(watchdog.committed).toBe(false)
    expect(ModelRouting.recoverable(caught)).toBe(true)
  })
  test("non-empty reasoning or text commits content and prevents later failover", async () => {
    for (const type of ["text-delta", "reasoning-delta"] as const) {
      const watchdog = new ModelRouting.Watchdog(20, new AbortController())
      watchdog.start()
      async function* source() {
        yield event(type, "visible")
        await new Promise(() => {})
      }
      await expect(
        (async () => {
          for await (const _ of watchdog.events(source())) {
          }
        })(),
      ).rejects.toBeInstanceOf(ModelRouting.IdleTimeout)
      expect(watchdog.committed).toBe(true)
    }
  })
  test("finish-step commits the step and prevents failover", async () => {
    const watchdog = new ModelRouting.Watchdog(20, new AbortController())
    watchdog.start()
    async function* source() {
      yield { type: "finish-step" } as never
      await new Promise(() => {})
    }
    await expect(
      (async () => {
        for await (const _ of watchdog.events(source())) {
        }
      })(),
    ).rejects.toBeInstanceOf(ModelRouting.IdleTimeout)
    expect(watchdog.committed).toBe(true)
  })
  test("tool execution pauses the watchdog and resumes timing for a post-tool stall", async () => {
    const watchdog = new ModelRouting.Watchdog(20, new AbortController())
    watchdog.start()
    async function* source() {
      watchdog.tool()
      await Bun.sleep(40)
      expect(watchdog.ctrl.signal.aborted).toBe(false)
      watchdog.resume()
      await new Promise(() => {})
      yield event("text-delta", "late")
    }
    await expect(
      (async () => {
        for await (const _ of watchdog.events(source())) {
        }
      })(),
    ).rejects.toBeInstanceOf(ModelRouting.IdleTimeout)
    expect(watchdog.committed).toBe(true)
    expect(watchdog.ctrl.signal.aborted).toBe(true)
  })
  test("valid text and reasoning keep an attempt alive beyond its idle duration", async () => {
    const watchdog = new ModelRouting.Watchdog(30, new AbortController())
    watchdog.start()
    async function* source() {
      for (let i = 0; i < 8; i++) {
        yield event(i % 2 ? "text-delta" : "reasoning-delta", "new")
        await Bun.sleep(8)
      }
      yield { type: "finish" } as never
    }
    const received = []
    for await (const item of watchdog.events(source())) received.push(item)
    expect(received).toHaveLength(9)
  })
  test("tool execution pauses model timeout and prevents replay", async () => {
    const watchdog = new ModelRouting.Watchdog(10, new AbortController())
    watchdog.start()
    watchdog.tool()
    await Bun.sleep(25)
    expect(watchdog.committed).toBe(true)
    expect(watchdog.ctrl.signal.aborted).toBe(false)
    watchdog.dispose()
  })
  test("parallel tool completion keeps the watchdog paused until every tool finishes", async () => {
    const watchdog = new ModelRouting.Watchdog(20, new AbortController())
    watchdog.start()
    async function* source() {
      watchdog.tool()
      watchdog.tool()
      await Bun.sleep(25)
      expect(watchdog.ctrl.signal.aborted).toBe(false)
      watchdog.resume()
      await Bun.sleep(25)
      expect(watchdog.ctrl.signal.aborted).toBe(false)
      watchdog.resume()
      await new Promise(() => {})
      yield event("text-delta", "late")
    }
    await expect(
      (async () => {
        for await (const _ of watchdog.events(source())) {
        }
      })(),
    ).rejects.toBeInstanceOf(ModelRouting.IdleTimeout)
    expect(watchdog.committed).toBe(true)
    expect(watchdog.ctrl.signal.aborted).toBe(true)
  })
  test("cancel or revoked authority blocks tool dispatch", () => {
    const ctrl = new AbortController()
    const watchdog = new ModelRouting.Watchdog(10, ctrl)
    ctrl.abort()
    expect(() => watchdog.tool()).toThrow()
    expect(watchdog.committed).toBe(false)
    const revoked = new ModelRouting.Watchdog(10, new AbortController(), () => false)
    expect(() => revoked.tool()).toThrow()
  })
  test("fake monotonic clock verifies 15s, 60s, 120s and 600s deadlines and sleep protection", async () => {
    for (const timeout of [15000, 60000, 120000, 600000]) {
      let now = 0
      const jobs: { at: number; callback: () => void; cancelled: boolean }[] = []
      const clock = {
        now: () => now,
        schedule(callback: () => void, ms: number) {
          const job = { at: now + ms, callback, cancelled: false }
          jobs.push(job)
          return () => {
            job.cancelled = true
          }
        },
      }
      const watchdog = new ModelRouting.Watchdog(timeout, new AbortController(), () => true, undefined, clock)
      async function* pending() {
        await new Promise(() => {})
        yield event("text-delta", "late")
      }
      watchdog.start()
      const result = watchdog.events(pending()).next()
      now = timeout - 1
      expect(watchdog.ctrl.signal.aborted).toBe(false)
      now++
      jobs.filter((job) => !job.cancelled && job.at <= now).forEach((job) => job.callback())
      await expect(result).rejects.toBeInstanceOf(ModelRouting.IdleTimeout)
      expect(watchdog.waited).toBe(timeout)
      expect(jobs.every((job) => job.cancelled)).toBe(true)

      const sleeping = new ModelRouting.Watchdog(timeout, new AbortController(), () => true, undefined, clock)
      sleeping.start()
      const wake = sleeping.events(pending()).next()
      now += timeout + 5001
      jobs.filter((job) => !job.cancelled && job.at <= now).forEach((job) => job.callback())
      await expect(wake).rejects.toThrow("连接等待已中断")
      expect(ModelRouting.isLocalWait(sleeping.ctrl.signal.reason)).toBe(true)
      expect(ModelRouting.recoverable(sleeping.ctrl.signal.reason)).toBe(false)
    }
  })

  test("default 120s idle timeout fires only when no output arrives", async () => {
    const clock = fakeClock()
    const watchdog = new ModelRouting.Watchdog(
      ModelRouting.DEFAULT_AUTO_IDLE_TIMEOUT_MS,
      new AbortController(),
      () => true,
      undefined,
      clock.clock,
    )
    async function* silent() {
      await new Promise(() => {})
      yield event("text-delta", "late")
    }
    watchdog.start()
    const result = watchdog.events(silent()).next()
    clock.state.now = ModelRouting.DEFAULT_AUTO_IDLE_TIMEOUT_MS - 1
    clock.run(clock.state.now)
    expect(watchdog.ctrl.signal.aborted).toBe(false)
    clock.state.now = ModelRouting.DEFAULT_AUTO_IDLE_TIMEOUT_MS
    clock.run(clock.state.now)
    await expect(result).rejects.toBeInstanceOf(ModelRouting.IdleTimeout)
  })

  test("continuous output keeps a 120s idle watchdog alive past 120s of total generation", async () => {
    const clock = fakeClock()
    const watchdog = new ModelRouting.Watchdog(
      ModelRouting.DEFAULT_AUTO_IDLE_TIMEOUT_MS,
      new AbortController(),
      () => true,
      undefined,
      clock.clock,
    )
    const gates = Array.from({ length: 13 }, gate)
    async function* source() {
      for (const item of gates) {
        await item.promise
        yield event("text-delta", "chunk")
      }
      yield { type: "finish" } as never
    }
    watchdog.start()
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    for (const item of gates) {
      const next = iterator.next()
      clock.state.now += 10_000
      clock.run(clock.state.now)
      item.resolve()
      const result = await next
      expect(result.done).toBe(false)
      expect(result.value).toMatchObject({ type: "text-delta" })
    }
    expect(clock.state.now).toBeGreaterThan(ModelRouting.DEFAULT_AUTO_IDLE_TIMEOUT_MS)
    const finish = await iterator.next()
    expect(finish.value).toMatchObject({ type: "finish" })
    expect(watchdog.ctrl.signal.aborted).toBe(false)
    await iterator.next()
  })

  test("downstream processing time does not consume the idle budget", async () => {
    const first = gate()
    const watchdog = new ModelRouting.Watchdog(40, new AbortController())
    watchdog.start()
    async function* source() {
      yield event("text-delta", "first")
      await first.promise
      yield event("text-delta", "second")
      yield { type: "finish" } as never
    }
    const received: string[] = []
    for await (const item of watchdog.events(source())) {
      if (item.type === "text-delta") received.push(item.text)
      if (item.type === "text-delta" && item.text === "first") {
        await Bun.sleep(80)
        first.resolve()
      }
    }
    expect(received).toEqual(["first", "second"])
  })

  test("tool-input-start renews once per interval and reuses the wake", async () => {
    let now = 0
    const jobs: { at: number; callback: () => void; cancelled: boolean }[] = []
    const clock = {
      now: () => now,
      schedule(callback: () => void, ms: number) {
        const job = { at: now + ms, callback, cancelled: false }
        jobs.push(job)
        return () => {
          job.cancelled = true
        }
      },
    }
    const first = gate()
    const second = gate()
    const third = gate()
    const watchdog = new ModelRouting.Watchdog(100, new AbortController(), () => true, undefined, clock)
    watchdog.start()
    async function* source() {
      await first.promise
      yield { type: "tool-input-start", id: "1" } as never
      await second.promise
      yield { type: "tool-input-start", id: "1" } as never
      await third.promise
      yield { type: "tool-input-start", id: "1" } as never
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    const firstEvent = iterator.next()
    await Bun.sleep(1)
    now = 40
    first.resolve()
    await firstEvent
    const secondEvent = iterator.next()
    await Bun.sleep(1)
    now = 60
    second.resolve()
    await secondEvent
    const thirdEvent = iterator.next()
    await Bun.sleep(1)
    now = 80
    third.resolve()
    await thirdEvent
    const pending = iterator.next()
    await Bun.sleep(1)
    now = 140
    jobs.filter((job) => !job.cancelled && job.at <= now).forEach((job) => job.callback())
    await expect(pending).rejects.toBeInstanceOf(ModelRouting.IdleTimeout)
    expect(watchdog.committed).toBe(true)
    expect(watchdog.waited).toBe(140)
  })

  test("a wake with remaining budget restarts the running interval", async () => {
    let now = 0
    const jobs: { at: number; callback: () => void; cancelled: boolean }[] = []
    const clock = {
      now: () => now,
      schedule(callback: () => void, ms: number) {
        const job = { at: now + ms, callback, cancelled: false }
        jobs.push(job)
        return () => {
          job.cancelled = true
        }
      },
    }
    const first = gate()
    const watchdog = new ModelRouting.Watchdog(100, new AbortController(), () => true, undefined, clock)
    watchdog.start()
    async function* source() {
      await first.promise
      yield event("text-delta", "x")
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    const eventResult = iterator.next()
    await Bun.sleep(1)
    now = 60
    first.resolve()
    await eventResult
    const pending = iterator.next()
    await Bun.sleep(1)
    now = 100
    jobs.filter((job) => !job.cancelled && job.at <= now).forEach((job) => job.callback())
    expect(watchdog.ctrl.signal.aborted).toBe(false)
    now = 160
    jobs.filter((job) => !job.cancelled && job.at <= now).forEach((job) => job.callback())
    await expect(pending).rejects.toBeInstanceOf(ModelRouting.IdleTimeout)
    expect(watchdog.waited).toBe(160)
  })

  test("a delayed old wake does not fail while effective budget remains", async () => {
    let now = 0
    const jobs: { at: number; callback: () => void; cancelled: boolean }[] = []
    const clock = {
      now: () => now,
      schedule(callback: () => void, ms: number) {
        const job = { at: now + ms, callback, cancelled: false }
        jobs.push(job)
        return () => {
          job.cancelled = true
        }
      },
    }
    const first = gate()
    const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, clock)
    watchdog.start()
    async function* source() {
      await first.promise
      yield event("text-delta", "x")
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    const firstEvent = iterator.next()
    await Bun.sleep(1)
    now = 55_000
    first.resolve()
    await firstEvent
    const pending = iterator.next()
    await Bun.sleep(1)
    now = 66_000
    jobs.filter((job) => !job.cancelled && job.at <= now).forEach((job) => job.callback())
    expect(watchdog.ctrl.signal.aborted).toBe(false)
    now = 115_000
    jobs.filter((job) => !job.cancelled && job.at <= now).forEach((job) => job.callback())
    await expect(pending).rejects.toBeInstanceOf(ModelRouting.IdleTimeout)
    expect(watchdog.waited).toBe(115_000)
  })

  test("an invalid event before the timer classifies a local delay consistently", async () => {
    let now = 0
    const jobs: { at: number; callback: () => void; cancelled: boolean }[] = []
    const clock = {
      now: () => now,
      schedule(callback: () => void, ms: number) {
        const job = { at: now + ms, callback, cancelled: false }
        jobs.push(job)
        return () => {
          job.cancelled = true
        }
      },
    }
    const first = gate()
    const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, clock)
    watchdog.start()
    async function* source() {
      await first.promise
      yield event("text-delta", "")
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    const firstEvent = iterator.next()
    await Bun.sleep(1)
    now = 66_000
    first.resolve()
    await firstEvent
    let caught: unknown
    await iterator.next().catch((error) => {
      caught = error
    })
    expect(caught).toBeInstanceOf(ModelRouting.LocalWaitError)
    expect(ModelRouting.recoverable(caught)).toBe(false)
    expect(watchdog.committed).toBe(false)
    expect(jobs.every((job) => job.cancelled)).toBe(true)
  })

  test("a late timer reports a local wait when the effective budget is exhausted", async () => {
    const fake = fakeClock()
    const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, fake.clock)
    watchdog.start()
    async function* source() {
      await new Promise(() => {})
      yield event("text-delta", "late")
    }
    const pending = watchdog.events(source()).next()
    await Bun.sleep(1)
    fake.state.now = 66_000
    fake.run(66_000)
    let caught: unknown
    await pending.catch((error) => {
      caught = error
    })
    expect(caught).toBeInstanceOf(ModelRouting.LocalWaitError)
    expect(ModelRouting.recoverable(caught)).toBe(false)
    expect(watchdog.waited).toBe(66_000)
  })

  test("other invalid events before the timer use the same local-wait classification", async () => {
    const invalidEvents = [
      { type: "reasoning-delta", text: "" },
      { type: "tool-input-delta", delta: "" },
      { type: "text-start" },
      { type: "reasoning-start" },
    ] as const
    for (const invalid of invalidEvents) {
      const fake = fakeClock()
      const release = gate()
      const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, fake.clock)
      watchdog.start()
      async function* source() {
        await release.promise
        yield invalid as never
        await new Promise(() => {})
      }
      const iterator = watchdog.events(source())[Symbol.asyncIterator]()
      const firstEvent = iterator.next()
      await Bun.sleep(1)
      fake.state.now = 66_000
      release.resolve()
      await firstEvent
      let caught: unknown
      await iterator.next().catch((error) => {
        caught = error
      })
      expect(caught).toBeInstanceOf(ModelRouting.LocalWaitError)
      expect(ModelRouting.recoverable(caught)).toBe(false)
    }
  })

  test("a repeated tool boundary does not renew a late budget", async () => {
    const fake = fakeClock()
    const release = gate()
    const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, fake.clock)
    watchdog.start()
    async function* source() {
      yield { type: "tool-input-start", id: "1" } as never
      await release.promise
      yield { type: "tool-input-start", id: "1" } as never
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    await iterator.next()
    const pending = iterator.next()
    await Bun.sleep(1)
    fake.state.now = 66_000
    release.resolve()
    await pending
    let caught: unknown
    await iterator.next().catch((error) => {
      caught = error
    })
    expect(caught).toBeInstanceOf(ModelRouting.LocalWaitError)
    expect(ModelRouting.recoverable(caught)).toBe(false)
  })

  test("timer and invalid-event timeout entries agree at the 5000ms boundary", async () => {
    for (const late of [60_000, 61_000, 64_999, 65_000, 65_001]) {
      const expected = late > 65_000 ? ModelRouting.LocalWaitError : ModelRouting.IdleTimeout
      {
        const fake = fakeClock()
        const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, fake.clock)
        watchdog.start()
        async function* source() {
          await new Promise(() => {})
          yield event("text-delta", "late")
        }
        const pending = watchdog.events(source()).next()
        await Bun.sleep(1)
        fake.state.now = late
        fake.run(late)
        let caught: unknown
        await pending.catch((error) => {
          caught = error
        })
        expect(caught).toBeInstanceOf(expected)
      }
      {
        const fake = fakeClock()
        const release = gate()
        const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, fake.clock)
        watchdog.start()
        async function* source() {
          await release.promise
          yield event("text-delta", "")
          await new Promise(() => {})
        }
        const iterator = watchdog.events(source())[Symbol.asyncIterator]()
        const firstEvent = iterator.next()
        await Bun.sleep(1)
        fake.state.now = late
        release.resolve()
        await firstEvent
        let caught: unknown
        await iterator.next().catch((error) => {
          caught = error
        })
        expect(caught).toBeInstanceOf(expected)
      }
    }
  })

  test("valid progress clears an overdue state and the next normal wait uses IdleTimeout", async () => {
    const fake = fakeClock()
    const release = gate()
    const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, fake.clock)
    watchdog.start()
    async function* source() {
      await release.promise
      yield event("text-delta", "valid")
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    const firstEvent = iterator.next()
    await Bun.sleep(1)
    fake.state.now = 66_000
    release.resolve()
    await firstEvent
    const pending = iterator.next()
    await Bun.sleep(1)
    fake.run(66_000)
    expect(watchdog.ctrl.signal.aborted).toBe(false)
    fake.state.now = 126_000
    fake.run(126_000)
    let caught: unknown
    await pending.catch((error) => {
      caught = error
    })
    expect(caught).toBeInstanceOf(ModelRouting.IdleTimeout)
    expect(watchdog.waited).toBe(126_000)
  })

  test("a committed attempt reports a local wait instead of a model timeout", async () => {
    const fake = fakeClock()
    const release = gate()
    const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, fake.clock)
    watchdog.start()
    async function* source() {
      yield event("text-delta", "partial")
      await release.promise
      yield event("text-delta", "")
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    const firstEvent = await iterator.next()
    expect(firstEvent).toMatchObject({ value: { type: "text-delta", text: "partial" } })
    const pending = iterator.next()
    await Bun.sleep(1)
    fake.state.now = 66_000
    release.resolve()
    await pending
    let caught: unknown
    await iterator.next().catch((error) => {
      caught = error
    })
    expect(caught).toBeInstanceOf(ModelRouting.LocalWaitError)
    expect(ModelRouting.recoverable(caught)).toBe(false)
    expect(watchdog.committed).toBe(true)
  })

  test("finish clears generation overdue before starting close protection", async () => {
    const fake = fakeClock()
    const release = gate()
    const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, fake.clock)
    watchdog.start()
    async function* source() {
      await release.promise
      yield { type: "finish" } as never
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    const first = iterator.next()
    await Bun.sleep(1)
    fake.state.now = 66_000
    release.resolve()
    await first
    expect(watchdog.phase).toBe("close")
    const pending = iterator.next()
    await Bun.sleep(1)
    fake.state.now = 126_000
    fake.run(126_000)
    let caught: unknown
    await pending.catch((error) => {
      caught = error
    })
    expect(caught).toBeInstanceOf(ModelRouting.CloseTimeout)
  })

  test("a local delay during close protection reports LocalWaitError", async () => {
    const fake = fakeClock()
    const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, fake.clock)
    watchdog.start()
    async function* source() {
      yield { type: "finish" } as never
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    await iterator.next()
    const pending = iterator.next()
    await Bun.sleep(1)
    fake.state.now = 66_000
    fake.run(66_000)
    let caught: unknown
    await pending.catch((error) => {
      caught = error
    })
    expect(caught).toBeInstanceOf(ModelRouting.LocalWaitError)
    expect(ModelRouting.recoverable(caught)).toBe(false)
  })

  test("tail events after finish do not refresh the close budget", async () => {
    const fake = fakeClock()
    const release = gate()
    const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, fake.clock)
    watchdog.start()
    async function* source() {
      yield { type: "finish" } as never
      await release.promise
      yield event("text-delta", "tail")
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    await iterator.next()
    const pending = iterator.next()
    await Bun.sleep(1)
    fake.state.now = 30_000
    release.resolve()
    await pending
    const next = iterator.next()
    await Bun.sleep(1)
    fake.state.now = 60_000
    fake.run(60_000)
    let caught: unknown
    await next.catch((error) => {
      caught = error
    })
    expect(caught).toBeInstanceOf(ModelRouting.CloseTimeout)
  })

  test("a committed attempt restores the full timeout after a clipped first response", async () => {
    let now = 0
    const jobs: { at: number; callback: () => void; cancelled: boolean }[] = []
    const clock = {
      now: () => now,
      schedule(callback: () => void, ms: number) {
        const job = { at: now + ms, callback, cancelled: false }
        jobs.push(job)
        return () => {
          job.cancelled = true
        }
      },
    }
    const first = gate()
    const watchdog = new ModelRouting.Watchdog(10_000, new AbortController(), () => true, undefined, clock, 60_000)
    watchdog.start()
    async function* source() {
      await first.promise
      yield event("text-delta", "x")
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    const firstEvent = iterator.next()
    await Bun.sleep(1)
    now = 5_000
    first.resolve()
    await firstEvent
    const pending = iterator.next()
    await Bun.sleep(1)
    now = 10_000
    jobs.filter((job) => !job.cancelled && job.at <= now).forEach((job) => job.callback())
    expect(watchdog.ctrl.signal.aborted).toBe(false)
    now = 65_000
    jobs.filter((job) => !job.cancelled && job.at <= now).forEach((job) => job.callback())
    await expect(pending).rejects.toBeInstanceOf(ModelRouting.IdleTimeout)
    expect(watchdog.waited).toBe(65_000)
  })

  test("downstream and overlapping tool time pause the budget without double deduction", async () => {
    let now = 0
    const jobs: { at: number; callback: () => void; cancelled: boolean }[] = []
    const clock = {
      now: () => now,
      schedule(callback: () => void, ms: number) {
        const job = { at: now + ms, callback, cancelled: false }
        jobs.push(job)
        return () => {
          job.cancelled = true
        }
      },
    }
    const first = gate()
    const second = gate()
    const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, clock)
    watchdog.start()
    async function* source() {
      await first.promise
      yield event("text-delta", "")
      await second.promise
      yield event("text-delta", "second")
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    const firstEvent = iterator.next()
    await Bun.sleep(1)
    now = 40_000
    first.resolve()
    await firstEvent
    watchdog.tool()
    now = 60_000
    jobs.filter((job) => !job.cancelled && job.at <= now).forEach((job) => job.callback())
    now = 90_000
    watchdog.resume()
    now = 130_000
    const pending = iterator.next()
    await Bun.sleep(1)
    now = 150_000
    jobs.filter((job) => !job.cancelled && job.at <= now).forEach((job) => job.callback())
    await expect(pending).rejects.toBeInstanceOf(ModelRouting.IdleTimeout)
    expect(watchdog.waited).toBe(60_000)
    expect(watchdog.pausedMs).toBe(90_000)
  })

  test("waiting for next does not accumulate reactions on one timeout promise", async () => {
    const originalThen = Promise.prototype.then
    const reactions = new Map<Promise<unknown>, number>()
    Promise.prototype.then = function (this: Promise<unknown>, ...args: Parameters<typeof originalThen>) {
      reactions.set(this, (reactions.get(this) ?? 0) + 1)
      return Reflect.apply(originalThen, this, args) as ReturnType<typeof originalThen>
    } as typeof originalThen
    try {
      for (const size of [10_000, 50_000]) {
        reactions.clear()
        const watchdog = new ModelRouting.Watchdog(60_000, new AbortController())
        watchdog.start()
        async function* source() {
          for (let index = 0; index < size; index++) yield event("text-delta", "x")
          yield { type: "finish" } as never
        }
        let count = 0
        for await (const _ of watchdog.events(source())) count++
        expect(count).toBe(size + 1)
        expect(Math.max(...reactions.values())).toBeLessThanOrEqual(2)
      }
    } finally {
      Promise.prototype.then = originalThen
    }
  })

  test("finish starts a bounded close phase only when waiting for close", async () => {
    let now = 0
    const jobs: { at: number; callback: () => void; cancelled: boolean }[] = []
    const clock = {
      now: () => now,
      schedule(callback: () => void, ms: number) {
        const job = { at: now + ms, callback, cancelled: false }
        jobs.push(job)
        return () => {
          job.cancelled = true
        }
      },
    }
    const finish = gate()
    const watchdog = new ModelRouting.Watchdog(100, new AbortController(), () => true, undefined, clock)
    watchdog.start()
    async function* source() {
      await finish.promise
      yield { type: "finish" } as never
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    const first = iterator.next()
    await Bun.sleep(1)
    now = 50
    finish.resolve()
    await first
    expect(watchdog.phase).toBe("close")
    expect(jobs.filter((job) => !job.cancelled)).toHaveLength(0)
    now = 250
    const pending = iterator.next()
    await Bun.sleep(1)
    expect(jobs.filter((job) => !job.cancelled).map((job) => job.at)).toEqual([350])
    now = 350
    jobs.filter((job) => !job.cancelled && job.at <= now).forEach((job) => job.callback())
    let caught: unknown
    await pending.catch((error) => {
      caught = error
    })
    expect(ModelRouting.isCloseTimeout(caught)).toBe(true)
    expect(ModelRouting.recoverable(caught)).toBe(false)
  })

  test("finish with slow downstream processing and a normal close does not time out", async () => {
    const finish = gate()
    const watchdog = new ModelRouting.Watchdog(40, new AbortController())
    watchdog.start()
    async function* source() {
      yield { type: "finish" } as never
      await finish.promise
    }
    const received: string[] = []
    for await (const item of watchdog.events(source())) {
      received.push(item.type)
      if (item.type === "finish") {
        await Bun.sleep(80)
        finish.resolve()
      }
    }
    expect(received).toEqual(["finish"])
  })

  test("cancelling a pending next rejects with the original reason", async () => {
    const ctrl = new AbortController()
    const watchdog = new ModelRouting.Watchdog(60_000, ctrl)
    watchdog.start()
    async function* source() {
      await new Promise(() => {})
      yield event("text-delta", "late")
    }
    const pending = watchdog.events(source()).next()
    const reason = new Error("stop")
    ctrl.abort(reason)
    await expect(pending).rejects.toBe(reason)
    expect(getEventListeners(ctrl.signal, "abort")).toHaveLength(0)
  })

  test("cancellation while yielded rejects on the next pull", async () => {
    const ctrl = new AbortController()
    const watchdog = new ModelRouting.Watchdog(60_000, ctrl)
    watchdog.start()
    async function* source() {
      yield event("text-delta", "first")
      await new Promise(() => {})
    }
    const iterator = watchdog.events(source())[Symbol.asyncIterator]()
    const first = await iterator.next()
    expect(first).toMatchObject({ value: { type: "text-delta", text: "first" } })
    const reason = new Error("stop")
    ctrl.abort(reason)
    await expect(iterator.next()).rejects.toBe(reason)
  })

  test("high-frequency deltas reuse one wake and clear it once", async () => {
    for (const size of [10_000, 50_000]) {
      let now = 0
      let schedules = 0
      const jobs: { at: number; callback: () => void; cancelled: boolean }[] = []
      const clock = {
        now: () => now,
        schedule(callback: () => void, ms: number) {
          schedules++
          const job = { at: now + ms, callback, cancelled: false }
          jobs.push(job)
          return () => {
            job.cancelled = true
          }
        },
      }
      const watchdog = new ModelRouting.Watchdog(60_000, new AbortController(), () => true, undefined, clock)
      watchdog.start()
      async function* source() {
        for (let index = 0; index < size; index++) yield event("text-delta", "x")
        yield { type: "finish" } as never
      }
      let count = 0
      for await (const _ of watchdog.events(source())) count++
      expect(count).toBe(size + 1)
      expect(schedules).toBe(2)
      expect(jobs.every((job) => job.cancelled)).toBe(true)
    }
  })

  test("abort listener count stays bounded across a long stream", async () => {
    const ctrl = new AbortController()
    const watchdog = new ModelRouting.Watchdog(60_000, ctrl)
    expect(getEventListeners(ctrl.signal, "abort")).toHaveLength(1)
    watchdog.start()
    async function* source() {
      for (let index = 0; index < 10_000; index++) yield event("text-delta", "x")
      yield { type: "finish" } as never
    }
    let count = 0
    for await (const _ of watchdog.events(source())) count++
    expect(count).toBe(10_001)
    expect(getEventListeners(ctrl.signal, "abort")).toHaveLength(0)
  })

  test("close timeout is a local failure and not a model timeout", () => {
    const error = new ModelRouting.CloseTimeout()
    expect(ModelRouting.isCloseTimeout(error)).toBe(true)
    expect(ModelRouting.recoverable(error)).toBe(false)
    expect(ModelStatusClassify.classify(ModelStatusClassify.extract(error)).kind).not.toBe("timeout")
  })
})

describe("Auto inference timeout avoidance", () => {
  const inference = (overrides: Record<string, unknown> = {}) => ({
    failureCount: 1,
    failedAtMono: 1,
    cooldownUntilMono: 60_001,
    expiresAtMono: 900_001,
    lastFailureSeq: 1,
    trialInFlight: false,
    cooldownActive: true,
    pendingVerification: false,
    cooldownRemainingMs: 60_000,
    ...overrides,
  })
  const missing = { ...healthy, performanceFresh: false, ttftMs: null, tokensPerSecond: null, sampleCount: 0 }

  test("cooldown excludes a model even when base health is available", () => {
    const health = (key: string) =>
      key.endsWith("::a") ? { ...missing, inference: inference() } : missing
    const order = ModelRouting.rank(models, { ...req, seed: "new-session" }, health, new Set())
    expect(order.map((item) => item.model.id)).not.toContain(ModelID.make("a"))
    expect(order[0].model.id).toBe(ModelID.make("b"))
  })

  test("a fresh speed sample cannot override a recent inference timeout", () => {
    const health = (key: string) =>
      key.endsWith("::a") ? { ...healthy, inference: inference() } : missing
    const order = ModelRouting.rank(models, { ...req, seed: "speed-timeout" }, health, new Set())
    expect(order.map((item) => item.model.id)).not.toContain(ModelID.make("a"))
  })

  test("pending verification sorts after normal candidates and stays out of exploration", () => {
    const health = (key: string) =>
      key.endsWith("::a")
        ? { ...missing, inference: inference({ cooldownActive: false, pendingVerification: true }) }
        : missing
    const order = ModelRouting.rank(models, { ...req, seed: "verify-session" }, health, new Set())
    expect(order[0].model.id).not.toBe(ModelID.make("a"))
    const pendingIndex = order.findIndex((item) => item.model.id === ModelID.make("a"))
    expect(pendingIndex).toBeGreaterThan(0)
    expect(order[pendingIndex]?.inferencePending).toBe(true)
  })

  test("all eligible cooling models report the earliest remaining time", () => {
    const health = (key: string) =>
      key.endsWith("::a")
        ? { ...missing, inference: inference({ cooldownRemainingMs: 30_000 }) }
        : { ...missing, inference: inference({ cooldownRemainingMs: 10_000 }) }
    const diagnosis = ModelRouting.diagnoseSelection(
      models,
      { ...req, candidates: ["openai/a", "openai/b"] },
      health,
      new Set(),
    )
    expect(diagnosis.inferenceCooldownRemainingMs).toBe(10_000)
    expect(diagnosis.counts.reasons.inferenceCooldown).toBe(2)
  })

  test("explicit quota failure is not reported as all models cooling", () => {
    const health = (key: string) => {
      if (key.endsWith("::a")) return { ...missing, inference: inference({ cooldownRemainingMs: 30_000 }) }
      if (key.endsWith("::b"))
        return { ...healthy, availability: "unavailable" as const, reasonCode: "QUOTA_EXHAUSTED" as const }
      return healthy
    }
    const diagnosis = ModelRouting.diagnoseSelection(
      models,
      { ...req, candidates: ["openai/a", "openai/b"] },
      health,
      new Set(),
    )
    expect(diagnosis.counts.reasons.inferenceCooldown).toBe(1)
    expect(diagnosis.counts.reasons.explicitFailure).toBe(1)
    expect(ModelRouting.selectionMessage(diagnosis.counts)).toContain("健康或授权")
  })

  test("image constraints keep unsupported shorter cooling candidates out of recovery time", () => {
    const imageCapabilities = {
      ...ProviderTest.model().capabilities,
      input: { ...ProviderTest.model().capabilities.input, image: true },
    }
    const imageModel = ProviderTest.model({ id: ModelID.make("a"), capabilities: imageCapabilities })
    const textModel = ProviderTest.model({ id: ModelID.make("b") })
    const health = (key: string) =>
      key.endsWith("::a")
        ? { ...missing, inference: inference({ cooldownRemainingMs: 30_000 }) }
        : { ...missing, inference: inference({ cooldownRemainingMs: 5_000 }) }
    const diagnosis = ModelRouting.diagnoseSelection(
      [imageModel, textModel],
      {
        ...req,
        candidates: ["openai/a", "openai/b"],
        modalities: new Set(["image"]) as ModelRouting.Requirements["modalities"],
      },
      health,
      new Set(),
    )
    expect(diagnosis.inferenceCooldownRemainingMs).toBe(30_000)
    expect(diagnosis.counts.reasons.inferenceCooldown).toBe(1)
    expect(diagnosis.counts.reasons.unsupportedModality).toBe(1)
  })

  test("inference-owned timeout status is not reclassified as an explicit health failure", () => {
    const health = (key: string) =>
      key.endsWith("::a")
        ? {
            ...missing,
            availability: "unavailable" as const,
            reasonCode: "REQUEST_TIMEOUT" as const,
            inference: inference({ failureCount: 3, cooldownRemainingMs: 30_000 }),
          }
        : missing
    const diagnosis = ModelRouting.diagnoseSelection(
      models,
      { ...req, candidates: ["openai/a"] },
      health,
      new Set(),
    )
    expect(diagnosis.counts.reasons.inferenceCooldown).toBe(1)
    expect(diagnosis.counts.reasons.explicitFailure).toBeUndefined()
  })

  test("a pending model in trial is not selected twice", () => {
    const health = (key: string) =>
      key.endsWith("::a")
        ? {
            ...missing,
            inference: inference({
              cooldownActive: false,
              pendingVerification: true,
              trialInFlight: true,
            }),
          }
        : missing
    const diagnosis = ModelRouting.diagnoseSelection(
      models.map((model) => (model.id === ModelID.make("a") ? model : models[1]!)),
      { ...req, candidates: ["openai/a"] },
      health,
      new Set(),
    )
    expect(diagnosis.counts.reasons.inferenceVerifying).toBe(1)
  })
})

describe("Auto reasoning preference", () => {
  const reasoningModel = (
    id: string,
    variants: Record<string, Record<string, unknown>>,
    extra: Partial<Provider.Model> = {},
  ) =>
    ProviderTest.model({
      id: ModelID.make(id),
      capabilities: { ...ProviderTest.model().capabilities, reasoning: true },
      variants,
      ...extra,
    })
  const reqWith = (variant: string, candidates = ["openai/a", "openai/b"]) => ({
    ...req,
    candidates,
    variant,
  })
  const rankWith = (
    list: Provider.Model[],
    requirements = req,
    health: (key: string) => ModelRouting.Health = () => healthy,
    current?: string,
  ) => ModelRouting.rank(list, requirements, health, new Set(), current)

  test("Off prefers an explicit off-capable model over thinking-only candidates", () => {
    const list = [reasoningModel("a", { high: {}, max: {} }), reasoningModel("b", { none: {}, high: {} })]
    const health = (key: string) => (key.endsWith("::a") ? { ...healthy, ttftMs: 10 } : { ...healthy, ttftMs: 500 })
    expect(rankWith(list, reqWith("none"), health)[0].model.id).toBe(ModelID.make("b"))
  })

  test("Off prefers a non-reasoning model when no candidate has an off variant", () => {
    const list = [reasoningModel("a", { high: {}, max: {} }), ProviderTest.model({ id: ModelID.make("b") })]
    expect(rankWith(list, reqWith("none"))[0].model.id).toBe(ModelID.make("b"))
  })

  test("Off keeps the request usable when every candidate can only think", () => {
    const list = [reasoningModel("a", { high: {}, max: {} }), reasoningModel("b", { high: {}, max: {} })]
    expect(rankWith(list, reqWith("none")).map((item) => item.model.id)).toEqual([ModelID.make("a"), ModelID.make("b")])
  })

  test("Off switches away from an affinity model that cannot disable thinking", () => {
    const list = [reasoningModel("a", { none: {}, high: {} }), reasoningModel("b", { high: {}, max: {} })]
    expect(rankWith(list, reqWith("none"), () => healthy, "openai::b")[0].model.id).toBe(ModelID.make("a"))
  })

  test("ordinary variant matching stays behind health and speed affinity", () => {
    const list = [reasoningModel("a", { max: {} }), reasoningModel("b", { high: {} })]
    const health = (key: string) => (key.endsWith("::a") ? { ...healthy, ttftMs: 90 } : { ...healthy, ttftMs: 100 })
    expect(rankWith(list, reqWith("max"), health, "openai::b")[0].model.id).toBe(ModelID.make("b"))
  })

  test("target variant preference breaks ties between equal health and speed models", () => {
    const list = [reasoningModel("a", { high: {} }), reasoningModel("b", { max: {} })]
    expect(rankWith(list, reqWith("max"))[0].model.id).toBe(ModelID.make("b"))
  })

  test("multimodal, tools and context constraints still filter before variant preference", () => {
    const imageCapable = ProviderTest.model({
      id: ModelID.make("a"),
      capabilities: {
        ...ProviderTest.model().capabilities,
        reasoning: false,
        input: { ...ProviderTest.model().capabilities.input, image: true },
      },
      variants: { none: {} },
    })
    const imageIncapable = reasoningModel("b", { none: {}, high: {} })
    const imageReq = {
      ...reqWith("none"),
      modalities: new Set(["image"]) as ModelRouting.Requirements["modalities"],
    }
    expect(rankWith([imageCapable, imageIncapable], imageReq)[0].model.id).toBe(ModelID.make("a"))
    expect(
      rankWith([ProviderTest.model({ id: ModelID.make("a"), limit: { context: 1000, output: 1000 } })], {
        ...reqWith("none", ["openai/a"]),
        inputTokens: 2000,
      }),
    ).toHaveLength(0)
  })

  const cold: ModelRouting.Health = {
    ...healthy,
    performanceFresh: false,
    ttftMs: null,
    tokensPerSecond: null,
    sampleCount: 0,
  }

  test("seeded first-selection exploration cannot override an explicit matching variant", () => {
    const list = [reasoningModel("a", { max: {} }), ProviderTest.model({ id: ModelID.make("b") })]
    for (const seed of ["ses_1", "ses_2", "ses_3", "ses_4", "ses_5", "ses_6", "ses_7", "ses_8"]) {
      expect(rankWith(list, { ...reqWith("max"), seed }, () => cold)[0].model.id).toBe(ModelID.make("a"))
    }
  })

  test("seeded first-selection exploration preserves High and Low matches", () => {
    for (const variant of ["high", "low"]) {
      const list = [reasoningModel("a", { [variant]: {} }), ProviderTest.model({ id: ModelID.make("b") })]
      for (const seed of ["ses_1", "ses_2", "ses_3"]) {
        expect(rankWith(list, { ...reqWith(variant), seed }, () => cold)[0].model.id).toBe(ModelID.make("a"))
      }
    }
  })

  test("seeded exploration keeps thinking capability and degrades depth when target variant is missing", () => {
    const list = [reasoningModel("a", { high: {} }), ProviderTest.model({ id: ModelID.make("b") })]
    const result = rankWith(list, { ...reqWith("max"), seed: "ses_1" }, () => cold)
    expect(result).toHaveLength(2)
    expect(result[0].model.id).toBe(ModelID.make("a"))
    expect(result[0].thinkingSupported).toBe(true)
    expect(result.every((item) => !item.variantSupported)).toBe(true)
  })

  test("seeded Off keeps an off-capable model and stays usable when none can disable thinking", () => {
    const capable = [reasoningModel("a", { none: {}, high: {} }), ProviderTest.model({ id: ModelID.make("b") })]
    expect(rankWith(capable, { ...reqWith("none"), seed: "ses_1" }, () => cold)[0].variantSupported).toBe(true)
    const incapable = [reasoningModel("a", { high: {}, max: {} }), reasoningModel("b", { high: {}, max: {} })]
    const result = rankWith(incapable, { ...reqWith("none"), seed: "ses_1" }, () => cold)
    expect(result).toHaveLength(2)
    expect(result.every((item) => !item.variantSupported)).toBe(true)
  })

  test("unspecified variant includes reasoning models in cold-start exploration", () => {
    const list = [reasoningModel("a", { max: {} }), ProviderTest.model({ id: ModelID.make("b") })]
    const run = (seed: string) => rankWith(list, { ...req, seed }, () => cold)[0].model.id
    expect(run("ses_1")).toBe(run("ses_1"))
    const seen = new Set(Array.from({ length: 32 }, (_, index) => run(`ses_${index}`)))
    expect(seen.size).toBeGreaterThan(1)
  })

  test("explicit thinking prefers reasoning models over faster non-reasoning models", () => {
    const list = [reasoningModel("a", { low: {}, high: {}, max: {} }), ProviderTest.model({ id: ModelID.make("b") })]
    const health = (key: string) => (key.endsWith("::a") ? cold : healthy)
    expect(rankWith(list, reqWith("max"), health)[0].model.id).toBe(ModelID.make("a"))
    expect(rankWith(list, reqWith("high"), () => healthy)[0].model.id).toBe(ModelID.make("a"))
    expect(rankWith(list, reqWith("low"), () => healthy)[0].model.id).toBe(ModelID.make("a"))
  })

  test("explicit thinking breaks affinity from a non-reasoning current model", () => {
    const list = [reasoningModel("a", { low: {}, high: {}, max: {} }), ProviderTest.model({ id: ModelID.make("b") })]
    const health = (key: string) => (key.endsWith("::a") ? cold : healthy)
    expect(rankWith(list, reqWith("max"), health, "openai::b")[0].model.id).toBe(ModelID.make("a"))
  })

  test("switching from High to Max keeps a compatible reasoning current model", () => {
    const list = [reasoningModel("a", { high: {} }), reasoningModel("b", { max: {} })]
    expect(rankWith(list, reqWith("max"), () => cold, "openai::a")[0].model.id).toBe(ModelID.make("a"))
  })

  test("a model with only Off variants is not treated as thinking-capable", () => {
    const list = [reasoningModel("a", { none: {} }), reasoningModel("b", { high: {} })]
    expect(rankWith(list, reqWith("high"))[0].model.id).toBe(ModelID.make("b"))
  })

  test("a reasoning model without adjustable variants still counts as thinking-capable", () => {
    const list = [reasoningModel("a", {}), ProviderTest.model({ id: ModelID.make("b") })]
    const health = (key: string) => (key.endsWith("::a") ? cold : healthy)
    expect(rankWith(list, reqWith("high"), health)[0].model.id).toBe(ModelID.make("a"))
  })

  test("thinking preference does not bypass image input constraints", () => {
    const reasoningNoImage = reasoningModel("a", { high: {} })
    const nonReasoningImage = ProviderTest.model({
      id: ModelID.make("b"),
      capabilities: {
        ...ProviderTest.model().capabilities,
        input: { ...ProviderTest.model().capabilities.input, image: true },
      },
    })
    const imageReq = {
      ...reqWith("high"),
      modalities: new Set(["image"]) as ModelRouting.Requirements["modalities"],
    }
    expect(rankWith([reasoningNoImage, nonReasoningImage], imageReq)[0].model.id).toBe(ModelID.make("b"))
  })

  test("thinking preference does not bypass context capacity constraints", () => {
    const smallReasoning = reasoningModel("a", { high: {} }, { limit: { context: 1000, output: 1000 } })
    const largeNonReasoning = ProviderTest.model({
      id: ModelID.make("b"),
      limit: { context: 200_000, output: 10_000 },
    })
    expect(rankWith([smallReasoning, largeNonReasoning], { ...reqWith("high"), inputTokens: 50_000 })[0].model.id).toBe(
      ModelID.make("b"),
    )
  })

  test("falls back to non-reasoning when all reasoning candidates are unavailable", () => {
    const list = [reasoningModel("a", { high: {} }), ProviderTest.model({ id: ModelID.make("b") })]
    const health = (key: string) =>
      key.endsWith("::a") ? { ...healthy, availability: "unavailable" as const } : healthy
    expect(rankWith(list, reqWith("high"), health)[0].model.id).toBe(ModelID.make("b"))
  })

  test("unspecified variant keeps speed priority over reasoning capability", () => {
    const list = [reasoningModel("a", { max: {} }), ProviderTest.model({ id: ModelID.make("b") })]
    const health = (key: string) => (key.endsWith("::a") ? cold : healthy)
    expect(rankWith(list, req, health)[0].model.id).toBe(ModelID.make("b"))
  })

  test("seeded exploration cannot override thinking capability when a non-reasoning model has speed data", () => {
    const list = [reasoningModel("a", { max: {} }), ProviderTest.model({ id: ModelID.make("b") })]
    const health = (key: string) => (key.endsWith("::a") ? cold : healthy)
    for (const seed of ["ses_1", "ses_2", "ses_3", "ses_4"]) {
      expect(rankWith(list, { ...reqWith("max"), seed }, health)[0].model.id).toBe(ModelID.make("a"))
    }
  })

  test("continuous Off -> Max -> High -> Off switches for thinking compatibility or trusted speed", () => {
    const list = [
      reasoningModel("a", { none: {}, low: {}, high: {}, max: {} }),
      ProviderTest.model({ id: ModelID.make("b") }),
    ]
    const health = (key: string) => (key.endsWith("::a") ? cold : healthy)
    const off = rankWith(list, reqWith("none"), health, "openai::b")[0].model.id
    expect(off).toBe(ModelID.make("b"))
    const max = rankWith(list, reqWith("max"), health, "openai::b")[0].model.id
    expect(max).toBe(ModelID.make("a"))
    const high = rankWith(list, reqWith("high"), health, "openai::a")[0].model.id
    expect(high).toBe(ModelID.make("a"))
    // Off-capable current has no fresh speed while b has stable off-state samples;
    // A13 permits a bounded re-evaluation instead of locking the current forever.
    const offAgain = rankWith(list, reqWith("none"), health, "openai::a")[0].model.id
    expect(offAgain).toBe(ModelID.make("b"))
  })
  test("speed samples count only when actual thinking is off and context is short", () => {
    const offCapable = [reasoningModel("a", { none: {}, high: {} })]
    expect(rankWith(offCapable, reqWith("none", ["openai/a"]), () => healthy)[0].ect).not.toBeNull()
    expect(rankWith(offCapable, reqWith("high", ["openai/a"]), () => healthy)[0].ect).toBeNull()
    const thinkingOnly = [reasoningModel("a", { high: {} })]
    expect(rankWith(thinkingOnly, reqWith("none", ["openai/a"]), () => healthy)[0].ect).toBeNull()
    const nonReasoning = [ProviderTest.model({ id: ModelID.make("a") })]
    expect(rankWith(nonReasoning, reqWith("high", ["openai/a"]), () => healthy)[0].ect).not.toBeNull()
    expect(
      rankWith(offCapable, { ...reqWith("none", ["openai/a"]), inputTokens: 20_000 }, () => healthy)[0].ect,
    ).toBeNull()
  })
})

describe("Auto capacity budgets", () => {
  test("recomputes candidate default output and never carries A's 32K as B's requirement", () => {
    const cfg = {} as Config.Info
    const a = ProviderTest.model({ id: ModelID.make("a"), limit: { context: 128_000, output: 32_000 } })
    const b = ProviderTest.model({ id: ModelID.make("b"), limit: { context: 256_000, output: 16_000 } })
    const base = {
      ...req,
      candidates: ["openai/a", "openai/b"],
      inputTokens: 100_000,
      tools: false,
      outputTokens: 1_024,
    }
    const ranked = ModelRouting.rank([a, b], base, () => healthy, new Set(), undefined, undefined, cfg)
    const first = ranked.find((item) => item.model.id === ModelID.make("a"))
    const second = ranked.find((item) => item.model.id === ModelID.make("b"))
    expect(first?.outputTokens).toBe(28_000)
    expect(second?.outputTokens).toBe(16_000)
    expect(ranked.every((item) => item.capacitySafe)).toBe(true)
    expect(ranked.every((item) => item.outputTokens <= item.model.limit.context - base.inputTokens)).toBe(true)

    const explicit = ModelRouting.rank(
      [a, b],
      { ...base, outputTokens: 32_000 },
      () => healthy,
      new Set(),
      undefined,
      undefined,
      cfg,
    )
    expect(explicit.find((item) => item.model.id === ModelID.make("b"))).toBeUndefined()
    expect(explicit.find((item) => item.model.id === ModelID.make("a"))?.capacitySafe).toBe(false)
  })

  test("normalizes input/context boundaries without zeroing usable capacity", () => {
    const cfg = {} as Config.Info
    const small = ProviderTest.model({ id: ModelID.make("small"), limit: { context: 32_000, output: 32_000 } })
    expect(usableWithOutput({ cfg, model: small })).toBeGreaterThan(0)
    expect(capacity({ cfg, model: small, inputTokens: 1_000, requiredOutputTokens: 1_024 }).capacitySafe).toBe(true)
    const medium = ProviderTest.model({ id: ModelID.make("medium"), limit: { context: 64_000, output: 32_000 } })
    expect(usableWithOutput({ cfg, model: medium })).toBeGreaterThan(0)
    const unknownInput = ProviderTest.model({
      id: ModelID.make("unknown-input"),
      limit: { context: 128_000, input: 0, output: 32_000 },
    })
    expect(capacity({ cfg, model: unknownInput, inputTokens: 1_000, requiredOutputTokens: 1_024 })).toMatchObject({
      capacitySafe: true,
      effectiveOutputTokens: 32_000,
    })
    const inputOnly = ProviderTest.model({ id: ModelID.make("input-only"), limit: { context: 0, input: 8_000, output: 32_000 } })
    expect(capacity({ cfg, model: inputOnly, inputTokens: 5_000, requiredOutputTokens: 1_024 }).withinLimits).toBe(true)
    expect(capacity({ cfg, model: inputOnly, inputTokens: 8_001, requiredOutputTokens: 1_024 })).toMatchObject({
      withinLimits: false,
      reason: "input",
    })
    const unknown = ProviderTest.model({ id: ModelID.make("unknown"), limit: { context: 0, input: 0, output: 0 } })
    expect(capacity({ cfg, model: unknown, inputTokens: 500_000, requiredOutputTokens: 1_024 }).capacitySafe).toBe(true)
    const boundary = ProviderTest.model({
      id: ModelID.make("boundary"),
      limit: { context: 128_000, output: 32_000 },
    })
    expect(capacity({ cfg, model: boundary, inputTokens: 127_500, requiredOutputTokens: 1_024 })).toMatchObject({
      effectiveOutputTokens: 500,
      reason: "context",
    })
    expect(capacity({ cfg, model: boundary, inputTokens: 126_977, requiredOutputTokens: 1_024 })).toMatchObject({
      effectiveOutputTokens: 1_023,
      reason: "context",
    })
    expect(capacity({ cfg, model: boundary, inputTokens: 126_976, requiredOutputTokens: 1_024 }).effectiveOutputTokens).toBe(
      1_024,
    )
    expect(capacity({ cfg, model: boundary, inputTokens: 128_001, requiredOutputTokens: 1_024 }).reason).toBe("context")
    expect(
      capacity({
        cfg,
        model: boundary,
        inputTokens: 100_000,
        requiredOutputTokens: 33_000,
        outputTokens: 32_000,
        fixedOutput: true,
      }).reason,
    ).toBe("output")
    const explicit = ProviderTest.model({ id: ModelID.make("explicit"), limit: { context: 128_000, output: 32_000 } })
    expect(
      capacity({
        cfg,
        model: explicit,
        inputTokens: 100_000,
        requiredOutputTokens: 32_000,
        outputTokens: 32_000,
        fixedOutput: true,
      }).effectiveOutputTokens,
    ).toBe(32_000)
  })

  test("direct-send yellow candidate wins over a green candidate that needs compaction", () => {
    const cfg = {} as Config.Info
    const a = ProviderTest.model({ id: ModelID.make("a"), limit: { context: 128_000, output: 32_000 } })
    const b = ProviderTest.model({ id: ModelID.make("b"), limit: { context: 256_000, output: 16_000 } })
    const health = (key: string) => (key.endsWith("::a") ? healthy : { ...healthy, availability: "busy" as const })
    const ranked = ModelRouting.rank(
      [a, b],
      { ...req, candidates: ["openai/a", "openai/b"], inputTokens: 110_000, tools: false },
      health,
      new Set(),
      undefined,
      undefined,
      cfg,
    )
    expect(ranked[0].model.id).toBe(ModelID.make("b"))
  })

  test("unknown limits, input caps, reserved thresholds and exact boundaries share one budget", () => {
    const cfg = {} as Config.Info
    const unknown = ProviderTest.model({ id: ModelID.make("a"), limit: { context: 0, output: 0 } })
    const unknownBudget = capacity({ cfg, model: unknown, inputTokens: 500_000, requiredOutputTokens: 1_024 })
    expect(unknownBudget.withinLimits).toBe(true)
    expect(unknownBudget.capacitySafe).toBe(true)

    const inputCapped = ProviderTest.model({
      id: ModelID.make("a"),
      limit: { context: 400_000, input: 200_000, output: 32_000 },
    })
    expect(capacity({ cfg, model: inputCapped, inputTokens: 200_000, requiredOutputTokens: 1_024 }).withinLimits).toBe(
      true,
    )
    expect(capacity({ cfg, model: inputCapped, inputTokens: 200_001, requiredOutputTokens: 1_024 })).toMatchObject({
      withinLimits: false,
      reason: "input",
    })

    const reserved: Config.Info = { compaction: { reserved: 50_000 } } as Config.Info
    const model = ProviderTest.model({ id: ModelID.make("a"), limit: { context: 200_000, output: 32_000 } })
    expect(capacity({ cfg: reserved, model, inputTokens: 149_999, requiredOutputTokens: 1_024 }).capacitySafe).toBe(
      true,
    )
    expect(capacity({ cfg: reserved, model, inputTokens: 150_000, requiredOutputTokens: 1_024 })).toMatchObject({
      withinLimits: true,
      capacitySafe: false,
      reason: "threshold",
    })

    const small = ProviderTest.model({ id: ModelID.make("c"), limit: { context: 100, output: 20 } })
    expect(preflight({ cfg, model: small, estimatedInput: 80, unavoidableInput: 20 })).toBe("send")
    expect(preflight({ cfg, model: small, estimatedInput: 81, unavoidableInput: 20 })).toBe("compact")
    expect(
      preflight({ cfg, model, estimatedInput: 180_000, unavoidableInput: 180_000, requiredOutputTokens: 32_000 }),
    ).toBe("reject")
    const disabled = { compaction: { auto: false } } as Config.Info
    expect(preflight({ cfg: disabled, model: small, estimatedInput: 90, unavoidableInput: 20 })).toBe("reject")
  })
})

describe("Auto attempt auth fence", () => {
  test("repeated config without an account keeps an in-flight Auto attempt valid", () => {
    const url = "https://example.com/catalog-no-account"
    const ctrl = new AbortController()
    try {
      configureModelsApi({ source: "http", url, token: "token-1" })
      const generation = modelsApiGeneration()
      const fenced = new ModelRouting.Watchdog(60_000, ctrl, () => modelsApiGeneration() === generation)
      try {
        for (let i = 0; i < 100; i++) configureModelsApi({ source: "http", url, token: "token-1" })
        expect(() => fenced.assert()).not.toThrow()
        configureModelsApi({ source: "http", url, token: "token-2" })
        expect(() => fenced.assert()).toThrow()
      } finally {
        fenced.dispose()
      }
    } finally {
      configureModelsApi({ source: "local" })
    }
  })

  test("same-account token rotation keeps an in-flight Auto attempt valid", () => {
    const url = "https://example.com/catalog"
    const ctrl = new AbortController()
    try {
      configureModelsApi({ source: "http", url, token: "token-1", thirdToken: "third", account: "account-a" })
      const generation = modelsApiGeneration()
      const fenced = new ModelRouting.Watchdog(60_000, ctrl, () => modelsApiGeneration() === generation)
      try {
        configureModelsApi({ source: "http", url, token: "token-2", thirdToken: "third", account: "account-a" })
        expect(() => fenced.assert()).not.toThrow()
        configureModelsApi({ source: "http", url, token: "token-2", thirdToken: "third", account: "account-b" })
        let error: unknown
        try {
          fenced.assert()
        } catch (caught) {
          error = caught
        }
        expect(error).toBeInstanceOf(ModelRouting.LocalInterruption)
        if (error instanceof ModelRouting.LocalInterruption) expect(error.reason).toBe("scope-changed")
      } finally {
        fenced.dispose()
      }
    } finally {
      configureModelsApi({ source: "local" })
    }
  })
})
