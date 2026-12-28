import { execFile } from "node:child_process"
import path from "node:path"
import { Arch } from "electron-builder"
import { cpSync, copyFileSync, existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import type { Configuration } from "electron-builder"
import { releaseNotes } from "./scripts/release-notes"

const execFileAsync = promisify(execFile)
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const signScript = path.join(rootDir, "script", "sign-windows.ps1")

async function signWindows(configuration: { path: string }) {
  if (process.platform !== "win32") return
  if (process.env.GITHUB_ACTIONS !== "true") return

  await execFileAsync(
    "pwsh",
    ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", signScript, configuration.path],
    { cwd: rootDir },
  )
}

// 渠道在文件顶部解析,图标全部取自 git 已提交的 icons/<channel>/(任何能拉到代码的
// 构建机都必然有),不再依赖 gitignore 的生成目录 resources/icons——那需要构建机
// 先跑 copy-icons,链路一断图标就静默缺失(dock 深浅切换失效的根因)。
// 变量名刻意用 iconChannel 不用 channel:构建机基座分支在文件底部 getConfig 一带
// 有本地补丁,历史合并曾保留旧版底部的 const channel 块,与本块撞名导致
// "Identifier 'channel' has already been declared" 打包失败。错开命名后,即使合并
// 再保留旧块也能解析(旧块 getConfig 的 switch 读同一环境变量,行为一致)。
const iconChannel = (() => {
  const raw = process.env.OCTO_CHANNEL
  if (raw === "dev" || raw === "beta" || raw === "prod") return raw
  return "dev"
})()

const getBase = (): Configuration => ({
  // jk-j60099994-replace-with-electron-builder-config-2-start
  artifactName: "octo-desktop-${os}-${arch}.${ext}",
  // jk-j60099994-replace-with-electron-builder-config-2-end
  directories: {
    output: "dist",
    buildResources: "resources",
  },
  // The 840 MB DSH closure is copied after packing: electron-builder's file
  // matcher drops `node_modules` from `extraResources`, and keeping it out of
  // the asar avoids a second copy (sixth review P0-02).
  afterPack: async (context) => {
    const desktop = path.dirname(fileURLToPath(import.meta.url))
    const runtime = path.join(desktop, "runtime")
    if (!existsSync(path.join(runtime, "dsh"))) {
      throw new Error(`DSH runtime resources are missing at ${runtime}; run scripts/stage-runtime-resources.ts`)
    }
    // The staged Node binary and DSH closure are built for one architecture.
    // Packaging them into another target produces an app that fails with
    // "exec format error" at runtime (ninth review P1-35).
    const manifest = JSON.parse(readFileSync(path.join(runtime, "runtime-manifest.json"), "utf8")) as {
      arch?: string
      platform?: string
    }
    // electron-builder hands `context.arch` as its numeric `Arch` enum
    // (ia32=0, x64=1, armv7l=2, arm64=3, universal=4) while the manifest stores
    // `process.arch` as a string, so the two were never equal and every
    // package failed this guard (M6).
    const targetArch = Arch[context.arch]
    if (manifest.arch !== targetArch) {
      throw new Error(
        `runtime resources are for ${manifest.arch} but this package targets ${targetArch}; ` +
          `stage them on a ${targetArch} host (OCTO_NODE_BIN / OCTO_DSH_SOURCE) before packaging`,
      )
    }
    // The same holds for the operating system (M8 B-07): a Mach-O Node inside a
    // Windows package passes an arch check and fails with "exec format error".
    if (manifest.platform !== undefined && manifest.platform !== context.electronPlatformName) {
      throw new Error(
        `runtime resources are for ${manifest.platform} but this package targets ${context.electronPlatformName}; ` +
          `stage them on a ${context.electronPlatformName} host (OCTO_NODE_BIN / OCTO_DSH_SOURCE) before packaging`,
      )
    }
    const resources =
      process.platform === "darwin"
        ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources")
        : path.join(context.appOutDir, "resources")
    for (const dir of ["dsh", "node", "licenses"]) {
      cpSync(path.join(runtime, dir), path.join(resources, dir), { recursive: true, verbatimSymlinks: true })
    }
    copyFileSync(path.join(runtime, "runtime-manifest.json"), path.join(resources, "runtime-manifest.json"))
    for (const name of ["THIRD_PARTY_NOTICES.md", "THIRD_PARTY_PACKAGES.md"]) {
      copyFileSync(path.join(runtime, name), path.join(resources, name))
    }
    console.log(`[electron-builder] copied DSH/Node runtime into ${path.join(resources, "dsh")}`)
  },
  releaseInfo: { releaseNotes },
  // jk-j60099994-replace-with-dyf-bridge-builder-files-start
  // resources/plugin-sdk 排除出 asar：它经 extraResources 单独放入安装目录 resources/plugin-sdk，
  // 若不排除会双份打包（rg 二进制的老问题）。
  // The DSH/Node runtime tree lives in `runtime/` (copied by afterPack), not in
  // `resources/`, so it needs no exclude here.
  files: [
    "out/**/*",
    "resources/**/*",
    "!resources/plugin-sdk/**",
  ],
  // jk-j60099994-replace-with-dyf-bridge-builder-files-end
  extraResources: [
    {
      from: "native/",
      to: "native/",
      filter: ["index.js", "index.d.ts", "build/Release/mac_window.node", "swift-build/**"],
    },
    {
      from: "../opencode/dist/node/skills.json",
      to: "skills.json",
    },
    {
      from: "../opencode/dist/node/skill",
      to: "skills",
    },
    {
      from: "../opencode/dist/node/prototype",
      to: "prototype",
    },
    {
      from: "../opencode/dist/node/runtime-plugins",
      to: "runtime-plugins",
      filter: ["**/*"],
    },
    {
      from: "resources/bin",
      to: "bin",
      filter: ["**/*"],
    },
    {
      from: "resources/plugin-sdk",
      to: "plugin-sdk",
      filter: ["**/*"],
    },
    {
      from: "../previewdist",
      to: "previewdist",
      filter: ["**/*"],
    },
    {
      from: "src/excode/templates",
      to: "hui-templates",
      filter: ["**/*"],
    },
    // icons 必须落在 asar 外的 Contents/Resources/icons：运行时 iconsDir() 在打包态
    // 读 process.resourcesPath/icons。来源是已提交的 icons/<channel>/,不依赖构建机生成。
    {
      from: `icons/${iconChannel}`,
      to: "icons",
      filter: ["**/*"],
    },
    // jk-j60099994-replace-with-dyf-bridge-builder-extra-start
    // jk-j60099994-replace-with-dyf-bridge-builder-extra-end
  ],
  mac: {
    category: "public.app-category.developer-tools",
    icon: `icons/${iconChannel}/icon.icns`,
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: "resources/entitlements.plist",
    entitlementsInherit: "resources/entitlements.plist",
    notarize: true,
    extendInfo: {
      NSMicrophoneUsageDescription: "听写功能需要访问您的麦克风",
      NSDesktopFolderUsageDescription: "需要访问桌面上的工作区文件",
      NSDocumentsFolderUsageDescription: "需要访问文稿中的工作区文件",
      NSDownloadsFolderUsageDescription: "需要访问下载文件夹中的工作区文件",
    },
    target: ["dmg", "zip"],
  },
  dmg: {
    sign: true,
  },
  protocols: {
    name: "Octo Agent",
    schemes: ["octo-agent"],
  },
  win: {
    icon: `icons/${iconChannel}/icon.ico`,
    signtoolOptions: {
      sign: signWindows,
    },
    target: ["nsis"],
    verifyUpdateCodeSignature: false,
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    installerIcon: `icons/${iconChannel}/icon.ico`,
    installerHeaderIcon: `icons/${iconChannel}/icon.ico`,
    shortcutName: "Octo Agent",
    uninstallDisplayName: "Octo Agent",
    guid: "cf72eba9-3682-4bca-bf7b-6c8053afd856",
  },
  linux: {
    icon: `icons/${iconChannel}`,
    category: "Development",
    target: ["AppImage", "deb", "rpm"],
  },
})

// jk-j60099994-replace-with-electron-builder-config-1-start
function getConfig() {
  const base = getBase()

  switch (iconChannel) {
    case "dev": {
      return {
        ...base,
        appId: "ai.octo.desktop.dev",
        productName: "Octo Agent Dev",
        rpm: { packageName: "opencode-dev" },
      }
    }
    case "beta": {
      return {
        ...base,
        appId: "com.huawei.octoagent.beta",
        productName: "Octo Agent Beta",
        protocols: { name: "Octo Agent Beta", schemes: ["oc", "octo-agent-beta"] },
        publish: { provider: "github", owner: "anomalyco", repo: "opencode-beta", channel: "latest" },
        rpm: { packageName: "octo-agent-beta" },
      }
    }
    case "prod": {
      return {
        ...base,
        appId: "ai.octo.desktop",
        productName: "Octo Agent",
        protocols: { name: "Octo Agent", schemes: ["octo-agent"] },
        publish: { provider: "github", owner: "anomalyco", repo: "octo-agent", channel: "latest" },
        rpm: { packageName: "opencode" },
      }
    }
  }
}
// jk-j60099994-replace-with-electron-builder-config-1-end

export default getConfig()
