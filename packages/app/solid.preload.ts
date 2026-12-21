import { plugin } from "bun"
import solid from "vite-plugin-solid"

/**
 * M12-4-1: compile every local `.tsx` with Solid's JSX transform before any test
 * file runs. Without this, a test that imports a `.tsx` module without
 * registering its own transform caches that module as React JSX for the rest
 * of the process, so every later Solid render test sees an empty tree (the
 * long-standing "app has 278 failures" baseline was mostly this, not product
 * regressions).
 */
const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")

plugin({
  name: "octoapp-solid-jsx",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      if (args.path.includes("node_modules")) return undefined
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string") return undefined
      return { contents: result.code, loader: "ts" }
    })
  },
})
