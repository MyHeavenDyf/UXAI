import { createOpencodeClient } from "@opencode-ai/sdk/v2/client"
import type { ServerConnection } from "@/context/server"
import { modelsApiHeaders } from "@/network/models-api"
import { decode64 } from "@/utils/base64"

export function authTokenFromCredentials(input: { username?: string; password: string }) {
  return btoa(`${input.username ?? "opencode"}:${input.password}`)
}

export function authFromToken(token: string | null) {
  const decoded = decode64(token ?? undefined)
  if (!decoded) return
  const separator = decoded.indexOf(":")
  if (separator === -1) return
  return {
    username: decoded.slice(0, separator) || "opencode",
    password: decoded.slice(separator + 1),
  }
}

export function createSdkForServer({
  server,
  ...config
}: Omit<NonNullable<Parameters<typeof createOpencodeClient>[0]>, "baseUrl"> & {
  server: ServerConnection.HttpBase
}) {
  const auth = (() => {
    if (!server.password) return
    return {
      Authorization: `Basic ${authTokenFromCredentials({ username: server.username, password: server.password })}`,
    }
  })()
  const fetcher = config.fetch ?? globalThis.fetch
  const fetchWithModelsApiHeaders = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const headers = new Headers(input instanceof Request ? input.headers : undefined)
      new Headers(init?.headers).forEach((value, key) => headers.set(key, value))
      // A long-lived SDK must not keep sending credentials after storage is cleared.
      headers.delete("uiplustoken")
      headers.delete("x-auth-token")
      headers.delete("x-opencode-w3-account")
      Object.entries(modelsApiHeaders()).forEach(([key, value]) => headers.set(key, value))
      return fetcher(new Request(input, { ...init, headers }))
    },
    {
      preconnect: (...args: Parameters<typeof fetch.preconnect>) => fetcher.preconnect(...args),
    },
  )

  return createOpencodeClient({
    ...config,
    headers: {
      ...(config.headers instanceof Headers ? Object.fromEntries(config.headers.entries()) : config.headers),
      ...auth,
    },
    fetch: fetchWithModelsApiHeaders,
    baseUrl: server.url,
  })
}
