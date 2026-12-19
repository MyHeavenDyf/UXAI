/**
 * D-SEC-6①/6-4① and R-164 (M11-0-3): the directories the main process trusts
 * for file reads, shared by the file IPC guards and the `local:` protocol.
 *
 * The list is derived by the main process only:
 *   · app-owned directories (temp/octo, ~/.octo, octo config, uploads root);
 *   · the persisted dialog-authorized roots (`authorized-list-roots.json`);
 *   · the current workspace roots the main process derives from the sidecar;
 *   · directories the user picked in a main-process dialog this session.
 *
 * A renderer-supplied path never becomes a root here (R-166 / M11-0-2).
 */
import { app } from "electron"
import { mkdir } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { readAuthorizedWorkspaceRoots } from "./list-directory"
import { currentWorkspaceRoots } from "./workspace-roots"
import { getUploadsDir } from "./preview-server"

export const authorizedRootsFile = () => join(app.getPath("userData"), "authorized-list-roots.json")

const sessionAuthorizedFileRoots = new Set<string>()

function octoConfigDir() {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "octo")
}

/** Roots that are not app-owned: dialog-persisted, current workspace, dialog session. */
export async function trustedWorkspaceRoots(): Promise<string[]> {
  return [
    ...(await readAuthorizedWorkspaceRoots(authorizedRootsFile())),
    ...(await currentWorkspaceRoots()),
    ...sessionAuthorizedFileRoots,
  ]
}

export async function fileAccessRoots(): Promise<string[]> {
  const appOwned = [join(app.getPath("temp"), "octo"), join(homedir(), ".octo"), octoConfigDir()]
  const uploadsDir = getUploadsDir()
  if (uploadsDir) appOwned.push(uploadsDir)
  // authorize 的 realpath 根表会丢弃不存在的根 → 往尚未创建的目录写会被误拒,故先确保自有根存在。
  await Promise.all(appOwned.map((root) => mkdir(root, { recursive: true }).catch(() => {})))
  return [...appOwned, ...(await trustedWorkspaceRoots())]
}

/** 主进程原生对话框选中的目录 = 用户显式授权(6-3):记为本次会话允许根。 */
export function authorizeDialogDirectory(dir: string) {
  sessionAuthorizedFileRoots.add(resolve(dir))
}

/** 主进程原生对话框选中的文件:授权它所在的目录(authorize 只能按根前缀归属)。 */
export function authorizeDialogFile(file: string) {
  authorizeDialogDirectory(dirname(file))
}
