import { afterEach, describe, expect, test } from "bun:test"
import path from "path"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Server } from "../../src/server/server"
import * as Log from "@opencode-ai/core/util/log"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { waitGlobalBusEventPromise } from "./global-bus"

void Log.init({ print: false })

const original = Flag.OPENCODE_EXPERIMENTAL_HTTPAPI

function app() {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = true
  return Server.Default().app
}

async function waitDisposed(directory: string) {
  await waitGlobalBusEventPromise({
    message: "timed out waiting for instance disposal",
    predicate: (event) => event.payload.type === "server.instance.disposed" && event.directory === directory,
  })
}

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original
  await disposeAllInstances()
  await resetDatabase()
})

describe("config HttpApi", () => {
  test.each(["hono", "httpapi"] as const)("serves active models without a config reload error through %s", async (backend) => {
    await using tmp = await tmpdir({ config: {
      formatter: false,
      lsp: false,
      provider: { cannbot: { models: { "cannbot-error": { status: "active" } } } },
    } })
    Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = backend === "httpapi"
    const response = await (backend === "hono" ? Server.Legacy().app : app())
      .request(`/config?directory=${encodeURIComponent(tmp.path)}`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      provider: { cannbot: { models: { "cannbot-error": { status: "active" } } } },
    })
  })

  test("serves config update through Hono bridge", async () => {
    await using tmp = await tmpdir({ config: { formatter: false, lsp: false } })
    const disposed = waitDisposed(tmp.path)

    const response = await app().request("/config", {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        "x-opencode-directory": tmp.path,
      },
      body: JSON.stringify({ username: "patched-user", formatter: false, lsp: false }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ username: "patched-user", formatter: false, lsp: false })
    await disposed
    expect(await Bun.file(path.join(tmp.path, "config.json")).json()).toMatchObject({
      username: "patched-user",
      formatter: false,
      lsp: false,
    })
  })
  test.each(["hono", "httpapi"] as const)("redacts Ascend secrets from config GET and UPDATE responses through %s", async (backend) => {
    await using tmp = await tmpdir({
      config: {
        formatter: false,
        lsp: false,
        model_status: {
          ascend: {
            enabled: false,
            summary_url: "https://perf.test/summary?token=query-secret",
            api_key: "sk-config-secret",
            headers: {
              Authorization: "Bearer header-secret",
              Cookie: "session=secret",
              "X-Custom": "visible",
            },
          },
        },
      },
    })
    Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = backend === "httpapi"
    const application = backend === "httpapi" ? app() : Server.Legacy().app

    const response = await application.request(`/config?directory=${encodeURIComponent(tmp.path)}`)
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain("sk-config-secret")
    expect(text).not.toContain("header-secret")
    expect(text).not.toContain("session=secret")
    expect(text).not.toContain("query-secret")
    const body = JSON.parse(text)
    expect(body.model_status.ascend.api_key).toBe("***")
    expect(body.model_status.ascend.headers["X-Custom"]).toBe("visible")

    const disposed = waitDisposed(tmp.path)
    const update = await application.request("/config", {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-opencode-directory": tmp.path },
      body: JSON.stringify({
        model_status: {
          ascend: {
            api_key: "sk-update-secret",
            headers: { Authorization: "Bearer update-header-secret" },
          },
        },
      }),
    })
    expect(update.status).toBe(200)
    const updateText = await update.text()
    expect(updateText).not.toContain("sk-update-secret")
    expect(updateText).not.toContain("update-header-secret")
    expect(JSON.parse(updateText).model_status.ascend.api_key).toBe("***")
    await disposed
  })

  test.each(["hono", "httpapi"] as const)(
    "preserves Ascend API key across a full-config PATCH round-trip and clears it explicitly through %s",
    async (backend) => {
      await using tmp = await tmpdir({
        config: {
          formatter: false,
          lsp: false,
          model_status: {
            ascend: {
              enabled: false,
              summary_url: "https://perf.test/summary?token=query-secret",
              api_key: "sk-original-secret",
              headers: {
                Authorization: "Bearer original-header-secret",
                "X-Custom": "visible",
              },
              interval_ms: 300000,
            },
          },
        },
      })
      Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = backend === "httpapi"
      const application = backend === "httpapi" ? app() : Server.Legacy().app

      const get = await application.request(`/config?directory=${encodeURIComponent(tmp.path)}`)
      expect(get.status).toBe(200)
      const body = (await get.json()) as any
      expect(body.model_status.ascend.api_key).toBe("***")
      expect(body.model_status.ascend.headers.Authorization).not.toContain("original-header-secret")

      // Simulate a user editing another field and submitting the full config back.
      body.model_status.ascend.interval_ms = 123456
      const disposed1 = waitDisposed(tmp.path)
      const patch = await application.request("/config", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-opencode-directory": tmp.path },
        body: JSON.stringify(body),
      })
      expect(patch.status).toBe(200)
      const patchBody = (await patch.json()) as any
      expect(patchBody.model_status.ascend.api_key).toBe("***")
      expect(patchBody.model_status.ascend.headers.Authorization).not.toContain("original-header-secret")
      await disposed1

      // The original file keeps the real key; the update patch must not overwrite it.
      const original = (await Bun.file(path.join(tmp.path, "opencode.json")).json()) as any
      expect(original.model_status.ascend.api_key).toBe("sk-original-secret")
      const saved = (await Bun.file(path.join(tmp.path, "config.json")).json()) as any
      expect(saved.model_status.ascend.api_key).toBeUndefined()
      expect(saved.model_status.ascend.headers?.Authorization).toBeUndefined()
      expect(saved.model_status.ascend.interval_ms).toBe(123456)

      // Effective runtime config still has the original key (GET masks it).
      const getAgain = await application.request(`/config?directory=${encodeURIComponent(tmp.path)}`)
      expect(getAgain.status).toBe(200)
      expect(((await getAgain.json()) as any).model_status.ascend.api_key).toBe("***")

      // Explicit empty value clears the stored key.
      const disposed2 = waitDisposed(tmp.path)
      const clear = await application.request("/config", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-opencode-directory": tmp.path },
        body: JSON.stringify({ model_status: { ascend: { api_key: "" } } }),
      })
      expect(clear.status).toBe(200)
      await disposed2
      const cleared = (await Bun.file(path.join(tmp.path, "config.json")).json()) as any
      expect(cleared.model_status.ascend.api_key).toBe("")
    },
  )

})