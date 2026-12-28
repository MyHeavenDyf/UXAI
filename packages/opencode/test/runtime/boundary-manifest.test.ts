import { beforeAll, describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { dirname, join, relative, resolve } from "node:path"

/**
 * M16-T0 boundary guard: the DSH install must stay pristine.
 *
 * Charter: docs/goal/deepseek-harness-migration/CONTRACTS/boundary-charter.md
 * (forbidden list item 1, manifest section 5). The manifest records the file
 * count and an aggregate hash of the `@deepseek-ai/dsh` package tree (dot files
 * excluded). A mismatch means the install drifted from what was signed —
 * re-sign only for intentional upgrades:
 *
 *   OCTO_DSH_BIN=<bin> OCTO_BOUNDARY_MANIFEST_UPDATE=1 \
 *     bunx --bun bun@1.3.13 test test/runtime/boundary-manifest.test.ts
 *
 * Follows the repo convention: skipped entirely when OCTO_DSH_BIN is unset
 * (the scan lives in beforeAll so the skipped suite never touches the install).
 */

const DSH_BIN = process.env.OCTO_DSH_BIN
const describeManifest = DSH_BIN ? describe : describe.skip

const repoRoot = (() => {
  let dir = import.meta.dir
  for (let depth = 0; depth < 10; depth++) {
    if (existsSync(join(dir, "packages", "octo-runtime"))) return dir
    const parent = join(dir, "..")
    if (parent === dir) break
    dir = parent
  }
  throw new Error(`cannot locate the repo root from ${import.meta.dir}`)
})()

const manifestPath = join(repoRoot, "docs", "goal", "deepseek-harness-migration", "dsh-manifest.json")

function packageRootOf(bin: string) {
  // bin = <dsh package>/lib/bin.js → the package root is one level up from lib/.
  const root = resolve(dirname(bin), "..")
  const pkgPath = join(root, "package.json")
  if (!existsSync(pkgPath)) throw new Error(`no package.json next to the DSH bin: ${root}`)
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: string; version?: string }
  if (pkg.name !== "@deepseek-ai/dsh") throw new Error(`unexpected package at ${root}: ${pkg.name}`)
  return { root, version: pkg.version ?? "unknown" }
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".")) return []
    const full = join(dir, entry.name)
    return entry.isDirectory() ? filesUnder(full) : statSync(full).isFile() ? [full] : []
  })
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")

describeManifest("M16-T0 boundary-manifest guard", () => {
  let version: string
  let files: string[]
  let aggregate: string

  beforeAll(() => {
    const { root, version: pkgVersion } = packageRootOf(DSH_BIN!)
    version = pkgVersion
    files = filesUnder(root).sort()
    const entries = files.map((file) => `${relative(root, file)}:${sha256(readFileSync(file))}`)
    aggregate = sha256(entries.join("\n"))
  })

  test("the DSH package tree is non-trivial (guard is not vacuous)", () => {
    expect(files.length).toBeGreaterThanOrEqual(50)
    expect(version).toMatch(/^\d+\.\d+\.\d+/)
  })

  test("the install matches the signed manifest (or is re-signed on upgrade)", () => {
    const update = process.env.OCTO_BOUNDARY_MANIFEST_UPDATE === "1"
    const manifest = {
      version,
      fileCount: files.length,
      aggregateSha256: aggregate,
      generatedAt: new Date().toISOString(),
    }
    if (update) {
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n")
      console.info(`[boundary-manifest] re-signed ${version}: ${files.length} files, aggregate ${aggregate.slice(0, 16)}…`)
      return
    }
    const signed = JSON.parse(readFileSync(manifestPath, "utf8")) as typeof manifest
    expect(signed.version, `manifest is signed for ${signed.version}, install is ${version} — intentional upgrade? re-sign per charter §5`).toBe(version)
    expect(signed.fileCount, "DSH install file count differs from the manifest — re-sign per charter §5 if this is an upgrade").toBe(files.length)
    expect(signed.aggregateSha256, "DSH install content differs from the manifest — pristine black-box violated, or upgrade not re-signed (charter §5)").toBe(aggregate)
  })
})
