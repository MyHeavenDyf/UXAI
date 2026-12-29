import { expect, test } from "bun:test"
import { modelBlockSeconds, modelBlockTimerActive } from "./model-block-timer"

test("permission waiting pauses the model block timer", () => {
  expect(
    modelBlockTimerActive({ busy: true, waitingForQuestion: false, waitingForPermission: true }),
  ).toBe(false)
  expect(
    modelBlockTimerActive({ busy: true, waitingForQuestion: true, waitingForPermission: false }),
  ).toBe(false)
  expect(
    modelBlockTimerActive({ busy: false, waitingForQuestion: false, waitingForPermission: false }),
  ).toBe(false)
})

test("block timer restarts from the resumed timestamp instead of accumulating permission wait", () => {
  expect(
    modelBlockTimerActive({ busy: true, waitingForQuestion: false, waitingForPermission: false }),
  ).toBe(true)
  const resumedAt = 1_000_000
  // 授权结束后的计时起点就是当前时刻，不会立刻把等待授权的时间算成模型阻塞。
  expect(modelBlockSeconds({ now: resumedAt, lastDeltaTime: resumedAt })).toBe(0)
  expect(modelBlockSeconds({ now: resumedAt + 3_000, lastDeltaTime: resumedAt })).toBe(0)
  expect(modelBlockSeconds({ now: resumedAt + 61_000, lastDeltaTime: resumedAt })).toBe(61)
  expect(modelBlockSeconds({ now: resumedAt + 181_000, lastDeltaTime: resumedAt })).toBe(181)
})
