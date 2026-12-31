import path from "node:path"

/** One directory per executor: Playwright wipes its output directory at the start of every run. */
export const caseSlug = () => (process.env.OCTO_EXECUTOR ?? process.env.OCTO_CASE ?? "case").replace(/[^a-z0-9]+/gi, "-")

export const runDir = (rootDir: string) => path.resolve(rootDir, "../test-results/octo-" + process.env.OCTO_RUN_ID)

export const caseDir = (rootDir: string) => path.join(runDir(rootDir), caseSlug())

export const junitPath = (rootDir: string) => path.join(caseDir(rootDir), "junit.xml")
