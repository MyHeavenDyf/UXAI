/**
 * predev 的缓存判旧逻辑(从 scripts/predev.ts 抽出来,好让它能被单独测)。
 *
 * 背景(任务书 M9-28):`resources/icons` 是**所有渠道共用**的输出目录,而输入是 `icons/<channel>`。
 * 只比 mtime 时,跑过一次 dev 之后输出比 beta/prod 的源还新 → beta/prod 一直沿用 dev 的图标。
 *
 * 修法:输出旁边写一个 manifest(默认 `<输出父目录>/.<输出名>-cache.json`),记下**渠道**与**输入清单**;
 * 判旧时除了原来的 mtime 规则,再要求「manifest 存在且渠道一致、输入清单一致」,否则一律重建。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"

/** Newest mtime under `path` (file or directory, recursive); 0 when it does not exist. */
export function newest(path: string): number {
  if (!existsSync(path)) return 0
  const info = statSync(path)
  if (info.isFile()) return info.mtimeMs
  return readdirSync(path, { withFileTypes: true }).reduce(
    (latest, entry) => Math.max(latest, newest(join(path, entry.name))),
    0,
  )
}

export type CacheManifest = { channel: string; inputs: string[] }

/** manifest 放在输出目录**旁边**(不在输出目录内 —— copy-icons 会 rm -rf 输出目录)。 */
export function cacheMarkerFor(output: string): string {
  return join(dirname(output), `.${basename(output)}-cache.json`)
}

export function readCacheManifest(marker: string): CacheManifest | null {
  try {
    const parsed = JSON.parse(readFileSync(marker, "utf-8"))
    if (!parsed || typeof parsed !== "object") return null
    const channel = (parsed as CacheManifest).channel
    const inputs = (parsed as CacheManifest).inputs
    if (typeof channel !== "string" || !Array.isArray(inputs)) return null
    return { channel, inputs: inputs.filter((input): input is string => typeof input === "string") }
  } catch {
    return null
  }
}

export function writeCacheManifest(marker: string, manifest: CacheManifest): void {
  mkdirSync(dirname(marker), { recursive: true })
  writeFileSync(marker, JSON.stringify({ channel: manifest.channel, inputs: [...manifest.inputs] }, null, 2), "utf-8")
}

/**
 * 输出是否需要重建。
 * 不传 channel / marker 时退化为原来的纯 mtime 判旧(predev 的另外两个步骤保持原行为)。
 */
export function isStale(
  output: string,
  inputs: string[],
  options: { channel?: string; marker?: string; force?: boolean } = {},
): boolean {
  if (options.force) return true
  const outputNewest = newest(output)
  if (outputNewest === 0) return true
  if (inputs.some((input) => newest(input) > outputNewest)) return true
  if (!options.channel || !options.marker) return false
  const manifest = readCacheManifest(options.marker)
  if (!manifest) return true
  if (manifest.channel !== options.channel) return true
  return JSON.stringify(manifest.inputs) !== JSON.stringify(inputs)
}
