// End-to-end check of the packaged DSH runtime closure (stage 9 release gate).
//
// Proves that the *packaged* Node binary starts the *packaged* DSH entry point
// with the *packaged* `octo-runtime` plugin, and that the loopback control
// plane answers with the token and rejects requests without it. This is the
// part of `electron-runtime-smoke.cjs` that does not need an Electron host, so
// it can run in CI and on a headless machine.
//
// Usage (from packages/desktop, after `bun run package:dev -- --dir`):
//   node scripts/verify-packaged-runtime.mjs [--app <path.app> | --resources <dir>]
//
// Exits 0 and prints one `PACKAGED_RUNTIME {...}` line on success.
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const argv = process.argv.slice(2)
const flag = (name) => {
  const index = argv.indexOf(name)
  return index === -1 ? undefined : argv[index + 1]
}

function resolveResources() {
  const explicit = flag("--resources")
  if (explicit) return path.resolve(explicit)
  const app = flag("--app")
  if (app) return path.join(path.resolve(app), "Contents", "Resources")
  const mac = path.join(desktop, "dist", "mac")
  if (!existsSync(mac)) throw new Error(`no packaged app under ${mac}; run \`bun run package:dev -- --dir\` first`)
  const candidates = readdirSync(mac).filter((entry) => entry.endsWith(".app"))
  if (candidates.length === 0) throw new Error(`no .app in ${mac}`)
  return path.join(mac, candidates[0], "Contents", "Resources")
}

const resources = resolveResources()
const manifest = JSON.parse(readFileSync(path.join(resources, "runtime-manifest.json"), "utf8"))
const dsh = path.join(resources, manifest.dsh.bin)
const node = path.join(resources, manifest.node.bin)
const plugin = path.join(resources, "runtime-plugins", "octo-runtime")
for (const [label, target] of [["dsh", dsh], ["node", node], ["plugin", plugin]]) {
  if (!existsSync(target)) throw new Error(`missing packaged ${label}: ${target}`)
}
// Licence assets must travel with the closed runtime (THIRD_PARTY_NOTICES.md).
const licenseAssets = {
  nodeLicense: path.join(resources, manifest.licenses?.node ?? "licenses/NODE-LICENSE.txt"),
  dshLicense: path.join(resources, manifest.licenses?.dsh ?? "dsh/LICENSE"),
  lgpl: path.join(resources, "licenses", "LGPL-3.0.txt"),
  mpl: path.join(resources, "licenses", "MPL-2.0.txt"),
  notices: path.join(resources, manifest.licenses?.notices ?? "THIRD_PARTY_NOTICES.md"),
  inventory: path.join(resources, manifest.licenses?.packages ?? "THIRD_PARTY_PACKAGES.md"),
}
// A licence asset that exists but is empty ships nothing: check the content
// length, not just the path (the previous `licenseAssets > 0` in `result.ok`
// was the length of this object literal and could never fail — M10-J-5).
const licenseBytes = Object.fromEntries(
  Object.entries(licenseAssets).map(([label, target]) => [label, existsSync(target) ? statSync(target).size : 0]),
)
for (const [label, bytes] of Object.entries(licenseBytes)) {
  if (bytes === 0) throw new Error(`missing or empty packaged licence asset ${label}: ${licenseAssets[label]}`)
}

const root = mkdtempSync(path.join(tmpdir(), "octo-packaged-runtime-"))
const dshHome = path.join(root, "dsh-home")
const profile = path.join(dshHome, "profiles", "packaged-verify")
const workspace = path.join(root, "ws")
mkdirSync(path.join(profile, "node_modules", "@octo-agent-ai"), { recursive: true })
mkdirSync(workspace, { recursive: true })
writeFileSync(
  path.join(profile, "package.json"),
  JSON.stringify({
    name: "dsh-profile-packaged-verify",
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"] } },
  }),
)
writeFileSync(path.join(profile, "cordis.yml"), "[]\n")
writeFileSync(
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
  ].join("\n"),
)
symlinkSync(plugin, path.join(profile, "node_modules", "@octo-agent-ai", "dsh-runtime-plugin"))

const token = `packaged-verify-${Date.now().toString(36)}`
const child = spawn(node, [dsh, "--profile", "packaged-verify"], {
  cwd: workspace,
  env: {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: dshHome,
    TMPDIR: process.env.TMPDIR || "/tmp",
    NODE_ENV: "production",
    DSH_TELEMETRY_DISABLED: "1",
    DSH_HOME: dshHome,
    OCTO_RUNTIME_TOKEN: token,
  },
})

const handshake = await new Promise((resolve, reject) => {
  let stderr = ""
  const timer = setTimeout(() => reject(new Error(`no handshake within 90s\n${stderr.slice(-2000)}`)), 90_000)
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk) => {
    stderr += chunk
    const line = stderr.split("\n").find((entry) => entry.startsWith("[octo-runtime] control-plane "))
    if (!line) return
    clearTimeout(timer)
    resolve(JSON.parse(line.slice("[octo-runtime] control-plane ".length)))
  })
  child.on("exit", (code) => {
    clearTimeout(timer)
    reject(new Error(`dsh exited before the control-plane handshake (code=${code})\n${stderr.slice(-2000)}`))
  })
})

// The packaged Node must be built for this machine; a mismatched arch passes
// every version check above yet cannot execute (ninth review P1-35).
const nodeArch = execFileSync(node, ["-p", "process.arch"], { encoding: "utf8" }).trim()
if (nodeArch !== process.arch) {
  child.kill("SIGTERM")
  rmSync(root, { recursive: true, force: true })
  throw new Error(`packaged Node is ${nodeArch} but this host is ${process.arch}`)
}

const headers = { authorization: `Bearer ${token}` }
const health = await (await fetch(`${handshake.url}/health`, { headers })).json()
const sessions = await (await fetch(`${handshake.url}/session/list`, { headers })).json()
const unauthorized = await fetch(`${handshake.url}/health`)

const result = {
  node: manifest.node.version,
  dsh: manifest.dsh.version,
  healthNode: health.node,
  usesPackagedNode: health.node === manifest.node.version && node !== process.execPath,
  healthOk: health.ok === true,
  sessionItems: Array.isArray(sessions.items) ? sessions.items.length : -1,
  rejectsMissingToken: unauthorized.status === 401,
  // The DSH entry point that actually ran must be the version the manifest
  // promises, otherwise the packaged app ships an unrecorded runtime.
  packagedDshVersion: JSON.parse(readFileSync(path.join(path.dirname(path.dirname(dsh)), "package.json"), "utf8")).version,
  licenseBytes,
  controlPlane: handshake.url,
}
result.dshVersionMatches = result.packagedDshVersion === manifest.dsh.version
result.ok =
  result.usesPackagedNode &&
  result.healthOk &&
  result.sessionItems >= 0 &&
  result.rejectsMissingToken &&
  result.dshVersionMatches &&
  Object.values(licenseBytes).every((bytes) => bytes > 0)

child.kill("SIGTERM")
await new Promise((resolve) => setTimeout(resolve, 500))
if (child.exitCode === null) child.kill("SIGKILL")
rmSync(root, { recursive: true, force: true })

console.log("PACKAGED_RUNTIME " + JSON.stringify(result))
process.exit(result.ok ? 0 : 1)
