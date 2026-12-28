#!/usr/bin/env bun
import { $ } from "bun"

import { resolveChannel } from "./utils"

const channel = resolveChannel()
await $`bun ./scripts/copy-icons.ts ${channel}`
await $`bun ./scripts/prepare-design-hub.ts`

await $`cd ../opencode && bun script/build-node.ts`

await $`bun ./scripts/prepare-plugin-sdk.ts`
