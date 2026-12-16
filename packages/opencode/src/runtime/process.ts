import { randomUUID } from "node:crypto"
import { spawnDsh, DshTransport } from "./transport"

export type ControlPlaneHandshake = { url: string; token: string }

export type DshProcessOptions = {
  /** Absolute path to the dsh CLI entry (`@deepseek-ai/dsh/lib/bin.js`). */
  dshBin: string
  /** Node binary used to run the runtime (must satisfy DSH `engines.node`). */
  nodeBin?: string
  profile: string
  dshHome: string
  cwd: string
  /** Ordered patch files applied after the profile layer. */
  patches?: string[]
  /** Extra environment entries; the parent environment is NOT inherited. */
  env?: Record<string, string>
  /** Bearer token for the control plane; generated when omitted. */
  token?: string
  /** Milliseconds to wait for the control-plane handshake. */
  handshakeTimeoutMs?: number
}

export type DshProcess = {
  transport: DshTransport
  control: ControlPlaneHandshake
  nodeVersion: string
  pid: number | undefined
  stderr: () => string
  dispose: () => Promise<void>
}

const HANDSHAKE_PREFIX = "[octo-runtime] control-plane "
const MIN_NODE: [number, number, number] = [24, 9, 0]

function parseVersion(value: string): [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(value.trim())
  if (!match) return undefined
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/**
 * DSH requires a real Node runtime (`engines.node >= 24.9.0`) and loads native
 * addons through V8 current-context symbols, which Bun's `node` shim and
 * Electron's Node do not provide. Verify the binary before spawning so the
 * failure is explicit instead of an opaque `Unsupported/no-context`.
 */
export async function assertNodeRuntime(nodeBin: string): Promise<string> {
  const { spawn } = await import("node:child_process")
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(nodeBin, ["-p", "JSON.stringify({ node: process.versions.node, bun: typeof Bun !== 'undefined' })"])
    let stdout = ""
    child.stdout.on("data", (chunk) => (stdout += String(chunk)))
    child.on("error", reject)
    // `exit` can fire before stdout has drained; `close` fires after both. Using
    // `exit` occasionally parsed an empty string and reported a bogus version.
    child.on("close", (code) => (code === 0 ? resolve(stdout) : reject(new Error(`${nodeBin} exited with ${code}`))))
  })
  let parsed: { node?: string; bun?: boolean }
  try {
    parsed = JSON.parse(output.trim())
  } catch {
    throw new Error(`unable to read the Node version from ${nodeBin}: ${output.slice(0, 200)}`)
  }
  if (parsed.bun) throw new Error(`${nodeBin} is a Bun node shim; DSH needs a real Node >= 24.9.0 (set OCTO_NODE_BIN)`)
  const version = parseVersion(parsed.node ?? "")
  if (!version) throw new Error(`unable to parse the Node version from ${nodeBin}: ${parsed.node}`)
  const [major, minor, patch] = version
  const [minMajor, minMinor, minPatch] = MIN_NODE
  const supported = major > minMajor || (major === minMajor && (minor > minMinor || (minor === minMinor && patch >= minPatch)))
  if (!supported) throw new Error(`DSH requires Node >= 24.9.0, ${nodeBin} is ${parsed.node}`)
  return parsed.node!
}

/** Exported for tests: the exact environment the DSH child process receives. */
export function runtimeChildEnv(options: DshProcessOptions, token: string): NodeJS.ProcessEnv {
  return baseEnv(options, token)
}

function baseEnv(options: DshProcessOptions, token: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: options.dshHome,
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    NODE_ENV: "production",
    // Any non-empty value disables DSH telemetry egress (risk R-12).
    DSH_TELEMETRY_DISABLED: "1",
    DSH_HOME: options.dshHome,
    OCTO_RUNTIME_TOKEN: token,
    ...options.env,
  }
}

/**
 * Start the DSH runtime as an independent Node process and wait for the
 * control-plane handshake printed on stderr by `@octo-agent-ai/dsh-runtime-plugin`.
 *
 * The runtime never runs inside Electron's Node: Electron 42 is outside DSH's
 * supported runtime fingerprints (decision D-011, risk R-37).
 */
export async function startDsh(options: DshProcessOptions): Promise<DshProcess> {
  const nodeBin = options.nodeBin ?? process.env.OCTO_NODE_BIN ?? "node"
  const nodeVersion = await assertNodeRuntime(nodeBin)
  // P1-08: the control-plane bearer token must be cryptographically random.
  const token = options.token ?? `octo-${randomUUID()}`
  const args = [options.dshBin, "--profile", options.profile, ...(options.patches ?? []).flatMap((p) => ["--patch", p])]
  const child = spawnDsh(nodeBin, args, { cwd: options.cwd, env: baseEnv(options, token) })

  let stderr = ""
  child.stderr.setEncoding("utf8")
  const handshake = new Promise<ControlPlaneHandshake>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`dsh control-plane handshake timed out\n${stderr.slice(-2000)}`)),
      options.handshakeTimeoutMs ?? 60_000,
    )
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk
      const line = stderr.split("\n").find((entry) => entry.startsWith(HANDSHAKE_PREFIX))
      if (!line) return
      clearTimeout(timer)
      try {
        resolve(JSON.parse(line.slice(HANDSHAKE_PREFIX.length)) as ControlPlaneHandshake)
      } catch (error) {
        reject(error)
      }
    })
    child.on("exit", (code) => {
      clearTimeout(timer)
      reject(new Error(`dsh exited before handshake (code=${code})\n${stderr.slice(-2000)}`))
    })
    // A spawn failure (missing binary, deleted cwd) is reported asynchronously.
    child.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
  // Keep a listener attached after the handshake too: an `error` event with no
  // listener would crash the host process.
  child.on("error", () => {})

  const transport = new DshTransport(child)
  let control: ControlPlaneHandshake
  try {
    control = await handshake
  } catch (error) {
    // The caller never receives the child on a failed handshake; without this
    // the process would outlive the start that failed (ninth review P0-07).
    child.kill("SIGKILL")
    throw error
  }

  return {
    transport,
    control,
    nodeVersion,
    pid: child.pid,
    stderr: () => stderr,
    async dispose() {
      if (transport.isClosed) return
      try {
        await transport.request("shutdown", {}, 5_000)
      } catch {
        // the runtime may already be gone; fall through to signals
      }
      child.kill("SIGTERM")
      await new Promise((resolve) => setTimeout(resolve, 500))
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    },
  }
}
