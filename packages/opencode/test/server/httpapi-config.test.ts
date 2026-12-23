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

})