import { afterEach, describe, expect, test } from "bun:test"
import { ConfigProvider, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Server } from "../../src/server/server"
import { EventPaths } from "../../src/server/routes/instance/httpapi/event"
import { ExperimentalHttpApiServer } from "../../src/server/routes/instance/httpapi/server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances } from "../fixture/fixture"
import * as Log from "@opencode-ai/core/util/log"

void Log.init({ print: false })

// `studio.global` is the cheapest group that declares the `Authorization`
// middleware and needs no instance context, so it exercises the group-level
// path (`authorizationLayer`) rather than the router-level one.
const GROUP_ROUTE = "/global/studio/permissions/check"

const original = {
  OPENCODE_EXPERIMENTAL_HTTPAPI: Flag.OPENCODE_EXPERIMENTAL_HTTPAPI,
  OPENCODE_SERVER_PASSWORD: Flag.OPENCODE_SERVER_PASSWORD,
  OPENCODE_SERVER_USERNAME: Flag.OPENCODE_SERVER_USERNAME,
}

function app(input: { password?: string; username?: string }) {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = true
  const handler = HttpRouter.toWebHandler(
    ExperimentalHttpApiServer.routes.pipe(
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            OPENCODE_SERVER_PASSWORD: input.password,
            OPENCODE_SERVER_USERNAME: input.username,
          }),
        ),
      ),
    ),
    { disableLogger: true },
  ).handler

  return {
    fetch: (request: Request) => handler(request, ExperimentalHttpApiServer.context),
    request(input: string | URL | Request, init?: RequestInit) {
      return this.fetch(input instanceof Request ? input : new Request(new URL(input, "http://localhost"), init))
    },
  }
}

function basic(username: string, password: string) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
}

const preflight = {
  origin: "http://localhost:3000",
  "access-control-request-method": "GET",
  "access-control-request-headers": "authorization",
}

async function cancelBody(response: Response) {
  await response.body?.cancel().catch(() => {})
}

afterEach(async () => {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = original.OPENCODE_EXPERIMENTAL_HTTPAPI
  Flag.OPENCODE_SERVER_PASSWORD = original.OPENCODE_SERVER_PASSWORD
  Flag.OPENCODE_SERVER_USERNAME = original.OPENCODE_SERVER_USERNAME
  await disposeAllInstances()
  await resetDatabase()
})

describe("server authorization challenge", () => {
  test("a group route answers 401 with a Basic challenge", async () => {
    const server = app({ password: "secret" })

    const missing = await server.request(GROUP_ROUTE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    })
    await cancelBody(missing)
    expect(missing.status).toBe(401)
    expect(missing.headers.get("www-authenticate")).toBe('Basic realm="Secure Area"')

    const authed = await server.request(GROUP_ROUTE, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: basic("opencode", "secret") },
      body: JSON.stringify({}),
    })
    await cancelBody(authed)
    expect(authed.status).not.toBe(401)
  })

  test("a preflight without credentials is not challenged", async () => {
    const server = app({ password: "secret" })

    const response = await server.request(GROUP_ROUTE, { method: "OPTIONS", headers: preflight })
    await cancelBody(response)

    expect(response.status).not.toBe(401)
    expect(response.headers.get("www-authenticate")).toBeNull()
  })

  test("a raw route keeps answering 401 with a Basic challenge", async () => {
    const server = app({ password: "secret" })

    const missing = await server.request(EventPaths.event)
    await cancelBody(missing)

    expect(missing.status).toBe(401)
    expect(missing.headers.get("www-authenticate")).toBe('Basic realm="Secure Area"')
  })

  test("the legacy Hono stack challenges and allows preflight the same way", async () => {
    Flag.OPENCODE_SERVER_PASSWORD = "secret"
    const app = Server.Legacy().app

    const missing = await app.request("/global/config")
    expect(missing.status).toBe(401)
    expect(missing.headers.get("www-authenticate") ?? "").toStartWith("Basic realm=")

    const preflightResponse = await app.request("/global/config", { method: "OPTIONS", headers: preflight })
    expect(preflightResponse.status).not.toBe(401)
  })
})
