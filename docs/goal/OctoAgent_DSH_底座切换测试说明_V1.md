# OctoAgent DSH 底座切换 · 测试说明 V1

-   适用分支：`exp/harness-base-switch`，基线候选 `a9352939cc74061b6e7fea14abbba94c622e0b98`
-   冻结环境：DSH `0.4.0-rc.2`、Node `24.23.0`、Bun `1.3.13`、Playwright `1.59.1`、`darwin-x64`
-   入口：[`run.ts`](../../packages/app/e2e/octo/run.ts)（调度与核对）、[`summary.ts`](../../packages/app/e2e/octo/summary.ts)（摘要与自检）、[`variants.ts`](../../packages/app/e2e/octo/variants.ts)（变体与执行器声明）

## 1. 环境前置

| 项 | 要求 | 缺失或不符时 |
|---|---|---|
| 钉住的 Bun | `1.3.13`（`bunx --bun bun@1.3.13` 或 `.tmp/pinned-bun/bun`） | `run.ts` 启动即报错 |
| 暂存运行时 | `packages/desktop/runtime`（Node `24.23.0` + DSH `0.4.0-rc.2`）、`packages/desktop/resources/plugin-sdk` | `run.ts` 校验版本；DSH 内容另由 `boundary-manifest` 单测按已签清单校验 |
| Chrome | `/Applications/Google Chrome.app` 或 `OCTO_CHROME_BIN` | 浏览器执行器记为 `blocked` 并写明原因 |
| 本地开发应用 | `packages/desktop/dist/m2-local/mac/Octo Agent Dev.app` | H18 安装包执行器记为 `blocked` |
| 正式安装包 | `packages/desktop/dist/octo-desktop-mac-x64.dmg` | `--m3` 记为未执行并写明原因 |

重新暂存运行时并打包（DSH 升级后必须执行）：

```sh
cd packages/desktop
OCTO_DSH_SOURCE=<含 @deepseek-ai/dsh 的 node_modules> OCTO_NODE_BIN=<Node 24.23.0> \
  bun ./scripts/stage-runtime-resources.ts
bun run build
bun run package:dev -- --dir -c.directories.output=dist/m2-local   # H18 用的本地开发应用
bun run package:dev                                                  # 正式安装包（dmg / zip）
```

## 2. 一条命令生成摘要

```sh
cd packages/app
bun ./e2e/octo/run.ts [选择器…] [--only=<执行器 ID>] [--require-clean] [--m3]
```

-   选择器：`--h01 --h02 --h03 --h04 --h06 --h07 --h08 --h09 --h18 --h18-desktop[:dsh|service|desktop]`；不带选择器时执行 `--h01`。
-   `--only=<执行器 ID>`：诊断时只跑一个执行器（ID 见 `variants.ts`）。
-   `--require-clean`：工作区有未提交文件即判 `DIRTY_WORKTREE`（正式验收必须加）。
-   `--m3`：本机安装包验收（见第 6 节），与其它选择器可在同一次运行里并存。

产物在 `packages/app/e2e/test-results/octo-<运行 ID>/`：

| 路径 | 内容 |
|---|---|
| `summary.json` / `summary.md` | 本次执行的完整核对结果（见第 4 节） |
| `baseline.json` | 分支、HEAD、起止 HEAD、工作区状态、环境版本、每个执行器的命令与退出码 |
| `<执行器目录>/junit.xml` | 该执行器的 JUnit |
| `<执行器目录>/<用例目录>/{A,B}.json` | 场景自带的证据（事件、写入、计时等） |
| `<执行器目录>/<用例目录>/*.variants.json` | 每个变体的结果记录（状态、原因、断言、证据路径、绑定 SHA） |
| `<执行器目录>/<用例目录>/trace*.zip`、`*.log` | Playwright trace 与进程日志 |

退出码：存在完整性违规、失败、阻塞、跳过或套件失败时为 `1`。

其它命令：

```sh
bun ./e2e/octo/summary.ts --dir e2e/test-results/octo-<运行 ID>   # 从已有运行目录重新生成摘要
bun ./e2e/octo/summary.ts --self-check                              # Manifest 完整性 + 核对器负向对照
bun ./e2e/octo/summary.ts --plan --h07 --h18-desktop:dsh            # 查看选择器对应的计划变体
bun test ./e2e/octo/summary.test.ts                                 # 核对器单测
bun typecheck e2e/octo/tsconfig.json                                # 类型检查
```

## 3. 每个场景如何执行

| 场景 | 选择器 | 执行器 | 变体（Manifest 行） | 驱动方式 |
|---|---|---|---|---|
| H01 | `--h01` | `browser:H01` | `edit-and-test` U1 × worker A、B | 页面发起，真实工具与磁盘 |
| H02 | `--h02` | `browser:H02` | `switch-stream`、`late-reply` × A、B | 页面 |
| H03 | `--h03` | `browser:H03` | A：`allow`；B：`deny`、`stop-pending`、`late-approval` | 页面 |
| H04 | `--h04` | `browser:H04` | A：`make-first`、`reversed-children`；B：`insight-first`、`reversed-children` | 页面 |
| H06 | `--h06` | `browser:H06` | A：`before-first`、`missing-finish`；B：`after-prefix` | 页面 |
| H07 | `--h07` | `browser:H07` | A：`A`；B：`B-unknown`、`C`、`D`、`E` | 页面 |
| H08 | `--h08` | `browser:H08` | A：`truncated`；B：`missing-required`、`wrong-type`、`valid-empty` | 页面发起，按 **H2 行**登记（见第 8 节） |
| H09 | `--h09` | `browser:H09` | A：`embedded-429`、`unauthorized`、`cancel`；B：`forbidden`、`overload` | 页面发起，按 **H2 行**登记（见第 8 节） |
| H18 浏览器 | `--h18` | `browser:H18:running`、`browser:H18:before-ack` | A：`dsh-*`；B：`service-*`（H2 行） | 页面发起，断言在进程树、工具事件与磁盘 |
| H18 安装包 | `--h18-desktop`（或 `:dsh` / `:service` / `:desktop`） | `packaged:H18:<目标>:<窗口>` | 6 个 U2 行 | 打包应用，Electron 窗口 |
| M3 | `--m3` | `packaged:M3` | 安装包验收套件（不折算为变体） | 挂载 DMG 后的独立副本 |

每个执行器使用独立输出目录（Playwright 每次启动会清空输出目录）。单个执行器失败不会中止其余执行器，失败与未执行项都写进摘要。

## 4. 变体标识、状态、指标与完整性规则

-   变体标识：`scenarioId/variant/layer/platform[/worker]`。`worker` 只在执行器按 worker 拆分同一变体时参与标识。
-   结果状态：`passed`、`failed`、`blocked`（环境或依赖阻塞）、`skipped`、`not_run`（适用但本次未执行）、`not_applicable`（当前清单没有执行器）。除 `passed` 外必须写明原因。
-   通过的判定来自用例自身断言：变体记录由用例在断言完成后写出，调度器不会因为 JUnit 存在或退出码为 0 就把变体记为通过。
-   指标：

| 指标 | 定义 |
|---|---|
| 本次范围覆盖率 | 有结果的计划变体 / 计划变体 |
| 场景覆盖率 | 有结果的计划变体 / 适用变体（已绑定执行器的变体） |
| Manifest 覆盖率 | 有结果的计划变体 / Manifest 全部行 |
| 通过率 | 通过变体 / 已执行变体 |
| 阻塞率 | 阻塞变体 / 适用变体 |

-   完整性违规码：`MISSING_RESULT`、`DUPLICATE_RESULT`、`UNDECLARED_RESULT`、`OUT_OF_SCOPE_RESULT`、`UNEXPLAINED_SKIP`、`MISSING_EVIDENCE`、`PASS_WITHOUT_CHECKS`、`PASS_WITHOUT_JUNIT`、`PASS_ON_SKIPPED_TEST`、`JUNIT_UNREADABLE`、`STALE_SHA`、`HEAD_CHANGED_DURING_RUN`、`UNATTRIBUTED_FAILURE`、`RUN_INCOMPLETE`、`DIRTY_WORKTREE`、`BASELINE_NOT_ANCESTOR`、`EXECUTOR_NOT_IN_MANIFEST`、`UNKNOWN_EXECUTOR`。
-   证据文件必须真实存在且非空；允许用模式（例如 `trace*.zip`），模式必须匹配到真实文件。

## 5. H18：三类进程 × 两个时间窗口

| 目标 | 终止的进程 | 识别方式 |
|---|---|---|
| `dsh` | 被阻塞 shell 的 DSH 祖先 | 命令行以包内 `node` + `dsh bin --profile` 开头 |
| `service` | 应用的 Node utility 进程（Octo Service） | 命令行含 `--utility-sub-type=node.mojom.NodeService`，父进程为 Electron 主进程 |
| `desktop` | Electron 主进程 | `app.process().pid`，命令行含应用可执行文件 |

-   窗口 A（`running`）：工具尚未产生外部副作用时终止；窗口 B（`before-ack`）：副作用已发生、结果尚未可靠持久化时终止。
-   每个变体核对：故障命中目标进程且未误杀其它进程、旧进程及子进程退出、恢复后同一任务只有一个执行者、同调用标识重投被拦截、只读操作可恢复、换标识的非幂等重试必须等待确认、确认一次后只再执行一次、会话消息连续且无重复，并保存进程树、调用记录、副作用计数、会话消息、恢复耗时与 Playwright trace。
-   桌面变体的界面层是观察项：全新测试 profile（未设置产品/版本）下，应用重启后会话页渲染不稳定，权限弹窗也可能不出现，此时确认动作改走同一权限接口并在证据中记录 `confirmVia: "api"` 与原因。恢复结论以接口与进程证据为准。

## 6. M3 本机安装包验收（`--m3`）

1.  `run.ts` 记录安装包路径、大小与 SHA256，`hdiutil` 挂载 DMG，用 `ditto` 把 `.app` 复制到仓库外的临时目录后卸载镜像。
2.  以隔离的 `HOME`/XDG 启动该副本（不带测试 profile 开关），按 12 步验收：包身份与包内资源、首次启动与三类进程、本地服务地址与鉴权、Make 页面与从界面创建会话、真实模型请求与只读工具、受控文件写入与权限弹窗、拒绝生效、会话历史重新打开、退出并重启后仍然存在、服务进程故障恢复、日志与错误提示可定位、清理与残留检查。
3.  结果写入 `packaged-M3/<用例目录>/m3.json`，并以套件形式进入 `summary.json`（不折算为变体通过）。
4.  结束即删除临时安装目录；测试用户数据位于夹具临时根目录内，随夹具关闭一并删除，不触碰真实用户数据。

## 7. CI

-   PR 门禁（`.github/workflows/test.yml`）：原有 `ledger`、`unit`、`e2e`、`dsh-runtime` 作业保留；`dsh-runtime` 增加 JUnit、套件摘要与产物上传；新增 `octo-gate`（根类型检查、octo 测试类型检查、Manifest 自检、核对器单测）。真实桌面场景在 CI 上不执行，摘要中保持 `not_run`。
-   专项回归（`.github/workflows/octo-regression.yml`）：手动触发或夜间执行，需要 macOS x64、Chrome 与 GUI 会话；覆盖 Playwright 真实 DSH 场景、H07、H18、长会话与安装包验收。

## 8. 已知限制

-   Manifest 未声明 H08、H09、H18 的 U1 行，而现有用例由页面发起。冻结的预期集合不因已发现的测试反推修改，这三类用例按 H2 行登记并在摘要备注中标明驱动方式；是否补 U1 行由测试负责人决定。
-   H1 层没有录制回放夹具；H2 层除 H08、H09、H18 外未绑定执行器，`packages/opencode/test/runtime` 的单测结果只能作为套件记录，不折算为变体结果。
-   浏览器执行器与安装包执行器都使用脚本化本地模型（OpenAI 兼容），不覆盖企业模型与真实网关。
-   性能对比脚本的局限（轮询组件无生产挂载点、游标翻不到最早历史等）见验收记录。
