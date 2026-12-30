import { contextBridge, ipcRenderer, webUtils } from "electron"
import type { UpdateProgress, AsrResultEvent, DownloadSavePathInfo, ElectronAPI, InitStep, SessionTransferProgress, SqliteMigrationProgress } from "./types"

const api: ElectronAPI = {
  killSidecar: () => ipcRenderer.invoke("kill-sidecar"),
  installCli: () => ipcRenderer.invoke("install-cli"),
  awaitInitialization: (onStep) => {
    const handler = (_: unknown, step: InitStep) => onStep(step)
    ipcRenderer.on("init-step", handler)
    return ipcRenderer.invoke("await-initialization").finally(() => {
      ipcRenderer.removeListener("init-step", handler)
    })
  },
  getWindowConfig: () => ipcRenderer.invoke("get-window-config"),
  consumeInitialDeepLinks: () => ipcRenderer.invoke("consume-initial-deep-links"),
  prepareSharedSession: (uniqueId, operationID) => ipcRenderer.invoke("prepare-shared-session", uniqueId, operationID),
  inspectPortableSession: (archive) => ipcRenderer.invoke("inspect-portable-session", archive),
  releaseSharedSession: (token) => ipcRenderer.invoke("release-shared-session", token),
  importSharedSession: (uniqueId, directory, scope, token, operationID) =>
    ipcRenderer.invoke("import-shared-session", uniqueId, directory, scope, token, operationID),
  getDefaultServerUrl: () => ipcRenderer.invoke("get-default-server-url"),
  setDefaultServerUrl: (url) => ipcRenderer.invoke("set-default-server-url", url),
  getWslConfig: () => ipcRenderer.invoke("get-wsl-config"),
  setWslConfig: (config) => ipcRenderer.invoke("set-wsl-config", config),
  getDisplayBackend: () => ipcRenderer.invoke("get-display-backend"),
  setDisplayBackend: (backend) => ipcRenderer.invoke("set-display-backend", backend),
  parseMarkdownCommand: (markdown) => ipcRenderer.invoke("parse-markdown", markdown),
  checkAppExists: (appName) => ipcRenderer.invoke("check-app-exists", appName),
  wslPath: (path, mode) => ipcRenderer.invoke("wsl-path", path, mode),
  resolveAppPath: (appName) => ipcRenderer.invoke("resolve-app-path", appName),
  storeGet: (name, key) => ipcRenderer.invoke("store-get", name, key),
  storeSet: (name, key, value) => ipcRenderer.invoke("store-set", name, key, value),
  storeDelete: (name, key) => ipcRenderer.invoke("store-delete", name, key),
  storeClear: (name) => ipcRenderer.invoke("store-clear", name),
  storeKeys: (name) => ipcRenderer.invoke("store-keys", name),
  storeLength: (name) => ipcRenderer.invoke("store-length", name),

  getWindowCount: () => ipcRenderer.invoke("get-window-count"),
  onSqliteMigrationProgress: (cb) => {
    const handler = (_: unknown, progress: SqliteMigrationProgress) => cb(progress)
    ipcRenderer.on("sqlite-migration-progress", handler)
    return () => ipcRenderer.removeListener("sqlite-migration-progress", handler)
  },
  onMenuCommand: (cb) => {
    const handler = (_: unknown, id: string) => cb(id)
    ipcRenderer.on("menu-command", handler)
    return () => ipcRenderer.removeListener("menu-command", handler)
  },
  onDeepLink: (cb) => {
    const handler = (_: unknown, urls: string[]) => cb(urls)
    ipcRenderer.on("deep-link", handler)
    return () => ipcRenderer.removeListener("deep-link", handler)
  },
  onSessionTransferProgress: (cb) => {
    const handler = (_: unknown, progress: SessionTransferProgress) => cb(progress)
    ipcRenderer.on("session-transfer-progress", handler)
    return () => ipcRenderer.removeListener("session-transfer-progress", handler)
  },
  onDownloadSavePath: (cb) => {
    const handler = (_: unknown, info: DownloadSavePathInfo) => cb(info)
    ipcRenderer.on("download-save-path", handler)
    return () => ipcRenderer.removeListener("download-save-path", handler)
  },

  openDirectoryPicker: (opts) => ipcRenderer.invoke("open-directory-picker", opts),
  openFilePicker: (opts) => ipcRenderer.invoke("open-file-picker", opts),
  saveFilePicker: (opts) => ipcRenderer.invoke("save-file-picker", opts),
  openLink: (url) => ipcRenderer.send("open-link", url),
  getMicAccess: () => ipcRenderer.invoke("get-mic-access"),
  askMicAccess: () => ipcRenderer.invoke("ask-mic-access"),
  startAsr: () => ipcRenderer.invoke("asr-start"),
  feedAsrChunk: (chunk) => ipcRenderer.invoke("asr-feed", chunk),
  finishAsr: (chunk) => ipcRenderer.invoke("asr-finish", chunk),
  onAsrResult: (cb) => {
    const handler = (_: unknown, event: AsrResultEvent) => cb(event)
    ipcRenderer.on("asr-result", handler)
    return () => ipcRenderer.removeListener("asr-result", handler)
  },
  openPath: (path, app) => ipcRenderer.invoke("open-path", path, app),
  getMacAddress: () => ipcRenderer.invoke("get-mac-address"),
  getIpAddress: () => ipcRenderer.invoke("get-ip-address"),
  fastuiPreviewOpen: (target) => ipcRenderer.invoke("fastui-preview-open", target),
  fastuiPreviewRestart: (target) => ipcRenderer.invoke("fastui-preview-restart", target),
  fastuiPreviewPrepare: (target) => ipcRenderer.invoke("fastui-preview-prepare", target),
  fastuiResolve: (target) => ipcRenderer.invoke("fastui-resolve", target),
  fastuiSourceSnapshot: (target) => ipcRenderer.invoke("fastui-source-snapshot", target),
  fastuiProjectOf: (target) => ipcRenderer.invoke("fastui-project-of", target),
  fastuiExportZip: (target) => ipcRenderer.invoke("fastui-export-zip", target),
  showItemInFolder: (path) => ipcRenderer.invoke("show-item-in-folder", path),
  downloadResource: (url, destPath) => ipcRenderer.invoke("download-resource", url, destPath),
  // office「下载」按钮:解析资源已落地的本地副本(不拉网络,缺失返回 null)+ 把本地副本拷到用户选定路径(fs.copyFile)。
  resolveMaterializedPath: (namespace, baseDir, sessionId) =>
    ipcRenderer.invoke("resolve-materialized-path", namespace, baseDir, sessionId),
  copyFileTo: (srcPath, destPath) => ipcRenderer.invoke("copy-file-to", srcPath, destPath),
  copyFileToSessionUploads: (srcPath, baseDir, sessionId, subPath, filename) =>
    ipcRenderer.invoke("copy-file-to-session-uploads", srcPath, baseDir, sessionId, subPath, filename),
  // 代码类型工作区(统一文件树):把本地文件拷进 <baseDir>/<relDir>/(项目相对目录,空串=项目根);返回落地路径。
  copyFileToProjectDir: (srcPath, baseDir, relDir, filename) =>
    ipcRenderer.invoke("copy-file-to-project-dir", srcPath, baseDir, relDir, filename),
  // copyFileToProjectDir 的字节版:内存 blob 直接写进 <baseDir>/<relDir>/;返回落地绝对路径。
  writeFileToProjectDir: (buffer, baseDir, relDir, filename) =>
    ipcRenderer.invoke("write-file-to-project-dir", buffer, baseDir, relDir, filename),
  // 代码工作区「拉取/提交代码」:在 cwd 执行白名单 git 子命令;git 非零退出也 resolve(带 code/stdout/stderr),spawn 级失败才 reject。
  gitCommand: (cwd, args) => ipcRenderer.invoke("git-command", cwd, args),
  downloadResourceToTemp: (url, namespace, filename, baseDir, sessionId) =>
    ipcRenderer.invoke("download-resource-to-temp", url, namespace, filename, baseDir, sessionId),
  // SPEC-INS-014 v2(会话隔离):把源文件拷贝进 <baseDir>/.octo/tmps/(预会话落地区,主进程 fs.copyFile);返回落地路径。
  copyFileToWorktree: (srcPath, baseDir, filename) =>
    ipcRenderer.invoke("copy-file-to-worktree", srcPath, baseDir, filename),
  // copyFileToWorktree 的字节版:剪贴板粘贴的内存 blob(截图等)拿不到源路径,把字节直接写进
  // 同一落点,落地/清洗/撞名规则与 copy-file-to-worktree 同一套;返回落地绝对路径。
  writeFileToWorktree: (buffer, baseDir, filename) =>
    ipcRenderer.invoke("write-file-to-worktree", buffer, baseDir, filename),
  // SPEC-INS-014 §4.1.2(v2 新增):发送时把 .octo/tmps/ 里的附件 rename 进 <baseDir>/.octo/<sessionId>/uploads/。
  movePendingUploadToSession: (srcPath, baseDir, sessionId) =>
    ipcRenderer.invoke("move-pending-upload-to-session", srcPath, baseDir, sessionId),
  // Electron 32+ 已移除 File.path —— 用 webUtils.getPathForFile 拿拖拽/选取文件的真实本地路径。
  // 这是 Electron 官方推荐的 preload 暴露法(File 对象在此同步解析)。
  getPathForFile: (file) => webUtils.getPathForFile(file),
  readClipboardImage: () => ipcRenderer.invoke("read-clipboard-image"),
  showNotification: (title, body) => ipcRenderer.send("show-notification", title, body),
  getWindowFocused: () => ipcRenderer.invoke("get-window-focused"),
  setWindowFocus: () => ipcRenderer.invoke("set-window-focus"),
  showWindow: () => ipcRenderer.invoke("show-window"),
  relaunch: () => ipcRenderer.send("relaunch"),
  getZoomFactor: () => ipcRenderer.invoke("get-zoom-factor"),
  setZoomFactor: (factor) => ipcRenderer.invoke("set-zoom-factor", factor),
  setTitlebar: (theme) => ipcRenderer.invoke("set-titlebar", theme),
  setTitlebarOverlayHidden: (hidden) => ipcRenderer.invoke("set-titlebar-overlay-hidden", hidden),
  loadingWindowComplete: () => ipcRenderer.send("loading-window-complete"),
  runUpdater: (alertOnFail) => ipcRenderer.invoke("run-updater", alertOnFail),
  checkUpdate: () => ipcRenderer.invoke("check-update"),
  checkUpdateReadiness: () => ipcRenderer.invoke("check-update-readiness"),
  installUpdate: () => ipcRenderer.invoke("install-update"),
  onUpdateDownloadProgress: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: UpdateProgress) => callback(progress)
    ipcRenderer.on("update-download-progress", handler)
    return () => ipcRenderer.removeListener("update-download-progress", handler)
  },
  onResume: (callback) => {
    ipcRenderer.on("power-resume", callback)
    return () => ipcRenderer.removeListener("power-resume", callback)
  },
  onReopen: (callback) => {
    ipcRenderer.on("app-reopen", callback)
    return () => ipcRenderer.removeListener("app-reopen", callback)
  },
  setBackgroundColor: (color: string) => ipcRenderer.invoke("set-background-color", color),
  getSkillsConfig: () => ipcRenderer.invoke("get-skills-config"),
  setSkillsConfig: (config) => ipcRenderer.invoke("set-skills-config", config),
  getSkillConfig: () => ipcRenderer.invoke("get-skill-config"),
  setSkillConfig: (config) => ipcRenderer.invoke("set-skill-config", config),
  // jk-j60099994-replace-with-60062650-preload-index-1-start
  getSkillsByUsage: (usage) => ipcRenderer.invoke("get-skills-by-usage", usage),
  getSkillKeyByName: (skillName) => ipcRenderer.invoke("get-skill-key-by-name", skillName),
  setDesignSystemSkillConfig: (skillName) => ipcRenderer.invoke("set-Design-System-Skill-Config", skillName),
  // jk-j60099994-replace-with-60062650-preload-index-1-end
  getSkillContent: (skillName) => ipcRenderer.invoke("get-skill-content", skillName),
  addSkill: (sourcePath) => ipcRenderer.invoke("add-skill", sourcePath),
  ensureSkillConfig: () => ipcRenderer.invoke("ensure-skill-config"),
  openSkillFolder: () => ipcRenderer.invoke("open-skill-folder"),
  htmlToPdf: (html) => ipcRenderer.invoke("html-to-pdf", html),
  writeFileBuffer: (path, buffer) => ipcRenderer.invoke("write-file-buffer", path, buffer),
  saveUploadImage: (buffer, sessionId) => ipcRenderer.invoke("save-upload-image", buffer, sessionId),
  savePrototypeImage: (buffer, dir) => ipcRenderer.invoke("save-prototype-image", buffer, dir),
  getUploadsDir: () => ipcRenderer.invoke("get-uploads-dir"),
  setUploadsDir: (dir) => ipcRenderer.invoke("set-uploads-dir", dir),
  writeFile: (path, content) => ipcRenderer.invoke("write-file", path, content),
  readFileBuffer: (path, strict) => ipcRenderer.invoke("read-file-buffer", path, strict),
  statFile: (path) => ipcRenderer.invoke("stat-file", path),
  fileExists: (path) => ipcRenderer.invoke("file-exists", path),
  dirExists: (path) => ipcRenderer.invoke("dir-exists", path),
  deleteFile: (path, strict) => ipcRenderer.invoke("delete-file", path, strict),
  renameFile: (srcPath, destPath) => ipcRenderer.invoke("rename-file", srcPath, destPath),
  writeClipboardText: (text) => ipcRenderer.invoke("write-clipboard-text", text),
  capturePreviewRect: (rect) => ipcRenderer.invoke("capture-preview-rect", rect),
  capturePreviewPage: (opts) => ipcRenderer.invoke("capture-preview-page", opts),
  tailwindToCss: (className) => ipcRenderer.invoke("tailwind-to-css", className),
  cssToTailwind: (cssObject) => ipcRenderer.invoke("css-to-tailwind", cssObject),
  getPreviewDistDir: () => ipcRenderer.invoke("get-preview-dist-dir"),
  getPatternIndex: (category, theme) => ipcRenderer.invoke("get-pattern-index", category, theme),
  getPatternFile: (category, filename, theme) => ipcRenderer.invoke("get-pattern-file", category, filename, theme),
  getPatternPreview: (category, filename, theme) =>
    ipcRenderer.invoke("get-pattern-preview", category, filename, theme),
  getPatternAssets: (category, folderName, theme) =>
    ipcRenderer.invoke("get-pattern-assets", category, folderName, theme),
  getDesignSystems: () => ipcRenderer.invoke("get-design-systems"),
  downloadHuiCode: (jsonData, options?: { targetLib?: string }) =>
    ipcRenderer.invoke("download-hui-code", jsonData, options),
  runPixsoBuild: (input) => ipcRenderer.invoke("run-pixso-build", input),
  getTopixsoDir: () => ipcRenderer.invoke("get-topixso-dir"),
  exportZip: (opts) => ipcRenderer.invoke("export-zip", opts),
  importZip: () => ipcRenderer.invoke("import-zip"),
  codeToHtml: (opts) => ipcRenderer.invoke("capture-page", opts),
  // list-directory(M9-27):主进程返回 { entries, truncated, truncatedBy, limits }。
  // 旧形状适配器只取 entries —— 既有调用方(直接 .filter/.map)行为不变,但也因此**看不到截断**;
  // 需要截断信号的调用方请改用 listDirectoryDetailed(见 types.ts)。
  listDirectory: async (path, options) => {
    const result = await ipcRenderer.invoke("list-directory", path, options)
    if (result?.truncated) {
      console.warn(`[list-directory] 结果被截断(${result.truncatedBy}): ${path}`, result.limits)
    }
    return result?.entries ?? []
  },
  listDirectoryDetailed: (path, options) => ipcRenderer.invoke("list-directory", path, options),
  authorizeListRoot: () => ipcRenderer.invoke("authorize-list-root"),
  // D-SEC-6①(6-3):文件类 IPC 的显式授权通道 —— 主进程弹窗选目录,本次会话放行(不落盘)。
  authorizeFileRoot: () => ipcRenderer.invoke("authorize-file-root"),
  // Pipeline API IPC bridge — renderer 内网调用时通过此通道请求主进程 net.fetch(绕 CORS)
  pipelineRequest: (url, method, uiplusToken, body, headers, timeoutMs) =>
    ipcRenderer.invoke("pipeline-request", url, method, uiplusToken, body, headers, timeoutMs),
  getAssetsConfig: () => ipcRenderer.invoke("get-assets-config"),
  // jk-j60099994-replace-with-index-1-start
  startLogin: () => ipcRenderer.invoke("auth:start-login"),
  cancelLogin: () => ipcRenderer.invoke("auth:cancel-login"),
  onLoginOpened: (cb) => {
    const handler = (_: unknown, data: Parameters<typeof cb>[0]) => cb(data)
    ipcRenderer.on("auth:login-opened", handler)
    return () => ipcRenderer.removeListener("auth:login-opened", handler)
  },
  onLoginSuccess: (cb) => {
    const handler = (_: unknown, data: Parameters<typeof cb>[0]) => cb(data)
    ipcRenderer.on("auth:login-success", handler)
    return () => ipcRenderer.removeListener("auth:login-success", handler)
  },
  onLoginTimeout: (cb) => {
    const handler = (_: unknown, data: Parameters<typeof cb>[0]) => cb(data)
    ipcRenderer.on("auth:login-timeout", handler)
    return () => ipcRenderer.removeListener("auth:login-timeout", handler)
  },
  onLoginPollError: (cb) => {
    const handler = (_: unknown, data: Parameters<typeof cb>[0]) => cb(data)
    ipcRenderer.on("auth:login-poll-error", handler)
    return () => ipcRenderer.removeListener("auth:login-poll-error", handler)
  },
  onTokenRefreshed: (cb) => {
    const handler = (_: unknown, data: Parameters<typeof cb>[0]) => cb(data)
    ipcRenderer.on("auth:token-refreshed", handler)
    return () => ipcRenderer.removeListener("auth:token-refreshed", handler)
  },
  onTokenExpired: (cb) => {
    const handler = (_: unknown, data: Parameters<typeof cb>[0]) => cb(data)
    ipcRenderer.on("auth:token-expired", handler)
    return () => ipcRenderer.removeListener("auth:token-expired", handler)
  },
  onLoginExpiring: (cb) => {
    const handler = (_: unknown, data: Parameters<typeof cb>[0]) => cb(data)
    ipcRenderer.on("auth:login-expiring", handler)
    return () => ipcRenderer.removeListener("auth:login-expiring", handler)
  },
  stopTokenExpirationCheck: () => ipcRenderer.send("auth:stop-token-check"),
  checkAuthReady: () => ipcRenderer.invoke("auth:check-ready"),
  // jk-j60099994-replace-with-index-1-end
  getProxyConfig: () => ipcRenderer.invoke("get-proxy-config"),
  configureProxy: (account, password, noProxy, proxyHost, proxyOptionId) =>
    ipcRenderer.invoke("configure-proxy", account, password, noProxy, proxyHost, proxyOptionId),
  // jk-j60099994-replace-with-yjt-pixso-preload-index-1-start
  // jk-j60099994-replace-with-yjt-pixso-preload-index-1-end
}

// mcpConfigWrite 按需兜底(原 dyf-bridge 标记块注入时代的历史遗留:流水线可能注入
// 同名定义,字面量内重复 key 会让 esbuild 报 duplicate key,故改为创建后按需补齐)。
// 标记块已于 2026-12-26 删除(记录见 opencode_modify/dyf-bridge-markers.md),
// 此兜底保留为唯一定义,防御写法维持不变。
if (!api.mcpConfigWrite) {
  api.mcpConfigWrite = (input) => ipcRenderer.invoke("mcp-config-write", input)
}

contextBridge.exposeInMainWorld("api", api)
