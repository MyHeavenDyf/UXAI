# M11-0-4 R-163 残留 + R-159 残留

- 日期：2026-12-19（第一百四十一批）
- 决定：D-SEC-6-6=①（list-directory 纳入当前工作区根）、D-SEC-4-1=①（7 处 iframe 严格沙箱）、D-SEC-4-2 待 GUI 回归 F 后执行

## R-163 残留（desktop）

| 处理器 | 修复 |
| --- | --- |
| `list-directory` | 根清单加入 `currentWorkspaceRoots()`，与文件 IPC 口径一致（D-SEC-6-6） |
| `export-zip` | `sourceDir`/`sourceDirs[].dir` 先过 `authorizeIpcPath`；`files[].path`/`destFolder` 经 `assertSafeZipEntry/Folder` 拒绝绝对路径与 `..`（zip-slip），且校验在创建输出文件之前 |
| `html-to-pdf` | 隐藏窗口 `webPreferences` 显式 `sandbox: true`、`nodeIntegration: false`、`contextIsolation: true`、`webSecurity: true`；`setWindowOpenHandler` 拒绝新窗口、`will-navigate` 阻止导航；`try/finally` 保证销毁 |
| `run-pixso-build` | 输入必须是长度 ≤ 20,000,000 的字符串且为合法 JSON；否则在导入外部脚本前拒绝（残余：外部脚本行为未知，已登记在 R-163） |

## R-159 残留（app）

- 7 处无 sandbox iframe 全部加 `sandbox={STRICT_SANDBOX}`（`allow-scripts`，无 `allow-same-origin`）：
  `pdf-renderer.tsx`、insight `result-viewer/index.tsx`、`product-assets.tsx`、`library-dialog.tsx` ×2、`asset-upload-dialog.tsx`、`pattern/modules/preview/index.tsx`。
- `preview-sandbox.test.ts` 新增源级断言（D-SEC-4-1）。
- **未做**：`OWN_AI_SANDBOX` 严格化（D-SEC-4-2：按决定待 GUI 回归 F 通过后执行）。

## 测试

- desktop harness：`src/main/ipc-file-security.test.ts` → **53 pass / 0 fail**（新增 D1/Z1–Z3/H1/X1–X2；修复前 6 项红）。
- app：`octoapp/pages/make/components/result-viewer/preview-sandbox.test.ts` → **6 pass / 0 fail**。
- typecheck：desktop exit 0、app exit 0。
- desktop 全量：**331 pass / 0 fail**（M11-0-3 后重跑；见下轮记录）。

## 遗留

- GUI 预览/导出/PDF 回归（M11-0-14）。
- `OWN_AI_SANDBOX` 严格化（GUI F 后）。
