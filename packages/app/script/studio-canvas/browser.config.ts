import { defineConfig, devices } from "@playwright/test"
import path from "node:path"
import { fileURLToPath } from "node:url"

const directory = path.dirname(fileURLToPath(import.meta.url))
const output = path.resolve(directory, "../../.artifacts/studio-canvas")

// Attach to a running test app. Never start, stop or restart the user's servers.
export default defineConfig({
  testDir: directory,
  testMatch: "browser.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 60_000,
  outputDir: path.join(output, "browser"),
  reporter: [["list"], ["json", { outputFile: path.join(output, "browser-report.json") }]],
  use: {
    ...devices["Desktop Chrome"],
    ...(process.env.STUDIO_STORAGE_STATE ? { storageState: process.env.STUDIO_STORAGE_STATE } : {}),
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
})
