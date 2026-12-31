#!/usr/bin/env bun
/**
 * Records the execution-machine facts the task book requires before a package is built
 * (§3.1.1–3.1.5): system, native/process architecture, CPU, memory, disk, display scaling,
 * power mode, network/proxy, translation/virtualisation, repository identity, lock file digest
 * and tool/runtime versions. Written to environment.json; nothing here is hand-edited.
 *
 * Usage: bun ./e2e/octo/environment.ts --out <environment.json> [--installer <dmg>]
 */
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, statSync } from "node:fs"
import { arch, cpus, platform, totalmem } from "node:os"
import path from "node:path"

/** A probe that cannot answer stays null: an unknown fact is never guessed. */
const probe = (command: string, args: string[]) => {
  try {
    return execFileSync(command, args, { encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "pipe"] }).trim()
  } catch {
    return null
  }
}

const json = (text: string | null) => (text ? (JSON.parse(text) as Record<string, unknown>) : null)
const version = (file: string) => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { version?: string }).version ?? null : null)
const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex")

export function collectEnvironment(installer?: string) {
  const repo = path.resolve(import.meta.dirname, "../../../..")
  const desktop = path.join(repo, "packages/desktop")
  const runtimeManifest = path.join(desktop, "runtime/runtime-manifest.json")
  const manifest = existsSync(runtimeManifest) ? (JSON.parse(readFileSync(runtimeManifest, "utf8")) as Record<string, unknown>) : null
  const displays = json(probe("system_profiler", ["SPDisplaysDataType", "-json"]))?.SPDisplaysDataType as
    | { spdisplays_ndrvs?: { _name?: string; spdisplays_resolution?: string; spdisplays_ui_looks_like?: string; spdisplays_display_type?: string }[] }[]
    | undefined
  const hardware = json(probe("system_profiler", ["SPHardwareDataType", "-json"]))?.SPHardwareDataType as
    | { machine_model?: string; chip?: string; memory?: string; number_processors?: string }[]
    | undefined
  const proxy = probe("scutil", ["--proxy"]) ?? ""
  const power = probe("pmset", ["-g", "batt"]) ?? ""
  const disk = probe("df", ["-k", "/"])?.split("\n").at(-1)?.trim().split(/\s+/) ?? []
  const swVers = Object.fromEntries(
    (probe("sw_vers", []) ?? "")
      .split("\n")
      .flatMap((line) => {
        const [key, ...rest] = line.split(":")
        return key && rest.length ? [[key.trim(), rest.join(":").trim()]] : []
      }),
  )
  const head = probe("git", ["rev-parse", "HEAD"])
  const branch = probe("git", ["rev-parse", "--abbrev-ref", "HEAD"])
  const dirty = (probe("git", ["status", "--porcelain=v1"]) ?? "").split("\n").filter(Boolean)
  const lock = path.join(repo, "bun.lock")
  return {
    schema: "octo-environment/1",
    recordedAt: new Date().toISOString(),
    host: {
      os: swVers,
      kernel: probe("uname", ["-r"]),
      machineModel: hardware?.[0]?.machine_model ?? probe("sysctl", ["-n", "hw.model"]),
      chip: hardware?.[0]?.chip ?? null,
      nativeArch: probe("uname", ["-m"]),
      processArch: arch(),
      processPlatform: platform(),
      translated: probe("sysctl", ["-n", "sysctl.proc_translated"]) ?? "0",
      hypervisorSupport: probe("sysctl", ["-n", "kern.hv_support"]),
      virtualMachine: /Virtual|VMware|Parallels|QEMU/i.test(`${hardware?.[0]?.machine_model ?? ""} ${cpus()[0]?.model ?? ""}`),
      cpu: cpus()[0]?.model ?? null,
      logicalCores: cpus().length,
      memoryBytes: totalmem(),
      diskRoot: { totalKiB: Number(disk[1] ?? 0), freeKiB: Number(disk[3] ?? 0) },
      displays: (displays ?? []).flatMap((gpu) =>
        (gpu.spdisplays_ndrvs ?? []).map((display) => ({
          name: display._name ?? null,
          type: display.spdisplays_display_type ?? null,
          resolution: display.spdisplays_resolution ?? null,
          uiLooksLike: display.spdisplays_ui_looks_like ?? null,
        })),
      ),
      power: {
        source: /AC Power/.test(power) ? "AC" : /Battery Power/.test(power) ? "battery" : "unknown",
        lowPowerMode: /lowpowermode\s+1/.test(probe("pmset", ["-g"]) ?? ""),
      },
      network: {
        proxyEnabled: /HTTPEnable : 1|HTTPSEnable : 1|SOCKSEnable : 1/.test(proxy),
        proxy: proxy.split("\n").filter((line) => /Enable|Proxy|Port/.test(line)).map((line) => line.trim()),
        defaultRoute: probe("route", ["-n", "get", "default"])?.split("\n").find((line) => /interface:/.test(line))?.trim() ?? null,
      },
    },
    repository: {
      root: repo,
      branch,
      head,
      dirtyFiles: dirty,
      lockFile: existsSync(lock) ? { path: "bun.lock", sha256: sha256(lock), bytes: statSync(lock).size } : null,
      packageManager: (JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8")) as { packageManager?: string }).packageManager ?? null,
    },
    tools: {
      bun: Bun.version,
      bunExecPath: process.execPath,
      node: probe(path.join(desktop, "runtime/node/bin/node"), ["-p", "process.versions.node"]),
      dsh: version(path.join(desktop, "runtime/dsh/node_modules/@deepseek-ai/dsh/package.json")),
      pluginSdk: version(path.join(desktop, "resources/plugin-sdk/plugin/package.json")),
      plugin: version(path.join(repo, "packages/plugin/package.json")),
      playwright: version(path.join(repo, "packages/app/node_modules/@playwright/test/package.json")),
      electron: version(path.join(desktop, "node_modules/electron/package.json")),
      electronBuilder: version(path.join(desktop, "node_modules/electron-builder/package.json")),
      runtimeManifest: manifest,
    },
    installer: installer && existsSync(installer)
      ? { path: path.resolve(installer), bytes: statSync(installer).size, sha256: sha256(installer) }
      : installer
        ? { path: path.resolve(installer), missing: true }
        : null,
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const value = (name: string) => {
    const index = args.indexOf(name)
    return index === -1 ? undefined : args[index + 1]
  }
  const environment = collectEnvironment(value("--installer"))
  const out = value("--out")
  if (out) await Bun.write(out, JSON.stringify(environment, null, 2))
  console.log(JSON.stringify(environment, null, 2))
}
