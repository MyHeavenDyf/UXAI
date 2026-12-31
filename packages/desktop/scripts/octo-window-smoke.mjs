// Local macOS packaged window probe. Use only packages with test-profile support.
import { createRequire } from "node:module"
import { mkdtemp, readFile, rm, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import assert from "node:assert/strict"

const { _electron } = createRequire(new URL("../../app/package.json", import.meta.url))("@playwright/test")
const exe = await realpath(process.argv[2])
const resources = path.resolve(exe, "../../Resources")
const archive = await readFile(path.join(resources, "app.asar"))
assert(archive.includes("OCTO_TEST_USER_DATA") && archive.includes("OCTO_TEST_SKIP_MIGRATION"))
const manifest = JSON.parse(await readFile(path.join(resources, "runtime-manifest.json"), "utf8"))
const node = await realpath(path.join(resources, manifest.node.bin))
const dsh = await realpath(path.join(resources, manifest.dsh.bin))
for (const file of [node, dsh]) assert(file.startsWith(resources + "/"))
assert.equal(JSON.parse(await readFile(path.resolve(dsh, "../../package.json"), "utf8")).version, manifest.dsh.version)
const version = execFileSync(node, ["-p", "process.versions.node"], { encoding: "utf8" }).trim()
assert.equal(version, manifest.node.version)
const root = await mkdtemp(path.join(tmpdir(), "octo-window-"))
const profile = path.join(root, "profile")
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex")
try {
  const app = await _electron.launch({
    executablePath: exe,
    cwd: root,
    timeout: 30000,
    args: ["--user-data-dir=" + profile],
    env: {
      HOME: root,
      PATH: "/usr/bin:/bin",
      TMPDIR: root,
      XDG_CONFIG_HOME: path.join(root, "config"),
      XDG_DATA_HOME: path.join(root, "data"),
      XDG_CACHE_HOME: path.join(root, "cache"),
      XDG_STATE_HOME: path.join(root, "state"),
      OCTO_TEST_USER_DATA: profile,
      OCTO_TEST_SKIP_MIGRATION: "1",
      OPENCODE_TEST_HOME: root,
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      DSH_TELEMETRY_DISABLED: "1",
    },
  })
  try {
    const actual = await app.evaluate(({ app }) => ({
      profile: app.getPath("userData"),
      version: app.getVersion(),
      resources: process.resourcesPath,
      packaged: app.isPackaged,
    }))
    assert(actual.packaged)
    assert.equal(await realpath(actual.profile), await realpath(profile))
    assert.equal(await realpath(actual.resources), resources)
    const page = await app.firstWindow({ timeout: 30000 })
    await page.waitForURL(/^oc:\/\/renderer/, { timeout: 30000, waitUntil: "domcontentloaded" })
    await page.locator("#root > *:visible").first().waitFor({ timeout: 30000 })
    console.log(
      JSON.stringify({
        exe,
        resources,
        node,
        dsh,
        version,
        app: actual.version,
        runtime: manifest.dsh.version,
        origin: "oc://renderer",
        sha256: { app: digest(archive), node: digest(await readFile(node)), entry: digest(await readFile(dsh)) },
      }),
    )
  } finally {
    await app.close()
  }
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
