import { describe, expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { startDsh } from "../../src/runtime/process"
import { dshNodeBin } from "./fixtures/node-bin"

const nodeBin = await dshNodeBin()
const describeDsh = nodeBin ? describe : describe.skip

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
})
