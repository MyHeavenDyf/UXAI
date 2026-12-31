import { describe, expect, test } from "bun:test"
import { createSharedEventStream } from "./shared-event-stream"

type Emit = (event?: string, data?: unknown) => void

function harness() {
  let connections = 0
  const emitters: Emit[] = []
  const connect = (signal: AbortSignal, emit: Emit) => {
    connections += 1
    emitters.push(emit)
    return new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true })
    })
  }
  return {
    connect,
    get connections() {
      return connections
    },
    send(event: string, data?: unknown) {
      for (const emit of [...emitters]) emit(event, data)
    },
  }
}

describe("createSharedEventStream", () => {
  test("shares one connection between listeners and removes only the aborted listener", () => {
    const stream = createSharedEventStream()
    const upstream = harness()
    const first = new AbortController()
    const second = new AbortController()
    const firstSeen: unknown[] = []
    const secondSeen: unknown[] = []

    stream.subscribe({
      key: "session:one",
      connect: upstream.connect,
      listener: (event, data) => firstSeen.push([event, data]),
      signal: first.signal,
    })
    stream.subscribe({
      key: "session:one",
      connect: upstream.connect,
      listener: (event, data) => secondSeen.push([event, data]),
      signal: second.signal,
    })

    expect(upstream.connections).toBe(1)
    upstream.send("tick", { value: 1 })
    expect(firstSeen).toEqual([["tick", { value: 1 }]])
    expect(secondSeen).toEqual([["tick", { value: 1 }]])

    first.abort()
    upstream.send("tick", { value: 2 })
    expect(firstSeen).toEqual([["tick", { value: 1 }]])
    expect(secondSeen).toEqual([
      ["tick", { value: 1 }],
      ["tick", { value: 2 }],
    ])
    second.abort()
  })

  test("reconnects only after the last listener leaves", () => {
    const stream = createSharedEventStream()
    const upstream = harness()
    const first = new AbortController()
    const second = new AbortController()

    stream.subscribe({
      key: "session:two",
      connect: upstream.connect,
      listener: () => {},
      signal: first.signal,
    })
    stream.subscribe({
      key: "session:two",
      connect: upstream.connect,
      listener: () => {},
      signal: second.signal,
    })
    expect(upstream.connections).toBe(1)

    first.abort()
    const third = new AbortController()
    stream.subscribe({
      key: "session:two",
      connect: upstream.connect,
      listener: () => {},
      signal: third.signal,
    })
    expect(upstream.connections).toBe(1)

    second.abort()
    third.abort()
    const fourth = new AbortController()
    stream.subscribe({
      key: "session:two",
      connect: upstream.connect,
      listener: () => {},
      signal: fourth.signal,
    })
    expect(upstream.connections).toBe(2)
    fourth.abort()
  })

  test("does not connect for an already aborted listener", () => {
    const stream = createSharedEventStream()
    const upstream = harness()
    const controller = new AbortController()
    controller.abort()
    stream.subscribe({
      key: "session:three",
      connect: upstream.connect,
      listener: () => {},
      signal: controller.signal,
    })
    expect(upstream.connections).toBe(0)
  })

  test("restarts an upstream that ended while listeners are still attached", async () => {
    const stream = createSharedEventStream({ restartDelayMs: 5 })
    const emitters: Emit[] = []
    let connections = 0
    let breakStream: (() => void) | undefined
    const connect = (signal: AbortSignal, emit: Emit) => {
      connections += 1
      emitters.push(emit)
      return new Promise<void>((resolve, reject) => {
        breakStream = () => reject(new Error("the stream broke"))
        signal.addEventListener("abort", () => resolve(), { once: true })
      })
    }
    const seen: unknown[] = []
    const controller = new AbortController()

    stream.subscribe({
      key: "session:four",
      connect,
      listener: (event, data) => seen.push([event, data]),
      signal: controller.signal,
    })
    expect(connections).toBe(1)

    // The upstream dies; the reader that stayed subscribed must keep observing
    // the session instead of waiting for its panel to remount.
    breakStream?.()
    for (let attempt = 0; attempt < 50 && connections < 2; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(connections).toBe(2)
    emitters.at(-1)?.("tick", { value: 3 })
    expect(seen).toEqual([["tick", { value: 3 }]])

    controller.abort()
    const before = connections
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(connections).toBe(before)
  })
})
