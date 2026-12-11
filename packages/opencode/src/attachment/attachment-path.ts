import path from "node:path"
import { Global } from "@opencode-ai/core/global"

/** Shared by CLI, sidecar and HTTP handlers. Never changes the SQLite/config roots. */
export function resolveAttachmentRoot(input: {
  platform: NodeJS.Platform
  home: string
  env: Record<string, string | undefined>
}) {
  const paths = input.platform === "win32" ? path.win32 : path.posix
  const override = input.env.OCTO_ATTACHMENT_DIR
  if (override) {
    if (!paths.isAbsolute(override)) throw new Error("OCTO_ATTACHMENT_DIR must be absolute")
    return paths.normalize(override)
  }
  // Desktop fallback storage and custom XDG roots must stay isolated together.
  if (input.env.XDG_DATA_HOME) {
    if (!paths.isAbsolute(input.env.XDG_DATA_HOME)) throw new Error("XDG_DATA_HOME must be absolute")
    return paths.join(input.env.XDG_DATA_HOME, "octo", "attachments")
  }
  if (input.platform === "darwin")
    return paths.join(input.home, "Library", "Application Support", "OctoAgent", "attachments")
  if (input.platform === "win32")
    return paths.join(input.env.LOCALAPPDATA || paths.join(input.home, "AppData", "Local"), "OctoAgent", "attachments")
  return paths.join(input.home, ".local", "share", "octo", "attachments")
}

export const attachmentRoot = () =>
  resolveAttachmentRoot({ platform: process.platform, home: Global.Path.home, env: process.env })
