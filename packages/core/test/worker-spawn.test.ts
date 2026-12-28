import { describe, expect, test } from "bun:test"
import type * as NodeChildProcess from "node:child_process"
import { spawnViaWorker } from "../src/worker-spawn"

const wait = (proc: NodeChildProcess.ChildProcess, event: string) =>
  new Promise<unknown[]>((resolve) => proc.on(event, (...args: unknown[]) => resolve(args)))

describe("worker spawn bridge", () => {
  test("stdout + exit code + close 语义", async () => {
    const proc = spawnViaWorker(
      process.execPath,
      ["-e", "process.stdout.write('bridge-ok')"],
      { stdio: ["ignore", "pipe", "pipe"] },
      [],
    )
    await wait(proc, "spawn")
    const chunks: Uint8Array[] = []
    proc.stdout!.on("data", (chunk: Uint8Array) => chunks.push(chunk))
    const [code] = await wait(proc, "close")
    expect(code).toBe(0)
    expect(Buffer.concat(chunks).toString()).toBe("bridge-ok")
  })

  test("非零退出码 + stderr", async () => {
    const proc = spawnViaWorker(
      process.execPath,
      ["-e", "process.stderr.write('err-line'); process.exit(3)"],
      { stdio: ["ignore", "pipe", "pipe"] },
      [],
    )
    const chunks: Uint8Array[] = []
    proc.stderr!.on("data", (chunk: Uint8Array) => chunks.push(chunk))
    const [code] = await wait(proc, "close")
    expect(code).toBe(3)
    expect(Buffer.concat(chunks).toString()).toContain("err-line")
  })

  test("stdin 桥接双向", async () => {
    const proc = spawnViaWorker(
      process.execPath,
      ["-e", "process.stdin.pipe(process.stdout)"],
      { stdio: ["pipe", "pipe", "ignore"] },
      [],
    )
    await wait(proc, "spawn")
    const chunks: Uint8Array[] = []
    proc.stdout!.on("data", (chunk: Uint8Array) => chunks.push(chunk))
    proc.stdin!.write("ping-")
    proc.stdin!.end("pong")
    const [code] = await wait(proc, "close")
    expect(code).toBe(0)
    expect(Buffer.concat(chunks).toString()).toBe("ping-pong")
  })

  test("kill 转发", async () => {
    const proc = spawnViaWorker(
      process.execPath,
      ["-e", "setTimeout(() => {}, 600000)"],
      { stdio: ["ignore", "ignore", "ignore"] },
      [],
    )
    await wait(proc, "spawn")
    expect(proc.pid).toBeGreaterThan(0)
    proc.kill("SIGTERM")
    const [code, signal] = await wait(proc, "close")
    expect(code === null || signal === "SIGTERM").toBeTrue()
  })
})

describe("worker spawn bridge: shell 形态", () => {
  test("字符串命令 + shell 选项 + detached(复刻 shell 工具)", async () => {
    const proc = spawnViaWorker(
      "echo test-bridge-shell",
      [],
      { shell: "zsh", stdio: ["ignore", "pipe", "pipe"], detached: true, env: process.env },
      [],
    )
    await wait(proc, "spawn")
    const chunks: Uint8Array[] = []
    proc.stdout!.on("data", (chunk: Uint8Array) => chunks.push(chunk))
    const [code] = await wait(proc, "close")
    expect(code).toBe(0)
    expect(Buffer.concat(chunks).toString().trim()).toBe("test-bridge-shell")
  })
})

import { Effect, Stream } from "effect"
import { NodeStream } from "@effect/platform-node"

describe("worker spawn bridge: effect 管线", () => {
  test("fromReadable 单流(run ripgrep 形态)", async () => {
    const proc = spawnViaWorker(process.execPath, ["-e", "process.stdout.write('single-pipe')"], { stdio: ["ignore", "pipe", "pipe"] }, [])
    const chunks: string[] = []
    await Effect.runPromise(
      Stream.runForEach(
        Stream.decodeText(NodeStream.fromReadable({ evaluate: () => proc.stdout! })),
        (chunk: string) => Effect.sync(() => chunks.push(chunk)),
      ),
    )
    expect(chunks.join("")).toContain("single-pipe")
  })

  test("Stream.merge 双流(shell 的 handle.all 形态)", async () => {
    const proc = spawnViaWorker(process.execPath, ["-e", "process.stdout.write('merged-pipe')"], { stdio: ["ignore", "pipe", "pipe"] }, [])
    const chunks: string[] = []
    const stdout = NodeStream.fromReadable({ evaluate: () => proc.stdout! })
    const stderr = NodeStream.fromReadable({ evaluate: () => proc.stderr! })
    await Effect.runPromise(
      Stream.runForEach(Stream.decodeText(Stream.merge(stdout, stderr)), (chunk: string) =>
        Effect.sync(() => chunks.push(chunk)),
      ),
    )
    expect(chunks.join("")).toContain("merged-pipe")
  })
})

describe("worker spawn bridge: fork+race 形态(shell 工具复刻)", () => {
  const run = async (id: string) => {
    const proc = spawnViaWorker(process.execPath, ["-e", `process.stdout.write('${id}')`], { stdio: ["ignore", "pipe", "pipe"] }, [])
    const chunks: string[] = []
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const stdout = NodeStream.fromReadable({ evaluate: () => proc.stdout! })
          const stderr = NodeStream.fromReadable({ evaluate: () => proc.stderr! })
          yield* Effect.forkScoped(
            Stream.runForEach(Stream.decodeText(Stream.merge(stdout, stderr)), (chunk: string) =>
              Effect.sync(() => chunks.push(chunk)),
            ),
          )
          yield* Effect.raceAll([
            Effect.promise(() => new Promise<unknown>((r) => proc.once("close", r))),
            Effect.sleep("30 seconds"),
          ])
        }),
      ),
    )
    return chunks.join("")
  }

  test("20 次连跑应全部交付输出", async () => {
    const results: string[] = []
    for (let i = 0; i < 20; i++) results.push(await run(`fork-race-${i}`))
    const missing = results.filter((r) => r.length === 0)
    expect(missing.length).toBe(0)
  })

  // zsh 形态:输出延迟 100ms 才出现(spawn 与输出之间有真实进程启动间隔)
  const runDelayed = async (id: string) => {
    const proc = spawnViaWorker(
      process.execPath,
      ["-e", `setTimeout(() => { process.stdout.write('${id}'); }, 100)`],
      { stdio: ["ignore", "pipe", "pipe"], detached: true, shell: undefined },
      [],
    )
    const chunks: string[] = []
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const stdout = NodeStream.fromReadable({ evaluate: () => proc.stdout! })
          const stderr = NodeStream.fromReadable({ evaluate: () => proc.stderr! })
          yield* Effect.forkScoped(
            Stream.runForEach(Stream.decodeText(Stream.merge(stdout, stderr)), (chunk: string) =>
              Effect.sync(() => chunks.push(chunk)),
            ),
          )
          yield* Effect.raceAll([
            Effect.promise(() => new Promise<unknown>((r) => proc.once("close", r))),
            Effect.sleep("30 seconds"),
          ])
        }),
      ),
    )
    return chunks.join("")
  }

  test("20 次延迟输出连跑应全部交付", async () => {
    const results: string[] = []
    for (let i = 0; i < 20; i++) results.push(await runDelayed(`delayed-${i}`))
    const missing = results.filter((r) => r.length === 0)
    if (missing.length > 0) console.error("MISSING:", missing.length, "of", results.length)
    expect(missing.length).toBe(0)
  })
})
