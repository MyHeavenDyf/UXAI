# R-159 / D-SEC-4：原型预览 iframe 的 sandbox 同时开启 `allow-same-origin` 与 `allow-scripts`

- 日期：2026-12-18（第四十一批）　执行者：lead（**只读盘点 + 探针，未改代码**）
- 触发：桌面端扫描（R-155…R-158）之后，接着扫 `packages/app` 的 HTML 注入汇点与 iframe 沙箱。

## 1. 证据

### 1.1 沙箱配置（实读）

`packages/app/octoapp/pages/make/components/result-viewer/html-renderer.tsx:1434-1441`：

```ts
const iframeSandbox = () => {
  // Keep desktop 3D previews isolated while loading their relative assets through local://.
  if (props.subtype === '3d' && !props.scene3dEditing && shouldUseLocalUrl()) return "allow-scripts"
  return shouldUseExternalUrl()
    ? "allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
    : "allow-same-origin allow-scripts"
}
```

- **除「3D 且非编辑态且走 local://」外，所有预览 iframe 都是 `allow-same-origin allow-scripts`**；
- 走外链时还额外允许 `allow-popups-to-escape-sandbox`；
- `draw-overlay.tsx:192-193` 里已有对 `allow-same-origin` 的判断逻辑，说明代码库知道这个组合的敏感性；
- 同目录 `preview-pane.tsx:155,171` 用的是**仅** `sandbox="allow-scripts"`（正确做法），可见两处口径不一致。

### 1.2 为什么这个组合危险

`allow-same-origin` + `allow-scripts` 是**沙箱逃逸的经典组合**：被框住的内容与父文档**同源**且**可执行脚本**，
因此可以访问 `window.parent`（DOM、模块状态、`localStorage`，以及 preload 通过 `contextBridge` 暴露的 `window.api`）。

### 1.3 具体攻击链（与本会话已登记的风险串联）

1. 预览内容来源包含**非自家可信**内容：AI 生成的原型 HTML、以及**分享导入**（`preload/types.ts` 注释提到「分享导入未接手」等路径）；
2. 预览 iframe（同源 + 可脚本）执行 `window.parent.api.awaitInitialization()` → 拿到 **`{ url, username, password }`**
   （`preload/types.ts:8-13` `ServerReadyData`；`desktop/src/main/index.ts:470-474` 解析）；
3. 凭据可调用本地 opencode 服务——而 **R-157** 表明桌面端本地服务**实际不鉴权**（密码未接到 `AuthMiddleware`），
   即便按 D-SEC-2 修好，步骤 2 拿到的也是**真实密码**；
4. 本地服务包含 **PTY ticket 签发**（`routes/instance/pty.ts:221-222`）→ **在用户机器上开 shell**；
5. 叠加 **R-156**（主窗口 `webSecurity: false`）后，窗口内跨域读取能力进一步放大。

⇒ 「预览一段不可信 HTML」在最坏情况下等价于「交出本机 shell」。

### 1.4 同源信任假设的旁证

`pages/make/utils/prototype-utils/a2ui.ts:85` 在**宿主渲染进程**里 `new Function("return (" + raw + ")")()` 解析 `data.js`，
注释理由是「data.js 本就被 iframe 当 `<script>` 执行，同信任级；仅自家 AI 生成、不导入第三方」——
在当前沙箱配置下该前提本身就是问题（宿主执行比沙箱内执行权限更高），且「不导入第三方」与分享导入路径矛盾。

## 2. 已复核为**安全**的项（避免重复排查）

- `components/session-share-preview-utils.ts` 的 `previewMarkdown`：`renderer.html = () => ""`（**丢弃所有原始 HTML**）、
  `renderer.image` 转义、`renderer.link` 只输出文本；探针实测：
  `text <img src=x onerror="alert(1)"> more` → `"<p>text  more</p>\n"`；
  `[click](javascript:alert(1))` → `"<p>click</p>\n"`；行内代码 → `&lt;img …&gt;`（已转义）→ **无 XSS**。
- `pages/make/utils/code-highlight.ts` 的 `highlightCode`：无语法时 `escapeHtml`，有语法时交给 Prism（内容被转义）→ **安全**。
- `preview-pane.tsx:155,171` 的 `sandbox="allow-scripts"`（无 `allow-same-origin`）→ **正确**。

## 3. 处置建议（**未实施**，登记 D-SEC-4）

| 选项 | 内容 | 代价 |
| --- | --- | --- |
| ① | 预览 iframe **一律** `allow-scripts`（去掉 `allow-same-origin`），需要与父文档通信的能力改走 `postMessage` | 预览内容若依赖同源访问（读父文档、`local://` 资源）会失效，需逐项改造 |
| ② | 按来源分级：**自家 AI 生成且未分享**保留宽松沙箱；**分享/导入/外链**内容用严格沙箱 | 需要可靠的内容来源标记 |
| ③ | 维持现状，书面确认「预览内容全部可信」 | 风险自担 |

**建议 ①（长期）+ ②（过渡）**；无论选哪个，**D-SEC-2（本地服务鉴权）都应先落地**——它把第 3 步的收益从「shell」降级为「需要真实凭据」。

## 4. 状态

- 登记 **R-159**（高）与决策点 **D-SEC-4**；**本轮未改代码**（无 GUI 回归环境；沙箱收紧会影响预览功能，需产品确认内容来源模型）。

---

## 5. 完整 iframe 沙箱清单（第四十二批补全）

对 `packages/app/octoapp` 全量枚举 `sandbox=` 与 `<iframe`：

| 位置 | sandbox | src / 内容 | 判定 |
| --- | --- | --- | --- |
| `insight/components/result-viewer/html-renderer.tsx:82` | `allow-scripts` | srcdoc | ✅ |
| `make/components/design-files/preview-pane.tsx:155,171` | `allow-scripts` | srcdoc | ✅ |
| `make/components/result-viewer/diagram-renderer.tsx:112` | `allow-scripts` | srcdoc | ✅ |
| `make/components/result-viewer/deck-renderer.tsx:23` | `allow-scripts` | srcdoc | ✅ |
| `make/components/result-viewer/react-component-renderer.tsx:237` | `allow-scripts` | srcdoc | ✅ |
| `make/components/addon-menu/index.tsx:934`、`mention-popover/index.tsx:1098` | `allow-scripts` | srcdoc | ✅ |
| `make/components/result-viewer/svg-renderer.tsx:47` | `""`（最严） | srcdoc | ✅ |
| **`make/components/result-viewer/html-renderer.tsx:2392,2412`** | **动态 `iframeSandbox()`（`allow-same-origin allow-scripts`…）** | srcdoc / 外链 | ❌ **R-159** |
| **`make/components/result-viewer/index.tsx:895`** | **无 sandbox** | `pathToLocalUrl(tab.filePath)`（**local://**） | ❌ **无沙箱的本地内容**（比 R-159 更宽） |
| **`make/components/result-viewer/index.tsx:915`** | **无 sandbox** | 远端 `https?://` 或本地路径 | ❌ |
| **`make/components/result-viewer/pdf-renderer.tsx:11`** | **无 sandbox** | `resolveMediaUrl(...)`（PDF） | ⚠️ 风险较低但同样无隔离 |
| **`insight/components/result-viewer/index.tsx:449`** | **无 sandbox** | `mediaSrc()`（媒体） | ⚠️ |
| **`components/assets-content/product-assets.tsx:32`** | **无 sandbox** | `embedUrl()`（远端嵌入） | ⚠️ 远端跨源；叠加 R-156（`webSecurity: false`）后父文档可读 |

**结论**：沙箱姿态**不一致**——多数渲染器已用 `allow-scripts`（正确），但 `html-renderer` 动态放宽（R-159），
另有 **5 处 iframe 完全没有 sandbox**（其中 `index.tsx:895` 直接加载 **local://** 本地内容）。
在 R-156（`webSecurity: false`）未解决之前，这些无沙箱 iframe 的实际隔离能力接近于零。

**补充**：`webviewTag: true`（`windows.ts:192,301`）而 app 内**没有任何 `<webview>` 使用** → 属不必要的攻击面，
可随 D-SEC-1 选项②一并关闭。
