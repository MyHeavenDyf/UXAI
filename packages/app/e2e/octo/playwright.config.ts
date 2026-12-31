import { defineConfig } from "@playwright/test"
export default defineConfig({
  testDir: ".",
  testMatch: "*.octo.ts",
  workers: 1,
  retries: 0,
  timeout: 300000,
  outputDir: "../test-results/octo-" + process.env.OCTO_RUN_ID,
  reporter: [["line"], ["junit", { outputFile: "../test-results/octo-" + process.env.OCTO_RUN_ID + "/junit.xml" }]],
  use: {
    trace: { mode: "retain-on-failure", sources: false },
    launchOptions: { executablePath: process.env.OCTO_CHROME_BIN },
  },
})
