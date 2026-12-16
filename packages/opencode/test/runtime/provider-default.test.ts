import { afterEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Auth } from "@/auth"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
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

  test("uses a provider whose credentials live in the auth store (clean install, no top-level model)", async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "octo-provider-auth-"))
    await Bun.write(
      path.join(directory, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: { "octo-login": { models: { "login-model": { name: "login-model" } } } },
      }),
    )
    // Written by `POST /auth/:providerID`, not inline in the config.
    await WithInstance.provide({
      directory,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const auth = yield* Auth.Service
            yield* auth.set("octo-login", { type: "api", key: "test-key" })
          }),
        ),
    })
    await expect(resolveProviderModel(directory)).resolves.toEqual({ provider: "octo-login", model: "login-model" })
  })
})
