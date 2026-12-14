#!/usr/bin/env bun
import { $ } from "bun"

import { resolveChannel } from "./utils"

const channel = resolveChannel()
await $`bun ./scripts/copy-icons.ts ${channel}`

await $`cd ../opencode && bun script/build-node.ts`

await $`bun ./scripts/prepare-plugin-sdk.ts`

// The packaged runtime resources are staged from a pinned DSH/Node install. A
// dev build may skip them; `package`/`release` require them (verified below).
if (process.env.OCTO_REQUIRE_RUNTIME_RESOURCES === "1") {
  await $`bun ./scripts/stage-runtime-resources.ts`
  await $`bun ./scripts/verify-runtime-resources.ts`
}
