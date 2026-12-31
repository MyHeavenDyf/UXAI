import { afterAll, describe, expect, mock, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createSignal } from "solid-js"
import { render } from "solid-js/web"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "native-session-engine-test",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const [session, setSession] = createSignal<{ slug?: string } | undefined>(undefined)
const [subject, setSubject] = createSignal("ses_a")
let engineCalls = 0
let boundEngine: "native" | "legacy" = "native"

if (process.env.OCTO_M13_UI_TEST) {
  mock.module("@/utils/runtime-composition", () => ({
    downloadArtifact: () => {},
    reasoningTokensFromTrace: () => undefined,
    averageTtft: () => undefined,
    formatDuration: (value: number) => `${value}ms`,
    useRuntimeComposition: () => ({
      engine: async () => {
        engineCalls++
        return { engine: boundEngine }
      },
    }),
  }))
  mock.module("@/context/sync", () => ({
    useSync: () => ({ session: { get: () => session() } }),
  }))
  mock.module("@/context/language", () => ({
    useLanguage: () => ({ t: (key: string) => key }),
  }))
  mock.module("@/context/sdk", () => ({ useSDK: () => ({}) }))
}

const { useSessionEngine } = await import("./native-agent-panel")

afterAll(() => mock.restore())

const describeM13 = process.env.OCTO_M13_UI_TEST ? describe : describe.skip

function Probe() {
  const engine = useSessionEngine(() => subject())
  return <div data-engine>{engine() ?? "unknown"}</div>
}

const engineText = (root: HTMLElement) => root.querySelector("[data-engine]")?.textContent ?? ""

async function waitFor(read: () => string, expected: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (read() === expected) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  expect(read()).toBe(expected)
}

describeM13("M13 session engine", () => {
  test("waits for session metadata instead of permanently falling back to legacy", async () => {
    setSession(undefined)
    setSubject("ses_a")
    engineCalls = 0
    boundEngine = "native"
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => <Probe />, root)
    try {
      expect(engineText(root)).toBe("unknown")
      expect(engineCalls).toBe(0)

      setSession({ slug: "dsh-a" })
      await waitFor(() => engineText(root), "native")
      expect(engineCalls).toBe(1)
      expect(engineText(root)).toBe("native")
    } finally {
      dispose()
      root.remove()
    }
  })

  test("re-reads the engine when the route session changes", async () => {
    setSubject("ses_a")
    setSession({ slug: "dsh-a" })
    boundEngine = "native"
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => <Probe />, root)
    try {
      await waitFor(() => engineText(root), "native")
      const before = engineCalls

      boundEngine = "legacy"
      setSubject("ses_b")
      setSession({ slug: "dsh-b" })
      await waitFor(() => engineText(root), "legacy")
      expect(engineCalls).toBeGreaterThan(before)
    } finally {
      dispose()
      root.remove()
    }
  })

  test("classifies a loaded non-runtime session as legacy without asking the runtime", async () => {
    setSubject("ses_plain")
    setSession({ slug: "plain" })
    engineCalls = 0
    const root = document.createElement("div")
    document.body.appendChild(root)
    const dispose = render(() => <Probe />, root)
    try {
      await waitFor(() => engineText(root), "legacy")
      expect(engineCalls).toBe(0)
    } finally {
      dispose()
      root.remove()
    }
  })
})
