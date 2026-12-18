import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, readdir, writeFile } from "node:fs/promises"
import { existsSync, linkSync, readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { startModelBridge, tokenMatches as modelTokenMatches } from "../../src/runtime/model-bridge"
import { startToolBridge, tokenMatches as toolTokenMatches } from "../../src/runtime/tool-bridge"
import { readOrCreateHostID } from "../../src/runtime/runtime-registry"

/**
 * M10-A-7 / P2: loopback bridge hardening.
 *
 * - the bearer token was compared with `!==` (a length/prefix oracle);
 * - a request body was read to the end with no limit;
 * - the persisted host id was written in place, so a crash (or a second host
 *   starting on the same DSH home) could leave a truncated file or hand two
 *   hosts different identities.
 */

const TOKEN = "m10-a7-loopback-token"

const saved = {
  model: process.env.OCTO_MODEL_BRIDGE_MAX_BODY_BYTES,
  tool: process.env.OCTO_TOOL_BRIDGE_MAX_BODY_BYTES,
}

afterEach(() => {
  if (saved.model === undefined) delete process.env.OCTO_MODEL_BRIDGE_MAX_BODY_BYTES
  else process.env.OCTO_MODEL_BRIDGE_MAX_BODY_BYTES = saved.model
  if (saved.tool === undefined) delete process.env.OCTO_TOOL_BRIDGE_MAX_BODY_BYTES
  else process.env.OCTO_TOOL_BRIDGE_MAX_BODY_BYTES = saved.tool
})

const workspace = await mkdtemp(path.join(os.tmpdir(), "octo-m10-a7-"))

function paddedBody(bytes: number) {
  return JSON.stringify({ sessionId: "s", name: "websearch", args: {}, pad: "x".repeat(bytes) })
}

describe("M10-A-7: the bearer token is compared in constant time", () => {
  const nearMisses = [
    undefined,
    "",
    "Bearer ",
    `Bearer ${TOKEN.slice(0, -1)}`,
    `Bearer ${TOKEN}x`,
    `bearer ${TOKEN}`,
    `Bearer ${TOKEN.toUpperCase()}`,
  ]

  for (const [name, matches] of [
    ["model-bridge", modelTokenMatches],
    ["tool-bridge", toolTokenMatches],
  ] as const) {
    test(`${name}: only the exact token is accepted, and no length throws`, () => {
      expect(matches(`Bearer ${TOKEN}`, TOKEN)).toBe(true)
      for (const header of nearMisses) expect(matches(header, TOKEN)).toBe(false)
      // An empty configured token must never authorize anything.
      expect(matches("Bearer ", "")).toBe(false)
    })
  }

  test("the bridges still answer 401 for a wrong token and serve the right one", async () => {
    const bridge = await startModelBridge({ directory: workspace, token: TOKEN, port: 0 })
    try {
      const wrong = await fetch(bridge.url + "/runtime/model/catalog", { headers: { authorization: `Bearer ${TOKEN}x` } })
      expect(wrong.status).toBe(401)
      const missing = await fetch(bridge.url + "/runtime/model/catalog")
      expect(missing.status).toBe(401)
    } finally {
      await bridge.close()
    }
  }, 60_000)
})

describe("M10-A-7: a request body has an upper bound", () => {
  test("model-bridge refuses an oversized body with 413", async () => {
    process.env.OCTO_MODEL_BRIDGE_MAX_BODY_BYTES = "1024"
    const bridge = await startModelBridge({ directory: workspace, token: TOKEN, port: 0 })
    try {
      const response = await fetch(bridge.url + "/runtime/model/stream", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: paddedBody(8192),
      })
      expect(response.status).toBe(413)
      // The bridge is still alive and still authorizes.
      expect((await fetch(bridge.url + "/runtime/model/catalog")).status).toBe(401)
    } finally {
      await bridge.close()
    }
  }, 60_000)

  test("tool-bridge refuses an oversized body with 413", async () => {
    process.env.OCTO_TOOL_BRIDGE_MAX_BODY_BYTES = "1024"
    const bridge = await startToolBridge({ directory: workspace, token: TOKEN, port: 0 })
    try {
      const response = await fetch(bridge.url + "/runtime/tool/execute", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: paddedBody(8192),
      })
      expect(response.status).toBe(413)
      expect((await fetch(bridge.url + "/runtime/tool/list")).status).toBe(401)
    } finally {
      await bridge.close()
    }
  }, 60_000)

  test("a body under the limit is still read", async () => {
    process.env.OCTO_TOOL_BRIDGE_MAX_BODY_BYTES = "65536"
    const bridge = await startToolBridge({ directory: workspace, token: TOKEN, port: 0 })
    try {
      const response = await fetch(bridge.url + "/runtime/tool/execute", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: paddedBody(64),
      })
      // Not 413: the body was accepted and the call failed later, on purpose
      // (an unknown runtime session is refused).
      expect(response.status).not.toBe(413)
    } finally {
      await bridge.close()
    }
  }, 60_000)
})

describe("M10-A-7: the persisted host id is written atomically", () => {
  test("an existing id is reused and never rewritten", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "octo-host-id-"))
    await writeFile(path.join(home, "octo-host-id"), "existing-host\n")
    expect(readOrCreateHostID(home)).toBe("existing-host")
    expect(readFileSync(path.join(home, "octo-host-id"), "utf8")).toBe("existing-host\n")
    expect(await readdir(home)).toEqual(["octo-host-id"])
  })

  test("a torn (empty) id file is replaced, never written through", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "octo-host-id-torn-"))
    const stage = await mkdtemp(path.join(os.tmpdir(), "octo-host-id-link-"))
    // What a crashed writer leaves behind: an empty id file. Here it is also
    // hard-linked to another path, so an in-place write is observable.
    const other = path.join(stage, "other")
    await writeFile(other, "")
    linkSync(other, path.join(home, "octo-host-id"))

    const hostID = readOrCreateHostID(home)
    expect(hostID).toMatch(/^[0-9a-f-]{36}$/)
    expect(readFileSync(path.join(home, "octo-host-id"), "utf8").trim()).toBe(hostID)
    // The id file was replaced as a directory entry, not written through.
    expect(readFileSync(other, "utf8")).toBe("")
    expect(await readdir(home)).toEqual(["octo-host-id"])
  })

  test("hosts starting together on one DSH home agree on a single id", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "octo-host-id-race-"))
    // The worker and the barrier file live outside the DSH home the workers
    // write into, so the home only ever holds the id file itself.
    const stage = await mkdtemp(path.join(os.tmpdir(), "octo-host-id-stage-"))
    const barrier = path.join(stage, "go")
    const worker = path.join(stage, "worker.ts")
    const module = path.resolve(import.meta.dir, "../../src/runtime/runtime-registry.ts")
    await writeFile(
      worker,
      `import { existsSync } from "node:fs"\n` +
        `import { readOrCreateHostID } from ${JSON.stringify(module)}\n` +
        `const [home, go] = process.argv.slice(2)\n` +
        `while (!existsSync(go)) await Bun.sleep(1)\n` +
        `console.log(readOrCreateHostID(home))\n`,
    )
    // The barrier is released only once every worker is up.
    const workers = Array.from({ length: 12 }, () =>
      Bun.spawn([process.execPath, "run", worker, home, barrier], { stdout: "pipe", stderr: "pipe" }),
    )
    await Bun.sleep(300)
    await writeFile(barrier, "go")

    const ids: string[] = []
    for (const child of workers) {
      const code = await child.exited
      expect(code).toBe(0)
      ids.push((await new Response(child.stdout).text()).trim())
    }

    expect(new Set(ids).size).toBe(1)
    const persisted = readFileSync(path.join(home, "octo-host-id"), "utf8").trim()
    expect(persisted).toBe(ids[0])
    // No temporary file is left behind by the atomic write.
    expect(await readdir(home)).toEqual(["octo-host-id"])
  }, 120_000)
})
