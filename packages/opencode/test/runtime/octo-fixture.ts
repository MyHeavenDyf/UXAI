import { answer, readState, teamScenario } from "./team-scenario"
import { createServer } from "node:http"
import { mkdir, realpath, mkdtemp, writeFile, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { once } from "node:events"
import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"

export const version = "0.4.0-rc.2"

export async function fixture(recovery?: "fault" | "stream" | "crash" | "approval" | "switch" | "teams") {
  const dsh = path.resolve(
    process.env.OCTO_DSH_BIN ?? "../desktop/runtime/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js",
  )
  const node = process.env.OCTO_NODE_BIN || path.resolve("../desktop/runtime/node/bin/node")
  const actual = JSON.parse(await readFile(path.resolve(dsh, "../../package.json"), "utf8")).version
  if (actual !== version) throw new Error("Unexpected DSH " + actual)
  // Match the desktop sidecar. A fresh HOME otherwise runs an online SDK
  // install and npm audit on the host event loop during every recovery.
  const sdk = path.resolve(process.env.OPENCODE_PLUGIN_SDK_DIR || "../desktop/resources/plugin-sdk")
  const [manifest, plugin, expected] = await Promise.all(
    [
      path.join(sdk, "seed-manifest.json"),
      path.join(sdk, "plugin/package.json"),
      path.resolve("../plugin/package.json"),
    ].map(async (file) => JSON.parse(await readFile(file, "utf8"))),
  )
  if (manifest.pluginVersion !== expected.version || plugin.version !== expected.version)
    throw new Error("Expected bundled @opencode-ai/plugin " + expected.version)
  await readFile(path.join(sdk, "plugin/dist/index.js"))
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "octo-m1-"))
  const id = randomUUID().slice(0, 10)
  const workspace = path.join(root, "project-" + id)
  const other = path.join(root, "second-" + id)
  const events: { model: string; action: string; result: unknown; callID?: string }[] = []
  const commands = ["cat input.txt", "sh change.sh", "sh verify.sh"]
  let disconnected = false
  const release = Promise.withResolvers<void>()
  const team = teamScenario()
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions") return res.writeHead(404).end()
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {
      model: string
      stream: boolean
      messages: { role: string; content: unknown; tool_call_id?: string }[]
      tools?: { function: { name: string; parameters: unknown } }[]
    }
    if (recovery === "teams" && body.stream) {
      const state = readState(body)
      const main =
        body.tools?.length && state.role && !JSON.stringify(body.messages).includes("Generate the session title")
      const calls = main ? await team.respond(state) : null
      // Background delegates notify the parent separately. Give dispatch,
      // intermediate progress and the final summary distinct model messages.
      const ready = team.completed.length === 2 && !events.some((e) => e.action === "root" && e.result === "summary")
      const result =
        calls?.map((c) => c.name) ?? (state.role !== "root" ? "done" : ready ? "summary" : "progress-" + events.length)
      if (main) events.push({ model: body.model, action: state.role, result })
      res.writeHead(200, { "content-type": "text/event-stream" })
      return answer(res, calls, main ? (state.role === "root" ? result : state.role) + "-" + id : "Session")
    }
    const main = body.tools?.length && JSON.stringify(body.messages).includes(id)
    if (main && recovery === "fault" && body.stream) {
      const action =
        [...JSON.stringify(body.messages.filter((m) => m.role === "user")).matchAll(/FAULT-([a-z0-9]+)/g)].at(
          -1,
        )?.[1] ?? "unknown"
      const attempt = events.filter((e) => e.action === action).length + 1
      events.push({ model: body.model, action, result: attempt })
      if (["401", "403", "503"].includes(action) && attempt <= 8) {
        res.writeHead(Number(action), { "content-type": "application/json" })
        return res.end(JSON.stringify({ error: { message: "cause-" + action, code: Number(action) } }))
      }
      res.writeHead(200, { "content-type": "text/event-stream" })
      if (action === "429" && attempt <= 8) return res.end('data: {"error":{"code":429,"message":"RPM cause-429"}}\n\n')
      if (action === "cancel") {
        res.flushHeaders()
        return
      }
      const send = (delta: unknown, finish_reason: string | null = null) =>
        res.write(
          "data: " +
            JSON.stringify({
              id,
              object: "chat.completion.chunk",
              model: body.model,
              created: 1,
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            "\n\n",
        )
      if (attempt === 1 && ["early", "prefix", "eof"].includes(action)) {
        res.flushHeaders()
        if (action !== "early") send({ role: "assistant", content: "partial-" + action + "-" + id })
        if (action === "eof") return res.end()
        res.write("", () => setTimeout(() => res.destroy(), 500))
        return
      }
      const args = new Map([
        ["truncated", '{"command":'],
        ["missing", "{}"],
        ["wrong", '{"command":12,"description":"wrong"}'],
        ["empty", "{}"],
      ]).get(action)
      const name = action === "empty" ? "list_agents" : "bash"
      if (args && attempt <= (action === "empty" ? 1 : 8)) {
        if (!body.tools?.some((t) => t.function.name === name)) return res.end()
        send({
          role: "assistant",
          tool_calls: [
            { index: 0, id: "call_" + action + "_" + attempt, type: "function", function: { name, arguments: args } },
          ],
        })
        send({}, "tool_calls")
        return res.end("data: [DONE]\n\n")
      }
      send({ role: "assistant", content: "ok-" + action + "-" + id })
      send({}, "stop")
      return res.end("data: [DONE]\n\n")
    }
    const results = body.messages.filter((m) => m.role === "tool")
    if (main && !results.length && recovery !== "switch") await release.promise
    const content = JSON.stringify(body.messages.filter((m) => m.role === "user"))
    const stage =
      recovery === "switch"
        ? content.includes("H02-SECOND")
          ? "second"
          : "first"
        : ([...content.matchAll(/H(?:03|07)-(AGAIN|RETRY|CHECK|SAME|STOP)/g)].at(-1)?.[1]?.toLowerCase() ?? "initial")
    const call =
      (recovery === "switch" ? "h02_" : recovery === "approval" ? "h03_" : "h07_") +
      (stage === "same" ? "initial" : stage) +
      "_" +
      id
    const finished = results.filter((m) => m.tool_call_id === call).length >= (stage === "same" ? 2 : 1)
    const action =
      recovery === "switch"
        ? "cat input.txt >> writes && cat input.txt"
        : stage === "check"
          ? "cat result.md"
          : "sh append.sh"
    const command = main && (recovery ? !finished && action : commands[results.length])
    if (main)
      events.push({
        model: body.model,
        action: command || "done",
        ...(recovery && command ? { callID: call } : {}),
        result: results.at(-1)?.content,
      })
    const delta = command
      ? {
          tool_calls: [
            {
              index: 0,
              id: recovery ? call : "call_" + results.length,
              type: "function",
              function: { name: "bash", arguments: JSON.stringify({ command, description: recovery ? stage : "H01" }) },
            },
          ],
        }
      : { content: main ? (recovery ? stage + "-" + id : "completed-" + id) : "[]" }
    const meta = { id: "chatcmpl-" + randomUUID(), created: Math.floor(Date.now() / 1000), model: body.model }
    if (!body.stream)
      return res.end(
        JSON.stringify({
          ...meta,
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", ...delta }, finish_reason: "stop" }],
        }),
      )
    res.writeHead(200, { "content-type": "text/event-stream" })
    const send = (delta: unknown, finish_reason: string | null) =>
      res.write(
        "data: " +
          JSON.stringify({ ...meta, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] }) +
          "\n\n",
      )
    if (main && recovery === "switch" && stage === "first" && command) {
      send({ role: "assistant", content: "streaming-" + id }, null)
      await release.promise
    }
    if (main && recovery === "stream" && finished && !disconnected) {
      disconnected = true
      send({ role: "assistant", content: "prefix-" + id }, null)
      res.write("", () => setTimeout(() => res.destroy(), 250))
      return
    }
    send({ role: "assistant", ...delta }, null)
    send({}, command ? "tool_calls" : "stop")
    res.end("data: [DONE]\n\n")
  })
  const close = async () => {
    release.resolve()
    const stopped = new Promise<void>((resolve) => server.close(() => resolve()))
    server.closeAllConnections()
    await stopped
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
  return (async () => {
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("missing port")
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      OPENCODE_TEST_HOME: root,
      OPENCODE_PLUGIN_SDK_DIR: sdk,
      XDG_CONFIG_HOME: path.join(root, "config"),
      XDG_DATA_HOME: path.join(root, "data"),
      XDG_STATE_HOME: path.join(root, "state"),
      XDG_CACHE_HOME: path.join(root, "cache"),
      OPENCODE_DB: path.join(root, "data", "octo.db"),
      OPENCODE_RUNTIME: "dsh",
      OPENCODE_RUNTIME_DSH_BIN: dsh,
      OPENCODE_RUNTIME_NODE_BIN: node,
      OPENCODE_RUNTIME_PROFILE: "octo",
      OPENCODE_RUNTIME_DSH_HOME: path.join(root, "dsh"),
      OPENCODE_RUNTIME_PROVIDER: "octo-test",
      OPENCODE_RUNTIME_MODEL: "test-model",
      OCTO_DISABLE_MEMORY: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
    }
    await mkdir(workspace)
    execFileSync("git", ["init", "-q"], { cwd: workspace, env })
    const config = {
      model: "octo-test/test-model",
      mcp: Object.fromEntries(["octo-d2c", "uxr-tool", "pixso"].map((name) => [name, { enabled: false }])),
      enabled_providers: ["octo-test"],
      permission: { bash: recovery === "switch" || recovery === "approval" ? "ask" : "allow" },
      provider: {
        "octo-test": {
          npm: "@ai-sdk/openai-compatible",
          name: "Octo Test",
          options: { baseURL: "http://127.0.0.1:" + address.port + "/v1", apiKey: "test-key" },
          models: { "test-model": { name: "Test Model" } },
        },
      },
    }
    await mkdir(path.join(env.XDG_CONFIG_HOME, "opencode"), { recursive: true })
    await writeFile(path.join(env.XDG_CONFIG_HOME, "opencode/opencode.json"), JSON.stringify(config))
    await writeFile(path.join(workspace, "input.txt"), "before-" + id + "\n")
    await writeFile(path.join(workspace, "writes"), "")
    if (recovery === "switch") {
      await mkdir(other)
      execFileSync("git", ["init", "-q"], { cwd: other, env })
      await writeFile(path.join(other, "input.txt"), "other-" + id + "\n")
      await writeFile(path.join(other, "writes"), "")
      execFileSync("git", ["add", "input.txt", "writes"], { cwd: other, env })
    }
    if (recovery && recovery !== "switch") {
      const running = process.env.OCTO_CASE === "H18" && process.env.OCTO_H18_RUNNING === "1"
      const append = ["echo RUN-" + id + " >> result.md", "echo write >> writes"]
      await writeFile(path.join(workspace, "result.md"), "")
      await writeFile(
        path.join(workspace, "append.sh"),
        [
          "set -e",
          ...(running ? [] : append),
          ...(recovery === "crash"
            ? [
                "if [ ! -f released ]; then",
                "echo $$ > waiting",
                "for i in $(seq 1 90); do [ -f released ] && break; sleep 1; done",
                "fi",
              ]
            : []),
          ...(running ? append : []),
          "echo recorded-" + id,
        ].join("\n") + "\n",
      )
    }
    await writeFile(
      path.join(workspace, "change.sh"),
      "set -e\necho after-" + id + " > input.txt\necho write >> writes\n",
    )
    await writeFile(
      path.join(workspace, "verify.sh"),
      'set -e\ntest "$(cat input.txt)" = "after-' + id + '"\necho verified-' + id + "\n",
    )
    execFileSync("git", ["add", "input.txt", "change.sh", "verify.sh", "writes"], { cwd: workspace, env })
    return {
      root,
      id,
      workspace,
      other,
      env,
      events,
      completed: team.completed,
      commands,
      close,
      actual,
      release: release.resolve,
      disconnected: () => disconnected,
      modelPort: address.port,
      sdkVersion: expected.version as string,
      nodeVersion: execFileSync(node, ["-p", "process.versions.node"], { encoding: "utf8" }).trim(),
    }
  })().catch(async (error) => {
    await close()
    throw error
  })
}
