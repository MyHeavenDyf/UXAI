import { lstat } from "node:fs/promises"
import { join, resolve, sep } from "node:path"

export type PreviewSidecar = { port: number; password: string }

// Only an absent marker can use the ordinary local:// handler. The sidecar verifies
// workspace ownership and reads the actual bytes, including relative resources.
export async function localDesignPreview(file: string, check: boolean, sidecar: PreviewSidecar | null, request?: Request) {
  const match = /^(.*)\/(output|\.octo\/(ses_[\w-]+)\/outputs)\/(D2C_[^/]+)\/(.+)$/i.exec(resolve(file).split(sep).join("/"))
  if (!match) return
  const [, prefix, scope, session, folder, name] = match
  const directory = resolve(prefix + "/")
  const marker = await lstat(join(directory, scope, folder, ".octo-d2c.json")).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  const probe = check && name === "index.html"
  const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" }
  if (!marker) return probe ? Response.json({ kind: "plain" }, { headers }) : undefined
  if (!sidecar) return new Response(null, { status: 503 })

  const workspace = Buffer.from(directory).toString("base64url")
  const key = session ? `session/${session}` : `output/${workspace}`
  const path = [folder, ...name.split("/")].map(encodeURIComponent).join("/")
  const url = new URL(`http://127.0.0.1:${sidecar.port}/artifact/d2c/${key}/${path}`)
  url.searchParams.set("desktop", workspace)
  if (probe) url.searchParams.set("check", "1")
  const range = request?.headers.get("Range")
  const response = await fetch(url, {
    headers: {
      Authorization: `Basic ${Buffer.from("opencode:" + sidecar.password).toString("base64")}`,
      "Accept-Encoding": "identity",
      ...(range && { Range: range }),
    },
    redirect: "error",
    signal: request?.signal ?? AbortSignal.timeout(15000),
  }).catch(() => undefined)
  if (response?.status === 416) return response
  if (!response?.ok) return new Response(null, { status: response?.status ?? 503 })
  if (probe && (await response.json())?.kind === "design") return Response.json({ kind: "design" }, { headers })
  if (probe || !response.headers.get("Content-Security-Policy")?.includes("sandbox")) return new Response(null, { status: 404 })
  return response
}
