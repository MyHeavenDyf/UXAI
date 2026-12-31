import { existsSync } from "node:fs"
import pkg from "electron-updater"

export class WindowsUpdater extends pkg.NsisUpdater {
  private launched?: () => void

  get hasInstaller() {
    return !!this.installerPath && existsSync(this.installerPath)
  }

  // quitAndInstall schedules app.quit() before NSIS has confirmed that spawn succeeded.
  async launchInstaller() {
    if (this.quitAndInstallCalled || this.launched) throw new Error("Installation already started")
    const launch = Promise.withResolvers<void>()
    this.launched = launch.resolve
    this.once("error", launch.reject)
    try {
      if (!this.install(true, true)) launch.reject(new Error("Installer did not start"))
      await launch.promise
    } catch (error) {
      this.quitAndInstallCalled = false
      throw error
    } finally {
      this.removeListener("error", launch.reject)
      this.launched = undefined
    }
  }

  protected override async spawnLog(...args: Parameters<pkg.NsisUpdater["spawnLog"]>) {
    const started = await super.spawnLog(...args).catch((error: unknown) => {
      // NSIS otherwise falls back to shell.openPath, which cannot confirm launch.
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        throw new Error("Installer missing", { cause: error })
      throw error
    })
    if (!started) throw new Error("Installer did not start")
    this.launched?.()
    return true
  }
}
