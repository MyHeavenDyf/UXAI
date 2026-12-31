import { _electron, expect } from "@playwright/test"
import { fixture } from "../../../opencode/test/runtime/octo-fixture"
import { readFile, realpath, writeFile } from "node:fs/promises"
import { execFileSync } from "node:child_process"
import path from "node:path"
import { once } from "node:events"
import { createHash } from "node:crypto"

// Launch only the test-profile capable local development package.
const exe = await realpath("../desktop/dist/m2-local/mac/Octo Agent Dev.app/Contents/MacOS/Octo Agent Dev")
const archive = await readFile(path.resolve(exe, "../../Resources/app.asar"))
expect(archive.includes("OCTO_TEST_USER_DATA") && archive.includes("OCTO_TEST_SKIP_MIGRATION")).toBe(true)
process.env.OCTO_CASE = "H18"
const resources = path.resolve(exe, "../../Resources")
const target = process.env.OCTO_H18_TARGET ?? "desktop"
expect(["dsh", "service", "desktop"]).toContain(target)
process.env.OCTO_NODE_BIN = path.join(resources, "node/bin/node")
process.env.OCTO_DSH_BIN = path.join(resources, "dsh/node_modules/@deepseek-ai/dsh/lib/bin.js")
process.env.OPENCODE_PLUGIN_SDK_DIR = path.join(resources, "plugin-sdk")
const f = await fixture("crash")
const profile = path.join(f.root, "profile")
const start = () =>
  _electron.launch({
    executablePath: exe,
    cwd: f.root,
    args: ["--user-data-dir=" + profile],
    env: {
      ...f.env,
      PATH: f.env.PATH ?? "/usr/bin:/bin",
      TMPDIR: f.root,
      OCTO_TEST_USER_DATA: profile,
      OCTO_TEST_SKIP_MIGRATION: "1",
      OPENCODE_RUNTIME_PLUGIN_ROOT: path.resolve(exe, "../../Resources/runtime-plugins"),
      OPENCODE_CONFIG: path.join(f.env.XDG_CONFIG_HOME, "opencode", "opencode.json"),
    },
  })
async function connect(app: Awaited<ReturnType<typeof start>>) {
  expect(await realpath(await app.evaluate(({ app }) => app.getPath("userData")))).toBe(await realpath(profile))
  expect(await app.evaluate(({ app }) => app.isPackaged && process.resourcesPath)).toBe(resources)
  const page = await app.firstWindow({ timeout: 35000 })
  await page.waitForURL(/^oc:\/\/renderer/, { waitUntil: "domcontentloaded" })
  const server = await page.evaluate(() =>
    (
      window as unknown as {
        api: { awaitInitialization: (cb: () => void) => Promise<{ url: string; username: string; password: string }> }
      }
    ).api.awaitInitialization(() => {}),
  )
  expect(new URL(server.url).hostname).toBe("127.0.0.1")
  return async (route: string, body?: unknown) => {
    const response = await fetch(new URL(route + "?directory=" + encodeURIComponent(f.workspace), server.url), {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Basic " + Buffer.from(server.username + ":" + server.password).toString("base64"),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(45000),
    })
    console.log(route, response.status)
    expect(response.ok).toBe(true)
    return response
  }
}
const live = () =>
  execFileSync("ps", ["-axo", "pid=,ppid=,stat="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .flatMap((line) => {
      const [pid, ppid, stat] = line.trim().split(/\s+/)
      return stat.includes("Z") ? [] : [[Number(pid), Number(ppid)] as const]
    })
const running = process.env.OCTO_H18_RUNNING === "1"
const file = (name: string) => path.join(f.workspace, name)
const writes = () => readFile(file("writes"), "utf8")
const prompt = (stage: string) => ({
  agent: "octo_design",
  model: { providerID: "octo-test", modelID: "test-model" },
  parts: [{ type: "text", text: stage + " " + f.id }],
})
const app = await start()
try {
  const request = await connect(app)
  const session = await (await request("/session", { agent: "octo_design" })).json()
  const url = "/session/" + session.id + "/prompt_async"
  f.release()
  await request(url, prompt("H07-APPEND"))
  const waiting = async () => {
    if (f.events.length > 1) throw Error("unexpected tool output " + String(f.events.at(-1)?.result).slice(0, 250))
    return readFile(file("waiting"), "utf8").catch(() => "")
  }
  await expect
    .poll(waiting, { timeout: 45000 })
    .toMatch(/^\d+/)
    .catch(async (err) => {
      const rows = await (await request("/session/" + session.id + "/message")).json()
      console.log(
        "model calls",
        f.events.length,
        "rows",
        rows.map((row: { info: { role: string; error?: { name: string; data: { message: string } } } }) => [
          row.info.role,
          row.info.error?.name,
          row.info.error?.data.message.slice(0, 130),
        ]),
      )
      console.log("pending", (await (await request("/permission")).json()).length)
      throw err
    })
  const shell = Number(await waiting())
  const tree = new Map(live())
  const ancestors = [shell]
  const main = app.process().pid!
  while (ancestors.at(-1) !== main && ancestors.length < 10) ancestors.push(tree.get(ancestors.at(-1)!) ?? 0)
  expect(ancestors.at(-1)).toBe(main)
  expect(ancestors.length).toBeGreaterThanOrEqual(4)
  expect(await writes()).toBe(running ? "" : "write\n")
  const dsh = ancestors.at(-3)!
  const host = ancestors.at(-2)!
  const command = execFileSync("ps", ["-p", String(dsh), "-o", "command="], { encoding: "utf8" }).trim()
  expect(
    command.startsWith(f.env.OPENCODE_RUNTIME_NODE_BIN + " " + f.env.OPENCODE_RUNTIME_DSH_BIN + " --profile "),
  ).toBe(true)
  const stopped = target === "desktop" ? main : target === "service" ? host : dsh
  const gone = ancestors.slice(0, ancestors.indexOf(stopped) + 1)
  if (target === "desktop") {
    const exited = once(app.process(), "exit")
    app.process().kill("SIGKILL")
    await exited
  } else {
    const current = new Map(live())
    expect([current.get(dsh), current.get(host)]).toEqual([host, main])
    process.kill(stopped, "SIGKILL")
  }
  await expect
    .poll(
      () => {
        const current = new Map(live())
        return gone.filter((pid) => current.has(pid))
      },
      { timeout: 16000 },
    )
    .toEqual([])
  await writeFile(file("released"), "ok")
  const reopened = target === "desktop" ? await start() : app
  try {
    const again = target === "desktop" ? await connect(reopened) : request
    await expect
      .poll(
        () =>
          again("/global/health")
            .then((r) => r.ok)
            .catch(() => false),
        { timeout: 45000 },
      )
      .toBe(true)
    await again(url, prompt("H07-SAME"))
    await expect
      .poll(() => f.events.at(-1)?.result, { timeout: 45000 })
      .toContain("Interrupted operation already submitted")
    expect(f.events.map((e) => e.action)).toEqual(["sh append.sh", "sh append.sh", "done"])
    expect(await writes()).toBe(running ? "" : "write\n")
    const liveTree = new Map(live())
    const replacement = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" })
      .split("\n")
      .filter((line) => {
        if (!line.trim().endsWith(command)) return false
        const parent = liveTree.get(Number(line.trim().split(/\s+/)[0]))
        return parent && liveTree.get(parent) === reopened.process().pid
      })
    expect(replacement).toHaveLength(1)
    console.log(
      JSON.stringify({
        running,
        target,
        oldGone: true,
        executors: replacement.length,
        node: f.nodeVersion,
        dsh: f.actual,
        ancestors,
        writes: running ? 0 : 1,
        sha256: createHash("sha256").update(archive).digest("hex"),
        recovered: true,
      }),
    )
  } finally {
    if (reopened !== app) await reopened.close()
  }
} finally {
  await writeFile(file("released"), "ok")
  if (!app.process().signalCode && app.process().exitCode === null) await app.close()
  await f.close()
}
