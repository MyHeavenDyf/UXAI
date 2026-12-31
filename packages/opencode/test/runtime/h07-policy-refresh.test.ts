import { expect, test } from "bun:test"
import { apply } from "../../../octo-agent-tools/index.js"

test("H07: a burst of tools/change coalesces and the final mask includes late registrations", async () => {
  const first = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const applied = Promise.withResolvers<void>()
  const names = ["initial"]
  const masks: string[][] = []
  let scopes = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method === "GET") {
        scopes++
        first.resolve()
        await release.promise
        return Response.json({ known: scopes > 1 ? ["scope"] : [], servers: [] })
      }
      const body = (await request.json()) as { names: string[] }
      masks.push(body.names)
      return Response.json({ deny: ["initial"] })
    },
  })
  const env = {
    OCTO_TOOL_BRIDGE_URL: server.url.origin,
    OCTO_TOOL_BRIDGE_TOKEN: "local",
    OCTO_MCP_BRIDGE_URL: server.url.origin,
    OCTO_MCP_BRIDGE_TOKEN: "local",
  }
  const previous = new Map(Object.keys(env).map((key) => [key, process.env[key]]))
  Object.assign(process.env, env)
  let change = () => {}
  let stop = () => {}
  try {
    apply(
      {
        tools: {
          getAll: () => names.map((name) => ({ name })),
          restrict: ({ deny }: { deny: string[] }) => {
            if (deny.includes("mcp__scope__late") && scopes >= 2) applied.resolve()
            return () => {}
          },
        },
        on: (_: string, handler: () => void) => {
          change = handler
        },
        effect: (setup: () => () => void) => {
          stop = setup()
        },
      },
      { agent: "test" },
    )
    await first.promise
    names.push("mcp__scope__late")
    Array.from({ length: 100 }, () => change())
    release.resolve()
    await applied.promise
    expect(scopes).toBe(2)
    expect(masks.length).toBeLessThanOrEqual(3)
    expect(masks.at(-1)).toEqual(names)
  } finally {
    release.resolve()
    stop()
    await server.stop(true)
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
