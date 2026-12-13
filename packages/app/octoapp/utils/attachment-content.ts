import { authTokenFromCredentials } from "./server"

export function attachmentUploader(input: {
  baseURL: string
  directory: string
  username?: string
  password?: string
  fetch?: typeof globalThis.fetch
}) {
  return async (file: Blob, sessionID: string, mime: string, signal?: AbortSignal) => {
    if (file.size > 100 * 1024 * 1024) throw new Error("Attachment exceeds size limit")
    if (!sessionID || !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(mime))
      throw new Error("Invalid attachment upload")
    const url = new URL(`${input.baseURL.replace(/\/$/, "")}/attachment/upload`)
    url.searchParams.set("directory", input.directory)
    url.searchParams.set("sessionID", sessionID)
    url.searchParams.set("mime", mime)
    const headers = new Headers({ "Content-Type": "application/octet-stream" })
    if (input.password)
      headers.set(
        "Authorization",
        `Basic ${authTokenFromCredentials({ username: input.username, password: input.password })}`,
      )
    const response = await (input.fetch ?? globalThis.fetch)(
      new Request(url, { method: "POST", headers, body: file, signal }),
    )
    if (!response.ok) throw new Error(`Attachment upload failed (HTTP ${response.status})`)
    const result: unknown = await response.json()
    if (
      !result ||
      typeof result !== "object" ||
      !("assetID" in result) ||
      typeof result.assetID !== "string" ||
      !/^ast_[a-f0-9]{64}$/.test(result.assetID) ||
      !("url" in result) ||
      result.url !== `asset://${result.assetID}` ||
      !("mime" in result) ||
      typeof result.mime !== "string" ||
      !("size" in result) ||
      result.size !== file.size
    )
      throw new Error("Invalid attachment upload response")
    return { assetID: result.assetID, url: result.url as string, mime: result.mime, size: file.size }
  }
}

export function attachmentContentReader(input: {
  baseURL: string
  directory: string
  username?: string
  password?: string
  fetch?: typeof globalThis.fetch
}) {
  return async (
    part: { url: string; assetID?: string; sessionID?: string; historyID?: string },
    signal: AbortSignal,
  ) => {
    const id = part.assetID ?? part.url.slice("asset://".length)
    if (!/^ast_[a-f0-9]{64}$/.test(id) || part.url !== `asset://${id}`) throw new Error("Invalid attachment reference")
    if (!part.historyID && !part.sessionID) throw new Error("Missing attachment owner")
    const url = new URL(
      `${input.baseURL.replace(/\/$/, "")}/attachment/${id}${part.historyID ? `/history/${encodeURIComponent(part.historyID)}` : ""}/content`,
    )
    if (!part.historyID) url.searchParams.set("sessionID", part.sessionID!)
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
