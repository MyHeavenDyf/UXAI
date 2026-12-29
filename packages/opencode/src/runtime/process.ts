import { randomUUID } from "node:crypto"
import path from "node:path"
import { spawnDsh, DshTransport } from "./transport"

export type ControlPlaneHandshake = { url: string; token: string }

export type DshProcessOptions = {
  /** Absolute path to the dsh CLI entry (`@deepseek-ai/dsh/lib/bin.js`). */
  dshBin: string
  /** Node binary used to run the runtime (must satisfy DSH `engines.node`). */
  nodeBin?: string
  profile: string
  dshHome: string
  /**
   * Workspace directory passed to the runtime at `initialize`. The child boots
   * from here when possible, but falls back to `dshHome` when the OS denies
   * this directory as a process cwd (macOS TCC / Desktop, Documents, Downloads).
   */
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
/** DSH 0.3 `engines.node`; Node 25 is intentionally not supported. */
const DSH_NODE_RANGE = "^24.22.3 || >=26.13.1"
const CWD_PERMISSION_ERROR = "DSH_CWD_PERMISSION"

function isCwdPermissionFailure(tail: string) {
  // macOS TCC denies a process's cwd inside Desktop/Documents/Downloads
  // unless the app (or the responsible terminal) was granted access.
  return tail.includes("uv_cwd") && tail.includes("EPERM")
}

function isCwdPermissionError(error: unknown) {
  return (
    error instanceof Error &&
    (error as Error & { code?: string }).code === CWD_PERMISSION_ERROR
  )
}

/**
 * M9-40: the child's stderr used to be accumulated for the whole lifetime of
 * the process, and it carries the control-plane handshake line — which holds
 * the bearer token. Only a bounded tail is kept, the handshake line is never
 * retained, and the token is redacted wherever the tail is surfaced.
 */
export const STDERR_TAIL_BYTES = 64 * 1024
/** Longest unterminated line held back while it is classified (a handshake line is short JSON). */
const STDERR_SCAN_BYTES = 16 * 1024

/**
 * Bounded, handshake-free view of one child process' stderr.
 *
 * Lines are classified as they complete: a line starting with the handshake
 * prefix is handed to `onHandshake` and dropped, everything else is appended to
 * a tail capped at {@link STDERR_TAIL_BYTES}.
 */
export function createStderrTail(onHandshake: (line: string) => void) {
  let tail = ""
  /** The line being scanned, kept out of the tail until it is known not to be a handshake. */
  let scan = ""
  let handshakeLine = false

  const append = (chunk: string) => {
    let rest = chunk
    while (rest.length > 0) {
      const index = rest.indexOf("\n")
      const piece = index < 0 ? rest : rest.slice(0, index)
      if (scan.length === 0 && piece.length > 0) handshakeLine = piece.startsWith(HANDSHAKE_PREFIX)
      scan += piece
      if (index < 0) break
      if (handshakeLine) onHandshake(scan)
      else tail = (tail + scan + "\n").slice(-STDERR_TAIL_BYTES)
      scan = ""
      handshakeLine = false
      rest = rest.slice(index + 1)
    }
    // A writer that never emits a newline must not grow the scanner without
    // bound; a handshake line in progress is still never retained.
    if (scan.length <= STDERR_SCAN_BYTES) return
    if (!handshakeLine) tail = (tail + scan.slice(0, STDERR_SCAN_BYTES)).slice(-STDERR_TAIL_BYTES)
    scan = scan.slice(-STDERR_SCAN_BYTES)
  }

  return { append, read: () => tail }
}

/** Replace every occurrence of the control-plane token in text that may be surfaced. */
export function redactToken(text: string, token: string) {
  return token.length === 0 ? text : text.split(token).join("[redacted]")
}

function parseVersion(value: string): [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(value.trim())
  if (!match) return undefined
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** M11-0-15: align the runtime gate with DSH 0.3's `engines.node`. */
export function supportsDshNode(version: string): boolean {
  const parsed = parseVersion(version)
  if (!parsed) return false
  const [major, minor, patch] = parsed
  const node24 = major === 24 && (minor > 22 || (minor === 22 && patch >= 3))
  const node26 = major > 26 || (major === 26 && (minor > 13 || (minor === 13 && patch >= 1)))
  return node24 || node26
}

/**
 * DSH requires a real Node runtime (`engines.node ^24.22.3 || >=26.13.1`) and loads native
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
  if (parsed.bun)
    throw new Error(`${nodeBin} is a Bun node shim; DSH needs a real Node ${DSH_NODE_RANGE} (set OCTO_NODE_BIN)`)
  const version = parseVersion(parsed.node ?? "")
  if (!version) throw new Error(`unable to parse the Node version from ${nodeBin}: ${parsed.node}`)
  if (!supportsDshNode(parsed.node ?? "")) {
    throw new Error(`DSH requires Node ${DSH_NODE_RANGE}, ${nodeBin} is ${parsed.node}`)
  }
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
  const startAt = async (cwd: string): Promise<DshProcess> => {
    const child = spawnDsh(nodeBin, args, { cwd, env: baseEnv(options, token) })

    let timer: ReturnType<typeof setTimeout> | undefined
    const stderr = createStderrTail((line) => {
      clearTimeout(timer)
      try {
        resolveHandshake(JSON.parse(line.slice(HANDSHAKE_PREFIX.length)) as ControlPlaneHandshake)
      } catch (error) {
        rejectHandshake(error)
      }
    })
    /** Diagnostics tail, with the token redacted: it is quoted in errors and handed to callers. */
    const diagnostics = () => redactToken(stderr.read(), token)
    let resolveHandshake!: (handshake: ControlPlaneHandshake) => void
    let rejectHandshake!: (error: unknown) => void
    child.stderr.setEncoding("utf8")
    const handshake = new Promise<ControlPlaneHandshake>((resolve, reject) => {
      resolveHandshake = resolve
      rejectHandshake = reject
      timer = setTimeout(
        () => reject(new Error(`dsh control-plane handshake timed out\n${diagnostics().slice(-2000)}`)),
        options.handshakeTimeoutMs ?? 60_000,
      )
      child.stderr.on("data", (chunk: string) => stderr.append(chunk))
      child.on("exit", (code) => {
        clearTimeout(timer)
        const tail = diagnostics().slice(-2000)
        // Surface the permission failure as an actionable message instead of
        // only the Node stack. The caller retries boot from DSH_HOME when the
        // workspace itself cannot be used as a process cwd (see startDsh).
        const permission = isCwdPermissionFailure(tail)
          ? `\n\nDSH cannot access its working directory (${cwd}). On macOS, grant the app or the terminal that launched it access to Desktop/Documents/Downloads in System Settings → Privacy & Security → Files and Folders, or move the workspace out of those folders.`
          : ""
        const error = new Error(`dsh exited before handshake (code=${code})\n${tail}${permission}`)
        if (isCwdPermissionFailure(tail)) Object.assign(error, { code: CWD_PERMISSION_ERROR })
        reject(error)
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
      stderr: diagnostics,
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

  try {
    return await startAt(options.cwd)
  } catch (error) {
    if (!isCwdPermissionError(error)) throw error
    if (path.resolve(options.cwd) === path.resolve(options.dshHome)) throw error
    // DSH only reads process.cwd() to load layered env files at boot; the
    // workspace is passed explicitly to `initialize` below, so a protected
    // workspace must not prevent the runtime (and its session history) from
    // starting at all. Retry from the runtime's own data directory.
    return await startAt(options.dshHome)
  }
}
