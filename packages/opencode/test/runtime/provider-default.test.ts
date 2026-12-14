import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { resolveProviderModel } from "../../src/runtime/service"
import { resetDatabase } from "../fixture/db"

let directory: string | undefined

afterEach(async () => {
  await resetDatabase()
})

describe("runtime provider/model resolution", () => {
  test("uses the configured model when the runtime env is absent", async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "octo-provider-"))
    await Bun.write(
      path.join(directory, "opencode.json"),
      JSON.stringify({ $schema: "https://opencode.ai/config.json", model: "octo-e2e/e2e-model" }),
    )
    await expect(resolveProviderModel(directory)).resolves.toEqual({ provider: "octo-e2e", model: "e2e-model" })
  })

  test("reports an actionable error when nothing is configured", async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "octo-provider-empty-"))
    await expect(resolveProviderModel(directory)).rejects.toThrow(/no model configured/)
  })
})
