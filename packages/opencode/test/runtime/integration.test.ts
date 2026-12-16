import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { AgentRuntime, type RuntimeEvent } from "../../src/runtime"

const DSH_BIN = process.env.OCTO_DSH_BIN
const PROFILE = "octo-test"

async function createProfileHome() {
  const root = await mkdtemp(path.join(os.tmpdir(), "octo-runtime-"))
  const dshHome = path.join(root, "dsh-home")
  const profile = path.join(dshHome, "profiles", PROFILE)
  const workspace = path.join(root, "ws")
  await mkdir(path.join(profile, "node_modules", "@octo-agent-ai"), { recursive: true })
  await mkdir(workspace, { recursive: true })
  await writeFile(path.join(workspace, "README.md"), "# runtime contract test\n")

  await writeFile(
    path.join(profile, "package.json"),
    JSON.stringify(
      {
        name: `dsh-profile-${PROFILE}`,
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } },
      },
      null,
      2,
    ),
  )
  await writeFile(path.join(profile, "cordis.yml"), "[]\n")
  await writeFile(
    path.join(profile, "cordis.patch.yml"),
    [
      "- insert:",
      "    - id: session-controller",
      "      name: '@deepseek-ai/dsh-api-session-controller'",
      "",
      "    - id: workspace-controller",
      "      name: '@deepseek-ai/dsh-api-workspace-controller'",
      "",
      "    - id: octo-runtime",
      "      name: '@octo-agent-ai/dsh-runtime-plugin'",
      "",
      "    - id: octo-fake-llm",
      "      name: 'octo-fake-llm-test'",
      "",
    ].join("\n"),
  )

  const repoRoot = path.resolve(import.meta.dirname, "../../../..")
  await symlink(path.join(repoRoot, "packages", "octo-runtime"), path.join(profile, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin"))
  await symlink(
    path.join(repoRoot, "packages", "opencode", "test", "runtime", "fixtures", "fake-llm-plugin"),
    path.join(profile, "node_modules", "octo-fake-llm-test"),
  )

  return { root, dshHome, workspace }
}

// The runtime integration test needs a real DSH installation; it is opt-in.
const describeRuntime = DSH_BIN ? describe : describe.skip

describeRuntime("AgentRuntime against a real DSH runtime", () => {
  let runtime: AgentRuntime
  let paths: Awaited<ReturnType<typeof createProfileHome>>
  const sessionId = `ses_contract_${Date.now().toString(36)}`

  beforeAll(async () => {
    paths = await createProfileHome()
    runtime = await AgentRuntime.start({
      dshBin: DSH_BIN!,
      // `bunx --bun` puts a Bun node shim first on PATH; DSH needs a real Node.
      nodeBin: process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node",
      profile: PROFILE,
      dshHome: paths.dshHome,
      cwd: paths.workspace,
      provider: "octo-fake",
      model: "fake-1",
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        OCTO_FAKE_SCRIPT: JSON.stringify({ mode: "text", text: "contract OK", chunkSize: 4, delayMs: 20 }),
      },
    })
  }, 120_000)

  afterAll(async () => {
    await runtime?.dispose()
  })

  test("reports health through the control plane", async () => {
    const health = await runtime.health()
    expect(health.ok).toBe(true)
    expect(typeof health.pid).toBe("number")
  })

  test("streams live deltas, commits the message and replays from the log", async () => {
    const events: RuntimeEvent[] = []
    const unsubscribe = runtime.subscribe(sessionId, (event) => events.push(event))

    const receipt = await runtime.submit(sessionId, [{ type: "text", text: "contract probe" }])
    expect(typeof receipt.messageId).toBe("string")

    await runtime.wait(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 500))
    unsubscribe()

    const types = events.map((event) => event.type)
    expect(types).toContain("session.status")
    expect(types).toContain("turn.started")
    expect(types).toContain("message.committed")
    expect(types).toContain("turn.ended")
    // R-42: live token deltas must reach the adapter through the control plane.
    expect(types).toContain("part.delta")

    const replayed = await runtime.replay(sessionId, 0, 200)
    expect(replayed.some((event) => event.type === "turn.started")).toBe(true)
    expect(replayed.some((event) => event.type === "message.committed")).toBe(true)
    const seqs = replayed.filter((event) => "seq" in event).map((event) => (event as { seq: number }).seq)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
  }, 120_000)

  test("lists the session through the control plane", async () => {
    const list = await runtime.list()
    const items = list.items as Array<{ sessionId: string }>
    expect(items.some((item) => item.sessionId === sessionId)).toBe(true)
  })

  test("cancel on a cold session fails with not-found", async () => {
    await expect(runtime.cancel("ses_not_attached")).rejects.toMatchObject({ kind: "not-found" })
  })

  test("cancels an in-flight turn and keeps the session usable", async () => {
    // A dedicated runtime with a slow scripted stream makes the cancel land
    // mid-turn deterministically (the shared runtime streams in ~50 ms).
    const slow = await AgentRuntime.start({
      dshBin: DSH_BIN!,
      nodeBin: process.env.OCTO_NODE_BIN ?? Bun.which("node") ?? "node",
      profile: PROFILE,
      dshHome: paths.dshHome,
      cwd: paths.workspace,
      provider: "octo-fake",
      model: "fake-1",
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        OCTO_FAKE_SCRIPT: JSON.stringify({ mode: "text", text: "z".repeat(200), chunkSize: 2, delayMs: 120 }),
      },
    })
    const cancelSession = `ses_cancel_${Date.now().toString(36)}`
    const events: RuntimeEvent[] = []
    const unsubscribe = slow.subscribe(cancelSession, (event) => events.push(event))

    try {
      await slow.submit(cancelSession, [{ type: "text", text: "cancel probe" }])
      await new Promise((resolve) => setTimeout(resolve, 400))
      await slow.cancel(cancelSession)
      await new Promise((resolve) => setTimeout(resolve, 2000))

      const ended = events.find((event) => event.type === "turn.ended")
      expect(ended).toBeDefined()
      if (ended && ended.type === "turn.ended") {
        expect(ended.reason).toMatchObject({ kind: "aborted" })
      }
    } finally {
      unsubscribe()
      await slow.dispose()
    }
  }, 180_000)
})
