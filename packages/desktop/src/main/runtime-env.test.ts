import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { resolveRuntimeEnv } from "./runtime-env"

const base = {
  userDataPath: "/data/octo",
  resourcesPath: "/app/Resources",
  electronExecPath: "/app/OctoAgent.app/Contents/MacOS/OctoAgent",
  exists: (path: string) => path === join("/app/Resources", "dsh", "lib", "bin.js"),
}

const enabled = {
  OPENCODE_RUNTIME: "dsh",
  OPENCODE_RUNTIME_PROVIDER: "octo",
  OPENCODE_RUNTIME_MODEL: "model",
}

describe("desktop runtime environment", () => {
  test("is enabled by default and only an explicit opt-out disables it", () => {
    const result = resolveRuntimeEnv({ ...base, env: { OPENCODE_RUNTIME_PROVIDER: "octo", OPENCODE_RUNTIME_MODEL: "model" } })
    expect(result.enabled).toBe(true)

    for (const value of ["in-tree", "legacy", "off", "false", "0"]) {
      const disabled = resolveRuntimeEnv({
        ...base,
        env: { OPENCODE_RUNTIME: value, OPENCODE_RUNTIME_PROVIDER: "octo", OPENCODE_RUNTIME_MODEL: "model" },
      })
      expect(disabled.enabled).toBe(false)
      expect(disabled.reason).toContain(value)
    }
  })

  test("resolves the bundled runtime into an isolated DSH home", () => {
    const result = resolveRuntimeEnv({ ...base, env: enabled })
    expect(result.enabled).toBe(true)
    expect(result.env).toEqual({
      OPENCODE_RUNTIME: "dsh",
      OPENCODE_RUNTIME_DSH_BIN: join("/app/Resources", "dsh", "lib", "bin.js"),
      OPENCODE_RUNTIME_DSH_HOME: join("/data/octo", "dsh"),
      OPENCODE_RUNTIME_PROFILE: "octo",
      // No bundled Node in this fixture, so the runtime verifies PATH's node.
      OPENCODE_RUNTIME_NODE_BIN: "node",
      OPENCODE_RUNTIME_PROVIDER: "octo",
      OPENCODE_RUNTIME_MODEL: "model",
    })
  })

  test("prefers explicit overrides", () => {
    const result = resolveRuntimeEnv({
      ...base,
      env: {
        ...enabled,
        OPENCODE_RUNTIME_DSH_BIN: "/custom/dsh/bin.js",
        OPENCODE_RUNTIME_DSH_HOME: "/custom/home",
        OPENCODE_RUNTIME_PROFILE: "custom",
        OPENCODE_RUNTIME_NODE_BIN: "/usr/local/bin/node",
      },
    })
    expect(result.env.OPENCODE_RUNTIME_DSH_BIN).toBe("/custom/dsh/bin.js")
    expect(result.env.OPENCODE_RUNTIME_DSH_HOME).toBe("/custom/home")
    expect(result.env.OPENCODE_RUNTIME_PROFILE).toBe("custom")
    expect(result.env.OPENCODE_RUNTIME_NODE_BIN).toBe("/usr/local/bin/node")
  })

  test("uses a bundled Node when it exists", () => {
    const result = resolveRuntimeEnv({
      ...base,
      exists: (path) => path === join("/app/Resources", "dsh", "lib", "bin.js") || path === join("/app/Resources", "node", "bin", "node"),
      env: enabled,
    })
    expect(result.env.OPENCODE_RUNTIME_NODE_BIN).toBe(join("/app/Resources", "node", "bin", "node"))
  })

  test("refuses to run DSH on Electron's own executable", () => {
    const result = resolveRuntimeEnv({
      ...base,
      env: { ...enabled, OPENCODE_RUNTIME_NODE_BIN: base.electronExecPath },
    })
    expect(result.enabled).toBe(false)
    expect(result.reason).toContain("Electron")
  })

  test("stays off when the bundled runtime is missing", () => {
    const result = resolveRuntimeEnv({ ...base, exists: () => false, env: enabled })
    expect(result.enabled).toBe(false)
    expect(result.reason).toContain("missing")
  })

  test("enables DSH without provider/model env so the sidecar can use the config", () => {
    // P0-01: the routed model comes from the user's configuration; the desktop
    // must not require runtime-specific environment variables.
    const result = resolveRuntimeEnv({ ...base, env: { OPENCODE_RUNTIME: "dsh" } })
    expect(result.enabled).toBe(true)
    expect(result.env.OPENCODE_RUNTIME).toBe("dsh")
    expect(result.env.OPENCODE_RUNTIME_PROVIDER).toBeUndefined()
    expect(result.env.OPENCODE_RUNTIME_MODEL).toBeUndefined()
  })

  test("resolves the staged runtime through runtime-manifest.json", async () => {
    const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises")
    const os = await import("node:os")
    const path = await import("node:path")
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-resources-"))
    const dshBin = path.join(root, "dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js")
    const nodeBin = path.join(root, "node", "bin", "node")
    await mkdir(path.dirname(dshBin), { recursive: true })
    await mkdir(path.dirname(nodeBin), { recursive: true })
    await writeFile(dshBin, "")
    await writeFile(nodeBin, "")
    await writeFile(
      path.join(root, "runtime-manifest.json"),
      JSON.stringify({
        dsh: { bin: path.join("dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js") },
        node: { bin: path.join("node", "bin", "node") },
        plugins: [],
      }),
    )
    const result = resolveRuntimeEnv({ ...base, resourcesPath: root, env: {}, exists: (path) => path.startsWith(root) })
    expect(result.enabled).toBe(true)
    expect(result.env.OPENCODE_RUNTIME_DSH_BIN).toBe(dshBin)
    expect(result.env.OPENCODE_RUNTIME_NODE_BIN).toBe(nodeBin)
  })

  test("publishes the bundled plugin root when the resources ship one", () => {
    const result = resolveRuntimeEnv({
      ...base,
      resourcesPath: "/opt/octo/resources",
      exists: (path) => path === "/opt/octo/resources/runtime-plugins" || path === "/opt/octo/resources/dsh/lib/bin.js",
      env: { OPENCODE_RUNTIME: "dsh" },
    })
    expect(result.enabled).toBe(true)
    expect(result.env.OPENCODE_RUNTIME_PLUGIN_ROOT).toBe("/opt/octo/resources/runtime-plugins")
  })
  test("refuses a runtime that was staged for another platform (M8 B-07)", async () => {
    const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises")
    const os = await import("node:os")
    const path = await import("node:path")
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-resources-"))
    await mkdir(path.join(root, "dsh", "node_modules", "@deepseek-ai", "dsh", "lib"), { recursive: true })
    await writeFile(path.join(root, "dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"), "")
    await writeFile(
      path.join(root, "runtime-manifest.json"),
      JSON.stringify({
        dsh: { bin: path.join("dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js") },
        node: { bin: path.join("node", "bin", "node.exe") },
        platform: "win32",
        arch: "x64",
      }),
    )

    const result = resolveRuntimeEnv({
      ...base,
      resourcesPath: root,
      env: {},
      exists: (path) => path.startsWith(root),
      platform: "darwin",
    })

    expect(result.enabled).toBe(false)
    expect(result.reason).toContain("win32")
  })

  test("looks for node.exe on Windows (M8 B-07)", async () => {
    const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises")
    const os = await import("node:os")
    const path = await import("node:path")
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-resources-"))
    await mkdir(path.join(root, "dsh", "lib"), { recursive: true })
    await mkdir(path.join(root, "node", "bin"), { recursive: true })
    await writeFile(path.join(root, "dsh", "lib", "bin.js"), "")
    await writeFile(path.join(root, "node", "bin", "node.exe"), "")

    const result = resolveRuntimeEnv({
      ...base,
      resourcesPath: root,
      env: {},
      exists: (path) => path.startsWith(root),
      platform: "win32",
    })

    expect(result.enabled).toBe(true)
    expect(result.env.OPENCODE_RUNTIME_NODE_BIN).toBe(path.join(root, "node", "bin", "node.exe"))
  })

  test("a malformed manifest falls back instead of throwing (M8 B-07)", async () => {
    const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises")
    const os = await import("node:os")
    const path = await import("node:path")
    const root = await mkdtemp(path.join(os.tmpdir(), "octo-resources-"))
    await mkdir(path.join(root, "dsh", "lib"), { recursive: true })
    await writeFile(path.join(root, "dsh", "lib", "bin.js"), "")
    await writeFile(path.join(root, "runtime-manifest.json"), JSON.stringify({ dsh: { bin: 42 }, node: { bin: {} } }))

    // Only what was really written exists: the manifest and the legacy flat
    // DSH entry point.
    const result = resolveRuntimeEnv({
      ...base,
      resourcesPath: root,
      env: {},
      exists: (candidate) => candidate === path.join(root, "runtime-manifest.json") || candidate === path.join(root, "dsh", "lib", "bin.js"),
    })

    expect(result.enabled).toBe(true)
    expect(result.env.OPENCODE_RUNTIME_DSH_BIN).toBe(path.join(root, "dsh", "lib", "bin.js"))
    expect(result.env.OPENCODE_RUNTIME_NODE_BIN).toBe("node")
  })
})
