# OctoAgent DSH 本机安装包测试任务书 V1.1 实施记录

- 日期：2026-12-31
- 分支：`exp/harness-base-switch`
- 最终提交：`6ad90c38bc4b8a8c5b55c48f90dd93450873cbc8`
- 工作区：干净
- 最终安装包：`packages/desktop/dist/octo-desktop-mac-x64-6ad90c38b.dmg`
- 安装包大小：721,811,852 字节
- 安装包 SHA-256：`d2c7c3845c90129680fc011f16ca6f5b68e6735c55be9b9c42ccd1f879b35243`
- 包内构建信息：commit `6ad90c38bc4b8a8c5b55c48f90dd93450873cbc8`，dirty=false，version 1.14.41，DSH 0.4.0-rc.2，Node 24.23.0
- 环境：macOS 26.6.2 / darwin-x64 / Intel i7-10700K / Bun 1.3.13 / Node 24.23.0 / DSH 0.4.0-rc.2 / Playwright 1.59.1

## 1. 结论

**M0 技术门禁与 M1 安装包技术路径已实施；G1 尚未完成。**

已通过：

- 安装包身份、包内构建提交、干净工作区校验。
- 安装副本首次启动、userData/sessionData/logs 隔离。
- 界面完成首启项目选择、欢迎页、新建会话、发送消息、权限弹窗、拒绝、重启恢复、服务进程故障恢复。
- H18 Electron 主进程 `running` 与 `before-ack` 两个窗口各 1 次通过。
- 验收工具自检：`summary.test.ts` 6/6 通过，`summary.ts --self-check` 18/18 通过。
- `packages/app` e2e typecheck、`packages/desktop` typecheck 通过。

未完成、不能据此宣布 G1/G2 通过：

- 没有接入授权真实模型；M3 和 H18 使用的是受控模型（B 类），不是 A 类。
- G1 的 F01/F02/F03/F04/F05/F06/F08/F09/F10/F12/F13/F16 尚未逐项执行；T0/T1/T2/T4 尚未用真实模型执行。
- H18 只跑了 Electron 主进程的 A/B 各 1 次；DSH、Octo Service 以及每组合 3 次未执行，G2 的 18/18 未完成。
- P01–P15、80 分钟长稳、同机性能对照未执行。
- 能力矩阵、冻结变体清单、旧版档案夹具、F47 升级路径未执行。

因此本记录只证明“安装包技术路径和验收工具已具备继续执行的条件”，不构成试用放行或完整验收结论。

## 2. 本轮实施内容

### 2.1 验收工具 P0 整改

- `run.ts`
  - 移除默认 `browser:H01`；未指定范围时直接报错。
  - 支持 `--cases`、`--only`、`--plan`、`--installer`、`--installed-app`、`--dry-run`、`--attempt`、`--plan-version`。
  - 支持 `--plan` 显式范围；与选择器混用时拒绝。
  - 打包类执行器必须提供 `--installed-app`；拒绝 `m2-local` 或仓库 `desktop/dist` 开发包。
  - 记录 `planVersion`、包路径、SHA、构建提交、devPackage 标记；正式判定排除开发包。
  - M3 套件标记 `G1/B/P0`，并记录 API 代答/开发包标记。
- `h18.desktop.ts`
  - 改为必须使用 `OCTO_INSTALLED_APP` 安装副本，拒绝开发包。
  - 会话创建、发送消息、权限答复改为界面操作；API 仅作只读观察。
  - 校验包内 build-info 与当前 HEAD 一致、dirty=false。
  - 校验 userData/sessionData/logs 隔离。
  - 重启后补全首启引导；用户文本比较兼容工作区上下文前缀。
- `m3.installer.ts`
  - 去掉 `/session` 接口建会话；改为界面完成项目选择、新建会话和发送。
  - 支持 `OCTO_M3_SKIP_MIGRATION`；默认开启迁移，并用隔离的空 migration source，避免读取真实账户数据。
  - 增加 sessionData/logs 隔离断言。
  - 增加 build-info 与 HEAD 一致性断言。
  - 重启后补全首启引导；会话重开改走侧栏，不再直接跳路由。
- `packaged.ts`
  - 新增 `assertInstalledApp`、`completeOnboarding`、`openSessionFromSidebar`、`newSessionFromSidebar`。
  - 原生文件夹选择器仅在测试中替换为临时工作区路径；项目选择、确认、欢迎页和后续操作仍走产品界面。
- `summary.ts` / `report.ts` / `variants.ts`
  - 唯一键加入 attempt；新增首次/最终通过率。
  - 新增 gate/mode/priority 分组。
  - 新增 `API_FALLBACK`、`DEV_PACKAGE`、`DUPLICATE_ATTEMPT`、`MISSING_FIRST_ATTEMPT`、`PLAN_VERSION_MISMATCH` 等完整性检查。
  - 支持套件级 G1/G2、A/B/C、P0/P1 标记。
  - 执行器变体增加 gate/mode/priority/capability 元数据。

### 2.2 测试隔离与构建身份

- `packages/desktop/src/main/index.ts`
  - 设置 `OCTO_TEST_USER_DATA` 时，同时隔离 `sessionData` 与 `logs`。
  - 测试 profile 的日志目录不再落到真实 `~/Library/Logs`。
- `packages/desktop/src/main/migrate.ts`
  - 增加 `OCTO_TEST_MIGRATION_SOURCE`，测试迁移只从指定夹具源读取。
  - 测试 profile 未提供迁移源时，不执行可能读取真实账户旧数据的迁移。
- `packages/desktop/scripts/prebuild.ts` / `electron-builder.config.ts`
  - 生成并打入 `resources/build-info.json`，包含 commit、branch、dirty、构建时间、Bun/Node/DSH 版本。
- `packages/desktop/.gitignore`
  - 忽略生成的 `resources/build-info.json`。

## 3. 执行结果

### 3.1 工具自检

| 检查 | 结果 |
|---|---|
| `bun test ./e2e/octo/summary.test.ts` | 6 pass / 0 fail |
| `bun ./e2e/octo/summary.ts --self-check` | 18/18 通过 |
| `bun typecheck e2e/octo/tsconfig.json` | 通过 |
| `packages/desktop` typecheck | 通过 |

### 3.2 M3 安装包验收（G1/B/P0）

- 运行 ID：`4bf4426a-1cb0-4d25-8aa5-91d831451567`
- 结果：M3 套件 12/12 步通过，exit 0。
- 证据：`packages/app/e2e/test-results/octo-4bf4426a-1cb0-4d25-8aa5-91d831451567/packaged-M3/m3.installer.ts-M3-installer-acceptance/m3.json`
- 摘要：`packages/app/e2e/test-results/octo-4bf4426a-1cb0-4d25-8aa5-91d831451567/summary.md`
- 关键结果：
  - 安装包身份与包内资源通过。
  - 首次启动与三类进程通过。
  - 本地服务地址与鉴权通过。
  - Make 页面与从界面创建会话通过。
  - 受控模型请求与只读工具通过。
  - 受控写入与权限弹窗通过。
  - 拒绝生效通过。
  - 会话历史重新打开通过。
  - 退出重启后仍然存在通过。
  - 服务进程故障恢复通过。
  - 日志与错误提示可定位通过。
  - 清理与残留检查通过。

### 3.3 H18 桌面进程故障（G2/B/P0，G1 取 A/B 各 1 次）

- 运行 ID：同一 `4bf4426a-1cb0-4d25-8aa5-91d831451567`
- 结果：`packaged:H18:desktop:running` 与 `packaged:H18:desktop:before-ack` 各 1 次通过，2/2。
- 证据：
  - `packages/app/e2e/test-results/octo-4bf4426a-1cb0-4d25-8aa5-91d831451567/packaged-H18-desktop-running/h18.desktop.ts-H18-desktop-running/h18.json`
  - `packages/app/e2e/test-results/octo-4bf4426a-1cb0-4d25-8aa5-91d831451567/packaged-H18-desktop-before-ack/h18.desktop.ts-H18-desktop-before-ack/h18.json`
- 关键结果：
  - running：恢复耗时 4,801 ms，外部写入 1，执行者 1，旧进程已退出。
  - before-ack：恢复耗时 4,723 ms，外部写入 2，执行者 1，旧进程已退出。
  - 两次均使用安装副本，包内 build-info 与 HEAD 一致，dirty=false。
  - 会话页、权限弹窗、历史、继续/拒绝入口可操作；未使用接口代答权限。

## 4. 本轮提交

- `297bfd404` test(octo): 按 V1.1 任务书整改验收工具与测试隔离
- `9d05ce87f` build(desktop): 在安装包内写入构建身份
- `e5a8405f2` test(octo): 校验安装包构建身份
- `97203ce22` test(octo): 首启引导通过界面选择项目
- `529a4a585` test(octo): 适配 Octo 侧栏会话入口
- `405a07e9d` test(octo): 重启后补全首启引导
- `6ad90c38b` test(octo): 兼容工作区上下文前缀

## 5. 继续执行前必须补齐

1. 提供授权真实模型端点、模型 ID、配额和测试账号；执行 T0、T1、T2、T4 的 A 类路径。
2. 冻结能力矩阵和 `plan.json` 变体清单；逐项执行 G1 的 F01/F02/F03/F04/F05/F06/F08/F09/F10/F12/F13/F16。
3. 执行 H18 DSH、Octo Service 及桌面进程各 3 次，共 18 次。
4. 执行 P01–P15、80 分钟长稳和同机性能对照。
5. 准备旧版档案夹具，执行 F47 与迁移开启路径。
6. 在真实模型可用前，不得把本记录的 B 类结果写成 A 类通过，也不得据此宣布 G1/G2 通过。

## 6. 说明

- 本轮 M3/H18 使用受控模型，属于 B 类证据；A 类真实模型路径未验证。
- 测试中仅对原生文件夹选择器做了临时路径替换；项目选择、确认、欢迎页、新建会话、发送、权限答复、重启和恢复均通过产品界面完成。
- M3 作为独立套件记录，未折算为 Manifest 变体；因此本次摘要的“执行范围”是 H18 的两个变体，M3 结果在“关联测试套件”中单列。
