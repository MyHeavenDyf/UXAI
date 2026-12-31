import { lstat, realpath } from "node:fs/promises"
import { dirname, join } from "node:path"

export const designMarker = ".octo-d2c.json"

// Invalid markers must not opt a document out of the isolated preview.
export async function hasDesignMarker(dir: string) {
  return lstat(join(dir, designMarker)).then(() => true, (error) => error.code !== "ENOENT")
}

async function markedParent(file: string) {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (await hasDesignMarker(dir)) return true
    if (dir === dirname(dir)) return false
  }
}

// An imported folder can be moved, opened as a workspace or reached through a link.
// Neither Web nor Electron may serve its documents through the ordinary file handler.
export async function inDesignImport(file: string) {
  const target = await realpath(file).catch(() => undefined)
  return !target || (await markedParent(target)) || (target !== file && (await markedParent(file)))
}
