import type { Configuration } from "electron-builder"
import base from "./electron-builder.config"

// Build after electron-vite build --mode diagnostic. Keep the portable executable
// separate from signed release packaging, protocol handlers and update channels.
export default {
  ...base,
  appId: "ai.octo.desktop.diagnostics",
  productName: "Octo Agent Diagnostics",
  artifactName: "Octo-Agent-Diagnostics-x64.${ext}",
  directories: { ...base.directories, output: "dist/diagnostic" },
  extraMetadata: { version: "1.14.41-debug.1" },
  electronDist: process.env.OCTO_DIAGNOSTIC_ELECTRON_DIST,
  npmRebuild: false,
  publish: null,
  protocols: [],
  files: [
    "out/**/*",
    "resources/**/*",
    "!resources/plugin-sdk/**",
    "!resources/bin/**",
    "!**/*.map",
    "!**/node_modules/@lydell/node-pty-{darwin,linux}-*/**",
    "!**/node_modules/@parcel/watcher-{darwin,linux}-*/**",
    "!**/node_modules/@msgpackr-extract/msgpackr-extract-darwin-*/**",
  ],
  asarUnpack: ["node_modules/@lydell/node-pty-win32-x64/**", "node_modules/@parcel/watcher-win32-x64/**"],
  extraResources: [base.extraResources ?? []].flat().flatMap((item) => {
    if (typeof item === "string") return [item]
    if (item.from === "native/") return []
    if (item.from === "resources/bin") return [{ ...item, filter: ["rg-windows-x64.exe"] }]
    return [item]
  }),
  win: { icon: base.win?.icon, target: ["portable"], signAndEditExecutable: false },
} satisfies Configuration
