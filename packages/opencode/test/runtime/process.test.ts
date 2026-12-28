import { describe, expect, test } from "bun:test"
import { realpathSync } from "node:fs"
import { mkdir, mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { startDsh, supportsDshNode } from "../../src/runtime/process"
import { dshNodeBin } from "./fixtures/node-bin"

const nodeBin = await dshNodeBin()
const describeDsh = nodeBin ? describe : describe.skip

describe("M11-0-15 DSH 0.3 Node engine gate", () => {
  test("accepts ^24.22.3 and >=26.13.1, rejects Node 25 and older 24", () => {
    expect(supportsDshNode("v24.22.3")).toBe(true)
    expect(supportsDshNode("24.23.0")).toBe(true)
    expect(supportsDshNode("v26.13.1")).toBe(true)
    expect(supportsDshNode("v27.0.0")).toBe(true)
    expect(supportsDshNode("v24.9.0")).toBe(false)
    expect(supportsDshNode("v24.22.2")).toBe(false)
    expect(supportsDshNode("v25.0.0")).toBe(false)
    expect(supportsDshNode("v26.13.0")).toBe(false)
    expect(supportsDshNode("not-a-version")).toBe(false)
  })
})

/** A DSH stand-in that records its pid and then misbehaves on purpose. */
function fakeDsh(pidFile: string, behaviour: "silent" | "garbage") {
  return `
const fs = require("node:fs")
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
if (${JSON.stringify(behaviour)} === "garbage") process.stderr.write("[octo-runtime] control-plane not-json\\n")
setInterval(() => {}, 1000)
`
}

async function isDead(pid: number) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      process.kill(pid, 0)
    } catch {
      return true
    }
    await Bun.sleep(20)
  }
  return false
}

describeDsh("DSH process start", () => {
  for (const behaviour of ["silent", "garbage"] as const) {
    test(`a failed handshake (${behaviour}) does not leak the child process`, async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "octo-dsh-start-"))
      const pidFile = path.join(root, "pid")
      const dshBin = path.join(root, "fake-dsh.js")
      await Bun.write(dshBin, fakeDsh(pidFile, behaviour))

      const started = startDsh({ dshBin, profile: "fake", dshHome: root, cwd: root, nodeBin, handshakeTimeoutMs: 500 })
      await expect(started).rejects.toThrow(behaviour === "silent" ? "handshake timed out" : "")

      const pid = Number(await Bun.file(pidFile).text())
      expect(pid).toBeGreaterThan(0)
      expect(await isDead(pid)).toBe(true)
    }, 20_000)
  }

  /**
   * M9-40: the child's whole stderr used to be accumulated for the lifetime of
   * the process — including the control-plane handshake line, which carries the
   * bearer token. The buffer is now bounded, the handshake line is never
   * retained, and the token is redacted wherever stderr is surfaced.
   */
  test("keeps a bounded stderr tail that never holds the handshake or the token", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-dsh-stderr-"))
    const dshBin = path.join(root, "fake-dsh.js")
    const token = "octo-stderr-secret-token"
    await Bun.write(
      dshBin,
      `
const token = process.env.OCTO_RUNTIME_TOKEN
process.stderr.write("[octo-runtime] control-plane " + JSON.stringify({ url: "http://127.0.0.1:1", token }) + "\\n")
for (let index = 0; index < 5000; index += 1) process.stderr.write("line " + index + " " + "x".repeat(64) + "\\n")
process.stderr.write("leaked " + token + "\\n")
setInterval(() => {}, 1000)
`,
    )

    const started = await startDsh({ dshBin, profile: "fake", dshHome: root, cwd: root, nodeBin, token })
    try {
      let text = ""
      for (let attempt = 0; attempt < 250; attempt += 1) {
        text = started.stderr()
        if (text.includes("leaked")) break
        await Bun.sleep(20)
      }
      expect(text).toContain("leaked")
      // Bounded: a long-running runtime must not grow this buffer forever.
      expect(text.length).toBeLessThanOrEqual(64 * 1024)
      // The newest output is still there; the oldest is evicted.
      expect(text).toContain("line 4999")
      expect(text).not.toContain("line 0 ")
      // The handshake line carries the bearer token and is never retained.
      expect(text).not.toContain("[octo-runtime] control-plane")
      expect(text).not.toContain(token)
      expect(text).toContain("[redacted]")
    } finally {
      await started.dispose().catch(() => {})
    }
  }, 30_000)

  test("a failure that quotes stderr never leaks the token", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-dsh-stderr-"))
    const dshBin = path.join(root, "fake-dsh.js")
    const token = "octo-stderr-secret-token"
    await Bun.write(
      dshBin,
      `
process.stderr.write("boot failed for " + process.env.OCTO_RUNTIME_TOKEN + "\\n")
setInterval(() => {}, 1000)
`,
    )

    const started = startDsh({ dshBin, profile: "fake", dshHome: root, cwd: root, nodeBin, token, handshakeTimeoutMs: 500 })
    const error = await started.then(
      () => undefined,
      (reason: unknown) => reason,
    )
    expect(error).toBeInstanceOf(Error)
    const message = (error as Error).message
    expect(message).toContain("handshake timed out")
    expect(message).not.toContain(token)
  }, 20_000)

  test("explains a macOS cwd permission failure with the affected directory", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-dsh-permission-"))
    const dshBin = path.join(root, "fake-dsh.js")
    await Bun.write(
      dshBin,
      `
process.stderr.write("Error: EPERM: process.cwd failed with error operation not permitted, uv_cwd\\n")
process.exit(1)
`,
    )

    const started = startDsh({ dshBin, profile: "fake", dshHome: root, cwd: root, nodeBin, handshakeTimeoutMs: 5000 })
    const error = await started.then(
      () => undefined,
      (reason: unknown) => reason,
    )
    expect(error).toBeInstanceOf(Error)
    const message = (error as Error).message
    expect(message).toContain("dsh exited before handshake (code=1)")
    expect(message).toContain("uv_cwd")
    expect(message).toContain(root)
    expect(message).toContain("Files and Folders")
  }, 20_000)

  test("starts from DSH_HOME when the workspace directory cannot be used as cwd", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-dsh-permission-"))
    const workspace = path.join(root, "workspace")
    const dshBin = path.join(root, "fake-dsh.js")
    const marker = path.join(root, "launched-cwd")
    await mkdir(workspace)
    await Bun.write(
      dshBin,
      `
const fs = require("node:fs")
const cwd = fs.realpathSync(process.cwd())
if (cwd === ${JSON.stringify(realpathSync(workspace))}) {
  process.stderr.write("Error: EPERM: process.cwd failed with error operation not permitted, uv_cwd\\n")
  process.exit(1)
}
fs.writeFileSync(${JSON.stringify(marker)}, cwd)
process.stderr.write("[octo-runtime] control-plane " + JSON.stringify({ url: "http://127.0.0.1:1", token: process.env.OCTO_RUNTIME_TOKEN }) + "\\n")
setInterval(() => {}, 1000)
`,
    )

    const started = await startDsh({
      dshBin,
      profile: "fake",
      dshHome: root,
      cwd: workspace,
      nodeBin,
      handshakeTimeoutMs: 5000,
    })
    try {
      expect(await Bun.file(marker).text()).toBe(realpathSync(root))
    } finally {
      await started.dispose().catch(() => {})
    }
  }, 20_000)
})
