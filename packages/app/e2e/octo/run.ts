import path from "node:path"
import { existsSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { baseline, manifest } from "./baseline"

const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const id = randomUUID()
const scenario =
  ["H02", "H03", "H04", "H06", "H07", "H08", "H09", "H18"].find((id) =>
    process.argv.includes("--" + id.toLowerCase()),
  ) ?? "H01"
if (Bun.version !== baseline.bun) throw new Error("Bun must be " + baseline.bun)
if (process.platform + "-" + process.arch !== baseline.platform)
  throw new Error("This baseline is for " + baseline.platform)
const dir = "e2e/test-results/octo-" + id
console.log(scenario + " evidence", dir)
const head = (await Bun.$`git rev-parse HEAD`.text()).trim()
const node = process.env.OCTO_NODE_BIN || path.resolve("../desktop/runtime/node/bin/node")
const result = Bun.spawnSync(
  [node, "node_modules/@playwright/test/cli.js", "test", "-c", "e2e/octo/playwright.config.ts"],
  {
    env: {
      ...process.env,
      OCTO_NODE_BIN: node,
      OCTO_RUN_ID: id,
      OCTO_CASE: scenario,
      OCTO_BUN_BIN: process.env.OCTO_BUN_BIN || process.execPath,
      OCTO_CHROME_BIN: process.env.OCTO_CHROME_BIN || (existsSync(chrome) ? chrome : undefined),
    },
    stdout: "inherit",
    stderr: "inherit",
  },
)
await Bun.write(
  dir + "/baseline.json",
  JSON.stringify({ id, head, baseline, manifest, exitCode: result.exitCode }, null, 2),
)
if (!result.success) process.exit(result.exitCode || 1)
for (const file of ["junit.xml", "A.json", "B.json", ...(scenario !== "H01" ? [] : ["negative-controls.json"])]) {
  const paths = Array.from(new Bun.Glob("**/" + file).scanSync({ cwd: dir }))
  if (paths.length !== 1) throw new Error("Missing or duplicate test evidence: " + file)
}
