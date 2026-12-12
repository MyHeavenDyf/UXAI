import { describe, expect, test } from "bun:test"
import { runtimeChildEnv } from "../../src/runtime/process"

const options = {
  dshBin: "/tmp/dsh/bin.js",
  profile: "octo",
  dshHome: "/tmp/dsh-home",
  cwd: "/tmp/ws",
}

describe("DSH child process environment", () => {
  test("disables DSH telemetry and does not inherit the parent environment", () => {
    process.env.OCTO_TEST_SECRET = "must-not-leak"
    const env = runtimeChildEnv(options, "token-1")
    delete process.env.OCTO_TEST_SECRET

    // R-12: any non-empty value disables DSH's default FEEDBACK_ONLY egress.
    expect(env.DSH_TELEMETRY_DISABLED).toBe("1")
    expect(env.DSH_HOME).toBe("/tmp/dsh-home")
    expect(env.OCTO_RUNTIME_TOKEN).toBe("token-1")
    expect(env.HOME).toBe("/tmp/dsh-home")
    // The parent environment is replaced, not merged.
    expect(env.OCTO_TEST_SECRET).toBeUndefined()
    expect(env.OPENCODE_SERVER_PASSWORD).toBeUndefined()
  })

  test("explicit extras win over the defaults", () => {
    const env = runtimeChildEnv({ ...options, env: { DSH_TELEMETRY_DISABLED: "1", CUSTOM: "yes" } }, "token-2")
    expect(env.CUSTOM).toBe("yes")
    expect(env.DSH_TELEMETRY_DISABLED).toBe("1")
  })
})
