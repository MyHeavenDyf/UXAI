# D-SEC-1① / D-SEC-3② / D-SEC-4①+② 落地后的**受影响面清单**（第一百三十二批）

来源：子代理 `sec-win` 实测与静态核对（desktop **285 pass / 0 fail / 706 expect / 28 文件**、typecheck 0；
app **2054 pass / 278 fail / 3 errors**、fail 未增加、typecheck 0）。**GUI 实机回归全部未做**（本环境无 GUI）。

| # | 面 | 现状判断 | 验证方式 |
| --- | --- | --- | --- |
| **A** | renderer → `VITE_OCTO_BASE_URL`（`*.hdesign.huawei.com`）：pipeline / dialog-archive / asset-upload / archive-utils / asset-library / insight archive-flow | **在鉴权模式内 → 仍回显 `oc://renderer` → 保持可用**（这些 fetch 未带 credentials，不需要 ACAC） | 静态 + 单测；**GUI 未验** |
| **B** | renderer → `VITE_OCTO_REPORT_BASE_URL`（`beta.ucd.huawei.com`，埋点 `utils/tracker.ts`） | **不在鉴权模式 → 改动后跨域 POST（预检）会被 CORS 拦**；改动前靠会话级 `ACAO:*` 通过。失败被 try/catch 吞掉 → **埋点静默丢失**，无用户可见损坏 | **需 GUI 回归**；修复属产品/安全口径（服务端加 CORS 或纳入 `OCTO_AUTH_INJECT_URLS`），**本次未做** |
| **C** | renderer → `VITE_OCTO_UPLOAD_ENDPOINT`（make 页 S3 上传） | 域未知，**可能不在模式内 → 上传可能失败** | **需 GUI 回归** |
| **D** | renderer → 本地 opencode 服务（127.0.0.1） | 服务端 `isAllowedCorsOrigin` 已放行 `oc://renderer`（`packages/opencode/src/server/cors.ts:15`）→ **不依赖会话级注入** | 静态核对 |
| **E** | renderer → `local://`（insight `archive-utils.ts:38`、`file-manager/index.tsx:77` 的 `fetch(local://).blob()`） | 现在只对 `oc://renderer` 回显 → **保持可用**；其它 origin（local:// 文档跨 host、沙箱 iframe 的 `null`）不再可读 | 单测 + 静态 |
| **F** | **预览 iframe（local:// 文档）** | 宽松沙箱（自家 AI）：`webSecurity` 恢复后 iframe 内 `fetch/XHR`（CDN 字体/JSON、其它 local:// 路径）需对方 CORS，`<script>/<img>/<link>` 不受影响；**严格沙箱（导入/外链/3D local://）= 不透明 origin → 任何 fetch/XHR 都要 CORS，而 `local:` 响应已不再回 `ACAO:*` → 预览内 `fetch('local://…')`（3D 相对资源、resource-collector 等）会被拦** | **最可能的回归点，必须 GUI 回归** |
| **G** | 其它无 sandbox 的 iframe | **未改**（超出「原型预览」范围或需产品确认）：`pdf-renderer.tsx:11`、`insight/components/result-viewer/index.tsx:449`、`assets-content/product-assets.tsx:32`、`addon-menu/library-dialog.tsx:425,438`、`asset-upload-dialog.tsx:104`、`pattern/modules/preview/index.tsx:661` | 登记待裁决 |
| **H** | token 写回 `writeLocalStorageAuth` | 收紧到鉴权 URL；**若登录 token 由模式外域下发会丢失** → 登录链路需 GUI 回归 | 静态 |
| **I** | mock 默认关闭 | `/pipeline/rest.root/workflow/*`（域/产品/搜索/置顶/版本）默认回源；外网连不到内网时列表会空/报错（此前是假数据） | 行为变更，已在 `.env.example` 标注 |
| **J** | `webviewTag` 关闭 | 全仓无 `<webview>` 使用 → 无影响 | grep |
| **K** | 残留风险 | AI 产出的 `link-file-*` 卡片指向**任意本地路径**时仍走宽松沙箱（按 ②「自家 AI 未分享」口径）；完成 ①（`OWN_AI_SANDBOX` → 严格）即可闭合 | 登记 |

## 需用户裁决（新）

| 编号 | 问题 | 建议 |
| --- | --- | --- |
| **D-SEC-1-1** | 收紧 CORS 后，**非鉴权域**的跨域请求怎么办？① 埋点（`beta.ucd.huawei.com`，失败静默）② S3 上传（`VITE_OCTO_UPLOAD_ENDPOINT`，**失败会坏功能**） | **上传：必须纳入 `OCTO_AUTH_INJECT_URLS`（或服务端加 CORS）**；埋点：**① 临时纳入 + ② 长期服务端加 CORS**。当前实现下**上传有功能风险** |
| **D-SEC-4-1** | 其它**无 sandbox 的 iframe**（面 G：pdf / insight result-viewer / product-assets / library-dialog ×2 / asset-upload-dialog / pattern preview）是否一并加严格沙箱 | **① 一并加**（与预览同口径）；② 维持现状并登记 |
| **D-SEC-4-2** | 是否完成 **①（一律严格）**——把 `OWN_AI_SANDBOX` 也换成严格值（闭合残留 K） | **待 GUI 回归 F 通过后再做**（F 是最可能回归点） |
