# 安全与数据治理评审

**状态：** 阶段 6 首次评审已完成（2026-12-12），阶段 9 发布前复评。

## 1. 评审范围

1. 落盘内容与脱敏
2. 凭据与授权
3. 遥测与外发
4. 沙箱与权限
5. 供应链与许可
6. 数据目录与导出

## 2. 检查项

### 2.1 落盘内容与脱敏

- [ ] 确认「model-visible means logged」范围：prompt、工具结果、附件引用、模型输出均持久化
- [ ] 事件日志脱敏策略（扩展现有 `redactSecrets` / `isSensitive` 思路）
- [ ] 加密策略（静态加密是否启用、密钥管理）
- [ ] 保留期与用户删除权（会话删除是否真正清除事件、资产与派生数据）
- [ ] 分享 / 导出数据脱敏

### 2.2 凭据与授权

- [ ] `ctx.credentials` / `ctx.authorization` 与现有 auth 存储的边界
- [ ] 禁止生产采集 heap snapshot / diagnostic report（含凭据与会话内容）
- [ ] 崩溃上报脱敏
- [ ] 禁止提交密钥与敏感配置

### 2.3 遥测与外发

- [ ] 审计 `dsh-otel` / `dsh-session-telemetry` 默认行为
- [ ] 默认不外发用户内容；如需上报需显式开关与用户告知
- [ ] 端到端关联 ID 不含用户可识别信息

### 2.4 沙箱与权限

- [ ] macOS / Windows 沙箱后端可用性与降级行为
- [ ] 高风险操作默认需审批
- [ ] 审批持久规则与跨重启行为符合定义
- [ ] 权限规则（allow/deny/ask）映射无权限放大

### 2.5 供应链与许可

- [ ] DSH 依赖树与 pnpm 依赖审计
- [ ] 原生模块（Linux landlock 等）来源与签名
- [ ] 第三方许可（MIT + `THIRD_PARTY_NOTICES.md`）纳入发布合规
- [ ] 随包分发的 Node / dsh 运行时许可

### 2.6 数据目录

- [ ] `dshHome` 与应用数据目录隔离；配置目录不得用作大文件存储
- [ ] 附件与日志分离
- [ ] 与 DSH 官方桌面 / CLI 同时安装时互不干扰

## 3. 阶段 6 首次评审（2026-12-12，自主评审）

### 3.1 遥测与外发 — 已关闭

- DSH 默认 `FEEDBACK_ONLY`，端点 `https://dsh-otel-collector.deepseeksvc.com/v1/logs`；**非空 `DSH_TELEMETRY_DISABLED`（含 `'0'`/`'false'`）即整体退出**（`packages/bundle/base/cordis.patch.yml:202-232`；`apps/cli/src/profile-boot.ts:334`）。
- OctoAgent runtime **强制**在子进程环境设置 `DSH_TELEMETRY_DISABLED=1`，且环境整体替换父进程（不继承）（`src/runtime/process.ts`；测试 `test/runtime/process-env.test.ts` 断言不泄漏父环境变量）。

### 3.2 沙箱与权限 — 已收紧

- 平台链：linux `bwrap→landlock`、darwin `seatbelt`（full）、**win32 `windows-acl`（partial）**；无可用后端时拒绝裸跑。
- profile 物化**整体替换** `permission` 行配置：只保留 `read-only` 与 `workspace-write`（均 `approval: ask`），**移除 `danger-full-access`（approval: never）**，并 `defaultPreset: workspace-write` —— 因此在 Windows 的 partial 沙箱下也始终有审批兜底（`src/runtime/profile.ts`；测试断言 patch 不含 `danger-full-access`）。
- 审批持久规则：`always` 授权按项目落盘并跨重启恢复（D-038，R-19 关闭）。

### 3.3 凭据与授权

- MCP 无 DSH OAuth：以我方 `McpAuth` 凭据记录为权威，桥暴露 `auth/start|finish|state`，插件在 token 出现后注入 `Authorization: Bearer`（D-040）。
- 控制面为 **loopback + 每次启动生成的 bearer token**；token 经环境变量传入，不落日志（D-025/D-026）。
- DSH heap snapshot 设施在核心**不存在**（D-021），无需额外禁用。

### 3.4 供应链与许可

- `native/system`（`@deepseek-ai/node-addon-system`，含 `landlock-run`）为 **BSD-3-Clause**，平台包 `darwin-arm64/darwin-x64/linux-arm64/linux-x64`；其余为 MIT。
- 随包分发需覆盖：独立 Node 24 运行时（D-011）、DSH 运行时闭包、profile 依赖。

### 3.5 数据目录

- 每个 runtime 使用独立 `dshHome`；`DSH_HOME` 指向该目录，附件落在 `<dshHome>/attachments/v1`，会话日志落在 `<dshHome>/sessions/**/session.v4.jsonl.zstd`。
- 历史迁移只读源库、写入新 `dshHome`，天然可回滚（D-032 / `rollbackSession`）。

### 3.6 未决项（阶段 9 前必须处置）

- [ ] 事件日志脱敏策略（`redactSecrets` / `isSensitive` 思路）尚未覆盖 DSH 事件日志
- [ ] 保留期与用户删除权：DSH 无 session 删除能力（需自建）
- [ ] 第三方许可清单与 `THIRD_PARTY_NOTICES.md`
- [ ] ARM64 / Windows 的实际运行与签名公证（本机仅 darwin-x64，R-33）

**结论：有条件通过**（上述未决项在阶段 9 前处置）。

## 4. 评审记录模板

```markdown
### 评审 <n>（YYYY-MM-DD）

- 评审人：
- 范围：
- 发现（等级 / 描述 / 证据）：
- 处置（负责人 / 期限）：
- 结论：通过 / 有条件通过 / 不通过
```
