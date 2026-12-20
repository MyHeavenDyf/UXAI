# OctoAgent 项目与会话管理 M4-06 验收与发布说明

- 日期：2026-12-20
- 分支：`feat/octoagent-project-session-mgmt`
- 基线：`dev @ f9d9c89f974d9adbf7686bb612b00c48006ad58f`
- 固定运行时：`bun@1.3.13`
- 结论：**M4-06 当前验收未关闭；M4 阶段门未关闭。** 已形成发布候选与明确残留清单，不能按“10 节全部通过、无未关闭 P0”发布。

## 1. 已通过范围

| 范围 | 证据 |
|---|---|
| M0/M1/M2/M3 各阶段门 | 对应 M0..M3 进度/验收记录；本分支持续通过 |
| M4-01 迁移统计、重试、UI | `test/sidebar/migration.test.ts`、`test/server/global-sidebar-read.test.ts` |
| M4-02 旧侧栏桥、默认工作区、草稿、旧项目顺序 | `test/sidebar/project.test.ts`、`pages/make/sidebar.test.ts`、`sidebar-v2.test.tsx` |
| M4-03 开关往返 | `test/sidebar/scope.test.ts`、`test/server/global-sidebar-read.test.ts` |
| M4-04 Insight V2/新建页/旧 key | `sidebar-v2.test.tsx`、`new-page.test.tsx`、`legacy-drafts.test.ts`、`global-sidebar-read.test.ts` |
| M4-05 当前系统 macOS 路径/目录/构建 | `test/sidebar/platform.test.ts`、`path.test.ts`、`project.test.ts`；桌面 build/package 成功；Windows/UNC 实机不声明 |
| 服务端侧栏 | `44 pass / 0 fail`，`550 expect()` |
| 服务端全局路由 | `5 pass / 0 fail`，`253 expect()` |
| 客户端 DOM（V2/新建页） | `19 pass / 0 fail`，`137 expect()` |
| 客户端非 DOM | `6 pass / 0 fail`，`26 expect()` |
| prompt 回归 | `76 pass / 0 fail`，`347 expect()` |
| 应用声明 src 套件 | `bun test --preload ./happydom.ts ./src`：`328 pass / 0 fail`，`844 expect()` |
| Studio 声明套件 | `--conditions=browser` 14 files：`424 pass / 0 fail`，`4356 expect()` |
| voice/schedule 声明套件 | `19 pass / 0 fail`，`89 expect()` |
| 最终 typecheck | app `tsgo -b`、opencode `tsgo --noEmit` 通过 |
| SDK | 已执行 `bun ./packages/sdk/js/script/build.ts` 重建 |
| 构建/打包 | `packages/desktop` build 成功；dev dmg/zip 生成（未签名、未启动） |

## 2. 验收矩阵当前状态

- T01/T02/T04/T07/T08/T15/T16：M2 阶段已通过；T04 的新建/草稿主流程由 V2 新建页与服务端草稿覆盖。
- T05/T06/T09/T10/T11/T14：M3 阶段已通过；T14 的 V2 能力与 Studio/Pattern 旧侧栏回归保留。
- T12/T17：M4-01 迁移/冲突用例通过。
- T18：M4-02/M4-03 开关、草稿、默认工作区、旧项目顺序与旧 key 用例通过。
- T03/T07/T08/T14（Insight）：M4-04 客户端与服务端用例通过。
- T09/T10（当前系统）：M4-05 macOS 用例通过；Windows 实机未执行。
- T13：服务端侧栏/路由 0 实例断言持续通过。
- T04/T08/T14 的旧会话 composer 兼容路径：旧 MakePage/旧 Insight 已接入服务端草稿（localStorage 仅回退）；旧页面的端到端手工切换/重启证据仍需补，不再作为未关闭 P0 代码缺口。

## 3. 未关闭项

### P0（已关闭）

1. **旧 MakePage 会话 composer 草稿/附件**：会话/新建草稿已把服务端草稿作为主路径，localStorage 仅保留回退；附件通过服务端 draft attachments 同步/恢复。源码守护见 `sidebar.test.ts`。
2. **旧 Insight 会话 composer 草稿/附件**：会话/新建草稿已把服务端草稿作为主路径，保留旧 key 回退；文本、附件和冲突提示均接入服务端草稿。源码守护见 `sidebar.test.ts`。

### P1/验证缺口

- 全量 `./octoapp --conditions=browser --preload ./happydom.ts` 实测 `2188 pass / 364 fail / 4 error / 2552 tests`；同一命令在基线 `f9d9c89f9` 的 worktree 也是 `2188 / 364 / 4 / 2552`（208 files）。失败集合与基线一致，证明不是本轮侧栏改动引入；但不能宣称全量通过。此前记录的 `39` 来自不同调用方式，不能替代本次全量证据。
- 真实浏览器内存/主线程采样、旧版本相对性能对照按 §12.3 豁免（当前 packaged app 不含本分支 V2；按执行规则不重启/启动 dev 桌面服务；M3-07 新接口 15k 预算与 M4-06 store 证据保留）。放量前必须补做真实浏览器与旧版本对照。
- 归档对话框已支持服务端标题搜索（`section=archived&q=`），并按 Make/Insight scope 恢复/打开；已加载页的本地过滤保留为兜底。
- 侧栏读请求现已统一进入 2 并发槽；用户触发的 loadMore/分组会话加载也受限；同一摘要的在途强制刷新合并为一次后续刷新，旧 loadMore 响应不再追加到刷新后的摘要。
- Studio/Pattern/旧 Make fallback 的旧 `session.update` 写路径仍在；按 M4-03 决策，旧侧栏继续使用旧表和实例 API，这是兼容边界而非数据丢失 P0；旧写路径仍在旧表同一 session 字段上。
- Studio 临时草稿在并行 DOM 下有既有 flake。
- 真实 macOS 目录选择器授权弹窗、键盘/焦点/屏幕阅读器手工证据未补齐，按 §12.3 与 M4-05 当前系统范围豁免；Windows/UNC 实机按用户要求未执行。

## 4. 发布边界

- `OCTO_SIDEBAR_V2_SCOPES` 默认空，默认关闭；灰度顺序仍为内部 `make` → Design/Make 放量 → `make,insight`。
- 关闭开关不删除/回滚新表数据；旧侧栏继续读取旧表与旧实例 API。
- 旧数据不删除、不覆盖；旧 key 保留；迁移/项目顺序 marker 可重入。
- 当前 P0 代码缺口已关闭；性能/浏览器/手工项按 §12.3 明确豁免；全量 364 个失败与基线同命令同结果但仍未清零。M4 阶段门仍不能按“10 节全部通过”宣称完成。

## 5. 剩余动作

1. 为旧 MakePage/旧 Insight 旧会话 composer 补真实切换/重启/附件/冲突端到端证据（当前以源码守护和服务端草稿 API 覆盖）。
2. 全量 DOM 364 个失败已有基线同命令同结果证据；仍需责任人与逐项分类，不能把这些失败改写成通过。
3. 放量前补真实浏览器内存/主线程采样与旧版本相对对照（§12.3 明确豁免到该 gate 前）。
4. 更新发布说明后重新执行 M4-06 验收与 M4 阶段门；当前不标记 M4 完成。

## 8. V2 侧栏设计图（2026-12-20）

- 用户确认 `UI明细.png` 是 V2 设计图；上一轮误改 V1 的未提交改动已全部回退。V1 继续遵守任务书约束（仅默认工作区兼容入口，不提供旧侧栏新建项目/新本地文件夹入口）。
- V2 已按图落地的部分：
  - 顶部 ProjectInfo 产品信息；`新建对话` 为 V2 专用蓝色铅笔按钮；`新建本地文件夹`/`定时任务` 入口；保留搜索；底部旧“＋ 新建项目”入口移除。
  - ProjectInfo 本地文件夹菜单：`归档到代码仓`（打开产品本地文件夹/代码仓选择）、`查看文件夹地址`、`默认工作区`。
  - 项目与分组使用文件夹图标；分组菜单新增 `新建对话`，`重命名`/`移除分组` 标签与设计图对齐；项目菜单增加 `归档到代码仓`/`查看文件夹地址`。
  - 会话使用气泡图标；会话图标文字间距、右侧选中条与 V2 选中样式对齐；底部导航 `技能 & 专家` 与 V2 间距。
  - V1 未套用上述 V2 变体；`SidebarShell`/`ProjectInfo` 通过 V2 分支隔离。
- 未完成部分：
  - V2 单条对话菜单仍只有当前的置顶/上下移/归档/分组操作，设计中出现的重命名/复制/导出/分享/删除尚未接入 V2 的全局读写路径。
  - 真实 V2 渲染视觉截图证据未补；`M4-06` 全量 364 失败仍与基线相同；任务书要求“10 节全部通过”未满足，M4 阶段门仍不关闭。
- 本轮回归：V2 `sidebar-v2.test.tsx` 8 pass / 101 expect；`new-page.test.tsx` 12、旧 `sidebar.test.ts` 6、`sidebar-shell-nav.test.ts` 8；V1 不回归；app typecheck 通过。
