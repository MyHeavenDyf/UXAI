import { describe, expect, test } from "bun:test"
import { ModelStatusSpeed, SpeedTracker, type SpeedConfig } from "../../src/model-status/speed"

const config: SpeedConfig = {
  enabled: true,
  minSamples: 5,
  window: 20,
  slowRatio: 1.6,
  absoluteFloorMs: 1_500,
  absoluteTtftMs: 8_000,
  slowShare: 0.6,
  consecutiveSlow: 2,
  recoverConsecutive: 2,
  staleMs: 600_000,
  probeFallback: false,
  probeAbsoluteMs: 3_000,
  probeConsecutiveSlow: 3,
}

const NOW = 1_700_000_000_000

function feed(tracker: SpeedTracker, values: number[], start = NOW) {
  values.forEach((ttftMs, index) => tracker.add({ ttftMs, at: start + index * 1_000 }, config))
  return tracker.evaluate(config, start + values.length * 1_000)
}

describe("ModelStatusSpeed", () => {
  test("too few samples stay unknown", () => {
    const tracker = new SpeedTracker()
    expect(feed(tracker, [100, 120, 110, 90]).state).toBe("unknown")
  })

  test("a single slow sample never degrades", () => {
    const tracker = new SpeedTracker()
    // 基线 ~100ms，单次 5s 慢样本
    const evaluation = feed(tracker, [100, 110, 90, 105, 95, 5_000])
    expect(evaluation.state).toBe("normal")
  })

  test("consecutive slow samples with enough share degrade to slow", () => {
    const tracker = new SpeedTracker()
    const evaluation = feed(tracker, [100, 110, 90, 105, 95, 5_000, 5_100, 4_900])
    expect(evaluation.state).toBe("slow")
    expect(evaluation.p90Ms).toBeGreaterThan(4_000)
    expect(evaluation.baselineMs).toBeLessThan(200)
  })

  test("consecutive normal samples recover", () => {
    const tracker = new SpeedTracker()
    feed(tracker, [100, 110, 90, 105, 95, 5_000, 5_100, 4_900])
    expect(feed(tracker, [110, 120]).state).toBe("normal")
  })

  test("a sustained slowdown cannot drag the baseline up", () => {
    const tracker = new SpeedTracker()
    feed(tracker, [100, 110, 90, 105, 95])
    const evaluation = feed(tracker, [5_000, 5_100, 4_900, 5_200, 5_050])
    expect(evaluation.state).toBe("slow")
    expect(evaluation.baselineMs).toBeLessThan(200)
  })

  test("cold start uses the absolute threshold", () => {
    const tracker = new SpeedTracker()
    // 没有基线时 5s < absoluteTtftMs(8s)：不算慢
    expect(feed(tracker, [5_000, 5_100, 5_200, 5_300, 5_400]).state).toBe("normal")
    const cold = new SpeedTracker()
    expect(feed(cold, [9_000, 9_100, 9_200, 9_300, 9_400]).state).toBe("slow")
  })

  test("throughput cross-check prevents long prompts from counting as slow", () => {
    const tracker = new SpeedTracker()
    for (const ttftMs of [100, 110, 90, 105, 95]) tracker.add({ ttftMs, tokensPerSec: 50, at: NOW }, config)
    // TTFT 变慢但吞吐没掉：不算慢
    for (const ttftMs of [5_000, 5_100]) tracker.add({ ttftMs, tokensPerSec: 50, at: NOW + 10_000 }, config)
    expect(tracker.evaluate(config, NOW + 20_000).state).toBe("normal")
    // TTFT 与吞吐同时变差才算慢
    for (const ttftMs of [5_200, 5_300, 5_400]) tracker.add({ ttftMs, tokensPerSec: 10, at: NOW + 30_000 }, config)
    expect(tracker.evaluate(config, NOW + 40_000).state).toBe("slow")
  })

  test("a sample without usage is skipped once a throughput baseline exists", () => {
    const tracker = new SpeedTracker()
    for (const ttftMs of [100, 110, 90, 105, 95]) tracker.add({ ttftMs, tokensPerSec: 50, at: NOW }, config)
    const before = tracker.evaluate(config, NOW)
    // TTFT 明显变慢，但这次没有 usage：吞吐未知，不能据此判慢，也不入窗。
    tracker.add({ ttftMs: 9_000, at: NOW + 10_000 }, config)
    const after = tracker.evaluate(config, NOW + 10_000)
    expect(after.state).toBe("normal")
    expect(after.samples).toBe(before.samples)
    // 确实拿到变差的吞吐时仍然判慢
    for (const ttftMs of [9_000, 9_100, 9_200]) tracker.add({ ttftMs, tokensPerSec: 5, at: NOW + 20_000 }, config)
    expect(tracker.evaluate(config, NOW + 30_000).state).toBe("slow")
  })

  test("conclusions expire without fresh samples", () => {
    const tracker = new SpeedTracker()
    feed(tracker, [100, 110, 90, 105, 95, 5_000, 5_100, 4_900])
    expect(tracker.evaluate(config, NOW + 8_000).state).toBe("slow")
    expect(tracker.evaluate(config, NOW + 8_000 + config.staleMs + 1).state).toBe("unknown")
  })

  test("disabled config never judges", () => {
    const tracker = new SpeedTracker()
    feed(tracker, [9_000, 9_100, 9_200, 9_300, 9_400])
    expect(tracker.evaluate({ ...config, enabled: false }, NOW).state).toBe("unknown")
  })

  test("probe samples use an absolute threshold and their own streak", () => {
    const tracker = new SpeedTracker("probe")
    for (const ttftMs of [3_500, 3_600, 3_700, 3_800]) tracker.add({ ttftMs, at: NOW }, config)
    expect(tracker.evaluate(config, NOW).state).toBe("unknown") // 样本不足
    tracker.add({ ttftMs: 3_900, at: NOW }, config)
    expect(tracker.evaluate(config, NOW).state).toBe("slow")
    expect(ModelStatusSpeed.detail(tracker.evaluate(config, NOW))).toContain("probe")
  })
})
