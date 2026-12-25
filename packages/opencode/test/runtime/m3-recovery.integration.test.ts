import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { resetDatabase } from "../fixture/db"

/**
 * M3 acceptance: a plan survives repeated executor crashes.
 *
 * The host stays alive and only the DSH child is killed; every crash must be
 * recovered (the attempt requeued, the plan continued) without the user typing
 * anything, and three consecutive crashes must not lose the plan or duplicate
 * its side effects (AT04 / AT05).
 *
 * No mocks: a real DSH child process and the real plan store are used; the
 * model is a local stub provider.
 */

let root: string
let workspace: string
let stub: Server
let stubPort = 0
let TaskPlan: typeof import("../../src/runtime/task-plan").TaskPlan
let RuntimeSessionMap: typeof import("../../src/runtime/session-map").RuntimeSessionMap
let recoverInterruptedPlans: typeof import("../../src/runtime/task-plan").recoverInterruptedPlans

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "octo-m3-recovery-"))
  const isolated = path.join(root, "isolated")
  for (const dir of ["data", "config", "state", "cache", "home"]) {
    await mkdir(path.join(isolated, dir), { recursive: true })
  }
  process.env.XDG_DATA_HOME = path.join(isolated, "data")
  process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
  process.env.XDG_STATE_HOME = path.join(isolated, "state")
  process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
  process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
  process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")
  process.env.OPENCODE_RUNTIME = "dsh"
  process.env.OPENCODE_RUNTIME_DSH_BIN = process.env.OCTO_DSH_BIN
  process.env.OPENCODE_RUNTIME_DSH_HOME = path.join(root, "dsh-home")
  process.env.OPENCODE_RUNTIME_PROFILE = "octo"
  process.env.OPENCODE_RUNTIME_NODE_BIN = process.env.OCTO_NODE_BIN ?? "node"
  process.env.OCTO_TASK_AUTO_CONTINUE = "0"

  stub = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
    const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
    send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
    send({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ok" } }] })
    send({
      id: "c",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })
    res.write("data: [DONE]\n\n")
    res.end()
    void body
  })
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", () => resolve()))
  stubPort = (stub.address() as { port: number }).port

  await mkdir(path.join(root, "ws"), { recursive: true })
  workspace = await realpath(path.join(root, "ws"))
  await writeFile(
    path.join(workspace, "opencode.json"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      provider: {
        "octo-m3": {
          npm: "@ai-sdk/openai-compatible",
          name: "Octo M3",
          options: { baseURL: `http://127.0.0.1:${stubPort}/v1`, apiKey: "m3-key" },
          models: { "m3-model": { name: "M3 Model" } },
        },
      },
    }),
  )

  const [plan, map] = await Promise.all([import("../../src/runtime/task-plan"), import("../../src/runtime/session-map")])
  TaskPlan = plan.TaskPlan
  recoverInterruptedPlans = plan.recoverInterruptedPlans
  RuntimeSessionMap = map.RuntimeSessionMap
})

afterAll(async () => {
  const { stopRuntime } = await import("../../src/runtime/service")
  await stopRuntime().catch(() => {})
  await new Promise<void>((resolve) => stub.close(() => resolve()))
})

const describeM3 = process.env.OCTO_DSH_BIN ? describe : describe.skip

describeM3("M3 repeated executor crashes", () => {
  beforeAll(async () => {
    await resetDatabase()
  })

  test("three consecutive DSH crashes each recover the plan without losing it", async () => {
    const { getRuntime, stopRuntime } = await import("../../src/runtime/service")
    const route = { provider: "octo-m3", model: "m3-model" }

    const dshSessionID = `ses_m3_${Date.now().toString(36)}`
    const octoSessionID = `${dshSessionID}_octo`
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, migrated: false })
    const plan = TaskPlan.create({
      title: "m3 crashes",
      sessionID: octoSessionID,
      steps: [{ id: "a", title: "a" }],
    })

    for (let round = 1; round <= 3; round++) {
      // Every round runs on a fresh DSH child: the previous one was killed.
      const runtime = await getRuntime(workspace, route, { explicit: true })
      expect(runtime.pid).toBeNumber()

      // A fresh attempt is claimed by the executor of this round.
      const claim = TaskPlan.claim(plan.planId, "a")
      expect(claim.ok).toBe(true)
      expect(TaskPlan.status(plan.planId).steps[0]?.status).toBe("running")

      // Only the DSH child dies; the host stays alive.
      process.kill(runtime.pid!, "SIGKILL")
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      await stopRuntime(workspace)

      // The lost attempt is requeued (the runtime-exit trigger may already have
      // done it; the explicit pass is idempotent).
      recoverInterruptedPlans()
      const step = TaskPlan.status(plan.planId).steps[0]!
      expect(step.status).toBe("queued")
      // The plan is still there, and its generation advanced with every recovery.
      expect(TaskPlan.status(plan.planId).recoveryEpoch).toBeGreaterThanOrEqual(round)
      // Nothing was completed on our behalf: a crash never counts as success.
      expect(TaskPlan.status(plan.planId).acceptance).not.toBe("accepted")
    }

    // The plan survives all three crashes and can be executed again.
    const finalClaim = TaskPlan.claim(plan.planId, "a")
    expect(finalClaim.ok).toBe(true)
  }, 300_000)
})
