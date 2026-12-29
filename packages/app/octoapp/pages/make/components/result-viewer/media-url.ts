// file:// 在 Electron renderer 被 webSecurity 拦截,剥协议走 local:/// 自定义协议;
// https?/data: 直通。媒体 renderer(audio/image/pdf/video)共用。
import { getDesignPreviewUrl, getProjectRelativePath, isElectronDesktop, pathToLocalUrl } from "../../utils/artifact-file-api"

export function resolveMediaUrl(filePath: string, refreshKey: number, sdkUrl?: string, sdkDirectory?: string): string {
  if (/^(https?:|data:)/i.test(filePath)) return filePath
  const stripped = filePath.replace(/^file:\/\//i, "")
  if (sdkUrl && sdkDirectory && !isElectronDesktop() && stripped.endsWith("screenshot.png")) {
    const path = getProjectRelativePath(stripped, sdkDirectory)
    const url = path && getDesignPreviewUrl(sdkUrl, path)
    if (url) return `${url}?v=${refreshKey}`
  }
  return `${pathToLocalUrl(stripped)}?v=${refreshKey}`
}
