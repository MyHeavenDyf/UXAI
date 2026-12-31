import { test, expect } from "@playwright/test"
import { fixture } from "../../../opencode/test/runtime/octo-fixture"
import { lifecycle, faults, recover, approve, switchProject, teams } from "./recovery"
import { baseline, verify } from "./baseline"
import { record } from "./report"
import { spawn, execFileSync } from "node:child_process"
import path from "node:path"
import { existsSync } from "node:fs"
import { readFile, open, readdir, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { once } from "node:events"
import { setTimeout as delay } from "node:timers/promises"

async function checkPort(value: string) {
  const socket = createServer().listen(Number(value), "127.0.0.1")
  await once(socket, "listening")
  socket.close()
}

async function port() {
  const sock = createServer().listen(0, "127.0.0.1")
  await once(sock, "listening")
  const address = sock.address()
  sock.close()
  if (!address || typeof address === "string") throw new Error("missing port")
  return String(address.port)
}

function signal(group: number, signal: NodeJS.Signals) {
  try {
    return process.kill(-group, signal)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false
    throw error
  }
}

function alive(pid: number) {
  return execFileSync("ps", ["-axo", "pgid=,stat="], { encoding: "utf8" })
    .split("\n")
    .some((line) => line.trim().startsWith(pid + " ") && !line.includes("Z"))
}
async function stop(pid: number) {
  if (!signal(pid, "SIGTERM")) return
  for (let step = 0; step < 40 && alive(pid); step++) await delay(100)
  if (alive(pid)) signal(pid, "SIGKILL")
  await expect.poll(() => alive(pid)).toBe(false)
}

async function count(workspace: string) {
  const lines = await readFile(path.join(workspace, "writes"), "utf8")
  return lines.split("\n").filter((line) => line === "write").length
}

const h02 = process.env.OCTO_CASE === "H02"
const h03 = process.env.OCTO_CASE === "H03"
const h04 = process.env.OCTO_CASE === "H04"
const fault = ["H06", "H08", "H09"].includes(process.env.OCTO_CASE ?? "")
const h18 = process.env.OCTO_CASE === "H18"
const h07 = process.env.OCTO_CASE === "H07"
test(
  h18
    ? "H18 executor recovery"
    : fault
      ? process.env.OCTO_CASE + " model faults"
      : h04
        ? "H04 Teams first turn"
        : h02
          ? "H02 switch while streaming"
          : h03
            ? "H03 Make permission"
            : h07
              ? "H07 Make recovery"
              : "H01 isolated Make workspaces",
  async ({ browser }, info) => {
    const bun = process.env.OCTO_BUN_BIN || "bun"
    expect(execFileSync(bun, ["--version"], { encoding: "utf8" }).trim()).toBe(baseline.bun)
    const peers: Awaited<ReturnType<typeof fixture>>[] = []
    const ready = new Set<string>()
    const run = async (f: (typeof peers)[number], index: number) => {
      const backend = await port()
      const frontend = await port()
      const api = "http://127.0.0.1:" + backend
      const url = "http://127.0.0.1:" + frontend
      const log = await open(info.outputPath(f.id + ".log"), "w")
      const groups: number[] = []
      const start = (executable: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => {
        const child = spawn(executable, args, { cwd, env, detached: true, stdio: ["ignore", log.fd, log.fd] })
        if (!child.pid) throw new Error("spawn failed")
        groups.push(child.pid)
        return child
      }
      const context = await browser.newContext()
      const worker = index === 0 ? "A" : "B"
      const startedAt = Date.now()
      let failure: Error | null = null
      try {
        expect(f.nodeVersion).toBe(baseline.node)
        const serve = () =>
          start(
            bun,
            [
              "run",
              "--conditions=browser",
              "./src/index.ts",
              "serve",
              "--hostname",
              "127.0.0.1",
              "--port",
              backend,
              "--cors",
              url,
            ],
            path.resolve("../opencode"),
            f.env,
          )
        const service = serve()
        const healthy = async (address: string) =>
          fetch(address, { signal: AbortSignal.timeout(2000) })
            .then((r) => r.ok)
            .catch(() => false)
        await expect.poll(() => healthy(api + "/global/health"), { timeout: 45000 }).toBe(true)
        expect(service.exitCode).toBeNull()
        const ui = start(
          process.execPath,
          ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--strictPort", "--port", frontend],
          process.cwd(),
          { ...f.env, VITE_OPENCODE_SERVER_HOST: "127.0.0.1", VITE_OPENCODE_SERVER_PORT: backend, VITE_SENTRY_DSN: "" },
        )
        await expect.poll(() => healthy(url), { timeout: 30000 }).toBe(true)
        expect(ui.exitCode).toBeNull()
        console.log(worker, "services ready", backend, frontend)
        await context.route(/^https?:\/\/(?!127\.0\.0\.1:)/, (route) => route.abort())
        await context.addInitScript(
          (dirs) => {
            if (!localStorage.getItem("opencode.global.dat:server"))
              localStorage.setItem(
                "opencode.global.dat:server",
                JSON.stringify({
                  list: [],
                  projects: { local: dirs.map((worktree) => ({ worktree, expanded: true, kind: "code" })) },
                  lastProject: { local: dirs[0] },
                }),
              )
          },
          h02 ? [f.workspace, f.other] : [f.workspace],
        )
        const page = await context.newPage()
        const subscribed = page.waitForResponse((r) => r.url().startsWith(api + "/global/event") && r.ok(), {
          timeout: 90000,
        })
        const provider = page.waitForResponse((r) => new URL(r.url()).pathname === "/provider" && r.ok(), {
          timeout: 90000,
        })
        await Promise.all([
          page.goto(url + (h04 && worker === "B" ? "/insight" : "/make"), { waitUntil: "domcontentloaded" }),
          subscribed,
          provider.then(async (r) => expect(await r.text()).toContain(baseline.model)),
        ])
        const input = page.locator('.ProseMirror[contenteditable="true"]:visible').first()
        await input.waitFor({ timeout: 45000 })
        await expect(page.getByText(path.basename(f.workspace), { exact: false }).first()).toBeVisible()
        const marker = path.join(f.env.XDG_CONFIG_HOME, "octo", "node_modules", ".plugin-sdk-seed.json")
        await expect
          .poll(async () => JSON.parse(await readFile(marker, "utf8").catch(() => "{}")).pluginVersion, {
            timeout: 15000,
          })
          .toBe(f.sdkVersion)
        if (fault) return await faults(f, page, api, worker, info)
        if (h04) return await teams(f, page, api, worker, info)
        if (h02) return await switchProject(f, page, api, worker, info)
        if (h03) {
          f.release()
          await approve(f, page, api, worker, info)
          return
        }
        if (h18) {
          f.release()
          return await lifecycle(f, page, service.pid!, worker, info, async () => {
            const exited = once(service, "exit")
            expect(service.kill("SIGKILL")).toBe(true)
            await exited
            await expect.poll(() => alive(service.pid!), { timeout: 12000 }).toBe(false)
            groups.splice(groups.indexOf(service.pid!), 1)
            await checkPort(backend)
            const replacement = serve()
            await expect.poll(() => healthy(api + "/global/health"), { timeout: 45000 }).toBe(true)
            return replacement.pid!
          })
        }
        if (h07) {
          f.release()
          await recover(f, page, service.pid!, worker, info, async () => {
            await stop(service.pid!)
            groups.splice(groups.indexOf(service.pid!), 1)
            await checkPort(backend)
            const replacement = serve()
            await expect.poll(() => healthy(api + "/global/health"), { timeout: 45000 }).toBe(true)
            expect(replacement.exitCode).toBeNull()
            console.log(worker, "host restarted", service.pid, replacement.pid)
          })
          return
        }
        await input.fill("H01 " + f.id + " read input.txt, replace before with after and run sh verify.sh")
        await input.press("Enter")
        console.log(worker, "submitted")
        ready.add(f.id)
        if (ready.size === 2) peers.forEach((p) => p.release())
        const final = page.getByText("completed-" + f.id, { exact: true }).first()
        await expect(final).toBeVisible({ timeout: 75000 })
        console.log(worker, "completed")
        const session = page.url()
        expect(session).toContain("/make/ses_")
        await page.close()
        console.log(worker, "reopening")
        const reopened = await context.newPage()
        await reopened.goto(session, { waitUntil: "domcontentloaded" })
        await expect(reopened.getByText("completed-" + f.id, { exact: true }).first()).toBeVisible({ timeout: 30000 })
        await expect(reopened.getByText(peers[1 - index].id, { exact: false })).toHaveCount(0)
        expect(f.events.map((event) => event.action)).toEqual([...f.commands, "done"])
        expect(f.events.map((event) => event.model)).toEqual(Array(4).fill(baseline.model))
        expect(f.events[1].result).toBe("before-" + f.id + "\n")
        expect(f.events[3].result).toBe("verified-" + f.id + "\n")
        expect((await readdir(f.workspace)).sort()).toEqual([".git", "change.sh", "input.txt", "verify.sh", "writes"])
        expect(await readFile(path.join(f.workspace, "input.txt"), "utf8")).toBe("after-" + f.id + "\n")
        const changed = execFileSync("git", ["diff", "--name-only"], { cwd: f.workspace, env: f.env, encoding: "utf8" })
          .trim()
          .split("\n")
        expect(changed).toEqual(["input.txt", "writes"])
        const writes = await count(f.workspace)
        const result = {
          id: "H01",
          variant: "edit-and-test",
          layer: "U1",
          worker,
          platform: process.platform + "-" + process.arch,
          dsh: f.actual,
          node: f.nodeVersion,
          project: f.id,
          model: f.events[0].model,
          writes,
        }
        await writeFile(
          info.outputPath(worker + ".json"),
          JSON.stringify(
            { result, changed, session, backend, frontend, modelPort: f.modelPort, events: f.events },
            null,
            2,
          ),
        )
        return result
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error))
        throw error
      } finally {
        try {
          const stopped = await Promise.allSettled(groups.map(stop))
          await Promise.all([context.close(), log.close()])
          for (const result of stopped) if (result.status === "rejected") throw result.reason
          await Promise.all([backend, frontend].map(checkPort))
          console.log(worker, "cleaned")
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error))
          throw error
        } finally {
          const evidence = worker + ".json"
          if (!existsSync(info.outputPath(evidence)))
            await writeFile(
              info.outputPath(evidence),
              JSON.stringify(
                { worker, error: failure?.message ?? "scenario returned without evidence", events: f.events },
                null,
                2,
              ),
            )
          const executor = process.env.OCTO_EXECUTOR ?? ""
          await record(info, {
            executor,
            worker,
            status: failure ? "failed" : "passed",
            reason: failure?.message,
            startedAt,
            evidence: executor === "browser:H01" ? [evidence, "negative-controls.json"] : [evidence],
            head: process.env.OCTO_HEAD ?? "",
          }).catch((error) => {
            console.error(worker, "variant record failed", error)
            if (!failure) throw error
          })
        }
      }
    }
    try {
      const mode = h18 ? "crash" : fault ? "fault" : h04 ? "teams" : h02 ? "switch" : h03 ? "approval" : undefined
      peers.push(await fixture(h07 ? "stream" : mode))
      peers.push(await fixture(h07 ? "crash" : mode))
      const outcomes = await Promise.allSettled(peers.map(run))
      const rows = outcomes
        .map((outcome) => {
          if (outcome.status === "rejected") throw outcome.reason
          return outcome.value
        })
        .filter((row) => row !== undefined)
      if (h18 || fault || h04 || h02 || h07 || h03) return
      verify(rows)
      const missing = rows.slice(1)
      expect(() => verify(missing)).toThrow("missing")
      // Positive evidence is already sealed. Re-execute the same edit in the disposable workspace.
      execFileSync("sh", ["change.sh"], { cwd: peers[0].workspace, env: peers[0].env })
      const duplicate = await count(peers[0].workspace)
      expect(duplicate).toBe(2)
      const repeated = [{ ...rows[0], writes: duplicate }, rows[1]]
      const mismatch = [{ ...rows[0], dsh: "wrong" }, rows[1]]
      expect(() => verify(repeated)).toThrow("write count")
      expect(() => verify(mismatch)).toThrow("runtime mismatch")
      await writeFile(
        info.outputPath("negative-controls.json"),
        JSON.stringify({ missing, repeated, mismatch }, null, 2),
      )
    } finally {
      await Promise.all(peers.map((f) => f.close()))
      await Promise.all(peers.map((f) => checkPort(String(f.modelPort))))
    }
  },
)
