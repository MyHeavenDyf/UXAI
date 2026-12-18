import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { createServer, type Server } from "node:http"
import { appendFile, mkdir, mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M10-A-9 / R-103: process-level SIGKILL evidence for the placeholder receipt
 * window (see `script/verify-receipt-crash.ts`).
 *
 * Real OS processes, the real SQLite database, the real DSH runtime and the
 * real `AgentRuntime.submit` recovery path. Every run records the injection
 * point, the exit signal of the killed process and how many prompts DSH holds
 * after the recovery — the receipt state machine is never asserted from a unit
 * test alone.
 *
 * Gated on `OCTO_DSH_BIN`: without a real runtime there is nothing to crash.
 * CI must not turn this into a silent skip.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
if (!DSH_BIN && process.env.CI) throw new Error("OCTO_DSH_BIN is required in CI: the R-103 crash evidence must not be skipped")
const describeM10 = DSH_BIN ? describe : describe.skip
const SCRIPT = path.join(import.meta.dir, "..", "..", "script", "verify-receipt-crash.ts")
const PACKAGE = path.join(import.meta.dir, "..", "..")

type Verify = {
  window: number
  before: number
  after: number
  delta: number
  outcome: string
  reused: boolean
  messageId?: string
  stateBefore: string
  stateAfter: string
  beforeIds: Array<{ id: string; types: string[] }>
  afterIds: Array<{ id: string; types: string[] }>
  followup?: Array<{ id: string; types: string[] }>
  sample?: { type?: string; data: string }
  reconciliation: Record<string, unknown>
  reconcile: { status: string }
  verdict: "duplicated" | "unconfirmed" | "not-duplicated" | "not-enqueued"
}

describeM10("M10-A-9 receipt window crash (R-103)", () => {
  let server: Server
  let root: string
  let env: NodeJS.ProcessEnv
  /** Every model request of the stub provider: one line per executed turn. */
  let providerLog: string

  beforeAll(async () => {
    // A minimal OpenAI-compatible provider: the turn only has to enqueue and
    // finish. Every request is appended to a file, so the number of turns that
    // really ran survives a SIGKILL of the host.
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      await appendFile(providerLog, `${JSON.stringify({ time: Date.now(), body: Buffer.concat(chunks).toString("utf8").slice(0, 400) })}\n`)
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

    root = await mkdtemp(path.join(os.tmpdir(), "octo-m10-receipt-"))
    providerLog = path.join(root, "provider-calls.jsonl")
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
          "m10-fault": {
            npm: "@ai-sdk/openai-compatible",
            name: "M10 Fault",
            options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "m10-fault-key" },
            models: { "m10-fault-model": { name: "M10 Fault Model" } },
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
      OPENCODE_RUNTIME_PROVIDER: "m10-fault",
      OPENCODE_RUNTIME_MODEL: "m10-fault-model",
      OCTO_TASK_AUTO_CONTINUE: "0",
      OCTO_FAULT_WORKSPACE: workspace,
    }
  }, 120_000)

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()))
  })

  /** One child process per phase, each run with its own database file. */
  const run = async (name: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}) => {
    const child = Bun.spawn([process.execPath, "run", SCRIPT, ...args], {
      env: { ...env, ...extraEnv, OPENCODE_DB: path.join(root, `${name}.db`) },
      cwd: PACKAGE,
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    // `signalCode` is only populated once the process is gone.
    return { stdout, stderr, exitCode, signalCode: child.signalCode }
  }

  /** A process killed by SIGKILL: never a clean exit, and the signal (or 128+9) is recorded. */
  const expectKilled = (result: { exitCode: number | null; signalCode: string | null }) => {
    expect(result.exitCode).not.toBe(0)
    expect(result.signalCode === "SIGKILL" || result.exitCode === 137).toBe(true)
    kills.push({ exitCode: result.exitCode, signalCode: result.signalCode })
  }

  /** Every killed process of this suite, for the evidence table. */
  const kills: Array<{ exitCode: number | null; signalCode: string | null }> = []

  const lineOf = (output: string, tag: string) => {
    const line = output.split("\n").find((entry) => entry.startsWith(`${tag} `))
    if (!line) throw new Error(`no ${tag} line in:\n${output}`)
    return JSON.parse(line.slice(tag.length + 1)) as Record<string, never>
  }

  const verifyOf = async (name: string, session: string, key: string, marker: string) => {
    const verify = await run(name, [
      "--phase=verify",
      `--session=${session}`,
      `--key=${key}`,
      `--marker=${marker}`,
      "--followup",
    ])
    if (verify.exitCode !== 0) throw new Error(`verify exited with ${verify.exitCode}:\n${verify.stderr.slice(-2000)}`)
    return lineOf(verify.stdout, "VERIFY") as unknown as Verify
  }

  // Window 1: after `begin`, before the enqueue. 2: after the enqueue answered,
  // before `markQueued`. 3: after `markQueued`, before `commit`.
  for (const window of [1, 2, 3]) {
    test(
      `a host killed at receipt window ${window} leaves exactly one prompt after recovery`,
      async () => {
        const session = `ses_receipt_w${window}`
        const key = `receipt-key-w${window}`
        const marker = `receipt-marker-w${window}-${Date.now()}`
        const crash = await run(`receipt-w${window}`, [
          "--phase=crash",
          `--window=${window}`,
          `--session=${session}`,
          `--key=${key}`,
          `--marker=${marker}`,
        ])
        expectKilled(crash)
        const crashed = lineOf(crash.stdout, "CRASHED") as unknown as { window: number }
        expect(crashed.window).toBe(window)

        const result = await verifyOf(`receipt-w${window}`, session, key, marker)
        console.log(`M10-A-9 window ${window}`, JSON.stringify(result))
        // One prompt, never two — whatever the window was.
        expect(result.after).toBe(1)
        expect(result.verdict).not.toBe("duplicated")
        expect(result.stateBefore).toBe(window === 3 ? "placeholder+messageId" : "placeholder")
        if (window === 1) {
          // Nothing reached the runtime, so the recovery is allowed to enqueue.
          expect({ verdict: result.verdict, reused: result.reused, stateAfter: result.stateAfter }).toEqual({
            verdict: "not-duplicated",
            reused: false,
            stateAfter: "committed",
          })
          return
        }
        // The prompt is durably enqueued (`agent/inbox/spliced`) but no turn
        // materialized it: the recovery must not send it again, and it must not
        // claim the turn was accepted either — it has to be reconciled.
        expect({ verdict: result.verdict, stateAfter: result.stateAfter, reconcile: result.reconcile.status }).toEqual({
          verdict: "unconfirmed",
          stateAfter: result.stateBefore,
          reconcile: "unknown",
        })
        expect(result.outcome).toContain("idempotency/pending")
      },
      300_000,
    )
  }

  test(
    "a host killed with another prompt logged after the reservation is never resent blindly (unconfirmed)",
    async () => {
      const session = "ses_receipt_w4"
      const key = "receipt-key-w4"
      const marker = `receipt-marker-w4-${Date.now()}`
      const crash = await run("receipt-w4", [
        "--phase=crash",
        "--window=4",
        `--session=${session}`,
        `--key=${key}`,
        `--marker=${marker}`,
      ])
      expectKilled(crash)

      const result = await verifyOf("receipt-w4", session, key, marker)
      console.log("M10-A-9 window 4", JSON.stringify(result))
      // Fail closed: nothing was enqueued a second time, and the placeholder is
      // kept instead of being guessed away.
      expect({ after: result.after, verdict: result.verdict }).toEqual({ after: 0, verdict: "unconfirmed" })
      expect(result.outcome).toContain("idempotency/pending")
      expect(result.stateAfter).toBe("placeholder")
      // The product-side reconciliation entry point has to say the same.
      expect(result.reconcile.status).toBe("unknown")
    },
    300_000,
  )

  test(
    "killing the real submit path at an arbitrary point of the window never duplicates the prompt",
    async () => {
      // The parent kills the child as soon as the placeholder row is visible;
      // which window that lands in cannot be chosen, so every run is classified
      // from the durable state the recovery found.
      const seen: Array<{ window: string; before: number; after: number; verdict: string; signal: string | null }> = []
      for (let index = 0; index < 3; index++) {
        let classified: { window: string; result: Verify; signal: string | null } | undefined
        for (let attempt = 0; attempt < 3 && classified === undefined; attempt++) {
          const session = `ses_receipt_live${index}_${attempt}`
          const key = `receipt-key-live${index}_${attempt}`
          const marker = `receipt-marker-live${index}_${attempt}-${Date.now()}`
          const dbPath = path.join(root, `receipt-live${index}-${attempt}.db`)
          const child = Bun.spawn(
            [
              process.execPath,
              "run",
              SCRIPT,
              "--phase=crash",
              "--window=0",
              `--session=${session}`,
              `--key=${key}`,
              `--marker=${marker}`,
            ],
            { env: { ...env, OPENCODE_DB: dbPath }, cwd: PACKAGE, stdout: "pipe", stderr: "pipe" },
          )
          // Poll the receipt row: the placeholder appears exactly at `begin`.
          const deadline = Date.now() + 120_000
          let killed = false
          while (Date.now() < deadline && !killed) {
            if (child.exitCode !== null || child.signalCode !== null) break
            try {
              const db = new Database(dbPath, { readonly: true })
              const row = db.query("select receipt from submit_receipt where session_id = ? and key = ?").get(session, key) as
                | { receipt: string }
                | null
                | undefined
              db.close()
              if (row) {
                child.kill("SIGKILL")
                killed = true
              }
            } catch {
              // The database file does not exist yet.
            }
            if (!killed) await new Promise((resolve) => setTimeout(resolve, 2))
          }
          const [, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited])
          const signalCode = child.signalCode
          if (!killed) continue
          expectKilled({ exitCode, signalCode })

          const result = await verifyOf(`receipt-live${index}-${attempt}`, session, key, marker)
          const window =
            result.stateBefore === "committed"
              ? "after commit (no crash window left)"
              : result.stateBefore === "placeholder+messageId"
                ? "after markQueued, before commit"
                : result.before === 0
                  ? "after begin, before the enqueue"
                  : "after the enqueue, before markQueued"
          if (result.stateBefore === "committed") continue
          classified = { window, result, signal: signalCode }
        }
        if (classified === undefined) throw new Error("the real submit path never exposed a crash window")
        seen.push({
          window: classified.window,
          before: classified.result.before,
          after: classified.result.after,
          verdict: classified.result.verdict,
          signal: classified.signal,
        })
        // Whatever window the kill landed in, the recovery may never enqueue twice.
        expect(classified.result.after).toBeLessThanOrEqual(1)
        expect(classified.result.verdict).not.toBe("duplicated")
      }
      console.log("M10-A-9 live kills", JSON.stringify(seen))
    },
    600_000,
  )
})
