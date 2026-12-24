import { afterEach, describe, expect, test, spyOn } from "bun:test"
import { octoDebug, octoInfo, octoLog, octoLogLazy, octoWarn } from "./octo-log"

const globals = globalThis as Record<string, unknown>

afterEach(() => {
  delete globals.__octoLog
})

describe("octo-log", () => {
  test("debug logs are silent by default", () => {
    const log = spyOn(console, "log")
    const info = spyOn(console, "info")
    const debug = spyOn(console, "debug")
    try {
      octoLog("log")
      octoInfo("info")
      octoDebug("debug")
      expect(log).not.toHaveBeenCalled()
      expect(info).not.toHaveBeenCalled()
      expect(debug).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
      info.mockRestore()
      debug.mockRestore()
    }
  })

  test("warnings remain enabled when the switch is off", () => {
    globals.__octoLog = false
    const warn = spyOn(console, "warn")
    try {
      octoWarn("warning")
      expect(warn).toHaveBeenCalledWith("warning")
    } finally {
      warn.mockRestore()
    }
  })

  test("errors remain enabled when the switch is off", () => {
    globals.__octoLog = false
    const error = spyOn(console, "error")
    try {
      console.error("error")
      expect(error).toHaveBeenCalledWith("error")
    } finally {
      error.mockRestore()
    }
  })

  test("enabled switch prints debug logs", () => {
    globals.__octoLog = true
    const log = spyOn(console, "log")
    const info = spyOn(console, "info")
    const debug = spyOn(console, "debug")
    try {
      octoLog("log")
      octoInfo("info")
      octoDebug("debug")
      expect(log).toHaveBeenCalledWith("log")
      expect(info).toHaveBeenCalledWith("info")
      expect(debug).toHaveBeenCalledWith("debug")
    } finally {
      log.mockRestore()
      info.mockRestore()
      debug.mockRestore()
    }
  })

  test("lazy arguments are not built while disabled", () => {
    const log = spyOn(console, "log")
    let built = false
    try {
      octoLogLazy(() => {
        built = true
        return ["lazy"]
      })
      expect(built).toBe(false)
      expect(log).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })

  test("lazy arguments are built and printed when enabled", () => {
    globals.__octoLog = true
    const log = spyOn(console, "log")
    try {
      octoLogLazy(() => ["lazy"])
      expect(log).toHaveBeenCalledWith("lazy")
    } finally {
      log.mockRestore()
    }
  })
})
