import { expect, test } from "bun:test"
import { WindowsUpdater } from "./windows-updater"

class TestUpdater extends WindowsUpdater {
  constructor() {
    super(null, {
      version: "1.0.0", name: "test", isPackaged: true,
      appUpdateConfigPath: "", userDataPath: "", baseCachePath: "",
      whenReady: async () => {}, relaunch() {}, quit() {}, onQuit() {},
    })
    this.logger = null
  }

  setInstaller(file: string) {
    Object.assign(this, { downloadedUpdateHelper: { file, downloadedFileInfo: {} } })
  }
}

test("Windows installer errors release the launch guard and listener for a retry", async () => {
  const updater = new TestUpdater()
  const listeners = updater.listenerCount("error")
  await expect(updater.launchInstaller()).rejects.toThrow("No update filepath")
  expect(updater.listenerCount("error")).toBe(listeners)
  updater.setInstaller("/missing-octo-installer.exe")
  expect(updater.hasInstaller).toBe(false)
  await expect(updater.launchInstaller()).rejects.toThrow()
  expect(updater.listenerCount("error")).toBe(listeners)
  updater.setInstaller(process.execPath)
  expect(updater.hasInstaller).toBe(true)
  await updater.launchInstaller()
  expect(updater.listenerCount("error")).toBe(listeners)
  await expect(updater.launchInstaller()).rejects.toThrow("already started")
})
