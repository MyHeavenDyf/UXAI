#!/usr/bin/env bun
import { $ } from "bun"
import { execFileSync } from "node:child_process"
import { existsSync, writeFileSync } from "node:fs"

import { resolveChannel } from "./utils"

const channel = resolveChannel()
await $`bun ./scripts/copy-icons.ts ${channel}`

await $`cd ../opencode && bun script/build-node.ts`

await $`bun ./scripts/prepare-plugin-sdk.ts`

// Package identity must be recoverable from the installed artifact itself.
const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim()
const dirty = execFileSync("git", ["status", "--porcelain=v1"], { encoding: "utf8" }).trim()
const pkg = JSON.parse(await Bun.file("package.json").text()) as { version?: string }
const runtime = existsSync("runtime/runtime-manifest.json")
  ? (JSON.parse(await Bun.file("runtime/runtime-manifest.json").text()) as { dsh?: { version?: string }; node?: { version?: string } })
  : {}
writeFileSync(
  "resources/build-info.json",
  JSON.stringify(
    {
      schema: "octo-build/1",
      version: pkg.version,
      channel,
      commit,
      branch,
      dirty: dirty.length > 0,
      dirtyFiles: dirty ? dirty.split("\n") : [],
      builtAt: new Date().toISOString(),
      bun: Bun.version,
      node: process.version,
      dsh: runtime.dsh?.version,
      arch: process.arch,
      platform: process.platform,
    },
    null,
    2,
  ),
)

// The packaged runtime resources are staged from a pinned DSH/Node install. A
// dev build may skip them; `package`/`release` require them (verified below).
if (process.env.OCTO_REQUIRE_RUNTIME_RESOURCES === "1") {
  await $`bun ./scripts/stage-runtime-resources.ts`
  await $`bun ./scripts/verify-runtime-resources.ts`
}
