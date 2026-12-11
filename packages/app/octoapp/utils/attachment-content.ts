import { authTokenFromCredentials } from "./server"

export function attachmentContentReader(input: {
  baseURL: string
  directory: string
  username?: string
  password?: string
  fetch?: typeof globalThis.fetch
}) {
  return async (part: { url: string; assetID?: string; sessionID: string }, signal: AbortSignal) => {
    const id = part.assetID ?? part.url.slice("asset://".length)
    if (!/^ast_[a-f0-9]{64}$/.test(id) || part.url !== `asset://${id}`) throw new Error("Invalid attachment reference")
    const url = new URL(`${input.baseURL.replace(/\/$/, "")}/attachment/${id}/content`)
    url.searchParams.set("sessionID", part.sessionID)
    url.searchParams.set("directory", input.directory)
    const headers = new Headers()
    if (input.password)
      headers.set(
        "Authorization",
        `Basic ${authTokenFromCredentials({ username: input.username, password: input.password })}`,
      )
    const response = await (input.fetch ?? globalThis.fetch)(new Request(url, { headers, signal }))
    if (!response.ok) throw new Error(`Attachment unavailable (HTTP ${response.status})`)
    return response.blob()
  }
}
