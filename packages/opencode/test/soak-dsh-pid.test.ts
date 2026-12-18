import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"

const SCRIPT = new URL("../script/soak-dsh-pid.sh", import.meta.url).pathname

function select(lines: string[], profile = "octo-measure") {
  const out = spawnSync("sh", [SCRIPT, profile], { input: lines.join("\n") + "\n", encoding: "utf8" })
  expect(out.status).toBe(0)
  return out.stdout.trim().split("\n").filter(Boolean)
}

test("selects only the soak profile's DSH", () => {
  const pids = select([
    "84876 371072 /Users/x/.tmp/node24 /Users/x/.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile octo-measure",
    "6510 489062 /Users/x/packages/desktop/runtime/node/bin/node /Users/x/packages/desktop/runtime/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile desktop",
  ])
  expect(pids).toEqual(["84876"])
})

test("rejects wrapper shells that carry the pattern", () => {
  const pids = select([
    '12345 2048 /bin/bash -c ps -axo pid=,rss=,command= | awk "/dsh\\/lib\\/bin.js/ && /--profile octo-measure/"',
    "84876 371072 /Users/x/.tmp/node24 /Users/x/.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile octo-measure",
  ])
  expect(pids).toEqual(["84876"])
})

test("rejects unrelated processes and honours an explicit profile", () => {
  expect(select(["777 1024 /usr/bin/node /Users/x/server.js"])).toEqual([])
  const pids = select(
    ["9 1024 /Users/x/.tmp/node24 /Users/x/.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js --profile other"],
    "other",
  )
  expect(pids).toEqual(["9"])
})
