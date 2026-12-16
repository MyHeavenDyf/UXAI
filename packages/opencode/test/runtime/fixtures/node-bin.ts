/**
 * A real Node binary new enough to host DSH (the runtime refuses older ones),
 * or `undefined` when this machine has none. Tests that spawn DSH stand-ins
 * skip with a reason instead of failing on a missing or old Node.
 */
export async function dshNodeBin(): Promise<string | undefined> {
  const bin = process.env.OCTO_NODE_BIN ?? Bun.which("node")
  if (!bin) {
    console.warn("[runtime tests] no node binary found; skipping tests that spawn DSH")
    return undefined
  }
  const probe = Bun.spawnSync([bin, "-p", "process.versions.node"])
  const [major = 0, minor = 0, patch = 0] = (probe.stdout.toString().trim() ?? "").split(".").map(Number)
  const supported = major > 24 || (major === 24 && (minor > 9 || (minor === 9 && patch >= 0)))
  if (!supported) {
    console.warn(`[runtime tests] ${bin} is Node ${major}.${minor}.${patch}; DSH needs >= 24.9, skipping tests that spawn it`)
    return undefined
  }
  return bin
}
