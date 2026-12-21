import { createHash } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"

/** Same digest shape the browser computes (`file-version.ts`): SHA-256, first 8 bytes, hex. */
const versionOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex").slice(0, 16)

/**
 * M12-0-4: a manual sign-off records the content versions the operator looked
 * at. The client's claim is not proof — recompute every file it mentions under
 * the workspace before committing, and reject the write when one moved (or is
 * missing / outside the workspace).
 */
export async function staleApproveFiles(
  directory: string,
  files: Record<string, string> | undefined,
): Promise<string[]> {
  if (files === undefined) return []
  const root = path.resolve(directory)
  const stale: string[] = []
  for (const [file, claimed] of Object.entries(files)) {
    const resolved = path.resolve(root, file)
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      stale.push(file)
      continue
    }
    try {
      const info = await stat(resolved)
      if (!info.isFile()) {
        stale.push(file)
        continue
      }
      const bytes = await readFile(resolved)
      if (versionOf(bytes) !== claimed) stale.push(file)
    } catch {
      stale.push(file)
    }
  }
  return stale
}

export * as ApproveVersion from "./approve-version"
