import { randomUUID } from "node:crypto"
import { hasDesignMarker, inDesignImport } from "@opencode-ai/core/util/design-import"
import { join, resolve, sep } from "node:path"

export type PreviewSidecar = { port: number; password: string }

// A document and its relative assets share one host bound to a verified
// sidecar directory. A missing or evicted host never falls back to disk.
const roots = new Map<string, URL>()
export function isDesignHost(host: string) {
  return host.endsWith(".d2c")
}

// Only an absent marker can use the ordinary local:// handler. The sidecar verifies
// workspace ownership and reads the actual bytes, including relative resources.
export async function localDesignPreview(file: string, check: boolean, sidecar: PreviewSidecar | null, request?: Request) {
  const local = request && new URL(request.url)
  if (local && isDesignHost(local.hostname)) {
    const root = roots.get(local.hostname)
    if (!root || !sidecar || root.port !== String(sidecar.port)) return new Response(null, { status: 404 })
    const url = new URL(root)
    url.pathname += local.pathname.slice(1)
    if (!url.pathname.startsWith(root.pathname)) return new Response(null, { status: 404 })
    return serve(url, sidecar, request)
  }
  const match = /^(.*)\/(output|\.octo\/(ses_[\w-]+)\/outputs)\/(?!\.)([^/]+)\/(.+)$/i.exec(resolve(file).split(sep).join("/"))
  const [, prefix, scope, session, folder, name] = match ?? []
  const directory = match && resolve(prefix + "/")
  const headers = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" }
  if (!directory || !(await hasDesignMarker(join(directory, scope, folder)))) {
    if (/\.(?:html?|svg)$/i.test(file) && (await inDesignImport(file))) return new Response(null, { status: 404 })
    return check && /\.html?$/i.test(file) ? Response.json({ kind: "plain" }, { headers }) : undefined
  }
  if (check && name !== "index.html") return new Response(null, { status: 404 })
  if (!sidecar) return new Response(null, { status: 503 })

  const workspace = Buffer.from(directory).toString("base64url")
  const key = session ? `session/${session}` : `output/${workspace}`
  const path = [folder, ...name.split("/")].map(encodeURIComponent).join("/")
  const url = new URL(`http://127.0.0.1:${sidecar.port}/artifact/d2c/${key}/${path}`)
  url.searchParams.set("desktop", workspace)
  if (!check) return name === "index.html" ? new Response(null, { status: 404 }) : serve(url, sidecar, request)
  url.searchParams.set("check", "1")
  const response = await serve(url, sidecar, request)
  if (!response.ok || (await response.json())?.kind !== "design") return new Response(null, { status: 404 })
  url.searchParams.delete("check")
  url.pathname = url.pathname.slice(0, -name.length)
  const ticket = randomUUID()
  if (roots.size >= 512) roots.delete(roots.keys().next().value!)
  roots.set(ticket + ".d2c", url)
  return Response.json({ kind: "design", ticket }, { headers })
}

async function serve(url: URL, sidecar: PreviewSidecar, request?: Request) {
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
  if (url.searchParams.has("check")) return response
  const csp = response.headers.get("Content-Security-Policy")
  if (!csp?.includes("sandbox")) return new Response(null, { status: 404 })
  if (response.headers.get("Content-Type")?.startsWith("text/html")) {
    const host = request && new URL(request.url).hostname
    if (!host || !isDesignHost(host)) return new Response(null, { status: 404 })
    const headers = new Headers(response.headers)
    headers.set("Content-Security-Policy", csp.replaceAll("'self'", "local://" + host))
    return new Response(response.body, { headers })
  }
  return response
}
