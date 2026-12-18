// Electron main-process smoke for the DeepSeek Harness runtime (phase 9).
//
// Proves the D-011 mitigation inside a real Electron 42 process: DSH runs as an
// independent Node child (never inside Electron's Node, R-37), its control-plane
// handshake arrives, and the loopback control plane answers.
//
// Modes:
//   dev      : OCTO_DSH_BIN / OCTO_NODE_BIN point at a local checkout.
//   packaged : OCTO_SMOKE_PACKAGED=1 resolves the **bundled** runtime from
//              Electron's resourcesPath and fails when it is missing.
// Run (from packages/desktop):
//   OCTO_DSH_BIN=<dsh>/lib/bin.js OCTO_REPO=<repo root> \
//     ./node_modules/.bin/electron scripts/electron-runtime-smoke.cjs
// Exits 0 and prints one `ELECTRON_SMOKE {...}` line on success.

const { app } = require("electron")
const { execFileSync, spawn } = require("node:child_process")
const { existsSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, mkdtempSync } = require("node:fs")
const { tmpdir } = require("node:os")
const { dirname, join } = require("node:path")

const PACKAGED = process.env.OCTO_SMOKE_PACKAGED === "1"
// `process.resourcesPath` is Electron's own resources in dev, so packaged mode
// also accepts `OCTO_RESOURCES_PATH` (the app's `Contents/Resources`). The
// manifest, when present, is authoritative for the entry points (D-081/D-092).
const RESOURCES = process.env.OCTO_RESOURCES_PATH || process.resourcesPath
const manifest = (() => {
  try {
    return require(join(RESOURCES, "runtime-manifest.json"))
  } catch {
    return undefined
  }
})()
const DSH_BIN =
  process.env.OCTO_DSH_BIN ||
  (PACKAGED
    ? join(RESOURCES, manifest?.dsh?.bin ?? "dsh/node_modules/@deepseek-ai/dsh/lib/bin.js")
    : undefined)
const NODE_BIN =
  process.env.OCTO_NODE_BIN ||
  (PACKAGED ? join(RESOURCES, manifest?.node?.bin ?? "node/bin/node") : "/usr/local/bin/node")
const PLUGIN_ROOT = PACKAGED ? join(RESOURCES, "runtime-plugins") : undefined
const REPO = process.env.OCTO_REPO
const HANDSHAKE_PREFIX = "[octo-runtime] control-plane "

function materializeProfile(root) {
  const dshHome = join(root, "dsh-home")
  const profile = join(dshHome, "profiles", "octo-electron-smoke")
  mkdirSync(join(profile, "node_modules", "@octo-agent-ai"), { recursive: true })
  writeFileSync(
    join(profile, "package.json"),
    JSON.stringify({
      name: "dsh-profile-octo-electron-smoke",
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } },
    }),
  )
  writeFileSync(join(profile, "cordis.yml"), "[]\n")
  writeFileSync(
    join(profile, "cordis.patch.yml"),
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
    ].join("\n"),
  )
  const plugin = PLUGIN_ROOT === undefined ? join(REPO, "packages", "octo-runtime") : join(PLUGIN_ROOT, "octo-runtime")
  symlinkSync(plugin, join(profile, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin"))
  const workspace = join(root, "ws")
  mkdirSync(workspace, { recursive: true })
  return { dshHome, profile: "octo-electron-smoke", workspace }
}

async function main() {
  const result = { electron: process.versions.electron, node: process.versions.node, mode: PACKAGED ? "packaged" : "dev", ok: false }
  if (!DSH_BIN) throw new Error("no DSH entry point (set OCTO_DSH_BIN, or run with OCTO_SMOKE_PACKAGED=1 and a bundled runtime)")
  // A packaged app without a manifest cannot prove which runtime it ships, so
  // the smoke must not fall back to a guessed default path (M10-J-5).
  if (PACKAGED && !manifest) throw new Error(`bundled runtime manifest is missing: ${join(RESOURCES, "runtime-manifest.json")}`)
  if (PACKAGED && (typeof manifest.dsh?.version !== "string" || typeof manifest.node?.version !== "string")) {
    throw new Error("bundled runtime manifest does not record the DSH/Node versions")
  }
  if (PACKAGED && !existsSync(DSH_BIN)) throw new Error(`bundled DSH entry point is missing: ${DSH_BIN}`)
  if (PACKAGED && !existsSync(NODE_BIN)) throw new Error(`bundled Node runtime is missing: ${NODE_BIN}`)
  if (NODE_BIN === process.execPath) throw new Error("the DSH Node runtime must not be Electron's own executable")
  if (!REPO && !PACKAGED) throw new Error("OCTO_REPO must be set")
  if (PACKAGED && !existsSync(join(PLUGIN_ROOT, "octo-runtime"))) {
    throw new Error(`bundled octo-runtime plugin is missing: ${join(PLUGIN_ROOT, "octo-runtime")}`)
  }

  const root = mkdtempSync(join(tmpdir(), "octo-electron-smoke-"))
  const paths = materializeProfile(root)
  const token = `electron-smoke-${Date.now().toString(36)}`

  const child = spawn(NODE_BIN, [DSH_BIN, "--profile", paths.profile], {
    cwd: paths.workspace,
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      HOME: paths.dshHome,
      TMPDIR: process.env.TMPDIR || "/tmp",
      NODE_ENV: "production",
      DSH_TELEMETRY_DISABLED: "1",
      DSH_HOME: paths.dshHome,
      OCTO_RUNTIME_TOKEN: token,
    },
  })

  const handshake = await new Promise((resolve, reject) => {
    let stderr = ""
    const timer = setTimeout(() => reject(new Error(`no handshake within 90s\n${stderr.slice(-2000)}`)), 90_000)
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk) => {
      stderr += chunk
      const line = stderr.split("\n").find((entry) => entry.startsWith(HANDSHAKE_PREFIX))
      if (!line) return
      clearTimeout(timer)
      resolve(JSON.parse(line.slice(HANDSHAKE_PREFIX.length)))
    })
    child.on("exit", (code) => {
      clearTimeout(timer)
      reject(new Error(`dsh exited before handshake (code=${code})\n${stderr.slice(-2000)}`))
    })
  })

  const headers = { authorization: `Bearer ${handshake.token}` }
  const health = await (await fetch(`${handshake.url}/health`, { headers })).json()
  const sessions = await (await fetch(`${handshake.url}/session/list`, { headers })).json()
  const unauthorized = await fetch(`${handshake.url}/health`)

  result.dshVersion = manifest?.dsh?.version
  result.nodeVersion = manifest?.node?.version
  result.pluginSource = PLUGIN_ROOT === undefined ? "repo" : PLUGIN_ROOT
  result.dshPid = child.pid
  result.controlPlane = handshake.url
  result.health = health
  result.sessionItems = Array.isArray(sessions.items) ? sessions.items.length : -1
  result.rejectsMissingToken = unauthorized.status === 401
  // The child must run the configured Node binary (not Electron's embedded
  // Node); compare its reported version with what that binary actually is.
  const bundledNodeVersion = execFileSync(NODE_BIN, ["-p", "process.versions.node"], { encoding: "utf8" }).trim()
  result.bundledNodeVersion = bundledNodeVersion
  result.usesBundledNode = health.node === bundledNodeVersion && NODE_BIN !== process.execPath
  // The control plane has to be served by the DSH child this script spawned,
  // not by some other process that happens to answer on the handshake URL.
  result.servedByChild = health.pid === child.pid
  // Packaged mode additionally pins the shipped versions: the bundled DSH
  // package and the bundled Node must be exactly what the manifest claims.
  const packagedDshVersion = PACKAGED
    ? JSON.parse(readFileSync(join(dirname(dirname(DSH_BIN)), "package.json"), "utf8")).version
    : undefined
  result.packagedDshVersion = packagedDshVersion
  result.dshVersionMatches = PACKAGED ? packagedDshVersion === manifest.dsh.version : true
  result.nodeVersionMatches = PACKAGED ? bundledNodeVersion === manifest.node.version : true

  child.kill("SIGTERM")
  await new Promise((resolve) => setTimeout(resolve, 500))
  if (child.exitCode === null) child.kill("SIGKILL")

  // Exit cleanup: when the parent goes away (stdin closes), the child must exit
  // on its own instead of lingering as an orphan.
  const second = spawn(NODE_BIN, [DSH_BIN, "--profile", paths.profile], {
    cwd: paths.workspace,
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      HOME: paths.dshHome,
      TMPDIR: process.env.TMPDIR || "/tmp",
      NODE_ENV: "production",
      DSH_TELEMETRY_DISABLED: "1",
      DSH_HOME: paths.dshHome,
      OCTO_RUNTIME_TOKEN: token,
    },
  })
  second.stderr.resume()
  second.stdin.end()
  result.childExitsWhenParentCloses = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 15_000)
    second.on("exit", () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
  if (!result.childExitsWhenParentCloses) second.kill("SIGKILL")

  result.ok =
    health.ok === true &&
    result.sessionItems >= 0 &&
    result.rejectsMissingToken &&
    result.usesBundledNode &&
    result.servedByChild &&
    result.dshVersionMatches &&
    result.nodeVersionMatches &&
    result.childExitsWhenParentCloses

  console.log("ELECTRON_SMOKE " + JSON.stringify(result))
  app.exit(result.ok ? 0 : 1)
}

app.whenReady().then(() =>
  main().catch((error) => {
    console.log("ELECTRON_SMOKE " + JSON.stringify({ ok: false, error: String(error?.message ?? error) }))
    app.exit(1)
  }),
)
