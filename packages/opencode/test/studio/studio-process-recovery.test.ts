import { expect, test } from "bun:test"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"

test.each(["accepted", "dispatching"] as const)(
  "a killed %s creation recovers from disk in a new process without a second provider create",
  async (phase) => {
    await using directory = await tmpdir()
    const pending = Promise.withResolvers<void>()
    using release = { [Symbol.dispose]: () => pending.resolve() }
    const calls = { creates: 0, queries: 0 }
    using upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const route = new URL(request.url).pathname
        if (route === "/create") {
          calls.creates++
          if (phase === "dispatching") await pending.promise
          return Response.json({ resp_code: 200, task_id: "restart-task" })
        }
        if (route === "/history") {
          await pending.promise
          return Response.json({ resp_code: 200, result: [] })
        }
        calls.queries++
        return Response.json({ resp_code: 200, result: { status: 1, progress: 20 } })
      },
    })
    const env = {
      ...process.env,
      OPENCODE_DB: path.join(directory.path, "restart.db"),
      IMAGE_CREATE_TASK_URL: new URL("/create", upstream.url).href,
      IMAGE_GET_HISTORY_URL: new URL("/history", upstream.url).href,
      IMAGE_QUERY_TASK_BASE_URL: new URL("/query", upstream.url).href,
      IMAGE_CANCEL_TASK_URL: "http://127.0.0.1:1/",
      IMAGE_CREATE_TIMEOUT_MS: "20000",
    }
    const launch = (action: string) =>
      Bun.spawn({
        cmd: [
          process.execPath,
          "run",
          "--conditions=browser",
          "test/fixture/studio-restart.ts",
          action,
          phase,
          directory.path,
        ],
        cwd: path.resolve(import.meta.dirname, "../.."),
        env,
        stdout: "pipe",
        stderr: "pipe",
        timeout: 20_000,
      })
    const creating = launch("create")
    const stdout = new Response(creating.stdout).text()
    const stderr = new Response(creating.stderr).text()
    using cleanup = {
      [Symbol.dispose]: () => {
        if (creating.exitCode === null) creating.kill()
      },
    }
    for (const attempt of Array.from({ length: 600 }, (_, index) => index)) {
      if (calls.creates === 1 && (await Bun.file(path.join(directory.path, "ready.json")).exists())) break
      if (creating.exitCode !== null) throw new Error(`Creation child exited: ${await stderr}\n${await stdout}`)
      if (attempt === 599) throw new Error("Creation child did not reach the crash point")
      await Bun.sleep(25)
    }
    creating.kill("SIGKILL")
    await creating.exited
    pending.resolve()
    const recovering = launch("recover")
    using recoveryCleanup = {
      [Symbol.dispose]: () => {
        if (recovering.exitCode === null) recovering.kill()
      },
    }
    const output = await Promise.all([new Response(recovering.stdout).text(), new Response(recovering.stderr).text()])
    expect(await recovering.exited, output.join("\n")).toBe(0)
    const ready = (await Bun.file(path.join(directory.path, "ready.json")).json()) as { id: string }
    const result = (await Bun.file(path.join(directory.path, "recovered.json")).json()) as {
      generation: { id: string; taskId?: string; status: string }
      replayID: string
      links: { generationID: string }[]
    }
    expect(result.generation.id).toBe(ready.id)
    expect(result.replayID).toBe(ready.id)
    expect(result.generation.status).toBe(phase === "accepted" ? "running" : "abnormal")
    if (phase === "accepted") expect(result.generation.taskId).toBe("restart-task")
    expect(result.links).toHaveLength(1)
    expect(result.links[0].generationID).toBe(ready.id)
    expect(calls.creates).toBe(1)
    if (phase === "accepted") expect(calls.queries).toBeGreaterThan(0)
  },
  30_000,
)
