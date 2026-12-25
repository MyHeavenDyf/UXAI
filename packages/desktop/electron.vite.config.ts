import { sentryVitePlugin } from "@sentry/vite-plugin"
import { defineConfig } from "electron-vite"
import { loadEnv } from "vite"
import appPlugin from "@opencode-ai/app/vite"
import { octoMockPlugin } from "../app/mock/index.ts"
import { sharePagePlugin } from "../app/share-page-plugin.ts"
import * as fs from "node:fs/promises"
import { readFileSync } from "node:fs"

const OPENCODE_SERVER_DIST = "../opencode/dist/node"

// jk-j60099994-replace-with-electron-vite-config-1-start
// jk-j60099994-replace-with-electron-vite-config-1-end

export default defineConfig(({ mode, command }) => {
  const diagnostic = mode === "diagnostic"
  const nodePtyPkg = diagnostic ? "@lydell/node-pty-win32-x64" : `@lydell/node-pty-${process.platform}-${process.arch}`
  const debugFlag = { "import.meta.env.OCTO_DIAGNOSTIC": JSON.stringify(diagnostic ? "1" : "0") }
  const env = loadEnv(mode, process.cwd(), "")
  const modelsApiUrl = env.VITE_OCTO_MODELS_API_URL || loadEnv("prod", process.cwd(), "").VITE_OCTO_MODELS_API_URL
  const channel = (() => {
    const raw = env.OCTO_CHANNEL ?? process.env.OCTO_CHANNEL
    if (raw === "dev" || raw === "beta" || raw === "prod") return raw
    return "dev"
  })()
  const reportBase = (env.VITE_OCTO_REPORT_BASE_URL ?? "").trim()
  // 未配置只告警不拦截:外网构建本就没有该地址;服务端缺地址时事件保留 pending,配上地址的版本启动后补发。
  // 已配置则校验格式——误填完整接口路径是合法 URL,运行时不报错,只会静默发错地址,必须在构建期拦住。
  if (command === "build" && (channel === "beta" || channel === "prod")) {
    if (!reportBase) {
      console.warn(`[artifact] .env.${mode} 未配置 VITE_OCTO_REPORT_BASE_URL，产物打点将暂存本地、不会上报`)
    } else if (!URL.canParse(reportBase) || !["http:", "https:"].includes(new URL(reportBase).protocol)) {
      throw new Error(`[artifact] VITE_OCTO_REPORT_BASE_URL 不是有效的 HTTP(S) 服务根地址: ${reportBase}`)
    }
    if (/\/record\/logger\/(interaction|page)\/?$/.test(reportBase)) {
      throw new Error("[artifact] VITE_OCTO_REPORT_BASE_URL 应填服务根地址，不能包含 /record/logger/interaction 或 /page")
    }
  }

  // [octo:env] 以 .env.example 声明的业务变量(OCTO_*/VITE_*)为清单,逐个打印**实际生效值**
  // (loadEnv 结果,优先级 process.env > .env.<mode> > .env;未配置标 (未设置))。这样 dev/build 都能
  // 看到完整业务变量清单 + 各自当前值,直接确认"连 beta 还是 prod",不必猜哪个 .env 文件生效。
  // 以 .env.example 为单一真相源(新增变量自动纳入);只列业务变量,不打整个 process.env(系统变量 + 密钥)。
  const declaredKeys = (() => {
    try {
      return readFileSync(".env.example", "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#") && l.includes("="))
        .map((l) => l.slice(0, l.indexOf("=")).trim())
        .filter((k) => k.startsWith("OCTO_") || k.startsWith("VITE_"))
    } catch {
      // 读不到 .env.example 时回退:只列 env 里实际存在的 OCTO_/VITE_ 变量。
      return Object.keys(env)
        .filter((k) => k.startsWith("OCTO_") || k.startsWith("VITE_"))
        .sort()
    }
  })()
  const logOctoEnv = () => {
    // 多行 banner + 前后空行,dev 时即使被 electron 启动日志夹住也好辨认 / 好 grep(搜 octo:env)。
    const lines = [
      "",
      `[octo:env] ┌─ effective env  mode=${mode}  channel=${channel}  command=${command}  (${declaredKeys.length} keys)`,
      ...declaredKeys.map(
        (k) => `[octo:env] │  ${k}=${(k === "VITE_OCTO_MODELS_API_URL" ? modelsApiUrl : env[k]) || "(未设置)"}`,
      ),
      "[octo:env] └─ 值=process.env > .env.<mode> > .env 覆盖后的最终生效;清单来自 .env.example",
      "",
    ]
    console.log(lines.join("\n"))
  }
  // build:此刻打印即稳定可见。dev(serve):vite dev server 启动会 clearScreen 清屏,此处打会被刷掉,
  // 故 dev 改由下面 octoEnvDebugPlugin 在 server listening 之后补打,保证 run dev 也能看到。
  if (command === "build") logOctoEnv()
  const octoEnvDebugPlugin = {
    name: "octo:env-debug",
    apply: "serve" as const,
    configureServer(server: { httpServer: { once(e: string, cb: () => void): void } | null }) {
      // 延到下一个 tick,确保排在 vite 打印 server url(含 clearScreen)之后,不被清屏吞掉。
      server.httpServer?.once("listening", () => setTimeout(logOctoEnv, 0))
    },
  }

  const sentry =
    process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT
      ? sentryVitePlugin({
          authToken: process.env.SENTRY_AUTH_TOKEN,
          org: process.env.SENTRY_ORG,
          project: process.env.SENTRY_PROJECT,
          telemetry: false,
          release: {
            name: process.env.SENTRY_RELEASE ?? process.env.VITE_SENTRY_RELEASE,
          },
          sourcemaps: {
            assets: "./out/renderer/**",
            filesToDeleteAfterUpload: "./out/renderer/**/*.map",
          },
        })
      : false

  return {
    main: {
      define: {
        ...debugFlag,
        "import.meta.env.OCTO_CHANNEL": JSON.stringify(channel),
        // 渲染进程需要 VITE_OCTO_BASE_URL 判断是否走 IPC; main 进程 mock.ts/windows.ts 也读此值
        "import.meta.env.VITE_OCTO_BASE_URL": JSON.stringify(env.VITE_OCTO_BASE_URL ?? ""),
        "import.meta.env.VITE_OCTO_MODELS_API_URL": JSON.stringify(modelsApiUrl ?? ""),
        "import.meta.env.VITE_OCTO_LOGIN_REQUIRED": JSON.stringify(env.VITE_OCTO_LOGIN_REQUIRED ?? "false"),
        "import.meta.env.OCTO_AUTH_LOGIN_CODE_URL": JSON.stringify(env.OCTO_AUTH_LOGIN_CODE_URL ?? ""),
        "import.meta.env.OCTO_AUTH_LOGIN_STATUS_URL": JSON.stringify(env.OCTO_AUTH_LOGIN_STATUS_URL ?? ""),
        "import.meta.env.OCTO_AUTH_LOGIN_PAGE_URL": JSON.stringify(env.OCTO_AUTH_LOGIN_PAGE_URL ?? ""),
        "import.meta.env.OCTO_AUTH_TOKEN_EXPIRATION_URL": JSON.stringify(env.OCTO_AUTH_TOKEN_EXPIRATION_URL ?? ""),
        "import.meta.env.OCTO_AUTH_TOKEN_REFRESH_URL": JSON.stringify(env.OCTO_AUTH_TOKEN_REFRESH_URL ?? ""),
        // main 进程 mock.ts mockEnabled() 检查 import.meta.env.MOCK_API 判断是否启用 mock
        "import.meta.env.MOCK_API": JSON.stringify(env.MOCK_API ?? ""),
        // 内网知识库 base:独立变量(不复用 VITE_OCTO_BASE_URL,避免与渠道默认值耦合)。
        // 由 .env[.beta/.prod] 的 OCTO_KB_BASE_URL 提供,经 createSidecarEnv 注入 sidecar 供 knowledge_search 读。
        "import.meta.env.OCTO_KB_BASE_URL": JSON.stringify(env.OCTO_KB_BASE_URL ?? ""),
        // Insight uxr-tool MCP server 地址:由 .env[.beta/.prod] 的 OCTO_UXR_MCP_URL 提供,
        // 经 createSidecarEnv 注入 sidecar 供 builtin-mcp 读;留空则 sidecar 回落代码内默认 beta IP。
        "import.meta.env.OCTO_UXR_MCP_URL": JSON.stringify(env.OCTO_UXR_MCP_URL ?? ""),
        "import.meta.env.OCTO_SHARE_API_URL": JSON.stringify(env.OCTO_SHARE_API_URL ?? ""),
        "import.meta.env.OCTO_SHARE_PAGE_URL": JSON.stringify(env.OCTO_SHARE_PAGE_URL ?? ""),
        "import.meta.env.OCTO_PORTABLE_BLACKLIST_URL": JSON.stringify(env.OCTO_PORTABLE_BLACKLIST_URL ?? ""),
        // Insight 文件上传服务地址(SPEC-INS-015 按需上传):同 .env 里前端用的 VITE_OCTO_UPLOAD_ENDPOINT
        // 同一地址,经 createSidecarEnv 以 OCTO_UPLOAD_ENDPOINT 注入 sidecar,供 octo-upload-inject
        // 插件在模型调 MCP 时按需上传 S3(VITE_* 只有渲染进程读得到,sidecar 读不到 .env)。
        "import.meta.env.OCTO_UPLOAD_ENDPOINT": JSON.stringify(
          env.OCTO_UPLOAD_ENDPOINT ?? env.VITE_OCTO_UPLOAD_ENDPOINT ?? "",
        ),
        "import.meta.env.OCTO_REPORT_BASE_URL": JSON.stringify(reportBase),
        "import.meta.env.OCTO_ARTIFACT_SUCCESS": JSON.stringify(env.OCTO_ARTIFACT_SUCCESS || "http-2xx"),
        ...(diagnostic ? Object.fromEntries([
          "VITE_OCTO_BASE_URL", "VITE_OCTO_MODELS_API_URL", "VITE_OCTO_LOGIN_REQUIRED",
          "OCTO_AUTH_LOGIN_CODE_URL", "OCTO_AUTH_LOGIN_STATUS_URL", "OCTO_AUTH_LOGIN_PAGE_URL",
          "OCTO_AUTH_TOKEN_EXPIRATION_URL", "OCTO_AUTH_TOKEN_REFRESH_URL",
        ].map((key) => ["import.meta.env." + key, "process.env." + key])) : {}),
        // jk-j60099994-replace-with-60062650-electron-vite-config-2-start
        // jk-j60099994-replace-with-60062650-electron-vite-config-2-end
        // jk-j60099994-replace-with-dyf-bridge-vite-define-start
        // jk-j60099994-replace-with-dyf-bridge-vite-define-end
      },
      build: {
        sourcemap: diagnostic ? "hidden" : false,
        rollupOptions: {
          input: { index: "src/main/index.ts", sidecar: "src/main/sidecar.ts" },
        },
        externalizeDeps: { include: [nodePtyPkg], exclude: ["@opencode-ai/core"] },
      },
      plugins: [
        {
          name: "opencode:node-pty-narrower",
          enforce: "pre",
          resolveId(s) {
            if (s === "@lydell/node-pty") return nodePtyPkg
          },
        },
        {
          name: "opencode:virtual-server-module",
          enforce: "pre",
          resolveId(id) {
            if (id === "virtual:opencode-server") return this.resolve(`${OPENCODE_SERVER_DIST}/node.js`)
          },
        },
        {
          name: "opencode:copy-server-assets",
          async writeBundle() {
            for (const l of await fs.readdir(OPENCODE_SERVER_DIST)) {
              if (!l.endsWith(".wasm")) continue
              await fs.writeFile(`./out/main/chunks/${l}`, await fs.readFile(`${OPENCODE_SERVER_DIST}/${l}`))
            }
          },
        },
      ],
    },
    preload: {
      define: debugFlag,
      build: {
        rollupOptions: {
          input: { index: "src/preload/index.ts" },
          output: {
            format: "cjs",
            entryFileNames: "[name].js",
          },
        },
      },
    },
    renderer: {
      plugins: [appPlugin, octoMockPlugin(), sharePagePlugin(), sentry, octoEnvDebugPlugin],
      publicDir: "../../../app/public",
      root: "src/renderer",
      // 分享对话查看页(/design/agent/share/*.html)调用的 API 走 mock server(3456)做本地联调;
      // 生产部署后页面同源调真实后端,无需 proxy。
      server: {
        proxy: {
          "/main/rest.root/octoAgentServer/agentSession": {
            target: "http://localhost:3456",
            changeOrigin: true,
          },
          "/tool/designAgentPreview": {
            target: "http://localhost:3456",
            changeOrigin: true,
          },
        },
      },
      define: {
        "import.meta.env.VITE_OCTO_CHANNEL": JSON.stringify(channel),
        // 渲染进程 pipelineRequest.ts 读此值: 有值时走 IPC 调真实接口, 空值时走浏览器 fetch(外网 mock)
        "import.meta.env.VITE_OCTO_BASE_URL": JSON.stringify(env.VITE_OCTO_BASE_URL ?? ""),
        "import.meta.env.VITE_OCTO_MODELS_API_URL": JSON.stringify(modelsApiUrl ?? ""),
        "import.meta.env.VITE_OCTO_AUTH_AVATAR_BASE_URL": JSON.stringify(env.VITE_OCTO_AUTH_AVATAR_BASE_URL ?? ""),
        "import.meta.env.VITE_OCTO_LOGIN_REQUIRED": JSON.stringify(env.VITE_OCTO_LOGIN_REQUIRED ?? "false"),
        ...(diagnostic ? {
          "import.meta.env.VITE_OCTO_LOGIN_REQUIRED": "window.api.diagnosticConfig.login",
          "import.meta.env.VITE_OCTO_MODELS_API_URL": "window.api.diagnosticConfig.models",
          "import.meta.env.VITE_OCTO_BASE_URL": "window.api.diagnosticConfig.base",
        } : {}),
        // jk-j60099994-replace-with-electron-vite-config-2-start
        // jk-j60099994-replace-with-electron-vite-config-2-end
        // jk-j60099994-replace-with-60062650-electron-vite-config-1-start
        // jk-j60099994-replace-with-60062650-electron-vite-config-1-end
      },
      build: {
        sourcemap: true,
        rollupOptions: {
          input: {
            main: "src/renderer/index.html",
            loading: "src/renderer/loading.html",
          },
        },
      },
    },
  }
})
