import { supportsDshNode } from "../../../src/runtime/process"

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
  const version = probe.stdout.toString().trim() ?? ""
  const supported = supportsDshNode(version)
  if (!supported) {
    console.warn(
      `[runtime tests] ${bin} is Node ${version}; DSH needs ^24.22.3 || >=26.13.1, skipping tests that spawn it`,
    )
    return undefined
  }
  return bin
}
