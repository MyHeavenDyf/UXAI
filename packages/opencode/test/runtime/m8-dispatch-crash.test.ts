import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M8-08 process-level fault injection (see `script/verify-dispatch-crash.ts`).
 *
 * Real OS processes, the real SQLite database and the real DSH runtime:
 *
 * - a host is SIGKILLed at every persistence window of the auto-continue
 *   dispatch, and a second host must end with exactly one enqueued prompt and
 *   a converged dispatch record;
 * - two hosts share one database: the second recovers only the attempt whose
 *   lease ran out, leaves the live one alone and continues the lost plan on the
 *   route its session really used.
 *
 * Gated on `OCTO_DSH_BIN`: without a real runtime there is nothing to crash.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
const describeM8 = DSH_BIN ? describe : describe.skip
const SCRIPT = path.join(import.meta.dir, "..", "..", "script", "verify-dispatch-crash.ts")
const PACKAGE = path.join(import.meta.dir, "..", "..")

describeM8("M8-08 dispatch crash windows and multi-host sweep", () => {
  let server: Server
  let root: string
  let env: NodeJS.ProcessEnv

  beforeAll(async () => {
    // A minimal OpenAI-compatible provider: the auto-continue turn only has to
    // enqueue and finish.
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      void chunks
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => {
        if (res.writableEnded || res.destroyed) return
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
      send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const address = server.address()
    const port = typeof address === "object" && address ? address.port : 0

    root = await mkdtemp(path.join(os.tmpdir(), "octo-m8-fault-"))
    const isolated = path.join(root, "isolated")
    for (const dir of ["data", "config", "state", "cache", "home"]) {
      await mkdir(path.join(isolated, dir), { recursive: true })
    }
    const workspace = path.join(root, "ws")
    await mkdir(workspace, { recursive: true })
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "m8-fault": {
            npm: "@ai-sdk/openai-compatible",
            name: "M8 Fault",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "m8-fault-key" },
            models: { "m8-fault-model": { name: "M8 Fault Model" } },
          },
        },
      }),
    )

    env = {
      ...process.env,
      XDG_DATA_HOME: path.join(isolated, "data"),
      XDG_CONFIG_HOME: path.join(isolated, "config"),
      XDG_STATE_HOME: path.join(isolated, "state"),
      XDG_CACHE_HOME: path.join(isolated, "cache"),
      OPENCODE_TEST_HOME: path.join(isolated, "home"),
      OPENCODE_RUNTIME: "dsh",
      OPENCODE_RUNTIME_DSH_BIN: DSH_BIN!,
      OPENCODE_RUNTIME_DSH_HOME: path.join(root, "dsh-home"),
      OPENCODE_RUNTIME_PROFILE: "octo",
      OPENCODE_RUNTIME_NODE_BIN: process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node",
      OPENCODE_RUNTIME_PROVIDER: "m8-fault",
      OPENCODE_RUNTIME_MODEL: "m8-fault-model",
      OCTO_TASK_AUTO_CONTINUE: "1",
      OCTO_FAULT_WORKSPACE: workspace,
      PATH: "/usr/local/bin:/usr/bin:/bin",
    }
  }, 120_000)

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()))
  })

  /**
   * One child process per phase, each with its own database file. The spawn is
   * asynchronous on purpose: the stub provider of this test serves the child's
   * turn, and a synchronous spawn would block the event loop it runs on.
   */
  const run = async (name: string, args: string[]) => {
    const child = Bun.spawn([process.execPath, "run", SCRIPT, ...args], {
      env: { ...env, OPENCODE_DB: path.join(root, `${name}.db`) },
      cwd: PACKAGE,
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    return { stdout, stderr, exitCode }
  }

  const lineOf = (output: string, tag: string) => {
    const line = output.split("\n").find((entry) => entry.startsWith(`${tag} `))
    if (!line) throw new Error(`no ${tag} line in:\n${output}`)
    return JSON.parse(line.slice(tag.length + 1)) as Record<string, never>
  }

  // Window 1: after the claim; 2: after `dispatching`; 3: after the auto-continue
  // marker; 4: after the enqueue, before `accepted`; 5: after `accepted`, before
  // the marker is committed; 6: after the marker, before `settle`.
  for (const window of [1, 2, 3, 4, 5, 6]) {
    test(
      `a host killed at dispatch window ${window} enqueues the prompt exactly once`,
      async () => {
        const crash = await run(`window-${window}`, ["--phase=crash", `--window=${window}`])
        expect(crash.exitCode).not.toBe(0)
        const crashed = lineOf(crash.stdout.toString(), "CRASHED") as unknown as {
          planId: string
          dshSessionID: string
        }

        const verify = await run(`window-${window}`, [
          "--phase=verify",
          `--planId=${crashed.planId}`,
          `--session=${crashed.dshSessionID}`,
        ])
        const result = lineOf(verify.stdout.toString(), "VERIFY") as unknown as {
          before: number
          after: number
          status?: string
          checks: Record<string, boolean>
        }

        expect({ exitCode: verify.exitCode, checks: result.checks, before: result.before, after: result.after, status: result.status }).toEqual({
          exitCode: 0,
          checks: { exactlyOnePrompt: true, recordConverged: true },
          before: result.before,
          after: 1,
          status: result.status,
        })
        expect(result.after).toBe(1)
      },
      300_000,
    )
  }

  test(
    "a second host recovers only the attempt whose lease ran out",
    async () => {
      const childEnv = { ...env, OPENCODE_DB: path.join(root, "hosts.db") }
      const hostA = Bun.spawn([process.execPath, "run", SCRIPT, "--phase=host-a"], {
        env: childEnv,
        cwd: PACKAGE,
        stdout: "pipe",
      })
      try {
        const ready = await readLine(hostA.stdout as ReadableStream<Uint8Array>, "READY ")
        const hostB = Bun.spawn(
          [
            process.execPath,
            "run",
            SCRIPT,
            "--phase=host-b",
            `--live=${ready.live}`,
            `--lost=${ready.lost}`,
            `--liveSession=${ready.liveSession}`,
            `--lostSession=${ready.lostSession}`,
          ],
          { env: childEnv, cwd: PACKAGE, stdout: "pipe", stderr: "pipe" },
        )
        const [stdout, exitCode] = await Promise.all([new Response(hostB.stdout).text(), hostB.exited])
        const result = lineOf(stdout, "SWEEP") as unknown as {
          recovered: string[]
          prompts: number
          checks: Record<string, boolean>
        }

        expect(exitCode).toBe(0)
        expect(result.checks).toEqual({
          onlyTheLostAttemptWasRecovered: true,
          liveAttemptUntouched: true,
          lostAttemptRequeued: true,
          lostPlanContinuedOnItsRoute: true,
        })
      } finally {
        hostA.kill()
      }
    },
    300_000,
  )
})

/** The first line that starts with `tag`, as JSON. */
async function readLine(stream: ReadableStream<Uint8Array>, tag: string) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    // A chunk carries many log lines; every complete line has to be looked at.
    for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (!line.startsWith(tag)) continue
      reader.releaseLock()
      return JSON.parse(line.slice(tag.length)) as Record<string, string>
    }
  }
  throw new Error(`no ${tag} line`)
}
