/**
 * M12-0-7: a deliverable path comes from an Agent's `result.files` — the
 * operator's machine is the last place it should be trusted. A ZIP entry may
 * only be a relative name: no leading `/`, no drive letter, no `.`/`..`
 * segments, and no backslashes. Duplicates get a numeric suffix instead of
 * silently overwriting each other.
 */
export function safeZipEntry(path: string): string {
  const segments = path
    .replaceAll("\\", "/")
    .split("/")
    .map((segment) => segment.trim().replace(/^[a-zA-Z]:$/, ""))
    .filter((segment) => segment.length > 0 && segment !== "." && segment !== "..")
  return segments.length > 0 ? segments.join("/") : "file"
}

export function zipEntryPlan(
  files: readonly string[],
  reserved: readonly string[] = [],
): Array<{ file: string; entry: string }> {
  // M12.1-4-1: names the archive adds itself (manifest.json) are taken before
  // a source file can claim them, so the generated entry never overwrites one.
  const used = new Set<string>(reserved)
  return files.map((file) => {
    const base = safeZipEntry(file)
    const dot = base.lastIndexOf(".")
    const slash = base.lastIndexOf("/")
    const stem = dot > slash ? base.slice(0, dot) : base
    const extension = dot > slash ? base.slice(dot) : ""
    let entry = base
    let index = 2
    while (used.has(entry)) entry = `${stem}-${index++}${extension}`
    used.add(entry)
    return { file, entry }
  })
}
