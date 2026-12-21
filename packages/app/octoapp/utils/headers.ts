import { authTokenFromCredentials } from "./server"

export type ServerAuth = { url: string; username?: string; password?: string }

let activeServer: ServerAuth | undefined

/** Remember the active server so raw (non-SDK) fetches can send the same Basic auth as the SDK client. */
export function setServerAuth(server: ServerAuth | undefined) {
  activeServer = server
}

/** Basic-auth header for requests to the active server; empty for other origins or passwordless servers. */
export function serverAuthHeaders(url: string): Record<string, string> {
  const auth = activeServer
  if (!auth?.password || !URL.canParse(auth.url) || !URL.canParse(url)) return {}
  if (new URL(auth.url).origin !== new URL(url).origin) return {}
  return {
    Authorization: `Basic ${authTokenFromCredentials({ username: auth.username, password: auth.password })}`,
  }
}

export function directoryHeader(directory: string): Record<string, string> {
  return { "x-opencode-directory": encodeURIComponent(directory) }
}
