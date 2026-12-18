import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"

const SCRIPT = new URL("../script/soak-dsh-pid.sh", import.meta.url).pathname

function select(lines: string[], profile = "octo-measure", mode?: string) {
  const args = mode ? [SCRIPT, profile, mode] : [SCRIPT, profile]
  const out = spawnSync("sh", args, { input: lines.join("\n") + "\n", encoding: "utf8" })
  expect(out.status).toBe(0)
  return out.stdout.trim().split("\n").filter(Boolean)
}

const SOAK = "84876 371072 /Users/x/.tmp/node24 /Users/x/.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile octo-measure"
const PACKAGED = "6510 489062 /Users/x/packages/desktop/runtime/node/bin/node /Users/x/packages/desktop/runtime/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile desktop"

test("selects only the soak profile's DSH", () => {
  expect(select([SOAK, PACKAGED])).toEqual(["84876"])
})

test("rejects wrapper shells that carry the pattern", () => {
  const wrapper = '12345 2048 /bin/bash -c ps -axo pid=,rss=,command= | awk "/dsh\\/lib\\/bin.js/ && /--profile octo-measure/"'
  expect(select([wrapper, SOAK])).toEqual(["84876"])
})

test("keeps the largest-RSS semantics and rejects unrelated processes", () => {
  const heavier = "90000 900000 /Users/x/.tmp/node24 /Users/x/.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile octo-measure"
  expect(select([SOAK, heavier])).toEqual(["90000"])
  expect(select(["777 1024 /usr/bin/node /Users/x/server.js"])).toEqual([])
  expect(select([PACKAGED], "desktop")).toEqual(["6510"])
})

test("--all prints every matching pid", () => {
  const second = "90000 900000 /Users/x/.tmp/node24 /Users/x/.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile octo-measure"
  expect(select([SOAK, second, PACKAGED], "octo-measure", "--all")).toEqual(["84876", "90000"])
})
