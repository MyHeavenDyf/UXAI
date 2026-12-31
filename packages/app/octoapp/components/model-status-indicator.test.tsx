import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { ModelAvailability, ModelStatusValue } from "@/context/model-status-store"

// Run separately with --conditions=browser --preload ./happydom.ts.
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "model-status-indicator-dom-test",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, (args) => ({
      contents: `export default ${JSON.stringify(args.path)}`,
      loader: "js",
    }))
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid component could not be compiled")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { ModelStatusDot } = await import("./model-status-indicator")
const modelStatusContext = await import("@/context/model-status")
const languageContext = await import("@/context/language")
const { dict } = await import("@/i18n/en")

function status(overrides: Partial<ModelStatusValue> = {}): ModelStatusValue {
  return {
    modelKey: "ascend::glm",
    providerId: "ascend",
    providerInstanceId: "ascend",
    modelId: "glm",
    availability: "available",
    activeRequests: 0,
    queuedRequests: 0,
    checkedAt: 0,
    updatedAt: 0,
    reasonCode: "IDLE",
    source: "inference",
    healthConfidence: "medium",
    performanceConfidence: "high",
    speed: "normal",
    sequence: 1,
    ...overrides,
  }
}

function mount(input: { value?: ModelStatusValue; availability?: ModelAvailability; connected?: boolean } = {}) {
  const spies = [
    spyOn(modelStatusContext, "useModelStatus").mockReturnValue({
      enabled: true,
      connected: input.connected ?? true,
      get: () => input.value,
      availability: () => input.availability ?? input.value?.availability ?? "unknown",
      checking: () => false,
    } as unknown as ReturnType<typeof modelStatusContext.useModelStatus>),
    spyOn(languageContext, "useLanguage").mockReturnValue({
      t: (key: string, params?: Record<string, string | number | boolean>) => {
        const text = dict[key as keyof typeof dict] ?? key
        return Object.entries(params ?? {}).reduce(
          (result, [name, value]) => result.replaceAll(`{{${name}}}`, String(value)),
          text,
        )
      },
    } as unknown as ReturnType<typeof languageContext.useLanguage>),
  ]
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () => createComponent(ModelStatusDot, { providerID: "ascend", modelID: "glm" }),
    container,
  )
  return {
    container,
    dispose() {
      dispose()
      container.remove()
      spies.forEach((spy) => spy.mockRestore())
    },
  }
}

test("probe-only reachable models render as hollow green with an explicit unverified tooltip", () => {
  const view = mount({
    value: status({
      source: "provider_api",
      availability: "available",
      reasonCode: "IDLE",
      healthConfidence: "high",
      performanceConfidence: "unknown",
      speed: "unknown",
    }),
  })
  try {
    const dot = view.container.querySelector<HTMLElement>('[data-slot="model-status-dot"]')!
    expect(dot.getAttribute("data-availability")).toBe("available")
    expect(dot.getAttribute("data-probe-only")).toBe("true")
    expect(dot.classList.contains("border")).toBe(true)
    expect(dot.classList.contains("border-icon-success-base")).toBe(true)
    expect(dot.classList.contains("bg-transparent")).toBe(true)
    expect(dot.classList.contains("bg-icon-success-base")).toBe(false)
    expect(dot.getAttribute("aria-label")).toBe("Reachable only; real inference not verified yet")
    expect(dot.getAttribute("title")).toBe("Reachable only; real inference not verified yet")
  } finally {
    view.dispose()
  }
})

test("real inference success renders as solid green without the probe-only flag", () => {
  const view = mount({ value: status() })
  try {
    const dot = view.container.querySelector<HTMLElement>('[data-slot="model-status-dot"]')!
    expect(dot.getAttribute("data-availability")).toBe("available")
    expect(dot.getAttribute("data-probe-only")).toBe("false")
    expect(dot.classList.contains("bg-icon-success-base")).toBe(true)
    expect(dot.classList.contains("border-icon-success-base")).toBe(false)
    expect(dot.classList.contains("bg-transparent")).toBe(false)
    expect(dot.getAttribute("aria-label")).toContain("Available")
  } finally {
    view.dispose()
  }
})

test("accumulating performance samples show the current progress in the tooltip", () => {
  const view = mount({
    value: status({
      source: "inference",
      availability: "available",
      speed: "unknown",
      performanceConfidence: "unknown",
      performanceSamples: 2,
      performanceMinSamples: 5,
    }),
  })
  try {
    const dot = view.container.querySelector<HTMLElement>('[data-slot="model-status-dot"]')!
    expect(dot.getAttribute("aria-label")).toContain("Collecting performance samples (2/5)")
    expect(dot.getAttribute("title")).toContain("Collecting performance samples (2/5)")
  } finally {
    view.dispose()
  }
})

test("confirmed performance samples show the confirmed tooltip state", () => {
  const view = mount({
    value: status({
      source: "inference",
      availability: "available",
      speed: "normal",
      performanceConfidence: "high",
      performanceSamples: 5,
      performanceMinSamples: 5,
    }),
  })
  try {
    const dot = view.container.querySelector<HTMLElement>('[data-slot="model-status-dot"]')!
    expect(dot.getAttribute("aria-label")).toContain("Performance confirmed")
    expect(dot.getAttribute("title")).toContain("Performance confirmed")
  } finally {
    view.dispose()
  }
})

test("unknown status renders gray and never reuses a verified green state", () => {
  const view = mount({
    value: status({ availability: "unknown", source: "runtime", reasonCode: "STATUS_UNKNOWN" }),
    availability: "unknown",
  })
  try {
    const dot = view.container.querySelector<HTMLElement>('[data-slot="model-status-dot"]')!
    expect(dot.getAttribute("data-availability")).toBe("unknown")
    expect(dot.getAttribute("data-probe-only")).toBe("false")
    expect(dot.classList.contains("border")).toBe(true)
    expect(dot.classList.contains("border-border-weak-base")).toBe(true)
    expect(dot.classList.contains("bg-transparent")).toBe(true)
    expect(dot.classList.contains("bg-icon-success-base")).toBe(false)
    expect(dot.getAttribute("aria-label")).toContain("Status unknown")
  } finally {
    view.dispose()
  }
})

test("a disconnected verified model renders gray", () => {
  const view = mount({ value: status(), availability: "unknown", connected: false })
  try {
    const dot = view.container.querySelector<HTMLElement>('[data-slot="model-status-dot"]')!
    expect(dot.getAttribute("data-availability")).toBe("unknown")
    expect(dot.getAttribute("data-probe-only")).toBe("false")
    expect(dot.classList.contains("bg-icon-success-base")).toBe(false)
    expect(dot.classList.contains("border-border-weak-base")).toBe(true)
    expect(dot.getAttribute("aria-label")).toContain("Network unreachable")
  } finally {
    view.dispose()
  }
})
