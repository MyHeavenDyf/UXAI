# M11-C-5 / M10-G 交付与验收中心（DONE）

- 日期：2026-12-21（第二百七十一批）
- 状态：**DONE（第三百六十一批）** — G-1 文件/原型/图片/源码包/ZIP 与版本、G-2 静态+沙箱渲染 UI 检查、G-3 人工签收/历史/版本隔离、G-4 统一处置中心均已落地；AT-10 达成。
- 代码：`4b766469c`、`b88f99fc7`（result.files 文件列表）、`99f2e1daa`（成功步骤人工签收）、`3304f59c8`（签收表单 approve/reject + 说明）、`f8625e2f6`（结果文件下载）、`3b8be9ef3`（下载前文件存在校验 / R-169）、`fe2433476`（HTML/图片预览）、`f4ea44e6f`（全部结果打包 ZIP 下载）、`d18b0da32`（静态 UI 一致性检查）、`3b0a1864d`（签收记录文件版本）、`b265cb40a`（当前版本变化标记）、`e04b45a6b`（历史验收记录）、`37d4e71b7`（历史验收文件变化标记）、`68724a086`（重新签收）、`9e300f3ad`（Agent/尝试归属）、`41849e462`（静态 UI 检查扩展）、`4f26f8d33`（逐输入标签校验）、`16d1e5a65`（沙箱渲染 DOM 检查）、`e3ebc70d7`（交付类型分类）、`ac41b595a`（ZIP manifest）、`b1e1c1f4b`（源码包下载）、`42ba01b4d`（签收时间）
- 范围：`packages/app/octoapp/components/agent-task-center/{agent-deliverables,agent-instances-entry}.tsx`、`text.ts`、`i18n/{en,zh}.ts`

## 已完成（首片）

- `AgentDeliverables` 展示真实产品计划步骤的：
  - `result`（如文件列表/结果对象）；
  - 验收结论（passed/failed、kind、detail、command）；
  - `evidence`/`evidenceId`；
  - 人工签收人 `approver`；
  - lastError。
- `step.result.files` 中的字符串文件路径单独列为交付文件；每条文件可下载（`/file/content` 读取，文本/二进制均走认证客户端），下载前校验父目录存在同名 file 节点，缺失时显示错误且不产生 0 字节文件。
- HTML/图片结果文件提供内联预览：HTML 走 `sandbox="allow-scripts"` 的 srcdoc iframe，图片按 base64/text 内联 `img`；预览失败显示错误、可关闭（`fe2433476`）。
- 全部结果文件可打包 ZIP 下载：通过认证 fileFor 读取每个文件，按原始相对路径写入 ZIP，文件名取计划标题；缺失/错误复用可见下载错误（`f4ea44e6f`）。
- 静态 UI 检查首片：对交付 HTML 做确定性检查（viewport、样式表、图片 alt、doctype、h1、hover、focus、表单标签）；Deliverables 按设计/功能/交互分类列出通过与未通过项；这是静态 HTML 检查，不是设计系统比对或浏览器渲染验收（`d18b0da32`）。
- 签收文件版本首片：人工签收前计算每个结果文件的 SHA-256 前缀（前 8 字节）并随 Verification.files 保存；Hono/HttpApi approve payload 接受 files；Deliverables 显示已签收文件及版本（`3b0a1864d`）。
- 版本变化标记：Deliverables 可重新读取当前结果文件并计算同口径版本；已签收文件行显示当前版本，若与签收版本不同则标 Changed/版本已变化；签收与 Check versions 都刷新当前版本，错误可见。尚未做同一步骤多版本证据隔离/历史（`b265cb40a`）。
- 历史验收记录：再次签收时把被替换的 Verification 移入 verificationHistory（保留 approver/detail/files），当前 verdict 独立；Deliverables 显示历史验收记录及其文件版本；旧签收证据不被覆盖（`e04b45a6b`）。
- 历史文件变化标记：历史验收记录中的文件也显示当前版本并在内容变化时标 Changed，避免把旧签收误当当前验收（`37d4e71b7`）。
- 签收时间：当前 Verification 与历史验收记录显示真实时间戳，manifest 的 verification 也带 at（`42ba01b4d`）。
- 源码包：新增 Download source，ZIP 只包含非归档的 source/prototype/image 文件，并使用过滤后的 manifest；Download all 仍包含全部结果文件（`b1e1c1f4b`）。
- ZIP manifest：Download all 的 ZIP 额外包含 `manifest.json`，记录 plan/step/agent/attempt、文件类型与签收版本；当前/旧 verdict 信息不改变现签收（`ac41b595a`）。
- 交付类型：结果文件标为 prototype/image/ZIP-source/source/file；HTML 为原型、图片为 image、zip 为 ZIP/源码包、源码扩展名为 source（`e3ebc70d7`）。
- GUI 走查（第三百五十一批）：用完整原型 HTML 在 Deliverables 点 Check UI，design/functional/interaction 共 17 项全部通过，包含 Rendered heading/body/control names/Horizontal overflow；见 `m11c-render-ui-checks.png` 与 walkthrough §22。
- 渲染 DOM 检查：用 sandboxed、无脚本的 srcdoc iframe 渲染结果 HTML，检查渲染正文、可访问名称（controls）、横向溢出与 h1 可见性，并与静态检查合并；新增检查项 i18n（`16d1e5a65`）。
- 逐输入标签校验：修正“文档中任一 label 即视为所有输入已标记”的误判；每个 input 必须是 aria-label/aria-labelledby、按 id 对应的 label[for]、或包裹在 label 内（`4f26f8d33`）。
- 静态 UI 检查扩展：新增 html lang、title、重复 id、button type、prefers-reduced-motion 检查，继续按 design/functional/interaction 逐项列出 pass/fail（`41849e462`）。
- 交付归属：每个交付步骤显示对应 Agent 与最近一次尝试序号（无 attemptHistory 时显示 attempts/max），当前 Agent/步骤/尝试关联可见（`9e300f3ad`）。
- 重新签收：已成功且有当前 verdict 的步骤显示 Re-sign，可替换当前签收；被替换的 verdict 进入 verificationHistory。GUI 走查确认替换后当前版本为新文件版本，历史旧版本显示 Changed（`68724a086`）。
- 成功且无 verification verdict 的步骤提供「签收」操作：打开内联表单，填写说明后可确认签收（passed:true）或驳回（passed:false）；POST `/agent-tasks/:planId/steps/:stepId/approve`（带 workspace directory）；成功后重新读取真实计划；签收中禁用按钮，失败显示错误。
- 无 result/verification 的步骤显示显式空态；无计划时显示显式空态；不伪造交付物。
- titlebar 工作台新增 **Deliverables** tab，与 Inspector/Timeline/DAG 并列；当前 titlebar 已具备四个工作台视图入口（Agent 拓扑 + Inspector/Timeline/DAG/Deliverables）。

## 验证

- app typecheck：**exit 0**。
- `agent-deliverables.test.tsx` + `agent-instances-entry.test.tsx`：**6 pass / 0 fail / 40 expect**；文件列表/DAG 联动合入后 entry+DAG+deliverables 为 **8 pass / 0 fail / 57 expect**；人工签收合入后 deliverables+entry 为 **6 pass / 0 fail / 51 expect**；表单合入后为 **6 pass / 0 fail / 55 expect**；文件下载合入后 deliverables 为 **3 pass / 0 fail / 18 expect**；预览合入后 deliverables 为 **4 pass / 0 fail / 23 expect**；ZIP 下载合入后为 **5 pass / 0 fail / 25 expect**；静态 UI 检查合入后 ui-consistency+deliverables 为 **8 pass / 0 fail / 34 expect**；文件版本合入后 file-version+deliverables 为 **7 pass / 0 fail / 34 expect**；版本变化标记后为 **8 pass / 0 fail / 38 expect**；历史验收合入后 opencode task-plan **35 pass / 0 fail / 180 expect**；历史文件变化标记后 deliverables **7 pass / 0 fail / 39 expect**；重新签收后 **7 pass / 0 fail / 40 expect**；Agent/尝试归属后 **7 pass / 0 fail / 42 expect**；静态检查扩展后 ui-consistency **2 pass / 0 fail / 4 expect**；逐输入标签校验后 **3 pass / 0 fail / 6 expect**；渲染 DOM 检查后 **4 pass / 0 fail / 9 expect**；交付类型后 deliverables **7 pass / 0 fail / 44 expect**；ZIP manifest 后仍 **7 pass / 0 fail / 44 expect**；源码包下载后 **8 pass / 0 fail / 46 expect**；签收时间后 **8 pass / 0 fail / 48 expect**。
- `task-center-a11y-i18n.m10.test.tsx`：**11 pass / 0 fail / 1323 expect**。
- app 全量（签收时间）：**2152 pass / 278 fail / 3 errors**（2430 tests / 234 files，10914 expect；已知 278 fail/3 errors 不变；主工作树含外部并发 app 改动）。
- GUI 走查（见 C-7 报告）：真实 DSH 计划会话的 Deliverables 显示计划步骤；queued 且无 result/verification 的步骤显示「No deliverables」；此前 `/agent-tasks` 未带 workspace directory 导致空计划，已由 `2372442f4` 修复。
- 完成计划 GUI 走查（`ses_d6b2fa3a5ffefrVwXQDczozNAJ`）：plan acceptance accepted，3 步 succeeded，Deliverables 显示 dist/research.md、dist/build.md、dist/review.md；步骤 verify:false。
- 人工签收 GUI 走查（同会话，one-click 版本）：初始 3 个签收按钮；点击 Research 签收后 POST approve 成功，重新读取计划，Research 显示 `Acceptance passed · manual`、`Signed off in workbench`、`Signed by local-operator:blue-zone-mac`，签收按钮从 3 变 2，无错误。
- 签收表单 GUI 走查（同会话）：Build 打开表单填写 `build sign-off note` 后 Confirm -> `Acceptance passed · manual`，按钮 2→1；Review 填写 `review rejected` 后 Reject -> `Acceptance failed · manual`，按钮 1→0，无错误；验证表单、说明、驳回服务端均生效。

## GUI 下载走查

- 真实 DSH 完成计划的 Deliverables 显示 3 个文件下载按钮、无错误。
- 首次下载时工作区尚无 `dist/research.md`：`/file/content` 返回空 text，浏览器下载 0 字节且无 UI 错误；写入 31 字节真实文件后再次下载，得到 31 字节且内容一致。
- 初版发现风险 **R-169**：缺失结果文件与合法空文件在下载路径上不可区分。
- R-169 修复 GUI：已存在文件下载 31 字节无错误；删除文件后点击下载显示 `Download failed: Error: file not found: dist/research.md`，未产生 0 字节下载；见 `evidence/m11-c7-gui/walkthrough.txt` §11 与 `m11c-download-strict.png`。
- 见 `evidence/m11-c7-gui/walkthrough.txt` §9 与 `m11c-download.png`。

## GUI 预览走查

- 真实 DSH 预览计划 `task_mxwa0pvc_5c9a6ae8`（session `ses_d6af03b78ffeQ9F605Q0qhij26`）：Deliverables 显示 2 个预览按钮；HTML 点击后 iframe srcdoc 为真实 `dist/index.html` 内容；图片点击后 `img` 的 src 为真实 PNG base64 data URL；无预览错误。
- 见 `evidence/m11-c7-gui/walkthrough.txt` §12 与 `m11c-preview-html.png`、`m11c-preview-image.png`。
- 文件版本、源码包/ZIP、版本隔离、自动 UI 验收、合并/处置与 AT-10 仍未完成。

## GUI 静态 UI 检查走查

- 预览计划 `task_mxwa0pvc_5c9a6ae8`：Deliverables 点击 Check UI 后显示 1 个 HTML 文件、设计/功能/交互 3 个分类、8 项检查；viewport 与 stylesheet 未通过，alt/doctype/heading/hover/focus/labels 通过，无检查错误。
- 这是静态源码检查，不是设计系统比对或浏览器渲染验收；见 `evidence/m11-c7-gui/walkthrough.txt` §15 与 `m11c-uicheck.png`。

## GUI 签收文件版本走查

- 预览计划 `task_mxwa0pvc_5c9a6ae8`：签收 Preview 后显示签收版本 `dist/index.html @ 6321da3fcdb94533`、`dist/preview.png @ 431ced6916a2a21a`，当前版本匹配。
- 修改 `dist/index.html` 后点击 Check versions：该文件显示 `Current 6e5f1573329713bb · Changed`；`dist/preview.png` 仍匹配且无 Changed。
- 这验证了签收版本保存与当前版本变化标记；多版本证据隔离/历史、拒绝后处置与合并入口仍未做。见 `evidence/m11-c7-gui/walkthrough.txt` §17 与 `m11c-version-{signed,changed}.png`。

## 完成判定（第三百六十一批）

- **G-1 交付物**：结果文件、HTML/图片预览、Download all ZIP（含全量文件+manifest）、Download source（非归档源码/原型/图片+过滤 manifest）、交付类型分类、文件 SHA-256 版本、当前/历史版本变化标记、Agent/step/attempt 归属均已完成；ZIP 下载与源包/清单的真实 GUI 走查见 §22 与 C-5 下载/UI 检查走查。
- **G-2 自动验收**：静态 source 检查 + sandboxed srcdoc iframe 渲染 DOM 检查，按 design/functional/interaction 分类列出通过与未通过项；逐 input 标签、lang/title/duplicate-id/button-type/reduced-motion 等已覆盖；不伪造通过项。未宣称与特定 design token 库逐项比对。
- **G-3 人工签收**：operator/approver、依据 detail、时间 at、通过/失败处置结果、当前签收与历史验收分离、旧签收文件版本与历史 Changed 标记、重新签收 UI 均已实现/验证；拒绝后可通过 Re-sign 重新签收（不重新执行步骤，未提供自动 requeue）。
- **G-4 合并/处置入口**：副作用处置与 needs-operator 收据已聚合到 Project Task Center；plan-side 处置（completed/terminated/retry）与 receipt-side action（retry/discard）共享同一中心（`10ef870c1` 等）。
- **AT-10**：达成，证据见 `AT_CHECKLIST.md` 与本报告 GUI/测试记录；C-5 不再有未完成 DoD。
- 四视图完整布局属于 M11-C-4，仍因 Workspace 受保护路由未挂载而 BLOCKED；不影响 C-5 的 G-1…G-4 判定。
- C-5 的拒绝处置限定为重新签收；自动重跑/requeue 不在任务书 C-5 G-3 的必需项内。
