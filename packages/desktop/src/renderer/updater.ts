export async function runUpdater({ alertOnFail }: { alertOnFail: boolean }) {
  try {
    await window.api.runUpdater(alertOnFail)
  } catch (error) {
    console.warn("Update check failed", error)
    if (alertOnFail) {
      window.alert("暂时无法检查更新，请稍后再试。")
    }
  }
}
