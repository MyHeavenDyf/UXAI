import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { GlobalBus } from "../../src/bus/global"
import * as EventBuffer from "../../src/server/event-buffer"

function emit(n: number, data?: string) {
  GlobalBus.emit("event", {
    directory: "global",
    payload: { type: "test.buffer.marker", properties: { n, ...(data ? { data } : {}) } },
  })
}

function collect(lastEventId?: string) {
  const frames: EventBuffer.Frame[] = []
  const subscription = EventBuffer.open((frame) => frames.push(frame), lastEventId)
  return { frames, subscription }
}

beforeEach(() => {
  EventBuffer.reset()
})

afterEach(() => {
  EventBuffer.reset()
})

describe("event ring buffer", () => {
  test("assigns one monotonic id per event and delivers live frames in order", () => {
    const { frames, subscription } = collect()
    emit(1)
    emit(2)

    expect(subscription.status).toBe("none")
    expect(frames.length).toBe(2)
    const ids = frames.map((frame) => frame.id!)
    expect(ids.every((id) => typeof id === "string")).toBe(true)
    expect(ids[0]).not.toBe(ids[1])
    expect(Number(ids[1].split(":")[1])).toBe(Number(ids[0].split(":")[1]) + 1)
    subscription.unsubscribe()
  })

  test("keeps recording while no client is connected and replays after the cursor", () => {
    const first = collect()
    emit(1)
    emit(2)
    first.subscription.unsubscribe()

    // nobody is connected: these must still be buffered
    emit(3)
    emit(4)

    const second = collect(first.frames[1].id)
    expect(second.subscription.status).toBe("resumed")
    expect(second.subscription.replayed).toBe(2)
    expect(second.frames.map((frame) => JSON.parse(frame.data).payload.properties.n)).toEqual([3, 4])
    second.subscription.unsubscribe()
  })

  test("replay and live frames stay ordered with no gap or duplicate", () => {
    const first = collect()
    emit(1)
    first.subscription.unsubscribe()
    emit(2)

    const second = collect(first.frames[0].id)
    // emitted after the subscription was opened: must arrive after the replay
    emit(3)

    expect(second.frames.map((frame) => JSON.parse(frame.data).payload.properties.n)).toEqual([2, 3])
    second.subscription.unsubscribe()
  })

  test("an up-to-date cursor resumes with nothing to replay", () => {
    const first = collect()
    emit(1)
    const cursor = first.frames[0].id
    first.subscription.unsubscribe()

    const second = collect(cursor)
    expect(second.subscription.status).toBe("resumed")
    expect(second.subscription.replayed).toBe(0)
    expect(second.frames).toEqual([])
    second.subscription.unsubscribe()
  })

  test("degrades on an unknown epoch, a malformed cursor and a cursor from the future", () => {
    const first = collect()
    emit(1)
    const cursor = first.frames[0].id!
    first.subscription.unsubscribe()

    expect(collect("00000000-0000-0000-0000-000000000000:1").subscription.status).toBe("degraded")
    expect(collect("not-an-id").subscription.status).toBe("degraded")
    expect(collect(`${cursor.split(":")[0]}:999999`).subscription.status).toBe("degraded")
  })

  test("degrades once the cursor's successor has been evicted, and stays bounded", () => {
    const first = collect()
    emit(0)
    const cursor = first.frames[0].id!
    first.subscription.unsubscribe()

    for (let n = 1; n <= EventBuffer.MAX_EVENTS + 10; n++) emit(n)
    expect(EventBuffer.stats().size).toBeLessThanOrEqual(EventBuffer.MAX_EVENTS)

    const second = collect(cursor)
    expect(second.subscription.status).toBe("degraded")
    // a degraded resume must replay nothing: a partial replay would look complete
    expect(second.frames).toEqual([])
    second.subscription.unsubscribe()
  })

  test("an oversized event is remembered as a tombstone and forces a degrade", () => {
    const first = collect()
    emit(1)
    const cursor = first.frames[0].id!
    first.subscription.unsubscribe()

    emit(2, "x".repeat(EventBuffer.MAX_ENTRY_BYTES + 1))
    emit(3)

    const second = collect(cursor)
    expect(second.subscription.status).toBe("degraded")
    expect(second.frames).toEqual([])
    second.subscription.unsubscribe()
  })

  test("unsubscribe stops live delivery", () => {
    const { frames, subscription } = collect()
    emit(1)
    subscription.unsubscribe()
    emit(2)
    expect(frames.length).toBe(1)
  })
})
