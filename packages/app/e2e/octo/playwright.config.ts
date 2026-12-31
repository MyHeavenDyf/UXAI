import { defineConfig } from "@playwright/test"
import { caseDir } from "./paths"

const dir = caseDir(import.meta.dirname)
export default defineConfig({
  testDir: ".",
  testMatch: ["*.octo.ts", "h18.desktop.ts", "m3.installer.ts", "business.ts", "perf.ts", "soak.ts"],
  workers: 1,
  retries: 0,
  timeout: 300000,
  outputDir: dir,
  reporter: [["line"], ["junit", { outputFile: dir + "/junit.xml" }]],
  use: {
    trace: { mode: "retain-on-failure", sources: false },
    launchOptions: { executablePath: process.env.OCTO_CHROME_BIN },
  },
})
