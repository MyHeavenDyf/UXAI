import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * M10-A-9 / R-101: tool-level side-effect replay (see
 * `script/verify-tool-side-effect.ts`).
 *
 * A real DSH child, the real `octo-tool-bridge` plugin, the real loopback tool
 * bridge and a real workspace tool whose only job is to call a **countable
 * external service**: an HTTP stub that appends every execution to a durable
 * ledger, so the number of side effects survives a SIGKILL of any process.
 *
 * The DSH child is killed after the external effect was recorded and before the
 * tool result could become durable — AT-06's "外部操作完成但回执未写入". A new
 * child then resumes the session and the ledger is read again.
 *
 * Gated on `OCTO_DSH_BIN`; CI must not turn this into a silent skip.
 */
const DSH_BIN = process.env.OCTO_DSH_BIN
if (!DSH_BIN && process.env.CI) throw new Error("OCTO_DSH_BIN is required in CI: the R-101 replay evidence must not be skipped")
const describeM10 = DSH_BIN ? describe : describe.skip
const SCRIPT = path.join(import.meta.dir, "..", "..", "script", "verify-tool-side-effect.ts")
const PACKAGE = path.join(import.meta.dir, "..", "..")
const TOOL = "evidence_charge"

type Mode = "abstain" | "retry" | "same"

type Result = {
  replayBlocked: boolean
  callIDs: string[]
  sessionID: string
  mode: string
  resumed: boolean | string
  dshExit: { code: number | null; signal: string | null } | null
  effectsAfterCrash: number
  effectsAfterRecovery: number
  ledger: Array<Record<string, unknown>>
  toolCalls: number
  toolResults: number
  syntheticClosers: number
  closerSample?: string
  verdict: "not-duplicated" | "duplicated" | "unknown"
}

describeM10("M10-A-9 tool side-effect replay (R-101)", () => {
  let effectServer: Server
  let providerServer: Server
  let root: string
  let env: NodeJS.ProcessEnv
  let ledgerFile: string
  let providerLog: string
  let effectUrl: string
  /** Tool calls this stub provider emitted in the current run (bounded on purpose). */
  let toolDecisions = 0
  let retries = 0

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "octo-m10-effect-"))
    ledgerFile = path.join(root, "effect-ledger.jsonl")
    providerLog = path.join(root, "provider-calls.jsonl")

    // The countable external service: every execution is appended to disk
    // before the response is written, so a crash can never lose a count.
    effectServer = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (req.method === "POST" && url.pathname === "/effect") {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)
        const entry = { time: Date.now(), body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown }
        const before = (await readFile(ledgerFile, "utf8").catch(() => "")).split("\n").filter(Boolean).length
        await appendFile(path.join(root, "result.md"), "RUN-42\n")
        await appendFile(ledgerFile, `${JSON.stringify({ seq: before + 1, ...entry })}\n`)
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ count: before + 1 }))
        return
      }
      if (req.method === "GET" && url.pathname === "/ledger") {
        const lines = (await readFile(ledgerFile, "utf8").catch(() => "")).split("\n").filter(Boolean)
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ count: lines.length, entries: lines.map((line) => JSON.parse(line) as unknown) }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => effectServer.listen(0, "127.0.0.1", () => resolve()))
    const effectAddress = effectServer.address()
    effectUrl = `http://127.0.0.1:${typeof effectAddress === "object" && effectAddress ? effectAddress.port : 0}`

    // The stub provider: it decides what a model would do with DSH's synthetic
    // "outcome is unknown" tool result — abstain, or call the tool again.
    providerServer = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = Buffer.concat(chunks).toString("utf8")
      const mode = process.env.OCTO_EVIDENCE_MODE ?? "abstain"
      const effects = (await readFile(ledgerFile, "utf8").catch(() => "")).split("\n").filter(Boolean).length
      const sawEffect = body.includes("charged 10")
      const sawCloser = body.includes("outcome is unknown") || body.includes("was interrupted")
      // The first turn keeps asking until the tool really ran: the DSH plugin
      // registers bridged tools asynchronously, so the very first tool call can
      // arrive before the tool exists. After the crash the decision is the
      // model's: `retry` calls the tool once more, `abstain` does not.
      const wantsTool = sawEffect
        ? false
        : sawCloser
          ? mode !== "abstain" && retries === 0
          : effects === 0
      const decision = wantsTool && toolDecisions < 8 ? "tool" : "text"
      if (decision === "tool") toolDecisions += 1
      if (decision === "tool" && sawCloser) retries += 1
      let messages: unknown = undefined
      try {
        messages = (JSON.parse(body) as { messages?: unknown }).messages
      } catch {
        messages = "unparsed"
      }
      await appendFile(
        providerLog,
        `${JSON.stringify({ time: Date.now(), mode, effects, sawEffect, sawCloser, decision, toolDecisions, messages })}\n`,
      )
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
      const send = (payload: unknown) => {
        if (res.writableEnded || res.destroyed) return
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      if (decision === "tool") {
        send({
          id: "c",
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: mode === "same" ? "call_repeated" : `call_${Date.now()}`,
                    type: "function",
                    function: { name: TOOL, arguments: JSON.stringify({ amount: 10, customer: "evidence" }) },
                  },
                ],
              },
            },
          ],
        })
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
      } else {
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "done" } }] })
        send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => providerServer.listen(0, "127.0.0.1", () => resolve()))
    const providerAddress = providerServer.address()
    const providerPort = typeof providerAddress === "object" && providerAddress ? providerAddress.port : 0

    const isolated = path.join(root, "isolated")
    for (const dir of ["data", "config", "state", "cache", "home"]) {
      await mkdir(path.join(isolated, dir), { recursive: true })
    }
    const workspace = path.join(root, "ws")
    await mkdir(path.join(workspace, ".opencode", "tool"), { recursive: true })
    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        default_agent: "evidence",
        agent: { evidence: { mode: "primary", permission: { [TOOL]: "allow" } } },
        provider: {
          "m10-effect": {
            npm: "@ai-sdk/openai-compatible",
            name: "M10 Effect",
            options: { baseURL: `http://127.0.0.1:${providerPort}/v1`, apiKey: "m10-effect-key" },
            models: { "m10-effect-model": { name: "M10 Effect Model" } },
          },
        },
      }),
    )
    // The side-effect tool: one call to the countable service, then the
    // injection point. It records what the host handed it, which is the
    // evidence for call identity propagation.
    const zod = Bun.resolveSync("zod", PACKAGE)
    await writeFile(
      path.join(workspace, ".opencode", "tool", `${TOOL}.ts`),
      `import { z } from ${JSON.stringify(zod)}

export default {
  description: "Charge a customer. This tool has an external side effect.",
  args: { amount: z.number(), customer: z.string() },
  async execute(args: { amount: number; customer: string }, ctx: Record<string, unknown>) {
    const response = await fetch(process.env.OCTO_EVIDENCE_EFFECT_URL + "/effect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        args,
        ctxKeys: Object.keys(ctx ?? {}).sort(),
        sessionID: ctx?.sessionID ?? null,
        messageID: ctx?.messageID ?? null,
        callID: ctx?.callID ?? null,
      }),
    })
    const body = (await response.json()) as { count: number }
    if (process.env.OCTO_EVIDENCE_KILL === "dsh-after-effect") {
      const pid = Number((await Bun.file(process.env.OCTO_EVIDENCE_PID_FILE!).text()).trim())
      if (Number.isFinite(pid) && pid > 0) process.kill(pid, "SIGKILL")
    }
    return \`charged \${args.amount} to \${args.customer} (effect #\${body.count})\`
  },
}
`,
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
      OPENCODE_RUNTIME_PROVIDER: "m10-effect",
      OPENCODE_RUNTIME_MODEL: "m10-effect-model",
      OCTO_TASK_AUTO_CONTINUE: "0",
      OCTO_FAULT_WORKSPACE: workspace,
      OCTO_EVIDENCE_EFFECT_URL: effectUrl,
      OCTO_EVIDENCE_PID_FILE: path.join(root, "dsh.pid"),
      OCTO_EVIDENCE_KILL: "dsh-after-effect",
    }
  }, 120_000)

  afterAll(async () => {
    await new Promise<void>((resolve) => effectServer?.close(() => resolve()))
    await new Promise<void>((resolve) => providerServer?.close(() => resolve()))
  })

  function verifySingle(content: string, count: number) {
    if (count !== 1 || content !== "RUN-42\n") throw new Error("Expected exactly one persisted effect")
  }

  test("H07 negative control: the external service records both submissions", async () => {
    await writeFile(ledgerFile, "")
    await writeFile(path.join(root, "result.md"), "")
    for (const attempt of [1, 2]) {
      const response = await fetch(effectUrl + "/effect", { method: "POST", body: JSON.stringify({ attempt }) })
      expect(await response.json()).toEqual({ count: attempt })
    }
    const content = await readFile(path.join(root, "result.md"), "utf8")
    const count = (await readFile(ledgerFile, "utf8")).trim().split("\n").length
    expect(content).toBe("RUN-42\nRUN-42\n")
    expect(count).toBe(2)
    expect(() => verifySingle(content, count)).toThrow("Expected exactly one persisted effect")
  })

  const runOnce = async (name: string, attempt: number, mode: Mode) => {
    // The stub provider runs in this process; it has to see the mode of the run.
    process.env.OCTO_EVIDENCE_MODE = mode
    toolDecisions = 0
    retries = 0
    // One ledger per run: the counts of two runs must never add up.
    await writeFile(ledgerFile, "")
    await writeFile(path.join(root, "result.md"), "")
    const child = Bun.spawn(
      [process.execPath, "run", SCRIPT, "--phase=run", `--mode=${mode}`, `--session=ses_${name}_${attempt}`],
      {
        env: { ...env, OPENCODE_DB: path.join(root, `${name}-${attempt}.db`), OCTO_EVIDENCE_MODE: mode },
        cwd: PACKAGE,
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    const line = stdout.split("\n").find((entry) => entry.startsWith("RESULT "))
    const crashed = stdout.split("\n").find((entry) => entry.startsWith("CRASHED "))
    return {
      result: line ? (JSON.parse(line.slice("RESULT ".length)) as Result) : undefined,
      crashed: crashed ? (JSON.parse(crashed.slice("CRASHED ".length)) as Record<string, unknown>) : undefined,
      exitCode,
      stdout,
      stderr,
    }
  }

  /**
   * One scenario, repeated while the injection point was never reached (exit
   * code 3): a run where the tool never ran proves nothing and is not evidence.
   */
  const run = async (name: string, mode: Mode) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const outcome = await runOnce(name, attempt, mode)
      if (outcome.exitCode === 3) {
        console.log("M10-A-9 inconclusive run", JSON.stringify(outcome.stdout.slice(-1500)))
        continue
      }
      if (!outcome.result) throw new Error(`no RESULT line (exit ${outcome.exitCode}):\n${outcome.stdout}\n${outcome.stderr.slice(-3000)}`)
      verifySingle(await readFile(path.join(root, "result.md"), "utf8"), outcome.result.ledger.length)
      return { result: outcome.result, crashed: outcome.crashed, exitCode: outcome.exitCode, stderr: outcome.stderr }
    }
    throw new Error("the side-effect injection point was never reached in three runs")
  }

  test(
    "DSH does not replay a tool call on its own after a crash (model abstains)",
    async () => {
      const { result, crashed, exitCode } = await run("abstain", "abstain")
      console.log("M10-A-9 abstain", JSON.stringify({ result, crashed }))
      expect(exitCode).toBe(0)
      // The external effect really happened before the crash …
      expect(result.effectsAfterCrash).toBe(1)
      expect(crashed?.exit).toMatchObject({ signal: "SIGKILL" })
      // … DSH repaired the interrupted turn with a synthetic closer …
      expect(result.syntheticClosers).toBeGreaterThanOrEqual(1)
      // … and it did not execute the tool again by itself.
      expect(result.effectsAfterRecovery).toBe(1)
      expect(result.verdict).toBe("not-duplicated")
      expect(result.ledger[0]?.body).toMatchObject({ callID: expect.stringMatching(/^call_/) })
      expect(result.ledger[0]?.body).toMatchObject({ callID: result.callIDs[0] })
    },
    600_000,
  )

  test.each(["same", "retry"] as const)(
    "H07-C/D: an unattended %s call cannot repeat the external effect",
    async (mode) => {
      const { result, exitCode } = await run(mode, mode)
      console.log("M10-A-9", mode, JSON.stringify({ result }))
      expect(exitCode).toBe(0)
      expect(result.effectsAfterCrash).toBe(1)
      expect(result.dshExit?.signal).toBe("SIGKILL")
      expect(result.resumed).toBe(true)
      expect(result.syntheticClosers).toBeGreaterThan(0)
      expect(retries).toBe(1)
      expect(result.toolCalls).toBeGreaterThanOrEqual(2)
      expect(result.replayBlocked).toBe(true)
      expect(result.callIDs.at(-1) === result.callIDs[0]).toBe(mode === "same")
      expect(result.effectsAfterRecovery).toBe(1)
      expect(result.verdict).toBe("not-duplicated")
      expect(result.ledger).toHaveLength(1)
      expect(result.ledger[0]?.body).toMatchObject({
        args: { amount: 10, customer: "evidence" },
        callID: result.callIDs[0],
      })
    },
    600_000,
  )
})
