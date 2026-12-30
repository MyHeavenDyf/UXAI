export type UpdateProgress = "checking" | "installing" | number
export type UpdateIssue = "busy" | "download" | "install" | "unknown"

export type InitStep = { phase: "server_waiting" } | { phase: "sqlite_waiting" } | { phase: "done" }

export type AsrResultEvent =
  | { type: "transcript"; sn: number; sentenceType: number; text: string; translate?: string }
  | { type: "error"; code?: string; message: string; recoverable: boolean }
  | { type: "closed" }

export type ServerReadyData = {
  url: string
  username: string | null
  password: string | null
}

/** fastui 卡片的目标:工程在哪由主进程按 SPEC-DES-008 §3.7 查,渲染进程不拼路径 */
export type FastuiTarget = { workspaceDir: string; sessionId: string; name?: string }
/** `needsPrepare`:工程在本机跑不起来(分享导入未接手等),先调 fastuiPreviewPrepare 再 open(octo-agent SPEC-DES-009) */
export type FastuiOpenResult =
  | { ok: true; port: number; reused: boolean }
  | { ok: false; error: string; logTail?: string }
  | { ok: false; needsPrepare: true; error: string }

export type SharedSessionResult = { sessionID: string; directory: string; agent?: string }
export type PreparedSharedSession = { token: string; agent?: string; module: "design" | "insight" | "pattern" | "studio" }
export type SessionTransferProgress = {
  operationID: string
  type: "import"
  stage: string
  percent: number
  processedBytes?: number
  totalBytes?: number
}

export type SqliteMigrationProgress = { type: "InProgress"; value: number } | { type: "Done" }

export type WslConfig = { enabled: boolean }

/** list-directory 的结构化结果(M9-27):truncated=true 时 entries 不完整,truncatedBy 说明触顶原因。 */
export type ListDirectoryResult = {
  entries: Array<{ path: string; type: "file" | "directory"; size?: number }>
  truncated: boolean
  truncatedBy?: "depth" | "entries" | "size"
  limits: { maxDepth: number; maxEntries: number; maxTotalSize: number }
}
// jk-j60099994-replace-with-types-1-start
export type LoginUserInfo = {
  uid: string | number
  [key: string]: unknown
}

export type StartLoginResult = {
  loginCode: string
  loginUrl: string
}

export type AuthStartupState = {
  loginRequired: boolean
  message?: string
}
// jk-j60099994-replace-with-types-1-end
export type LinuxDisplayBackend = "wayland" | "auto"
export type TitlebarTheme = {
  mode: "light" | "dark"
}

export type WindowConfig = {
  updaterEnabled: boolean
}

export type DownloadSavePathInfo = {
  url: string
  filename: string
  path: string | null
  state: "completed" | "cancelled" | "interrupted"
}

// jk-j60099994-replace-with-60062650-preload-types-1-start
export type SkillConfigEntry = { description?: string; import?: boolean; type?: string; usage?: string }
// jk-j60099994-replace-with-60062650-preload-types-1-end
export type SkillsConfig = Record<string, SkillConfigEntry>

export type SkillConfig = {
  skill?: Record<string, SkillConfigEntry>
  agent?: Record<string, string[]>
}

export type SkillContentResponse =
  | { success: true; name: string; content: string; baseDir: string; files: string }
  | { success: false; error: string }

// 设置-MCP 页写操作:直改全局配置文件的 mcp 段(local/remote 条目,字段见 opencode ConfigMCP schema)。
// 内置名单(uxr-tool/pixso)主进程拒改;生效需 renderer 随后调 global.dispose 重建实例。
export type McpConfigWriteInput =
  | { op: "set"; name: string; value: Record<string, unknown> }
  | { op: "remove"; name: string }


export type ElectronAPI = {
  killSidecar: () => Promise<void>
  installCli: () => Promise<string>
  awaitInitialization: (onStep: (step: InitStep) => void) => Promise<ServerReadyData>
  getWindowConfig: () => Promise<WindowConfig>
  consumeInitialDeepLinks: () => Promise<string[]>
  prepareSharedSession: (uniqueId: string, operationID?: string) => Promise<PreparedSharedSession>
  inspectPortableSession: (archive: string) => Promise<Omit<PreparedSharedSession, "token">>
  releaseSharedSession: (token: string) => Promise<void>
  importSharedSession: (
    uniqueId: string,
    directory: string,
    scope?: "project" | "session",
    token?: string,
    operationID?: string,
  ) => Promise<SharedSessionResult | null>
  getDefaultServerUrl: () => Promise<string | null>
  setDefaultServerUrl: (url: string | null) => Promise<void>
  getWslConfig: () => Promise<WslConfig>
  setWslConfig: (config: WslConfig) => Promise<void>
  getDisplayBackend: () => Promise<LinuxDisplayBackend | null>
  setDisplayBackend: (backend: LinuxDisplayBackend | null) => Promise<void>
  parseMarkdownCommand: (markdown: string) => Promise<string>
  checkAppExists: (appName: string) => Promise<boolean>
  wslPath: (path: string, mode: "windows" | "linux" | null) => Promise<string>
  resolveAppPath: (appName: string) => Promise<string | null>
  storeGet: (name: string, key: string) => Promise<string | null>
  storeSet: (name: string, key: string, value: string) => Promise<void>
  storeDelete: (name: string, key: string) => Promise<void>
  storeClear: (name: string) => Promise<void>
  storeKeys: (name: string) => Promise<string[]>
  storeLength: (name: string) => Promise<number>

  getWindowCount: () => Promise<number>
  onSqliteMigrationProgress: (cb: (progress: SqliteMigrationProgress) => void) => () => void
  onMenuCommand: (cb: (id: string) => void) => () => void
  onDeepLink: (cb: (urls: string[]) => void) => () => void
  onSessionTransferProgress: (cb: (progress: SessionTransferProgress) => void) => () => void
  /** 下载完成后的保存路径回调(主进程仅观察默认保存对话框的结果) */
  onDownloadSavePath: (cb: (info: DownloadSavePathInfo) => void) => () => void

  openDirectoryPicker: (opts?: {
    multiple?: boolean
    title?: string
    defaultPath?: string
    /** Persist the picked directory as a trusted workspace root across restarts. */
    persist?: boolean
  }) => Promise<string | string[] | null>
  openFilePicker: (opts?: {
    multiple?: boolean
    title?: string
    defaultPath?: string
    accept?: string[]
    extensions?: string[]
  }) => Promise<string | string[] | null>
  saveFilePicker: (opts?: { title?: string; defaultPath?: string }) => Promise<string | null>
  openLink: (url: string) => void
  getMicAccess: () => Promise<boolean>
  askMicAccess: () => Promise<boolean>
  startAsr: () => Promise<{ ok: boolean; error?: string }>
  feedAsrChunk: (chunk: ArrayBuffer) => Promise<void>
  finishAsr: (chunk?: ArrayBuffer) => Promise<void>
  onAsrResult: (cb: (event: AsrResultEvent) => void) => () => void
  openPath: (path: string, app?: string) => Promise<void>
  /** 设备当前网卡 MAC 地址(个人助手 WS init 帧用):非回环网卡,macOS 优先 en0;拿不到返回 null */
  getMacAddress: () => Promise<string | null>
  /** 设备当前网卡 IPv4 地址(个人助手 send 帧 ctx.ip 用):与 getMacAddress 同款网卡偏好;拿不到返回 null */
  getIpAddress: () => Promise<string | null>
  /**
   * fastui 预览(SPEC-DES-004):卡片只记产物,点击时当场给地址 —— 服务活着且应答就复用,
   * 否则当场挑端口起服务。产物名缺省用于老卡片(对话里只有一个工程时才能确定)。
   * 工程在哪由主进程按(工作区, 会话, 产物名)查(SPEC-DES-008 §3.7)。
   */
  fastuiPreviewOpen: (target: FastuiTarget) => Promise<FastuiOpenResult>
  /** 「重新编译」:结束当前服务并当场重起 */
  fastuiPreviewRestart: (target: FastuiTarget) => Promise<FastuiOpenResult>
  /**
   * 分享导入的工程在本机接手(octo-agent SPEC-DES-009):open / restart 返回 `needsPrepare` 时调。
   * 调 skill 脚本补环境、改写工程标记、建依赖链接;首装可能要几分钟。完成后再调 open。
   */
  fastuiPreviewPrepare: (
    target: FastuiTarget,
  ) => Promise<{ ok: true; adopted: boolean } | { ok: false; error: string; logTail?: string }>
  /** 这个(会话, 产物名)有没有 fastui 工程 —— 导出按钮与老卡片转换的判据,与预览同一个查找函数 */
  fastuiResolve: (
    target: FastuiTarget,
  ) => Promise<{ ok: true; projectDir: string; name: string } | { ok: false; error: string }>
  /** 文件属于哪个 fastui 工程(往上找工程标记,不出工作区)—— 指向工程内文件的卡片据此按工程打开预览,SPEC-DES-008 §3.8 */
  fastuiSourceSnapshot: (target: FastuiTarget) => Promise<Array<{
    name: string
    projectDir: string
    skill?: string
    created: number
    digest: string
    count: number
  }>>
  fastuiProjectOf: (
    target: FastuiTarget & { filePath: string },
  ) => Promise<{ ok: true; name: string; projectDir: string; skill?: string } | { ok: false }>
  /** fastui 导出代码包:调 skill 的 export-zip.mjs 打一个不含依赖的干净交付包,SPEC-DES-001 §8.6.2 */
  fastuiExportZip: (
    target: FastuiTarget,
  ) => Promise<{ ok: true; zipPath: string; bytes: number; fileCount: number } | { ok: false; error: string }>
  /** 在系统文件管理器中定位;文件不存在时返回 { ok: false, reason: "not-found" } 而非 throw */
  showItemInFolder: (path: string) => Promise<{ ok: boolean; reason?: "not-found" }>
  downloadResource: (url: string, destPath: string) => Promise<void>
  /** office「下载」:解析资源 URI 已落地的本地副本路径(不拉网络);命中且文件在→绝对路径,否则 null */
  resolveMaterializedPath: (namespace: string, baseDir?: string, sessionId?: string) => Promise<string | null>
  /** office「下载」:把本地副本原样拷到用户选定路径(fs.copyFile,走复制不读+写) */
  copyFileTo: (srcPath: string, destPath: string) => Promise<void>
  /** design-files 面板「上传」:把本地文件直接 fs.copyFile 进 .octo/<sessionId>/uploads/[subPath/],返回落地绝对路径 */
  copyFileToSessionUploads: (
    srcPath: string,
    baseDir: string,
    sessionId: string,
    subPath: string,
    filename: string,
  ) => Promise<string>
  /** 代码类型工作区(统一文件树):把本地文件拷进 <baseDir>/<relDir>/(项目相对目录,空串=项目根),返回落地绝对路径 */
  copyFileToProjectDir: (srcPath: string, baseDir: string, relDir: string, filename: string) => Promise<string>
  /** 代码类型工作区:内存 blob 直接写进 <baseDir>/<relDir>/(同 copyFileToProjectDir 落点),返回落地绝对路径 */
  writeFileToProjectDir: (buffer: ArrayBuffer, baseDir: string, relDir: string, filename: string) => Promise<string>
  gitCommand: (cwd: string, args: string[]) => Promise<{ ok: boolean; code: number; stdout: string; stderr: string }>
  downloadResourceToTemp: (
    url: string,
    namespace: string,
    filename: string,
    baseDir?: string,
    sessionId?: string,
  ) => Promise<string>
  /** SPEC-INS-014 v2(会话隔离):拷贝源文件进 <baseDir>/.octo/tmps/(预会话落地区,撞名加后缀);返回落地路径 */
  copyFileToWorktree: (srcPath: string, baseDir: string, filename: string) => Promise<string>
  /** copyFileToWorktree 的字节版:剪贴板内存 blob(截图等)无源路径,把字节写进同一落点;返回落地路径 */
  writeFileToWorktree: (buffer: ArrayBuffer, baseDir: string, filename: string) => Promise<string>
  /** SPEC-INS-014 §4.1.2(v2 新增):发送时把 .octo/tmps/ 里的附件 rename 进 <baseDir>/.octo/<sessionId>/uploads/ */
  movePendingUploadToSession: (srcPath: string, baseDir: string, sessionId: string) => Promise<string>
  /** Electron 32+ 取拖拽/选取 File 的真实本地路径(File.path 已移除,改用 webUtils.getPathForFile) */
  getPathForFile: (file: File) => string
  readClipboardImage: () => Promise<{ buffer: ArrayBuffer; width: number; height: number } | null>
  showNotification: (title: string, body?: string) => void
  getWindowFocused: () => Promise<boolean>
  setWindowFocus: () => Promise<void>
  showWindow: () => Promise<void>
  relaunch: () => void
  getZoomFactor: () => Promise<number>
  setZoomFactor: (factor: number) => Promise<void>
  setTitlebar: (theme: TitlebarTheme) => Promise<void>
  setTitlebarOverlayHidden: (hidden: boolean) => Promise<void>
  loadingWindowComplete: () => void
  runUpdater: (alertOnFail: boolean) => Promise<void>
  checkUpdate: () => Promise<{ updateAvailable: boolean; version?: string; releaseNotes?: string; forceUpdate?: boolean; failed?: boolean }>
  checkUpdateReadiness: () => Promise<{ ready: boolean; reason?: string }>
  installUpdate: () => Promise<UpdateIssue | undefined>
  onUpdateDownloadProgress: (callback: (progress: UpdateProgress) => void) => () => void
  onResume: (callback: () => void) => () => void
  onReopen: (callback: () => void) => () => void
  setBackgroundColor: (color: string) => Promise<void>
  startLogin: () => Promise<StartLoginResult>
  cancelLogin: () => Promise<boolean>
  onLoginOpened: (cb: (data: StartLoginResult) => void) => () => void
  onLoginSuccess: (cb: (data: {
    loginCode: string
    loginTimestamp: number
    uiplusToken: string
    cookie: string
    userInfo: LoginUserInfo
  }) => void) => () => void
  onLoginTimeout: (cb: (data: { message: string }) => void) => () => void
  onLoginPollError: (cb: (data: { message: string }) => void) => () => void
  onTokenExpired: (cb: (data: { message: string; previousToken: string }) => void) => () => void
  onTokenRefreshed: (cb: (data: { uiplusToken: string; previousToken: string }) => void) => () => void
  onLoginExpiring: (cb: (data: { message: string }) => void) => () => void
  stopTokenExpirationCheck: () => void
  checkAuthReady: () => Promise<AuthStartupState>
  // jk-j60099994-replace-with-types-2-start
  // jk-j60099994-replace-with-types-2-end
  getSkillsConfig: () => Promise<SkillsConfig>
  setSkillsConfig: (config: SkillsConfig) => Promise<void>
  /** 设置-MCP 页:写全局配置文件的 mcp 段(jsonc 保留注释,内置名单拒改);生效需随后 global.dispose */
  /** 可选:打包流水线的注入块可能已提供该实现,preload 侧按需兜底补齐 */
  mcpConfigWrite?: (input: McpConfigWriteInput) => Promise<void>
  getSkillConfig: () => Promise<SkillConfig>
  setSkillConfig: (config: SkillConfig) => Promise<void>
  getSkillContent: (skillName: string) => Promise<SkillContentResponse>
  addSkill: (sourcePath: string) => Promise<{ success: boolean; skillName?: string; error?: string }>
  ensureSkillConfig: () => Promise<void>
  openSkillFolder: () => Promise<void>
  // jk-j60099994-replace-with-60062650-preload-types-2-start
  getSkillsByUsage: (usage: string) => Promise<SkillConfigEntry[]>
  getSkillKeyByName: (skillName: string) => Promise<string | undefined>
  setDesignSystemSkillConfig: (skillName: string) => Promise<void>
  // jk-j60099994-replace-with-60062650-preload-types-2-end
  htmlToPdf: (html: string) => Promise<ArrayBuffer>
  writeFileBuffer: (path: string, buffer: ArrayBuffer) => Promise<void>
  /** save image to uploads dir, returns URL path like /history/sessionId/uploads/hash.ext */
  saveUploadImage: (buffer: ArrayBuffer, sessionId: string) => Promise<string>
  /** save image to <prototypeDir>/uploads, returns relative URL like uploads/hash.ext (iframe via local:// resolves it) */
  savePrototypeImage: (buffer: ArrayBuffer, dir: string) => Promise<string>
  getUploadsDir: () => Promise<string | null>
  setUploadsDir: (dir: string) => Promise<void>
  /** insight markdown 编辑器自动保存:覆盖写本地文本文件(主进程校验路径在 .octo/<sessionId>/{uploads,outputs}、旧 .octo/downloads 或临时目录下) */
  writeFile: (path: string, content: string) => Promise<void>
  readFileBuffer: (path: string, strict?: boolean) => Promise<ArrayBuffer | null>
  /** 大文件归档:只 stat 不读盘,返回文件大小与修改时间;非普通文件返回 null */
  statFile: (path: string) => Promise<{ size: number; mtimeMs: number } | null>
  /** 轻量存在性预检：只 stat 不读盘，仅当路径是存在的普通文件时返回 true(不存在/目录/无权限均为 false) */
  fileExists: (path: string) => Promise<boolean>
  /** 目录存在性预检：仅当路径是存在的目录时返回 true(与 fileExists 对称) */
  dirExists: (path: string) => Promise<boolean>
  deleteFile: (path: string, strict?: boolean) => Promise<void>
  /** 原子重命名（同文件系统内 fs.rename）。用于"写临时文件 → rename 到目标"原子落盘模式。 */
  renameFile: (srcPath: string, destPath: string) => Promise<void>
  writeClipboardText: (text: string) => Promise<void>
  capturePreviewRect: (rect: { x: number; y: number; width: number; height: number }) => Promise<string | null>
  capturePreviewPage: (opts: { pageJson: unknown; waitForMs?: number }) => Promise<string | null>
  tailwindToCss: (className: string) => Promise<Record<string, string>>
  cssToTailwind: (cssObject: Record<string, unknown>) => Promise<string>
  getPreviewDistDir: () => Promise<string>
  getPatternIndex: (category: string, theme?: string) => Promise<Record<string, unknown> | null>
  getPatternFile: (category: string, filename: string, theme?: string) => Promise<string | null>
  getPatternPreview: (category: string, filename: string, theme?: string) => Promise<string | null>
  getPatternAssets: (
    category: string,
    folderName: string,
    theme?: string,
  ) => Promise<{ filename: string; buffer: ArrayBuffer }[]>
  getDesignSystems: () => Promise<string[]>
  downloadHuiCode: (
    input: { planner: Record<string, unknown>; mergedA2UI: Record<string, unknown> }[],
    options?: { targetLib?: string },
  ) => Promise<{
    files: { path: string; content: string }[]
    manifest: {
      tree: { label: string; value: string; nodes?: string[]; children?: unknown[] }[]
      content: Record<string, string>
    }
  }>
  runPixsoBuild: (input: string) => Promise<string>
  getTopixsoDir: () => Promise<string>
  exportZip: (opts: {
    defaultName: string
    files?: { path: string; content: string }[]
    sourceDir?: string
    destFolder?: string
    sourceDirs?: { dir: string; destFolder: string }[]
    comment?: string
  }) => Promise<string | null>
  importZip: () => Promise<{ name: string; content: string }[] | null>
  codeToHtml: (opts: {
    url: string
    theme?: "light" | "dark"
    waitForMs?: number
  }) => Promise<{ html: string; resourceCount: number }>
  /**
   * 递归列目录(M9-27 起有白名单边界):只允许已授权工作区 / 应用数据目录 / 显式授权的产物目录,
   * 越权与符号链接逃逸以 LIST_DIRECTORY_DENIED 拒绝。
   * 旧形状:只返回 entries 数组(截断时渲染端 console.warn,但调用方拿不到信号)——
   * 新代码请用 listDirectoryDetailed。
   */
  listDirectory: (
    path: string,
    options?: {
      skipNodeModules?: boolean
      maxDepth?: number
      maxEntries?: number
      maxTotalSize?: number
    },
  ) => Promise<Array<{ path: string; type: "file" | "directory"; size?: number }>>
  /** 同上,但返回结构化结果(含截断信号)。 */
  listDirectoryDetailed: (
    path: string,
    options?: {
      skipNodeModules?: boolean
      maxDepth?: number
      maxEntries?: number
      maxTotalSize?: number
    },
  ) => Promise<ListDirectoryResult>
  /** 经原生目录选择框显式授权一个目录给 listDirectory(用户同意的唯一入口);取消返回 null */
  authorizeListRoot: () => Promise<string | null>
  /** D-SEC-6①(6-3):文件类 IPC 的显式授权通道 —— 主进程弹窗选目录,本次会话放行(不落盘);取消返回 null */
  authorizeFileRoot: () => Promise<string | null>
  // Pipeline API IPC bridge 类型定义
  pipelineRequest: (
    url: string,
    method: string,
    uiplusToken: string,
    body?: any,
    headers?: Record<string, string>,
    timeoutMs?: number,
  ) => Promise<any>
  getAssetsConfig: () => Promise<Record<string, unknown>>


  /** 读取已保存的 W3 代理账号与节点;密码不回传,hasPassword 表示已有存量,输入留空即沿用 */
  getProxyConfig: () => Promise<{
    account: string
    hasPassword: boolean
    proxyHost?: string
    proxyOptionId?: string
    noProxy?: string
  } | null>

  /** 配置 W3 代理: 测试连通性后写入 ~/.config/octo/proxy_config.json */
  configureProxy: (
    account: string,
    password: string,
    noProxy?: string,
    proxyHost?: string,
    proxyOptionId?: string,
  ) => Promise<{
    success: boolean
    curlUrl: string
    error?: string
  }>
  // jk-j60099994-replace-with-yjt-pixso-preload-types-1-start
  // jk-j60099994-replace-with-yjt-pixso-preload-types-1-end
}
